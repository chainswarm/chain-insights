import { AsyncLocalStorage } from 'node:async_hooks'
import { z } from 'zod'
import { isSs58Key } from '../mcp/network-address.js'
import { parseJson } from './http.js'
import { CURRENT_PUBLISHER, FINNEY, GammaError, type GammaSession } from './identity.js'

// The client side of the server contract: /services.json, /pricing.json, /gamma/balance and the
// error codes of every Gamma route. cia chooses its text by `code`, never by `error`.

export const CODES = [
  'bad_request',
  'sign_in_required',
  'credit_used_up',
  'wrong_account',
  'no_payment_yet',
  'credit_held',
  'request_conflict',
  'rate_limited',
  'unavailable',
  'closed',
  // A Base address that already shares its credit with another Bittensor wallet, from the web page.
  'already_shared',
] as const
export type ServiceCode = (typeof CODES)[number]
const errorBody = z.object({ error: z.string(), code: z.enum(CODES), address: z.string().optional() })

/**
 * The code of an error reply, or null when the body is not a Gamma error (an x402 challenge has
 * none, and an unknown code reads as none). `address`: the other Bittensor wallet of
 * `already_shared`, only when it is a valid address.
 */
async function replyDetail(response: Response): Promise<{ code: ServiceCode | null; address?: string }> {
  const text = await response.text().catch(() => '')
  try {
    const parsed = errorBody.safeParse(text.length <= 4096 ? parseJson(text) : null)
    if (!parsed.success) return { code: null }
    const { code, address } = parsed.data
    return code === 'already_shared' && address && isSs58Key(address, 42) ? { code, address } : { code }
  } catch {
    return { code: null }
  }
}

export async function replyCode(response: Response): Promise<ServiceCode | null> {
  return (await replyDetail(response)).code
}

export type Reply =
  | { ok: true; body: unknown; date: number | null }
  | { ok: false; status: number; code: ServiceCode | null; retryAfter: number | null; address?: string }

/** Seconds from a Retry-After header: a number or an HTTP date. Null when absent or unreadable. */
export function retryAfter(headers: Headers, now = Date.now()): number | null {
  const value = headers.get('Retry-After')?.trim()
  if (!value) return null
  if (/^\d{1,6}$/.test(value)) return Number(value)
  const at = Date.parse(value)
  return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - now) / 1000))
}

/** When to try again, from a Retry-After in seconds: "in a minute", "in 30 seconds". */
export function waitText(seconds: number | null) {
  return seconds === null || seconds <= 0
    ? 'in a minute'
    : seconds < 120
      ? 'in ' + seconds + (seconds === 1 ? ' second' : ' seconds')
      : 'in about ' + Math.ceil(seconds / 60) + ' minutes'
}

/** A 429, code `rate_limited`: its own text with the wait, never "sign in again". */
export function rateLimitedText(seconds: number | null) {
  return 'Chain Insights is limiting requests from this wallet now. Nothing was charged. Try again ' + waitText(seconds) + '.'
}

export function isRateLimited(reply: { status: number; code: ServiceCode | null }) {
  return reply.code === 'rate_limited' || reply.status === 429
}

const deadline = new AsyncLocalStorage<AbortSignal>()

/** Every request inside `run` ends by `ms`, also the ones of a sign-in. `wallet backup` waits 3 seconds. */
export function withDeadline<T>(ms: number, run: () => Promise<T>): Promise<T> {
  return deadline.run(AbortSignal.timeout(ms), run)
}

/** One bounded JSON request with a deadline, no redirect and no cookies. Network faults throw. */
export async function request(
  input: string | Request,
  init: RequestInit = {},
  send: typeof fetch = fetch
): Promise<Reply> {
  const outer = deadline.getStore()
  const response = await send(input, {
    ...init,
    redirect: 'error',
    credentials: 'omit',
    signal: outer ? AbortSignal.any([AbortSignal.timeout(10_000), outer]) : AbortSignal.timeout(10_000),
  }).catch(() => {
    throw new GammaError('Could not reach Chain Insights. Nothing was changed. Try again.')
  })
  if (!response.ok)
    return { ok: false, status: response.status, ...(await replyDetail(response)), retryAfter: retryAfter(response.headers) }
  const text = await response.text()
  if (text.length > 65_536) throw new GammaError('Chain Insights sent an answer cia cannot read. Try again.')
  try {
    const date = Date.parse(response.headers.get('Date') ?? '')
    return { ok: true, body: parseJson(text), date: Number.isNaN(date) ? null : date }
  } catch {
    throw new GammaError('Chain Insights sent an answer cia cannot read. Try again.')
  }
}

