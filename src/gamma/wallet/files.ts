import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  link,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rm,
  statfs,
  type FileHandle,
} from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { lock } from 'proper-lockfile'
import { z } from 'zod'
import { GammaError } from '../identity.js'
import { walletActivity } from './events.js'
import { changeSelection } from '../storage.js'
import type { Policy, Evidence } from './purchase.js'
import { parseJson } from '../http.js'
import { readLocalWallet, type WalletFile } from '../../wallet/recovery.js'
import { inspectWallet, nativeWallet, verifyRecovery, type WalletEnvelope } from './vault.js'

const MAX_BYTES = 16_384
const owned = (uid: number) => typeof process.getuid === 'function' && uid === process.getuid()
const settings = () => join(homedir(), '.chain-insights')
const directory = () => join(settings(), 'bittensor')
const primary = () => join(settings(), 'wallet.json')
const local = () => join(directory(), 'wallet.json')
const pending = () => join(directory(), 'order.json')

function fileError(error: unknown): never {
  if (error instanceof GammaError) throw error
  if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
    throw new GammaError(
      'That file already exists. Choose a new backup file. Nothing was replaced.'
    )
  }
  throw new GammaError(
    'Cannot access the native wallet. Check file permissions and available space.'
  )
}

async function safeDirectory(path: string) {
  const stat = await lstat(path)
  if (
    !stat.isDirectory() ||
    !owned(stat.uid) ||
    stat.mode & 0o022 ||
    (await realpath(path)) !== path
  ) {
    throw new GammaError('Choose a directory you own, with no links or shared write access.')
  }
}

/** Older installations inherited a group-writable umask. Only tighten CIA's own directory on user setup. */
export async function preparePrivateSettings() {
  const name = settings()
  await mkdir(name, { recursive: true, mode: 0o700 })
  if ((await realpath(name)) !== name)
    throw new GammaError('Use a CIA settings directory without links.')
  const dir = await open(name, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try {
    const stat = await dir.stat()
    if (!owned(stat.uid) || stat.mode & 0o002)
      throw new GammaError('Check the owner and permissions of your CIA settings directory.')
    if (stat.mode & 0o020) await dir.chmod(stat.mode & 0o755)
  } finally {
    await dir.close()
  }
  await safeDirectory(name)
}

async function prepare() {
  await mkdir(settings(), { recursive: true, mode: 0o700 })
  await safeDirectory(settings())
  await mkdir(directory(), { recursive: true, mode: 0o700 })
  await safeDirectory(directory())
}

async function backupPath(path: string) {
  if (!path.trim() || /\p{Cc}/u.test(path)) {
    throw new GammaError('Choose a new file to keep your encrypted backup.')
  }
  const file = resolve(path.startsWith('~/') ? join(homedir(), path.slice(2)) : path)
  if (
    [settings(), tmpdir(), '/tmp', '/var/tmp', '/dev', '/proc', '/sys'].some(
      (root) => file === root || file.startsWith(root + sep)
    )
  ) {
    throw new GammaError('Keep the encrypted backup outside temporary storage and CIA settings.')
  }
  const parent = dirname(file)
  await safeDirectory(parent)
  const fs = await statfs(parent)
  if (fs.type === 0x01021994 || fs.type === 0x858458f6 || fs.type === 0x794c7630) {
    throw new GammaError('Choose permanent storage for this backup.')
  }
  return file
}

async function readText(path: string): Promise<string | null> {
  walletActivity('read')
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  ).catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!file) return null
  try {
    const stat = await file.stat()
    if (
      !stat.isFile() ||
      !owned(stat.uid) ||
      stat.mode & 0o077 ||
      stat.nlink !== 1 ||
      stat.size > MAX_BYTES
    ) {
      throw new GammaError('Use a regular wallet file that only you can read.')
    }
    const data = Buffer.alloc(MAX_BYTES + 1)
    const { bytesRead } = await file.read(data)
    if (!bytesRead || bytesRead !== stat.size)
      throw new GammaError('Cannot read this wallet file safely.')
    return new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, bytesRead))
  } finally {
    await file.close()
  }
}

async function read(path: string): Promise<unknown | null> {
  const text = await readText(path)
  if (text === null) return null
  const parsed = parseJson(text)
  if (parsed === null) throw new GammaError('Empty wallet data. Restore a verified backup.')
  return parsed
}

