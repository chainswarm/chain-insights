/**
 * trade_bittensor_wallet_trades: the subnet trades of one Bittensor coldkey.
 *
 * A local tool of the proxy over the Chain Insights Graph facts layer. It
 * sends one read, SubnetTrade by coldkey, optionally kept to one subnet, over
 * a half-open window of at most seven days. The server gives at most 100
 * rows, newest first; the read sends no ORDER BY, SKIP or DISTINCT.
 *
 * A subnet number registered again inside the window gives rows of both
 * registrations: registered_height tells them apart. A limit order filled in
 * a batch stands under the coldkey that signed it.
 *
 * One block can hold many trades of one coldkey, so a cut page may end inside
 * its oldest block. The read of the older trades (nextPageOf) ends just after
 * that block and repeats it; each trade carries block_height, extrinsic_index
 * and event_index, so the trades already held are dropped by those three.
 *
 * The input is checked once (parseWalletTradesRequest), the read and the rows
 * are pure (walletTradesRead, tradeRowOf, walletTradesResult, failureText), and
 * the shell at the bottom sends the read. No user text enters the read except
 * the checked key and numbers.
 */

import * as z from 'zod'
import { parseNetworkAddress } from './network-address.js'
import { addressOrNull, isRecord, numberOrNull, textOrNull } from './row-values.js'
import { addTimestampText, isEpochMs } from './timestamp-text.js'
import { refusalOf, type GraphAnswer } from './token-lookup.js'
import { readToolText } from './result/errors.js'
import { answered, failedWith, respond, type ToolOutcome, type ToolReply } from './result/decide.js'

export const WALLET_TRADES_TOOL = 'trade_bittensor_wallet_trades' as const
export const WALLET_TRADES_SCHEMA = 'chain-insights.wallet-trades.v1' as const
export const WALLET_TRADES_TITLE = 'Subnet trades of one Bittensor coldkey'
/** The tool's line in the proxy's two help texts. */
export const WALLET_TRADES_ROUTE =
  'the subnet trades of one Bittensor coldkey, newest first: stakes and unstakes with the subnet, the hotkey, the TAO, the alpha and the key that signed for the coldkey.'

export const HOURS_DEFAULT = 24
export const HOURS_MAX = 168
export const LIMIT_DEFAULT = 50
export const LIMIT_MAX = 100

export const WALLET_TRADES_DESCRIPTION =
  "Lists the subnet trades of one Bittensor coldkey: each stake (a buy of a subnet's alpha with TAO) and each unstake " +
  '(a sale of alpha for TAO), newest first, with the subnet, the hotkey, the TAO and the alpha of each trade, and ' +
  'the proxy that signed it when another key signed for the coldkey. ' +
  'coldkey is the 48-character key, its case as written. subnet keeps one subnet. hours is 1 to 168 (default 24). ' +
  'end_timestamp is the exclusive end in epoch milliseconds and defaults to now. limit is 1 to 100 trades (default 50). ' +
  'The price of a trade is its TAO per alpha. State the trades with their numbers. Never call the coldkey skilled, ' +
  'lucky, a bot or a manipulator from this alone, and never advise. Write every key in full.'

const WALLET_TRADES_HINT =
  'Trades newest first; the window end is exclusive. price_tao_per_alpha is the TAO of the trade per alpha. ' +
  'A trade with no hotkey is a limit order filled in a batch: its TAO includes the order fee, so its price is what the coldkey paid or got, not the pool price. ' +
  'operator is the proxy that signed for the coldkey; null means the coldkey signed itself. ' +
  'registered_height tells two registrations of one subnet number apart. ' +
  'page.truncated true means older trades of the window are not on this page, and the oldest block on it may be incomplete. ' +
  'Send the read in next: it repeats that block. Drop the trades you already hold (same block_height, extrinsic_index and event_index) ' +
  'and any trade before the start of the window first asked. ' +
  'Stop when a page is not truncated, or when it holds a trade before the start of the window first asked: rows come newest first, so the window is then complete. ' +
  'A coldkey with more trades in one block than the limit is read one subnet at a time, with subnet. ' +
  'State the trades with their numbers; never call the coldkey skilled, lucky, a bot or a manipulator from this alone, and never advise. ' +
  'Write every key in full, all 48 characters, with its case as written.'

