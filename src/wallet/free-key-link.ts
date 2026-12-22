import type { Command } from 'commander'
import type { Account } from 'viem'
import { createHash } from 'node:crypto'
import { lstat, readdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { freeKeyPath, ensureFreeKey } from './free-key.js'
import { confirmDeviceReplacement, isTerminal } from '../gamma/wallet/prompt.js'
import { buildWalletProof, CIA_WALLET_PROOF_HEADER } from '../mcp/wallet-proof.js'

// The link between this installation's free-tier key and the payment wallet.
//
// The payment wallet signs one message that names the free-tier key. cia
// sends it once, with the free-tier key's own proof on the same request. From
// then the free calls of this installation count with the wallet, so one user
// holds one free allowance.

type FetchLike = typeof fetch
type Signer = Pick<Account, 'address' | 'signMessage'>

export const LINKED_TEXT =
  "Free tier: this installation's free allowance now counts with your wallet."
export const LINK_UNAVAILABLE_TEXT =
  'Could not share free queries on this device. Your wallet is unchanged.'

/** The text the payment wallet signs. */
export function freeLinkMessage(host: string, freeKeyAddress: string, unix: number): string {
  return `cia-free-link\n${host}\n${freeKeyAddress.toLowerCase()}\n${unix}`
}

/** `refused`: the service said no, and the same request would get the same answer. */
export type LinkResult =
  | { status: 'linked' }
  | { status: 'limit'; limit: number; linked: string[] }
  | { status: 'unavailable'; reason: string; refused?: true }

export type UnlinkResult =
  | { status: 'unlinked'; key: string }
  | { status: 'none' }
  | { status: 'unavailable'; reason: string }

function routeUrl(endpoint: string | URL, route: string): URL {
  return new URL(route, new URL(endpoint).origin)
}

async function sign(signer: Signer, message: string): Promise<string> {
  if (!signer.signMessage) throw new Error('the wallet cannot sign a message')
  return signer.signMessage({ message })
}

/** Sends the link once. It never throws for an answer of the server. */
export async function linkFreeKey(opts: {
  paymentAccount: Signer
  freeAccount: Signer
  endpoint: string | URL
  fetch?: FetchLike
  now?: () => Date
}): Promise<LinkResult> {
  const send = opts.fetch ?? fetch
  const now = (opts.now ?? (() => new Date()))()
  try {
    const url = routeUrl(opts.endpoint, '/free-key/link')
    const unix = Math.floor(now.getTime() / 1000)
    const signature = await sign(
      opts.paymentAccount,
      freeLinkMessage(url.host, opts.freeAccount.address, unix)
    )
    const response = await send(url, {
      method: 'POST',
      signal: AbortSignal.timeout(6000),
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        [CIA_WALLET_PROOF_HEADER]: await buildWalletProof({
          account: opts.freeAccount,
          host: url.host,
          now,
        }),
      },
      body: JSON.stringify({ wallet: opts.paymentAccount.address.toLowerCase(), unix, signature }),
    })
    if (response.status === 204) return { status: 'linked' }
    if (response.status === 409) {
      const body = (await response.json().catch(() => ({}))) as {
        error?: unknown
        limit?: unknown
        linked?: unknown
      }
      if (
        body.error === 'link_limit' &&
        typeof body.limit === 'number' &&
        Number.isSafeInteger(body.limit) &&
        Array.isArray(body.linked) &&
        body.linked.every((key) => typeof key === 'string')
      ) {
        const result: LinkResult = { status: 'limit', limit: body.limit, linked: body.linked }
        if (oldestDevice(result)) return result
      }
      return { status: 'unavailable', reason: 'Unconfirmed device limit', refused: true }
    }
    const refused = response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status)
    return { status: 'unavailable', reason: `HTTP ${response.status}`, ...(refused ? { refused } : {}) }
  } catch (err) {
    return { status: 'unavailable', reason: (err as Error).message }
  }
}

