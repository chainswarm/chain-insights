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
import { dirname, join, resolve, sep } from 'node:path'
import { lock } from 'proper-lockfile'
import { z } from 'zod'
import { GammaError } from '../identity.js'
import { readSelection } from '../storage.js'
import type { OrderRecord } from './plan.js'
import { parseJson } from '../http.js'
import { readLocalWallet, type WalletFile } from '../../wallet/recovery.js'
import { inspectWallet, nativeWallet, verifyRecovery, type WalletEnvelope } from './vault.js'

const MAX_BYTES = 16_384
const owned = (uid: number) => typeof process.getuid === 'function' && uid === process.getuid()
const settings = () => join(homedir(), '.chain-insights')
const directory = () => join(settings(), 'bittensor')
const primary = () => join(settings(), 'wallet.json')
const local = () => join(directory(), 'wallet.json')
const record = (owner: string) => join(directory(), 'purchase-' + owner + '.json')

function fileError(error: unknown): never {
  if (error instanceof GammaError) throw error
  if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
    throw new GammaError(
      'That file already exists. Choose a new backup file. Nothing was replaced.'
    )
  }
  throw new GammaError(
    'Cannot read or write your wallet files in ~/.chain-insights. Check that only you can read them and that the disk has space.'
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
    throw new GammaError(
      'Cannot read your wallet file ~/.chain-insights/wallet.json. Check that only you can read it.'
    )
  }
}