async function syncDirectory(file: string) {
  const dir = await open(dirname(file), 'r')
  try {
    await dir.sync()
  } finally {
    await dir.close()
  }
}

async function exclusiveWrite(
  file: string,
  value: WalletEnvelope | OrderRecord | WalletFile | string
) {
  let out: FileHandle | undefined
  try {
    out = await open(file, 'wx', 0o600)
    try {
      await out.writeFile(typeof value === 'string' ? value : JSON.stringify(value) + '\n', 'utf8')
      await out.sync()
    } finally {
      await out.close()
    }
    await syncDirectory(file)
  } catch (error) {
    // Remove only the new file this call created, never an existing destination.
    if (out) await rm(file, { force: true }).catch(() => undefined)
    throw error
  }
}

// Only this file changes when a wallet is replaced. A legacy encrypted file
// remains untouched if a newer combined wallet takes precedence.
export async function paymentFile() {
  try {
    const raw = await readText(primary())
    if (raw === null) return null
    await safeDirectory(settings())
    const value = parseJson(raw)
    if (!value || typeof value !== 'object') throw new Error()
    if ('version' in value) return { kind: 'local' as const, data: await readLocalWallet(value) }
    const legacy = z
      .strictObject({
        device: z
          .string()
          .regex(/^[0-9a-f]{64}$/)
          .optional(),
        salt: z.string().regex(/^[0-9a-f]{32}$/),
        iv: z.string().regex(/^[0-9a-f]{24}$/),
        tag: z.string().regex(/^[0-9a-f]{32}$/),
        data: z.string().regex(/^[0-9a-f]{132}$/),
      })
      .parse(value)
    return { kind: 'legacy' as const, data: legacy }
  } catch {
    throw new GammaError('Cannot read the payment wallet. Check file permissions and your backup.')
  }
}

export async function withWalletChange<T>(
  run: (state: Awaited<ReturnType<typeof walletState>>) => Promise<T>
) {
  await preparePrivateSettings()
  return withOrderLock(async (pending) => {
    if (pending) throw new GammaError('Check cia credits status before changing a wallet.')
    return changeSelection(async (selection) => {
      if (selection) throw new GammaError('Run cia logout before changing your spending wallet.')
      const current = await walletState()
      return run(current)
    })
  })
}

export async function walletState() {
  try {
    const payment = await readText(primary())
    const native = await readText(local())
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([payment, native]))
      .digest('hex')
    return { payment: payment !== null, native: native !== null, fingerprint }
  } catch (error) {
    fileError(error)
  }
}

/** Called with the enclosing order and account locks. Publish a complete file at once. */
export async function publishWallet(
  wallet: WalletFile,
  expected: Awaited<ReturnType<typeof walletState>>
) {
  const target = primary()
  const temp = target + '.new-' + randomUUID()
  let staged = false
  try {
    await readLocalWallet(wallet)
    await exclusiveWrite(temp, wallet)
    staged = true
    const saved = await readLocalWallet(await read(temp))
    if (JSON.stringify(saved) !== JSON.stringify(wallet)) throw new Error()
    const unchanged = async () => {
      if ((await walletState()).fingerprint !== expected.fingerprint)
        throw new GammaError('Wallet changed during setup. Nothing was replaced.')
    }
    await unchanged()
    if (expected.payment) {
      const current = await readText(target)
      if (!current) throw new Error()
      const backup =
        target + '.bak-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID()
      await exclusiveWrite(backup, current)
      if ((await readText(backup)) !== current) throw new Error()
      await unchanged()
      await rename(temp, target)
      staged = false
    } else {
      await link(temp, target)
      await rm(temp)
      staged = false
    }
    await syncDirectory(target)
  } catch (error) {
    fileError(error)
  } finally {
    if (staged) await rm(temp, { force: true }).catch(() => undefined)
  }
}

export async function readWallet() {
  try {
    await prepare()
    const main = await paymentFile()
    if (main?.kind === 'local' && 'gamma' in main.data)
      return await nativeWallet(main.data.gamma.key)
    const value = await read(local())
    return value === null ? null : await inspectWallet(value)
  } catch (error) {
    fileError(error)
  }
}

export async function requireWallet() {
  const wallet = await readWallet()
  if (!wallet) throw new GammaError('Run cia wallet create to set up your spending wallet.')
  return wallet
}