/** Unlinks the wallet's oldest linked installation, or the one named. */
export async function unlinkFreeKey(opts: {
  paymentAccount: Signer
  endpoint: string | URL
  key?: string
  fetch?: FetchLike
  now?: () => Date
}): Promise<UnlinkResult> {
  const send = opts.fetch ?? fetch
  try {
    const url = routeUrl(opts.endpoint, '/free-key/unlink')
    const response = await send(url, {
      method: 'POST',
      signal: AbortSignal.timeout(6000),
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        [CIA_WALLET_PROOF_HEADER]: await buildWalletProof({
          account: opts.paymentAccount,
          host: url.host,
          now: (opts.now ?? (() => new Date()))(),
        }),
      },
      body: JSON.stringify(opts.key ? { key: opts.key.toLowerCase() } : {}),
    })
    if (response.status === 200) {
      const body = (await response.json().catch(() => ({}))) as { unlinked?: unknown }
      return { status: 'unlinked', key: String(body.unlinked ?? '') }
    }
    if (response.status === 404) return { status: 'none' }
    return { status: 'unavailable', reason: `HTTP ${response.status}` }
  } catch (err) {
    return { status: 'unavailable', reason: (err as Error).message }
  }
}

/** The service orders devices oldest first. Never remove by position after a prompt. */
export function oldestDevice(result: LinkResult) {
  if (result.status !== 'limit' || result.limit < 1 || result.linked.length !== result.limit)
    return undefined
  const keys = result.linked.map((key) => key.toLowerCase())
  if (new Set(keys).size !== keys.length || keys.some((key) => !/^0x[0-9a-f]{40}$/.test(key)))
    return undefined
  return keys[0]
}

/** The one line printed for a link result. */
export function linkResultText(result: LinkResult): string {
  if (result.status === 'linked') return LINKED_TEXT
  if (result.status === 'limit') {
    return 'This wallet has reached its device limit for free queries.'
  }
  return LINK_UNAVAILABLE_TEXT
}

/** The one line printed for an unlink result. */
export function unlinkResultText(result: UnlinkResult): string {
  if (result.status === 'unlinked')
    return 'Free tier: one installation is unlinked from your wallet.'
  if (result.status === 'none') return 'Free tier: this wallet has no such linked installation.'
  return `Free tier: the unlink could not be sent now (${result.reason}).`
}

export async function paymentAccount(): Promise<Signer> {
  const { getWalletAccount, assertWalletKeyNotPublic } = await import('./tools.js')
  const wallet = await getWalletAccount()
  assertWalletKeyNotPublic(wallet)
  const { privateKeyToAccount } = await import('viem/accounts')
  return privateKeyToAccount(wallet.privateKey)
}

async function graphEndpoint(): Promise<string> {
  const { loadConfig } = await import('../config/index.js')
  const { resolveGraphMcpEndpoint } = await import('../mcp/client.js')
  return resolveGraphMcpEndpoint(await loadConfig())
}

async function device() {
  const free = await ensureFreeKey()
  return {
    paymentAccount: await paymentAccount(),
    freeAccount: free.account,
    endpoint: await graphEndpoint(),
  }
}

type Device = Awaited<ReturnType<typeof device>>

// Empty marker files, each valid only for this wallet, installation and service. `pending`: the
// link of a saved wallet still has to be sent. `done`: the service answered, so it is not sent again.
function marker(d: Device, state: 'pending' | 'done' = 'pending') {
  const id = createHash('sha256')
    .update(JSON.stringify([d.endpoint, d.paymentAccount.address, d.freeAccount.address]))
    .digest('hex')
  return join(dirname(freeKeyPath()), 'free-link-' + id + '.' + state)
}

const isFile = async (path: string) => Boolean((await lstat(path).catch(() => null))?.isFile())

async function settle(d: Device) {
  await writeFile(marker(d, 'done'), '', { mode: 0o600 })
  await unlink(marker(d)).catch(() => undefined)
}

/** Explicit retries still work for older scripts. */
export async function linkStoredWallet(): Promise<LinkResult> {
  const d = await device()
  const result = await shareAllowance(d, true)
  if (result.status === 'linked') await settle(d)
  return result
}