const hotkey = z.string().refine((value) => isSs58Key(value, 42))

// The checks are endpoint, publisher, network and price, never the prose. A listing that still
// calls itself a pilot belongs to the earlier service, which credits no payment cia sends now.
function listing(origin: string) {
  return z.object({
    version: z.literal(1),
    name: z.literal('Chain Insights Graph'),
    network_genesis: z.literal(FINNEY.network_genesis),
    publishers: z.tuple([z.object({ netuid: z.literal(FINNEY.netuid), hotkey: z.literal(CURRENT_PUBLISHER) })]),
    services: z.tuple([z.object({ type: z.literal('mcp'), endpoint: z.literal(origin + '/mcp') })]),
    payments: z
      .array(z.object({ type: z.string(), balance: z.string().optional() }))
      .refine((rows) => rows.some((row) => row.type === 'gamma' && row.balance === origin + '/gamma/balance')),
    accepting_payments: z.boolean(),
    pilot: z.literal(true).optional(),
  })
}
const pricing = z.object({
  gamma_usd: z.literal('1.00'),
  units_per_cent: z.literal(100),
  withdrawable: z.literal(false),
})

/**
 * `accepting_payments` of the service's own listing, with its price, and the Date of its reply
 * (the second opinion on the local clock). A purchase reads nothing else of the service.
 */
export async function serviceListing(origin: string): Promise<{ accepting: boolean; time: number | null }> {
  const [directory, prices] = await Promise.all([request(origin + '/services.json'), request(origin + '/pricing.json')])
  if (!directory.ok) return { accepting: false, time: null }
  const parsed = listing(origin).safeParse(directory.body)
  return {
    time: directory.date,
    accepting:
      prices.ok &&
      parsed.success &&
      parsed.data.accepting_payments &&
      parsed.data.pilot === undefined &&
      pricing.safeParse(prices.body).success,
  }
}

const usd = z.string().regex(/^(0|[1-9]\d{0,28})\.\d{2,9}$/)
const account = z.object({
  hotkey,
  credited_usd: usd,
  used_usd: usd,
  held_usd: usd,
  remaining_usd: usd,
  pending_gamma: usd.nullable(),
})
// One credit over every account of the same owner, own first. `wallet` and `linked_at` name the
// active join with a Base wallet; null when other accounts of the owner count but no Base wallet
// is joined. `shared` is null when nothing else counts, or while the service pauses shared use. A
// server of an earlier release sends nothing.
// `rest`: the sums of the accounts of the group that are not listed; absent means none.
const rest = z.object({ credited_usd: usd, used_usd: usd, held_usd: usd, remaining_usd: usd })
const sharedSchema = z.object({
  wallet: z.string().regex(/^0x[0-9a-f]{40}$/).nullable(),
  linked_at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/).nullable(),
  remaining_usd: usd,
  held_usd: usd,
  accounts: z.array(account).min(1).max(1_000),
  rest: rest.optional(),
})
export type SharedCredit = Readonly<z.infer<typeof sharedSchema>>
const balanceSchema = z.object({
  network_genesis: z.literal(FINNEY.network_genesis),
  netuid: z.literal(FINNEY.netuid),
  registration: z.literal(FINNEY.registration),
  hotkey,
  publisher: hotkey,
  current_publisher: z.literal(CURRENT_PUBLISHER),
  credited_usd: usd,
  used_usd: usd,
  held_usd: usd,
  remaining_usd: usd,
  pending_gamma: usd.nullable(),
  finalized_height: z.int().positive().nullable(),
  accepting_payments: z.boolean(),
  queries_enabled: z.boolean(),
  withdrawable: z.literal(false),
  shared: sharedSchema
    .nullable()
    .optional()
    .transform((value) => value ?? null),
  // The 5… address whose credit this key uses; null when none. A server of an earlier release
  // sends no field at all (undefined): then cia never asks for it.
  claimed: hotkey.nullable().optional(),
})
export type Credit = Readonly<z.infer<typeof balanceSchema>>