/** `bittensor`: whether the change replaces the Bittensor key, which a purchase or a prepaid sign-in uses. */
export async function withWalletChange<T>(
  bittensor: 'kept' | 'changed',
  run: (state: Awaited<ReturnType<typeof walletState>>) => Promise<T>
) {
  await preparePrivateSettings()
  return withWalletLock(async () => {
    if (bittensor === 'changed') {
      const current = await readWallet()
      if (current && (await readRecord(current.owner.address)))
        throw new GammaError(
          'A payment from this wallet is not final yet. Check it with `cia credits status` before you change the wallet.'
        )
      if ((await readSelection())?.kind === 'prepaid')
        throw new GammaError(
          'This device uses prepaid credit of the current wallet. Run `cia credits off` before you change the wallet.'
        )
    }
    return run(await walletState())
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

/**
 * Called with the enclosing order and account locks. Publish a complete file at once. Returns
 * the full name of the saved previous file, or null when there was none.
 */
export async function publishWallet(
  wallet: WalletFile,
  expected: Awaited<ReturnType<typeof walletState>>
): Promise<string | null> {
  const target = primary()
  const temp = target + '.new-' + randomUUID()
  let staged = false
  let previous: string | null = null
  try {
    await readLocalWallet(wallet)
    await exclusiveWrite(temp, wallet)
    staged = true
    const written = await readLocalWallet(await read(temp))
    if (JSON.stringify(written) !== JSON.stringify(wallet)) throw new Error()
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
      previous = backup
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
  return previous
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

/** The one text for a wallet without a Bittensor key, in every command. */
export const NO_BITTENSOR_ADDRESS =
  'This wallet has no Bittensor address. Add one with `cia wallet create`. Your Base key stays.'

export async function requireWallet() {
  const wallet = await readWallet()
  if (!wallet) {
    if (await paymentFile()) throw new GammaError(NO_BITTENSOR_ADDRESS)
    throw new GammaError('Wallet not configured. Run `cia wallet create` or `cia wallet restore`.')
  }
  return wallet
}

async function checkedCopy(wallet: WalletEnvelope, file: string, passphrase: string) {
  await exclusiveWrite(file, wallet)
  const copy = await read(file)
  const restored = await verifyRecovery(copy, passphrase)
  if (restored.owner !== wallet.owner.address || restored.payer !== wallet.payer.address) {
    throw new GammaError('The backup could not be read back. Nothing was replaced. Choose another file.')
  }
}

async function unoccupied() {
  if (await readWallet())
    throw new GammaError('A Bittensor wallet already exists. See it with `cia wallet address --asset tao`.')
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
  phase: z.enum(['assign', 'mint', 'spend']),
  hash: z.string().regex(/^0x[0-9a-f]{64}$/),
  nonce: z.int().nonnegative(),
  amount: z.string().regex(/^[1-9]\d{0,29}$/),
  height: z.int().positive(),
  era: z.int().positive().max(4096),
  totalBefore: z.string().regex(/^(0|[1-9]\d{0,29})$/),
})

/** A damaged record this old is set aside: its call's era ended long ago, and the next plan reads the real balances. */
const DAMAGED_AFTER_MS = 3_600_000

/**
 * The signed call of this wallet that has no final answer yet. Called under the wallet lock.
 * A damaged or unreadable record is never "none" while it is young; after an hour it is set
 * aside as `damaged-…` so it cannot lock buying for ever.
 */
export async function readRecord(owner: string): Promise<OrderRecord | null> {
  const path = record(owner)
  try {
    const raw = await read(path)
    if (raw === null) return null
    const parsed = orderRecord.safeParse(raw)
    if (parsed.success) return parsed.data
  } catch {
    // Unreadable: decided below by the age of the file.
  }
  const stat = await lstat(path).catch(() => null)
  if (!stat) return null
  const age = Date.now() - stat.mtimeMs
  if (age >= DAMAGED_AFTER_MS) {
    await rename(path, join(directory(), 'damaged-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID() + '.json')).catch(fileError)
    await syncDirectory(path)
    return null
  }
  const at = new Date(stat.mtimeMs + DAMAGED_AFTER_MS).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  throw new GammaError(
    'The record of your last payment cannot be read. Do not pay again. Check `cia credits status` after ' + at + '.'
  )
}

/**
 * Proof that a signed call's record is on disk. Only `writeRecord` makes one, and a signed call
 * can be sent only with the proof of its own record: no record, no send.
 */
export class Recorded {
  readonly #proof = true
  private constructor(readonly record: OrderRecord) {}

  /**
   * Written and synced before the call is sent. Published by one rename under the held wallet
   * lock, so a kill leaves either no record or the whole record. Never overwrites a record.
   */
  static async write(owner: string, value: OrderRecord): Promise<Recorded> {
    const path = record(owner)
    const temp = path + '.' + randomUUID() + '.new'
    try {
      if (await lstat(path).catch(() => null))
        throw new GammaError('A payment of this wallet is not final yet. Do not pay again. Check `cia credits status`.')
      await exclusiveWrite(temp, orderRecord.parse(value))
      await rename(temp, path)
      await syncDirectory(path)
    } catch (error) {
      fileError(error)
    } finally {
      await rm(temp, { force: true }).catch(() => undefined)
    }
    return new Recorded(value)
  }

  /** For `send`: the proof belongs to this call. */
  proves(hash: string) {
    return this.#proof && this.record.hash === hash
  }
}

export const writeRecord = (owner: string, value: OrderRecord) => Recorded.write(owner, value)

/** Only after the chain gave the call a final answer, or its era ended with the nonce unused. */
export async function clearRecord(owner: string, value: OrderRecord) {
  const current = await readRecord(owner)
  if (!current || current.hash !== value.hash)
    throw new GammaError('The record of your last payment changed. Do not pay again. Check `cia credits status`.')
  const done = join(directory(), 'done-' + value.hash.slice(2, 18) + '-' + randomUUID() + '.json')
  await rename(record(owner), done).catch(fileError)
  await syncDirectory(done)
}

/** How many wallet locks this process holds now. The join never waits for its own lock. */
let held = 0

/**
 * One lock for the wallet, across every cia process: purchases, status and wallet changes.
 * `wait`: wait up to about 2 seconds for another process, instead of refusing at once.
 */
export async function withWalletLock<T>(run: () => Promise<T>, wait = false): Promise<T> {
  await prepare()
  const release = await lock(directory(), {
    stale: 30_000,
    ...(wait ? { retries: { retries: 8, factor: 1.3, minTimeout: 100, maxTimeout: 400 } } : {}),
  }).catch(() => {
    throw new GammaError('Another cia command is using this wallet. Wait for it to finish, then try again.')
  })
  held++
  try {
    return await run()
  } finally {
    held--
    await release()
  }
}

// Which web key this device gave the credit of each payment key, which web keys it replaced, and
// how often such a join ended. Its own file beside the Bittensor wallet: wallet.json of an earlier
// release refuses an unknown field. A missing file reads as empty; a broken one is set aside.
const joinsFile = () => join(directory(), 'credit-keys.json')
// A web key with its kind: `base` today. An unknown kind is kept as written, so a later release
// can add one without this one dropping the file.
const webKey = z.strictObject({ kind: z.string().regex(/^[a-z][a-z0-9_]{0,15}$/), address: z.string().min(1).max(64) })
const joinEntry = z.strictObject({
  joined: webKey.nullable(),
  replaced: z.array(webKey).max(32),
  ended: z.int().min(0).max(1_000),
  ended_at: z.int().positive().nullable().default(null),
})
const joinsSchema = z.strictObject({
  version: z.literal(1),
  keys: z.record(z.string().regex(/^5[1-9A-HJ-NP-Za-km-z]{47}$/), joinEntry),
})
type Joins = z.infer<typeof joinsSchema>
export type JoinRecord = z.infer<typeof joinEntry>
const emptyJoin: JoinRecord = { joined: null, replaced: [], ended: 0, ended_at: null }

/**
 * `broken`: the name a broken file was set aside under, in this call: not JSON, or version 1 in a
 * wrong shape. `blocked`: a read fault, or a file of a newer cia; it stays where it is, and
 * nothing may be joined or written in this command, so the list of replaced keys is never lost.
 */
async function readJoins(): Promise<{ joins: Joins; broken: string | null; blocked: 'unreadable' | 'newer' | null }> {
  const empty = { version: 1 as const, keys: {} }
  const path = joinsFile()
  let text: string | null
  try {
    text = await readText(path)
  } catch {
    return { joins: empty, broken: null, blocked: 'unreadable' }
  }
  if (text === null) return { joins: empty, broken: null, blocked: null }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    raw = undefined
  }
  const version = raw && typeof raw === 'object' && 'version' in raw ? (raw as { version: unknown }).version : undefined
  if (typeof version === 'number' && Number.isInteger(version) && version > 1) return { joins: empty, broken: null, blocked: 'newer' }
  const parsed = joinsSchema.safeParse(raw)
  if (parsed.success) return { joins: parsed.data, broken: null, blocked: null }
  const name = 'credit-keys.json.broken-' + new Date().toISOString().replace(/[:.]/g, '-')
  const moved = await rename(path, join(directory(), name)).then(
    () => true,
    () => false
  )
  return moved ? { joins: empty, broken: name, blocked: null } : { joins: empty, broken: null, blocked: 'unreadable' }
}

/** The entry of one payment key. Never throws. */
export async function readJoin(
  payer: string
): Promise<{ entry: JoinRecord; broken: string | null; blocked: 'unreadable' | 'newer' | null }> {
  try {
    const { joins, broken, blocked } = await readJoins()
    return { entry: joins.keys[payer] ?? emptyJoin, broken, blocked }
  } catch {
    return { entry: emptyJoin, broken: null, blocked: 'unreadable' }
  }
}

/**
 * Under a short lock, right before a join is sent: the wallet file names the same Base address
 * and the record holds the same entry as when the join was decided.
 */
export async function joinUnchanged(payer: string, base: string, entry: Readonly<{ [K in keyof JoinRecord]: unknown }>): Promise<boolean> {
  if (held > 0) return false
  try {
    return await withWalletLock(async () => {
      const file = await paymentFile()
      const { decryptKey, walletAddressFromPrivateKey } = await import('../../wallet/index.js')
      const address =
        file?.kind === 'local'
          ? file.data.address.toLowerCase()
          : file
            ? walletAddressFromPrivateKey(await decryptKey()).toLowerCase()
            : null
      const { joins, blocked } = await readJoins()
      return !blocked && address === base.toLowerCase() && JSON.stringify(joins.keys[payer] ?? emptyJoin) === JSON.stringify(entry)
    }, true)
  } catch {
    return false
  }
}

/**
 * Change the entry of one payment key under the wallet lock, mode 600. Never throws; false when
 * not written. Never called while this process holds the lock: it would wait for itself.
 */
export async function updateJoin(payer: string, change: (entry: JoinRecord) => JoinRecord): Promise<boolean> {
  if (held > 0) return false
  try {
    return await withWalletLock(async () => {
      const { joins: all, blocked } = await readJoins()
      // Never overwrite a record that could not be read, or one of a newer cia.
      if (blocked) return false
      const next = joinEntry.parse(change(all.keys[payer] ?? emptyJoin))
      const value = joinsSchema.parse({ version: 1, keys: { ...all.keys, [payer]: next } })
      const target = joinsFile()
      const temp = target + '.' + randomUUID() + '.new'
      try {
        await exclusiveWrite(temp, JSON.stringify(value) + '\n')
        await rename(temp, target)
        await syncDirectory(target)
      } finally {
        await rm(temp, { force: true }).catch(() => undefined)
      }
      return true
    }, true)
  } catch {
    return false
  }
}
