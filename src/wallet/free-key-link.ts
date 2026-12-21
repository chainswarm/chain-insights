import type { Command } from 'commander'
import type { Account } from 'viem'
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
  'Free tier: the link could not be sent now. Run `cia wallet link` later.'

/** The text the payment wallet signs. */
export function freeLinkMessage(host: string, freeKeyAddress: string, unix: number): string {
  return `cia-free-link\n${host}\n${freeKeyAddress.toLowerCase()}\n${unix}`
}

export type LinkResult =
  | { status: 'linked' }
  | { status: 'limit'; limit: number; linked: string[] }
  | { status: 'unavailable'; reason: string }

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
        limit?: unknown
        linked?: unknown
      }
      const linked = Array.isArray(body.linked) ? body.linked.map(String) : []
      return { status: 'limit', limit: Number(body.limit) || linked.length, linked }
    }
    return { status: 'unavailable', reason: `HTTP ${response.status}` }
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

/** The one line printed for a link result. */
export function linkResultText(result: LinkResult): string {
  if (result.status === 'linked') return LINKED_TEXT
  if (result.status === 'limit') {
    return (
      `Free tier: this wallet already has ${result.limit} installations linked. ` +
      'Run `cia wallet unlink` to unlink the oldest, then `cia wallet link`.'
    )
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

/** Links the stored payment wallet with this installation's free-tier key. */
export async function linkStoredWallet(): Promise<LinkResult> {
  const { ensureFreeKey } = await import('./free-key.js')
  const free = await ensureFreeKey()
  return linkFreeKey({
    paymentAccount: await paymentAccount(),
    freeAccount: free.account,
    endpoint: await graphEndpoint(),
  })
}

/**
 * The step after `cia wallet create` and `cia wallet import` saved the wallet:
 * send the link once and print one line. A link that fails never fails the
 * wallet command.
 */
export async function linkAfterWalletSaved(
  print: (line: string) => void = (line) => console.log(line)
): Promise<void> {
  try {
    print(linkResultText(await linkStoredWallet()))
  } catch {
    print(LINK_UNAVAILABLE_TEXT)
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
          const result = await unlinkFreeKey({
            paymentAccount: await paymentAccount(),
            endpoint: await graphEndpoint(),
            key: opts.key,
          })
          console.log(unlinkResultText(result))
          if (result.status !== 'unlinked') process.exit(1)
        } catch (err) {
          fail(err)
        }
      })
  )
}
