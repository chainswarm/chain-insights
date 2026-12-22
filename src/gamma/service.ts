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
] as const
export type ServiceCode = (typeof CODES)[number]
const errorBody = z.object({ error: z.string(), code: z.enum(CODES) })

/** The code of an error reply, or null when the body is not a Gamma error (an x402 challenge has none). */
export async function replyCode(response: Response): Promise<ServiceCode | null> {
  const text = await response.text().catch(() => '')
  try {
    const parsed = errorBody.safeParse(text.length <= 4096 ? parseJson(text) : null)
    return parsed.success ? parsed.data.code : null
  } catch {
    return null
  }
}

export type Reply =
  | { ok: true; body: unknown; date: number | null }
  | { ok: false; status: number; code: ServiceCode | null; retryAfter: number | null }

/** Seconds from a Retry-After header: a number or an HTTP date. Null when absent or unreadable. */
export function retryAfter(headers: Headers, now = Date.now()): number | null {
  const value = headers.get('Retry-After')?.trim()
  if (!value) return null
  if (/^\d{1,6}$/.test(value)) return Number(value)
  const at = Date.parse(value)
  return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - now) / 1000))
}

/** A 429, code `rate_limited`: its own text with the wait, never "sign in again". */
export function rateLimitedText(seconds: number | null) {
  const wait =
    seconds === null || seconds <= 0
      ? 'in a minute'
      : seconds < 120
        ? 'in ' + seconds + (seconds === 1 ? ' second' : ' seconds')
        : 'in about ' + Math.ceil(seconds / 60) + ' minutes'
  return 'Chain Insights is limiting requests from this wallet now. Nothing was charged. Try again ' + wait + '.'
}

export function isRateLimited(reply: { status: number; code: ServiceCode | null }) {
  return reply.code === 'rate_limited' || reply.status === 429
}

/** One bounded JSON request with a deadline, no redirect and no cookies. Network faults throw. */
export async function request(
  input: string | Request,
  init: RequestInit = {},
  send: typeof fetch = fetch
): Promise<Reply> {
  const response = await send(input, {
    ...init,
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {
    throw new GammaError('Could not reach Chain Insights. Nothing was changed. Try again.')
  })
  if (!response.ok)
    return { ok: false, status: response.status, code: await replyCode(response), retryAfter: retryAfter(response.headers) }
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
})
export type Credit = Readonly<z.infer<typeof balanceSchema>>

export function nano(value: string) {
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole + fraction.padEnd(9, '0'))
}

/** Checked against the signed-in wallet and its own sums. */
export function parseCredit(session: Pick<GammaSession, 'hotkey' | 'publisher'>, raw: unknown): Credit {
  const parsed = balanceSchema.safeParse(raw)
  if (
    !parsed.success ||
    parsed.data.hotkey !== session.hotkey ||
    parsed.data.publisher !== session.publisher ||
    nano(parsed.data.credited_usd) !==
      nano(parsed.data.used_usd) + nano(parsed.data.held_usd) + nano(parsed.data.remaining_usd)
  )
    throw new GammaError('The credit answer of Chain Insights does not match this wallet. Nothing was charged.')
  return parsed.data
}

export function hasCredit(credit: Credit) {
  return nano(credit.remaining_usd) > 0n
}

/** Dollars with 2 decimals, as the service sends them. */
export function dollars(value: string) {
  const [whole, fraction = ''] = value.split('.')
  return '$' + whole + '.' + fraction.padEnd(2, '0').slice(0, 2)
}