export const walletTradesInput = {
  network: z.literal('bittensor', 'network is bittensor.'),
  coldkey: z.string().describe('The coldkey, the 48-character key, its case as written.'),
  subnet: z
    .number()
    .int()
    .min(1, 'subnet is a number from 1 to 65535.')
    .max(65535, 'subnet is a number from 1 to 65535.')
    .optional()
    .describe('Optional: keep the trades of one subnet, 1 to 65535.'),
  hours: z
    .number()
    .int()
    .min(1, `hours is 1 to ${HOURS_MAX}.`)
    .max(HOURS_MAX, `hours is 1 to ${HOURS_MAX}.`)
    .optional()
    .describe(`The window in hours, 1 to ${HOURS_MAX} (default ${HOURS_DEFAULT}).`),
  end_timestamp: z.number().int().optional().describe('Exclusive end in epoch milliseconds, defaults to now.'),
  limit: z
    .number()
    .int()
    .min(1, `limit is 1 to ${LIMIT_MAX}.`)
    .max(LIMIT_MAX, `limit is 1 to ${LIMIT_MAX}.`)
    .optional()
    .describe(`How many trades to return, 1 to ${LIMIT_MAX} (default ${LIMIT_DEFAULT}).`),
}
const input = z.strictObject(walletTradesInput)

/** One trade of the answer. */
export interface TradeRow {
  [key: string]: unknown
  block_height: number | null
  block_timestamp: number | null
  netuid: number | null
  registered_height: number | null
  extrinsic_index: number | null
  event_index: number | null
  hotkey: string | null
  side: string | null
  tao: number | null
  alpha: number | null
  price_tao_per_alpha: number | null
  operator: string | null
}

export interface WalletTradesResult {
  schema: typeof WALLET_TRADES_SCHEMA
  tool: typeof WALLET_TRADES_TOOL
  network: 'bittensor'
  coldkey: string
  subnet: number | null
  window: Record<string, unknown>
  trades: Array<Record<string, unknown>>
  cut: boolean
  /** The arguments of the read of the older trades, when the page is cut and a read can reach them. */
  next_page: Record<string, unknown> | null
  hint: string
}

export interface WalletTradesReader {
  graphQuery: (args: { network: string; query: string }) => Promise<GraphAnswer>
  unavailable?: () => Promise<string | undefined> | string | undefined
  describeFailure: (err: unknown) => string
  now?: () => Date
}

// ---------------------------------------------------------------- the input

/**
 * The arguments, checked once: the coldkey as written, the subnet, the window and the limit.
 * A refusal opens with `invalid_<argument>:` and says what the argument must be.
 */
export function parseWalletTradesRequest(args: unknown, now: number) {
  const parsed = input.safeParse(args)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const name = typeof issue?.path[0] === 'string' ? issue.path[0] : 'arguments'
    throw new Error(`invalid_${name}: ${issue?.message ?? 'check the arguments.'}`)
  }
  const request = parsed.data
  const key = parseNetworkAddress('bittensor', request.coldkey)
  if (!key.ok) throw new Error(`invalid_coldkey: ${key.reason.replace(/^address is required/, 'coldkey is required')}`)
  const end = request.end_timestamp ?? now
  const start = end - (request.hours ?? HOURS_DEFAULT) * 3_600_000
  if (!isEpochMs(start) || !isEpochMs(end) || end > now)
    throw new Error('invalid_end_timestamp: Use an end_timestamp in epoch milliseconds up to now.')
  return { coldkey: key.address as string, netuid: request.subnet ?? null, start, end, limit: request.limit ?? LIMIT_DEFAULT }
}
export type WalletTradesRequest = ReturnType<typeof parseWalletTradesRequest>

// ---------------------------------------------------------------- the read and the rows

