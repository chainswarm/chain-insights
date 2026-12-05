/**
 * trade_wallet_record: one wallet's own trading record.
 *
 * A local tool of the proxy over the trader reads of the Chain Insights Graph
 * facts layer. It sends two reads:
 *
 *   TraderRecord      the record: one row per cell (when the wallet entered a
 *                     token: at launch, early or live; how fast it sold: fast
 *                     or steady) and one row over all cells;
 *   TraderRoundTrip   the round trips (bought, then sold) and later bag sales,
 *                     latest day first, optionally inside a day range.
 *
 * A full page of round trips carries next_to_day; the next page is the same
 * call with to_day set to it (nextPage says how it is chosen). Rows of a day
 * can repeat across pages, and their key (day, tx_key, opened_tx_key, kind)
 * tells them apart. day_cut names a day with more rows than one page.
 *
 * The input is checked once here (checkWalletRecordArgs), the reads and the
 * rows are pure (recordQuery, roundTripsQuery, recordRowOf, roundTripRowOf),
 * and the shell at the bottom sends the two reads. A read that fails is never
 * zero.
 */

import { DexRegistryError, normalizeDexNetwork } from './dex-registry.js'
import { addressOrNull, isRecord, numberOrNull, textOrNull } from './row-values.js'
import { refusalOf, type GraphAnswer } from './token-lookup.js'

export const TRADE_WALLET_RECORD_TOOL = 'trade_wallet_record' as const
export const WALLET_RECORD_SCHEMA = 'chain-insights.wallet-record.v1' as const
export const TRADE_WALLET_RECORD_TITLE = "A wallet's trading record"

export const LIMIT_DEFAULT = 25
export const LIMIT_MAX = 100

export const WALLET_RECORD_RULE =
  'A round trip is one position in a token: bought (or received), then paid back or closed by selling. ' +
  'judged round trips are the ones fully priced, with nothing sold beyond what was bought; won is the judged ones with realized above 0. ' +
  'A cell says when the wallet entered (launch, early, live) and how fast it sold (fast, steady); the row with cell "all" counts every cell. ' +
  'State the record with its numbers; never call the wallet skilled, lucky, a bot or a scammer from this alone, and never advise. ' +
  'Say "about N USD", with USD after the number. Write every address in full, all 42 characters.'

export const TRADE_WALLET_RECORD_DESCRIPTION =
  "Answers how one wallet has traded tokens on DEXes: its record of round trips (bought, then sold), how many it won, and the USD it realized, overall and per entry timing and speed, with its round trips latest day first. " +
  'wallet is the 0x address. from_day and to_day (YYYY-MM-DD, UTC) keep the round trips inside a day range; leave them out for the latest. limit is 1 to 100 round trips (default 25). ' +
  'The answer holds record (one row per cell and one with cell "all": round_trips_judged, round_trips_won, realized_usd, tokens, early_entries, open_positions, realized_usd_90d, through_day and more) and round_trips (day, token, kind, ended, cost_usd, proceeds_usd, realized_usd, judged, cell, buys, sells). ' +
  'When round_trips is a full page, next_to_day is set: call again with to_day = next_to_day for older rows; rows can repeat, tell them apart by day, tx_key, opened_tx_key and kind. day_cut, when set, names a day with more round trips than the page: call with from_day and to_day both that day and limit 100 to see them. ' +
  'No record rows means the wallet made no round trip on a served day. ' +
  WALLET_RECORD_RULE

export const WALLET_RECORD_ANNOTATIONS = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: false,
} as const

export interface WalletRecordInput {
  network: string
  wallet: string
  fromDay: string | null
  toDay: string | null
  limit: number
}

/** One row of the record: one cell, or "all". */
export interface RecordRow {
  cell: string
  round_trips_judged: number | null
  round_trips_won: number | null
  realized_usd: number | null
  tokens: number | null
  early_entries: number | null
  early_entries_won: number | null
  positions_paid_back: number | null
  open_bags: number | null
  open_positions: number | null
  open_cost_usd: number | null
  open_value_usd: number | null
  trades_per_active_day: number | null
  realized_usd_90d: number | null
  round_trips_judged_90d: number | null
  round_trips_won_90d: number | null
  through_day: string | null
}