/** `ask`: only `cia wallet link` may offer to replace another device. */
async function shareAllowance(d: Device, ask: boolean): Promise<LinkResult> {
  const result = await linkFreeKey(d)
  const oldest = oldestDevice(result)
  if (
    !ask ||
    result.status !== 'limit' ||
    !oldest ||
    !isTerminal() ||
    result.linked.some((key) => key.toLowerCase() === d.freeAccount.address.toLowerCase())
  )
    return result
  if (!(await confirmDeviceReplacement(result.limit))) return result
  const removed = await unlinkFreeKey({
    endpoint: d.endpoint,
    paymentAccount: d.paymentAccount,
    key: oldest,
  })
  if (removed.status !== 'unlinked' || removed.key.toLowerCase() !== oldest)
    return { status: 'unavailable', reason: 'Device change unconfirmed' }
  return linkFreeKey(d)
}

async function finishSetup(retry: boolean, print: (line: string) => void) {
  const { withWalletLock } = await import('../gamma/wallet/files.js')
  await withWalletLock(async () => {
    const d = await device()
    const path = marker(d)
    if (retry && !(await isFile(path)) && (await isFile(marker(d, 'done')))) return
    if (!retry) {
      await writeFile(path, '', { flag: 'wx', mode: 0o600 }).catch((error) => {
        if (error.code !== 'EEXIST') throw error
      })
    }
    const result = await shareAllowance(d, false)
    if (result.status === 'unavailable' && !result.refused) {
      if (!retry) print('Free queries will sync the next time you check your wallet balance.')
      return
    }
    await settle(d)
    if (result.status !== 'linked') print('Free queries are not shared on this device. Run `cia wallet link`.')
  })
}

/** A failed allowance request must never fail wallet creation or restoration. */
export async function linkAfterWalletSaved() {
  await finishSetup(false, console.log).catch(() => console.log(LINK_UNAVAILABLE_TEXT))
}

/**
 * Quiet: a balance read links a wallet that was never linked from this installation, such as one
 * made by an earlier release, and retries a link that failed. It never asks a question.
 */
export async function retryAllowanceSetup() {
  try {
    const { isWalletEndpoint } = await import('../gamma/identity.js')
    const files = await readdir(dirname(freeKeyPath()))
    if (
      isWalletEndpoint(await graphEndpoint()) ||
      files.some((file) => /^free-link-[a-f0-9]{64}\.pending$/.test(file))
    )
      await finishSetup(true, console.error)
  } catch {
    // Balances remain available if setup is offline or another task holds the wallet.
  }
}

/** `cia wallet link` and `cia wallet unlink`, added to the `wallet` command. */
export function registerFreeKeyCommands(
  program: Command,
  command: (name: string) => Command
): void {
  const wallet = program.commands.find((entry) => entry.name() === 'wallet')
  if (!wallet) return
  const fail = (err: unknown): never => {
    console.error((err as Error).message)
    process.exit(1)
  }
  wallet.addCommand(
    command('link')
      .description("Count this installation's free allowance with the payment wallet")
      .action(async () => {
        try {
          const result = await linkStoredWallet()
          console.log(linkResultText(result))
          if (result.status !== 'linked') process.exit(1)
        } catch (err) {
          fail(err)
        }
      })
  )
  wallet.addCommand(
    command('unlink')
      .description('Unlink an installation from the payment wallet (the oldest by default)')
      .option('--key <address>', 'The free-tier key address of the installation to unlink')
      .action(async (opts: { key?: string }) => {
        try {
          const { withWalletLock } = await import('../gamma/wallet/files.js')
          const result = await withWalletLock(async () => {
            const d = await device()
            const removed = await unlinkFreeKey({
              paymentAccount: d.paymentAccount,
              endpoint: d.endpoint,
              key: opts.key,
            })
            if (
              removed.status === 'unlinked' &&
              removed.key.toLowerCase() === d.freeAccount.address.toLowerCase()
            )
              await settle(d)
            return removed
          })
          console.log(unlinkResultText(result))
          if (result.status !== 'unlinked') process.exit(1)
        } catch (err) {
          fail(err)
        }
      }),
    { hidden: true }
  )
}
