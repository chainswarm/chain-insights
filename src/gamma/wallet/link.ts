import { randomBytes } from 'node:crypto'
import { getAddress, type Account } from 'viem'
import { z } from 'zod'
import { isSs58Key } from '../../mcp/network-address.js'
import { GammaError, WALLET_ORIGIN } from '../identity.js'
import type { Reply } from '../service.js'

// The two keys of one cia wallet share one credit. cia builds the one text, the Base key signs it
// (EIP-191) and the Bittensor payment key signs the request to `/gamma/link`, as `/gamma/device`
// is signed. When cia sends it is decided in join.ts.

/** A text is valid for 4 minutes: the service takes at most 5, and a clock may be a minute off. */
const VALID_SECONDS = 240

type Fields = Readonly<{ site: string; base: string; bittensor: string; until: number; number: string }>

/** The exact text the Base key signs. Lines end with "\n", there is no final "\n". */
export function linkText(fields: Fields): string {
  if (!/^[0-9a-f]{32}$/.test(fields.number) || !Number.isInteger(fields.until))
    throw new GammaError('cia could not build the text to sign. Nothing was signed or sent.')
  return [
    'Chain Insights: share prepaid credit',
    '',
    'No website will ever ask you to sign this. cia signs it for you.',
    'If a website shows you this text, refuse it: it wants to use up your credit.',
    '',
    'Both wallets below will share their prepaid credit. Each wallet alone can use up all of it.',
    '',
    'Site: ' + fields.site,
    'Base wallet: ' + getAddress(fields.base),
    'Bittensor wallet: ' + fields.bittensor,
    'Valid until: ' + new Date(fields.until * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    'Number: ' + fields.number,
    'Text: chain-insights-shared-credit/1',
  ].join('\n')
}

const answer = z.object({
  wallet: z.string().regex(/^0x[0-9a-f]{40}$/),
  hotkey: z.string().refine((value) => isSs58Key(value, 42)),
  linked_at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
})

export type LinkPorts = Readonly<{
  /** The Base key of this wallet. */
  base: Pick<Account, 'address' | 'signMessage'>
  /** The address of the Bittensor payment key, which signs and holds the credit. */
  payer: string
  /** Sign one POST with the payment key, as `/gamma/device` is signed. */
  signPayer(path: '/gamma/link', bytes: string): Promise<Request>
  send(request: Request): Promise<Reply>
  /** Unix seconds. */
  now?(): number
  number?(): string
}>

export type LinkOutcome = { ok: true } | Extract<Reply, { ok: false }>

/** Sign the text with both keys and send it once. A refusal is an answer; a network fault throws. */
export async function sendLink(ports: LinkPorts): Promise<LinkOutcome> {
  const { base } = ports
  if (!base.signMessage) throw new GammaError('The Base key of this wallet cannot sign.')
  const now = ports.now?.() ?? Math.floor(Date.now() / 1000)
  const text = linkText({
    site: WALLET_ORIGIN,
    base: base.address,
    bittensor: ports.payer,
    until: now + VALID_SECONDS,
    number: ports.number?.() ?? randomBytes(16).toString('hex'),
  })
  const evm_signature = await base.signMessage({ message: text })
  const reply = await ports.send(await ports.signPayer('/gamma/link', JSON.stringify({ text, evm_signature })))
  if (!reply.ok) return reply
  const parsed = answer.safeParse(reply.body)
  if (!parsed.success || parsed.data.wallet !== base.address.toLowerCase() || parsed.data.hotkey !== ports.payer)
    throw new GammaError('Chain Insights confirmed other wallets than this one.')
  return { ok: true }
}

// The claim: this cia key uses the credit of its own wallet, so what the wallet's 5… address
// bought in the web app counts in cia too. The owner key signs the bare text, which no browser
// wallet can produce; the payment key signs the request, as for `/gamma/link`.

type ClaimFields = Readonly<{ site: string; owner: string; payer: string; until: number; number: string }>

/** The exact text the owner key signs. Lines end with "\n", there is no final "\n". */
export function claimText(fields: ClaimFields): string {
  if (!/^[0-9a-f]{32}$/.test(fields.number) || !Number.isInteger(fields.until))
    throw new GammaError('cia could not build the text to sign. Nothing was signed or sent.')
  return [
    'Chain Insights: this cia key uses the credit of its wallet',
    '',
    'No website will ever ask you to sign this. cia signs it for you.',
    '',
    'Site: ' + fields.site,
    'TAO wallet: ' + fields.owner,
    'cia key: ' + fields.payer,
    'Valid until: ' + new Date(fields.until * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    'Number: ' + fields.number,
    'Text: chain-insights-claim/1',
  ].join('\n')
}

export type ClaimPorts = Readonly<{
  owner: string
  payer: string
  /** The owner key's sr25519 signature over the bare text, `0x` and 128 hex digits. */
  signOwner(text: string): Promise<string>
  signPayer(path: '/gamma/claim', bytes: string): Promise<Request>
  send(request: Request): Promise<Reply>
  now?(): number
  number?(): string
}>

/** Sign the claim with both keys of this wallet and send it once. A refusal is an answer; a network fault throws. */
export async function sendClaim(ports: ClaimPorts): Promise<LinkOutcome> {
  const now = ports.now?.() ?? Math.floor(Date.now() / 1000)
  const text = claimText({
    site: WALLET_ORIGIN,
    owner: ports.owner,
    payer: ports.payer,
    until: now + VALID_SECONDS,
    number: ports.number?.() ?? randomBytes(16).toString('hex'),
  })
  const owner_signature = await ports.signOwner(text)
  const reply = await ports.send(await ports.signPayer('/gamma/claim', JSON.stringify({ text, owner_signature })))
  if (!reply.ok) return reply
  // The answer may name the two addresses; when it does, they must be these.
  const body = (reply.body ?? {}) as { wallet?: unknown; hotkey?: unknown }
  if ((body.wallet !== undefined && body.wallet !== ports.owner) || (body.hotkey !== undefined && body.hotkey !== ports.payer))
    throw new GammaError('Chain Insights confirmed other wallets than this one.')
  return { ok: true }
}