/** One round trip, or a later sale of a paid-back bag. */
export interface RoundTripRow {
  day: string | null
  token: string | null
  kind: string
  ended: string | null
  cost_usd: number | null
  proceeds_usd: number | null
  realized_usd: number | null
  judged: boolean | null
  cell: string | null
  buys: number | null
  sells: number | null
  tx_key: number | null
  opened_tx_key: number | null
}

export interface WalletRecordResult {
  schema: typeof WALLET_RECORD_SCHEMA
  tool: typeof TRADE_WALLET_RECORD_TOOL
  network: string
  wallet: string
  from_day: string | null
  to_day: string | null
  record: RecordRow[]
  round_trips: RoundTripRow[]
  next_to_day: string | null
  day_cut: string | null
  rule: string
}

export interface WalletRecordDependencies {
  graphQuery: (args: { network: string; query: string }) => Promise<GraphAnswer>
  unavailable?: () => Promise<string | undefined> | string | undefined
  describeFailure: (err: unknown) => string
}

export type WalletRecordToolResult = {
  content: Array<{ type: 'text'; text: string }>
  structuredContent?: Record<string, unknown>
  isError: boolean
}

// ---------------------------------------------------------------- the input

const DAY = /^\d{4}-\d{2}-\d{2}$/
const WALLET = /^0x[0-9a-fA-F]{40}$/

const given = (value: unknown): boolean => value !== undefined && value !== null && value !== ''

function dayOf(name: string, value: unknown): { day: string | null } | { error: string } {
  if (!given(value)) return { day: null }
  const text = typeof value === 'string' ? value.trim() : ''
  const parsed = DAY.test(text) ? new Date(`${text}T00:00:00Z`) : null
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    return { error: `invalid_${name}: ${name} is a UTC date, YYYY-MM-DD, not ${JSON.stringify(value)}.` }
  }
  return { day: text }
}

/** The arguments of trade_wallet_record, checked once: the typed input, or the error the host reads. */
export function checkWalletRecordArgs(args: unknown): { input: WalletRecordInput } | { error: string } {
  const record = isRecord(args) ? args : {}
  let network: string
  try {
    network = normalizeDexNetwork(record.network)
  } catch (err) {
    return { error: err instanceof DexRegistryError ? err.message : `invalid_network: ${(err as Error).message}` }
  }
  const wallet = typeof record.wallet === 'string' ? record.wallet.trim() : ''
  if (!WALLET.test(wallet)) {
    return { error: `invalid_wallet: wallet is the 0x address, 42 characters, not ${JSON.stringify(record.wallet)}.` }
  }
  const from = dayOf('from_day', record.from_day)
  if ('error' in from) return from
  const to = dayOf('to_day', record.to_day)
  if ('error' in to) return to
  if (from.day !== null && to.day !== null && from.day > to.day) {
    return { error: `invalid_day_range: from_day ${from.day} is after to_day ${to.day}.` }
  }
  let limit = LIMIT_DEFAULT
  if (given(record.limit)) {
    const n = typeof record.limit === 'number' ? record.limit : typeof record.limit === 'string' && /^\s*\d+\s*$/.test(record.limit) ? Number(record.limit) : NaN
    if (!Number.isInteger(n) || n < 1 || n > LIMIT_MAX) {
      return { error: `invalid_limit: limit is a whole number from 1 to ${LIMIT_MAX}, not ${JSON.stringify(record.limit)}.` }
    }
    limit = n
  }
  return { input: { network, wallet: wallet.toLowerCase(), fromDay: from.day, toDay: to.day, limit } }
}

// ---------------------------------------------------------------- the reads

const RECORD_PROPERTIES = [
  'cell',
  'round_trips_judged',
  'round_trips_won',
  'realized_usd',
  'tokens',
  'early_entries',
  'early_entries_won',
  'positions_paid_back',
  'open_bags',
  'open_positions',
  'open_cost_usd',
  'open_value_usd',
  'trades_per_active_day',
  'realized_usd_90d',
  'round_trips_judged_90d',
  'round_trips_won_90d',
  'through_day',
] as const