const COLUMNS = [
  'block_height',
  'block_timestamp',
  'netuid',
  'registered_height',
  'extrinsic_index',
  'event_index',
  'hotkey',
  'side',
  'tao',
  'alpha',
  'operator',
] as const

/** The one read. The coldkey passed its SS58 checksum: letters and digits only, it cannot leave the quotes. */
export function walletTradesRead({ coldkey, netuid, start, end, limit }: WalletTradesRequest): string {
  const subnet = netuid === null ? '' : `, netuid: ${netuid}`
  const returned = COLUMNS.map((column) => `t.${column} AS ${column}`).join(', ')
  return `USE facts MATCH (t:SubnetTrade {coldkey: "${coldkey}"${subnet}}) WHERE t.block_timestamp >= ${start} AND t.block_timestamp < ${end} RETURN ${returned} LIMIT ${limit}`
}

/** The TAO of a trade per alpha, or null when either is not a number or the alpha is 0. */
function priceOf(tao: number | null, alpha: number | null): number | null {
  if (tao === null || alpha === null || alpha === 0) return null
  return Math.abs(tao) / Math.abs(alpha)
}

/** One trade row, with its UTC twin, its price and the proxy that signed, written in full. */
export function tradeRowOf(row: Record<string, unknown>): Record<string, unknown> {
  const tao = numberOrNull(row.tao)
  const alpha = numberOrNull(row.alpha)
  const trade: TradeRow = {
    block_height: numberOrNull(row.block_height),
    block_timestamp: numberOrNull(row.block_timestamp),
    netuid: numberOrNull(row.netuid),
    registered_height: numberOrNull(row.registered_height),
    extrinsic_index: numberOrNull(row.extrinsic_index),
    event_index: numberOrNull(row.event_index),
    hotkey: addressOrNull(row.hotkey),
    side: textOrNull(row.side),
    tao,
    alpha,
    price_tao_per_alpha: priceOf(tao, alpha),
    operator: addressOrNull(row.operator),
  }
  return addTimestampText(trade)
}

/**
 * The arguments of the read of the older trades of a cut page: it ends just
 * after the oldest block of the page, so it repeats that block, and its whole
 * hours still reach the start of this window. A page that is one block only
 * would come back the same: then the read asks for the most trades, or there
 * is none, and the coldkey is read one subnet at a time.
 */
export function nextPageOf(request: WalletTradesRequest, trades: Array<Record<string, unknown>>): Record<string, unknown> | null {
  const times = trades.map((trade) => trade.block_timestamp).filter((time): time is number => typeof time === 'number')
  if (times.length === 0) return null
  const oldest = Math.min(...times)
  const oneBlock = oldest === Math.max(...times)
  if (oneBlock && request.limit >= LIMIT_MAX) return null
  const end = oldest + 1
  return {
    network: 'bittensor',
    coldkey: request.coldkey,
    ...(request.netuid === null ? {} : { subnet: request.netuid }),
    hours: Math.ceil((end - request.start) / 3_600_000),
    end_timestamp: end,
    limit: oneBlock ? LIMIT_MAX : request.limit,
  }
}

const EMPTY_WINDOW = 'This window holds no trade of this coldkey.'
const BLOCK_TOO_BIG =
  'The oldest block of this page is incomplete and no next read reaches the rest of it: read this window one subnet at a time, with subnet.'

/** The answer: the trades, the window with its UTC twins, whether the page is cut, and the read of the older trades. */
export function walletTradesResult(
  request: WalletTradesRequest,
  rows: Array<Record<string, unknown>>,
  cutByServer: boolean
): WalletTradesResult {
  const trades = rows.map(tradeRowOf)
  const cut = cutByServer || rows.length >= request.limit
  const nextPage = cut ? nextPageOf(request, trades) : null
  const lead = trades.length === 0 ? EMPTY_WINDOW : cut && nextPage === null ? BLOCK_TOO_BIG : null
  return {
    schema: WALLET_TRADES_SCHEMA,
    tool: WALLET_TRADES_TOOL,
    network: 'bittensor',
    coldkey: request.coldkey,
    subnet: request.netuid,
    window: addTimestampText({ start_timestamp: request.start, end_timestamp: request.end }),
    trades,
    cut,
    next_page: nextPage,
    hint: lead === null ? WALLET_TRADES_HINT : `${lead} ${WALLET_TRADES_HINT}`,
  }
}