export function nano(value: string) {
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole + fraction.padEnd(9, '0'))
}

const adds = (row: Pick<Credit, 'credited_usd' | 'used_usd' | 'held_usd' | 'remaining_usd'>) =>
  nano(row.credited_usd) === nano(row.used_usd) + nano(row.held_usd) + nano(row.remaining_usd)
const sum = (values: string[]) => values.reduce((total, value) => total + nano(value), 0n)

const NONE = { credited_usd: '0.00', used_usd: '0.00', held_usd: '0.00', remaining_usd: '0.00' }

/** The listed accounts and the rest, as rows that each add up. */
const rows = (shared: SharedCredit) => [...shared.accounts, shared.rest ?? NONE]

/** The shared part names this wallet first, every account once, and adds up with its rest. */
function sharedFits(shared: SharedCredit | null, hotkey: string) {
  if (shared === null) return true
  const keys = shared.accounts.map((row) => row.hotkey)
  return (
    keys[0] === hotkey &&
    new Set(keys).size === keys.length &&
    rows(shared).every(adds) &&
    nano(shared.remaining_usd) === sum(rows(shared).map((row) => row.remaining_usd)) &&
    nano(shared.held_usd) === sum(rows(shared).map((row) => row.held_usd))
  )
}

/** Checked against the signed-in wallet and its own sums. */
export function parseCredit(session: Pick<GammaSession, 'hotkey' | 'publisher'>, raw: unknown): Credit {
  const parsed = balanceSchema.safeParse(raw)
  if (
    !parsed.success ||
    parsed.data.hotkey !== session.hotkey ||
    parsed.data.publisher !== session.publisher ||
    !adds(parsed.data) ||
    !sharedFits(parsed.data.shared, session.hotkey)
  )
    throw new GammaError('The credit answer of Chain Insights does not match this wallet. Nothing was charged.')
  return parsed.data
}

/** What queries of this wallet can use: its own credit, or the sum over every account of its owner. */
export function usableUsd(credit: Pick<Credit, 'remaining_usd' | 'shared'>) {
  return credit.shared ? credit.shared.remaining_usd : credit.remaining_usd
}

const usdOf = (value: bigint) => (value / 1_000_000_000n).toString() + '.' + (value % 1_000_000_000n).toString().padStart(9, '0')

/**
 * The credit a text screen shows: one credit. When several accounts share it, every row is the
 * sum over all of them. `--json` keeps the own account in its fields and adds only `usable_usd`.
 */
export function screenCredit(credit: Pick<Credit, 'remaining_usd' | 'held_usd' | 'used_usd' | 'credited_usd' | 'shared'>) {
  if (!credit.shared) return { remaining_usd: credit.remaining_usd, held_usd: credit.held_usd, used_usd: credit.used_usd, credited_usd: credit.credited_usd }
  const all = rows(credit.shared)
  const total = (pick: (row: (typeof all)[number]) => string) => usdOf(all.reduce((sum, row) => sum + nano(pick(row)), 0n))
  return {
    remaining_usd: credit.shared.remaining_usd,
    held_usd: credit.shared.held_usd,
    used_usd: total((row) => row.used_usd),
    credited_usd: total((row) => row.credited_usd),
  }
}

/** Own or shared credit is left. A payment that waits for its credit is judged on the own account only. */
export function hasCredit(credit: Pick<Credit, 'remaining_usd' | 'shared'>) {
  return nano(credit.remaining_usd) > 0n || nano(usableUsd(credit)) > 0n
}

/** Dollars with 2 decimals, as the service sends them. */
export function dollars(value: string) {
  const [whole, fraction = ''] = value.split('.')
  return '$' + whole + '.' + fraction.padEnd(2, '0').slice(0, 2)
}