const ROUND_TRIP_PROPERTIES = [
  'day',
  'asset_contract',
  'row_kind',
  'ended',
  'cost_usd',
  'proceeds_usd',
  'realized_usd',
  'judged',
  'cell',
  'buys',
  'sells',
  'tx_key',
  'opened_tx_key',
] as const

/** The rows of a record: six cells and "all". */
const RECORD_ROWS = 10

function checkedWallet(wallet: string): string {
  if (!/^0x[0-9a-f]{40}$/.test(wallet)) throw new Error(`wallet record: ${JSON.stringify(wallet)} is not a lowercase 0x address`)
  return wallet
}

function checkedDay(day: string): string {
  if (!DAY.test(day)) throw new Error(`wallet record: ${JSON.stringify(day)} is not a day`)
  return day
}

/** The TraderRecord read of one wallet. The wallet is checked before it is written into the text. */
export function recordQuery(wallet: string): string {
  const items = RECORD_PROPERTIES.map((p) => `t.${p} AS ${p}`).join(', ')
  return `USE facts MATCH (t:TraderRecord {wallet_address: "${checkedWallet(wallet)}"}) RETURN ${items} LIMIT ${RECORD_ROWS}`
}

/** The TraderRoundTrip read of one wallet, inside the day range. */
export function roundTripsQuery(wallet: string, fromDay: string | null, toDay: string | null, limit: number): string {
  const keys = [`wallet_address: "${checkedWallet(wallet)}"`]
  if (fromDay !== null) keys.push(`from_day: "${checkedDay(fromDay)}"`)
  if (toDay !== null) keys.push(`to_day: "${checkedDay(toDay)}"`)
  const items = ROUND_TRIP_PROPERTIES.map((p) => `t.${p} AS ${p}`).join(', ')
  return `USE facts MATCH (t:TraderRoundTrip {${keys.join(', ')}}) RETURN ${items} LIMIT ${limit}`
}

/** A day as YYYY-MM-DD: the graph answers a DATE as midnight UTC. */
const dayOrNull = (value: unknown): string | null => {
  const text = textOrNull(value)
  return text !== null && /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null
}

const booleanOrNull = (value: unknown): boolean | null => {
  if (typeof value === 'boolean') return value
  if (value === 1 || value === '1' || value === 'true') return true
  if (value === 0 || value === '0' || value === 'false') return false
  return null
}

/** One record row, or null when it names no cell. */
export function recordRowOf(row: Record<string, unknown>): RecordRow | null {
  const cell = textOrNull(row.cell)
  if (cell === null) return null
  return {
    cell,
    round_trips_judged: numberOrNull(row.round_trips_judged),
    round_trips_won: numberOrNull(row.round_trips_won),
    realized_usd: numberOrNull(row.realized_usd),
    tokens: numberOrNull(row.tokens),
    early_entries: numberOrNull(row.early_entries),
    early_entries_won: numberOrNull(row.early_entries_won),
    positions_paid_back: numberOrNull(row.positions_paid_back),
    open_bags: numberOrNull(row.open_bags),
    open_positions: numberOrNull(row.open_positions),
    open_cost_usd: numberOrNull(row.open_cost_usd),
    open_value_usd: numberOrNull(row.open_value_usd),
    trades_per_active_day: numberOrNull(row.trades_per_active_day),
    realized_usd_90d: numberOrNull(row.realized_usd_90d),
    round_trips_judged_90d: numberOrNull(row.round_trips_judged_90d),
    round_trips_won_90d: numberOrNull(row.round_trips_won_90d),
    through_day: dayOrNull(row.through_day),
  }
}