/** The server knows no SubnetTrade read: it answers as for a read that names no anchor, or with the code not_served. */
const NO_READ_CODES = new Set(['facts_no_anchor', 'not_served'])
/** The classes of a failure that waiting can mend: the server was busy, slow, or did not answer. */
const WAITING_HELPS = new Set(['capacity', 'killed', 'failed'])
const NOT_AN_ANSWER = 'There is no answer, which is not "no trades".'

/**
 * The text of a failed read. A server that does not know the read says so; a
 * failure that waiting can mend says to try again later; a refusal says no more.
 */
export function failureText(cause: string, code: string | null): string {
  if (code !== null && NO_READ_CODES.has(code))
    return `${code}: This server does not serve the subnet trades of a coldkey yet. ${NOT_AN_ANSWER}`
  const text = `The trades read failed: ${cause} ${NOT_AN_ANSWER}`
  const reading = readToolText(text)
  return reading.kind === 'error' && WAITING_HELPS.has(reading.detail.class) ? `${text} Try again later.` : text
}

// ---------------------------------------------------------------- the shell

/** The rows of a graph_query answer and whether the server cut them, or the text of its failure. */
function rowsOfAnswer(answer: GraphAnswer): { rows: Array<Record<string, unknown>>; cut: boolean } | { failure: string } {
  const facts = isRecord(answer.structuredContent) ? answer.structuredContent.facts : undefined
  const query = isRecord(facts) ? facts.query : undefined
  if (answer.isError !== true && isRecord(query) && Array.isArray(query.results)) {
    return { rows: query.results.filter(isRecord), cut: query.truncated === true }
  }
  const refusal = refusalOf(answer)
  const code = serverCodeOf(answer)
  // refusalOf names an error with no code not_served: such an error gets the plain ending, never the sentence of a server without the read.
  return { failure: code === null ? `The trades read failed: ${refusal.text} ${NOT_AN_ANSWER}` : failureText(refusal.text, code) }
}

/** The code the server sent with its error, in its error object or at the head of its text, or null. */
function serverCodeOf(answer: GraphAnswer): string | null {
  const detail = isRecord(answer.structuredContent) ? answer.structuredContent.error_detail : undefined
  if (isRecord(detail) && typeof detail.code === 'string' && detail.code !== '') return detail.code
  const text = (Array.isArray(answer.content) ? answer.content : [])
    .map((block) => (isRecord(block) && typeof block.text === 'string' ? block.text : ''))
    .join('\n')
    .trim()
  return /^([a-z][a-z0-9_]*):/.exec(text)?.[1] ?? null
}

async function readWalletTrades(args: unknown, reader: WalletTradesReader): Promise<ToolOutcome> {
  let request: WalletTradesRequest
  try {
    request = parseWalletTradesRequest(args, (reader.now?.() ?? new Date()).getTime())
  } catch (error) {
    return failedWith(error instanceof Error ? error.message : String(error))
  }
  const unavailable = await reader.unavailable?.()
  if (unavailable) return failedWith(`No trades read was sent: ${unavailable}`)
  let read: ReturnType<typeof rowsOfAnswer>
  try {
    read = rowsOfAnswer(await reader.graphQuery({ network: 'bittensor', query: walletTradesRead(request) }))
  } catch (error) {
    read = { failure: failureText(reader.describeFailure(error), null) }
  }
  if ('failure' in read) return failedWith(read.failure)
  return answered(walletTradesResult(request, read.rows, read.cut))
}

/** trade_bittensor_wallet_trades: the reply in result.v2, built from what the read found. */
export async function handleWalletTrades(args: unknown, reader: WalletTradesReader): Promise<ToolReply> {
  return respond(WALLET_TRADES_TOOL, args, await readWalletTrades(args, reader))
}