async function checkedCopy(wallet: WalletEnvelope, file: string, passphrase: string) {
  await exclusiveWrite(file, wallet)
  const copy = await read(file)
  const restored = await verifyRecovery(copy, passphrase)
  if (restored.owner !== wallet.owner.address || restored.payer !== wallet.payer.address) {
    throw new GammaError('Backup verification failed. Do not send funds.')
  }
}

async function unoccupied() {
  if (await readWallet())
    throw new GammaError('A Bittensor wallet already exists. Run cia wallet address --asset tao.')
}

export async function openBackup(path: string) {
  try {
    await unoccupied()
    return await inspectWallet(await read(await backupPath(path)))
  } catch (error) {
    fileError(error)
  }
}

export async function saveBackup(wallet: WalletEnvelope, path: string, code: string) {
  try {
    await checkedCopy(wallet, await backupPath(path), code)
  } catch (error) {
    fileError(error)
  }
}

/** Only activate after recovery succeeds. Never overwrite another device's local wallet. */
export async function activate(wallet: WalletEnvelope, code: string) {
  try {
    await unoccupied()
    await verifyRecovery(wallet, code)
    await checkedCopy(wallet, local(), code)
  } catch (error) {
    fileError(error)
  }
}

const orderRecord = z.strictObject({
  phase: z.enum(['mint', 'spend']),
  terms_digest: z.string().regex(/^[0-9a-f]{64}$/),
  call_hash: z.string().regex(/^[0-9a-f]{64}$/),
  height: z.int().positive(),
})
export type OrderRecord = z.infer<typeof orderRecord>

/** Only a confirmed call with the original terms can release a wallet for replacement. */
export function completedOrder(saved: OrderRecord, policy: Policy, evidence: Evidence) {
  const match = policy[saved.phase]
  return (
    !!match &&
    saved.call_hash !== '' &&
    saved.call_hash === match.call_hash &&
    saved.terms_digest === match.terms_digest &&
    saved.height === match.height &&
    (policy.fund
      ? evidence.fund === 'final' && evidence.mint === 'final'
      : saved.phase === 'spend' && evidence.fund === 'none' && evidence.mint === 'none') &&
    (policy.spend
      ? evidence.spend === 'final'
      : saved.phase === 'mint' && evidence.spend === 'none')
  )
}

/** Under the order lock, move the exact confirmed record to private history in one rename. */
export async function finishOrder(saved: OrderRecord, policy: Policy, evidence: Evidence) {
  if (!completedOrder(saved, policy, evidence)) return false
  const path = pending()
  const current = orderRecord.safeParse(await read(path))
  if (
    !current.success ||
    current.data.phase !== saved.phase ||
    !completedOrder(current.data, policy, evidence)
  ) {
    throw new GammaError('The purchase record changed. Check cia credits status before continuing.')
  }
  const history = join(directory(), 'confirmed-' + policy.owner + '-' + randomUUID() + '.json')
  await rename(path, history)
  await syncDirectory(history)
  return true
}

/** A second device recovers the same hash from the service before it may do anything. */
export async function recordOrder(order: OrderRecord) {
  const path = pending()
  const temp = join(directory(), basename(path) + '.' + randomUUID())
  try {
    await exclusiveWrite(temp, orderRecord.parse(order))
    // Never let a new phase overwrite an unresolved call.
    await link(temp, path)
    await rm(temp)
    await syncDirectory(path)
  } catch (error) {
    fileError(error)
  } finally {
    await rm(temp, { force: true }).catch(() => undefined)
  }
}

// A browser may read the previous file while this command replaces it.
export async function writeReceivePage(asset: 'TAO' | 'Gamma', html: string) {
  await prepare()
  const file = join(directory(), asset === 'TAO' ? 'topup-tao.html' : 'topup-gamma.html')
  const temp = file + '.' + randomUUID()
  await exclusiveWrite(temp, html)
  try {
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
  return file
}

export async function withOrderLock<T>(run: (saved: OrderRecord | null) => Promise<T>): Promise<T> {
  await prepare()
  const release = await lock(directory(), { stale: 30_000 }).catch(() => {
    throw new GammaError('Another purchase is being checked. Review cia credits status.')
  })
  try {
    const raw = await read(pending()).catch(fileError)
    const state = orderRecord.nullable().safeParse(raw)
    if (!state.success) throw new GammaError('The purchase record needs review. Do not pay again.')
    return await run(state.data)
  } finally {
    await release()
  }
}