/** One round trip row, or null when it names no kind. */
export function roundTripRowOf(row: Record<string, unknown>): RoundTripRow | null {
  const kind = textOrNull(row.row_kind)
  if (kind === null) return null
  return {
    day: dayOrNull(row.day),
    token: addressOrNull(row.asset_contract),
    kind,
    ended: textOrNull(row.ended),
    cost_usd: numberOrNull(row.cost_usd),
    proceeds_usd: numberOrNull(row.proceeds_usd),
    realized_usd: numberOrNull(row.realized_usd),
    judged: booleanOrNull(row.judged),
    cell: textOrNull(row.cell),
    buys: numberOrNull(row.buys),
    sells: numberOrNull(row.sells),
    tx_key: numberOrNull(row.tx_key),
    opened_tx_key: numberOrNull(row.opened_tx_key),
  }
}

/** The day before a YYYY-MM-DD day. */
function dayBefore(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
}

/**
 * Where the next page starts. A page that is not full is the last: no next page. A full page that
 * spans several days ends on its oldest day, so the next page reads that day again (its rows can
 * repeat). A full page of one day cannot move on that way: the next page starts the day before,
 * and dayCut names the day whose rows beyond the page are not listed.
 */
export function nextPage(rows: RoundTripRow[], limit: number): { nextToDay: string | null; dayCut: string | null } {
  const oldest = rows[rows.length - 1]?.day ?? null
  if (rows.length < limit || oldest === null) return { nextToDay: null, dayCut: null }
  if (rows[0]?.day !== oldest) return { nextToDay: oldest, dayCut: null }
  return { nextToDay: dayBefore(oldest), dayCut: oldest }
}

// ---------------------------------------------------------------- the shell

function errorResult(text: string): WalletRecordToolResult {
  return { content: [{ type: 'text', text }], isError: true }
}

/** The rows of a graph_query answer, or the reason it gave none. */
function rowsOfQuery(answer: GraphAnswer): { rows: Array<Record<string, unknown>> } | { failure: string } {
  const facts = isRecord(answer.structuredContent) ? answer.structuredContent.facts : undefined
  const query = isRecord(facts) ? facts.query : undefined
  const results = isRecord(query) ? query.results : undefined
  if (answer.isError !== true && Array.isArray(results)) return { rows: results.filter(isRecord) }
  return { failure: refusalOf(answer).text }
}

async function readRows(
  deps: WalletRecordDependencies,
  network: string,
  query: string
): Promise<{ rows: Array<Record<string, unknown>> } | { failure: string }> {
  try {
    return rowsOfQuery(await deps.graphQuery({ network, query }))
  } catch (err) {
    return { failure: deps.describeFailure(err) }
  }
}

const NOT_AN_ANSWER = 'There is no answer, which is not "no trades": try again later.'

/** trade_wallet_record. Every argument is checked before a read is sent. */
export async function handleTradeWalletRecord(args: unknown, deps: WalletRecordDependencies): Promise<WalletRecordToolResult> {
  const checked = checkWalletRecordArgs(args)
  if ('error' in checked) return errorResult(checked.error)
  const { network, wallet, fromDay, toDay, limit } = checked.input
  const unavailable = await deps.unavailable?.()
  if (unavailable) return errorResult(`No wallet record read was sent: ${unavailable}`)
  const [record, trips] = await Promise.all([
    readRows(deps, network, recordQuery(wallet)),
    readRows(deps, network, roundTripsQuery(wallet, fromDay, toDay, limit)),
  ])
  if ('failure' in record) return errorResult(`The wallet record read failed: ${record.failure} ${NOT_AN_ANSWER}`)
  if ('failure' in trips) return errorResult(`The round trips read failed: ${trips.failure} ${NOT_AN_ANSWER}`)
  const roundTrips = trips.rows.map(roundTripRowOf).filter((row): row is RoundTripRow => row !== null)
  const page = nextPage(roundTrips, limit)
  const result: WalletRecordResult = {
    schema: WALLET_RECORD_SCHEMA,
    tool: TRADE_WALLET_RECORD_TOOL,
    network,
    wallet,
    from_day: fromDay,
    to_day: toDay,
    record: record.rows.map(recordRowOf).filter((row): row is RecordRow => row !== null),
    round_trips: roundTrips,
    next_to_day: page.nextToDay,
    day_cut: page.dayCut,
    rule: WALLET_RECORD_RULE,
  }
  return {
    content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    structuredContent: result as unknown as Record<string, unknown>,
    isError: false,
  }
}
