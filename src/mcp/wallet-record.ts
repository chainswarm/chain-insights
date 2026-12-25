/**
 * trade_wallet_record: one Bittensor coldkey's own trading record.
 *
 * A local tool of the proxy over the trader reads of the Chain Insights Graph
 * facts layer. It sends one graph_query_batch of two members:
 *
 *   TraderRecord      the record: one row per cell (when the coldkey entered:
 *                     at launch, early or live; how fast it sold: fast or
 *                     steady) and one row over all cells;
 *   TraderRoundTrip   the round trips (bought, then sold) and later bag sales,
 *                     latest day first, optionally inside a day range.
 *
 * The book of a record follows its network: a Bittensor coldkey's record
 * counts in TAO, read from the `_native` properties, with USD beside. The EVM
 * book (a 0x wallet, USD only) stays in the code and is offered again when
 * WALLET_RECORD_NETWORKS names an EVM network.
 *
 * A full page of round trips is cut: next_to_day names the next page, the same
 * call with to_day set to it (nextPage says how it is chosen). Rows of a day can
 * repeat across pages, and their key (day, token, tx_key, opened_tx_key, kind)
 * tells them apart. day_cut names a day with more rows than the page, read
 * whole by a call of that one day and limit 100; a day with more than 100 is
 * named in the hint (dayFull). The round trips are listed for the last LISTED_DAYS days only
 * (the server's window); the record's totals count every day it holds.
 *
 * The input is checked once here (checkWalletRecordArgs), the reads, the rows
 * and the texts are pure (recordQuery, roundTripsQuery, recordRowOf,
 * roundTripRowOf, nextPage, leadOf, failureText), and the shell at the bottom
 * sends the batch. A member that fails is never zero, and never throws away the other.
 */

import * as z from 'zod'
import { addressRuleOf, parseNetworkAddress } from './network-address.js'
import { addressOrNull, isRecord, numberOrNull, textOrNull } from './row-values.js'
import { membersOf, refusalOf, serverCodeOf, type GraphAnswer, type Member } from './token-lookup.js'
import { readToolText } from './result/errors.js'
import { answered, failedWith, respond, type ToolOutcome, type ToolReply } from './result/decide.js'

export const TRADE_WALLET_RECORD_TOOL = 'trade_wallet_record' as const
export const WALLET_RECORD_SCHEMA = 'chain-insights.wallet-record.v1' as const
export const TRADE_WALLET_RECORD_TITLE = "A Bittensor coldkey's trading record"
/** The tool's line in the proxy's two help texts. */
export const WALLET_RECORD_ROUTE =
  'the trading record of one Bittensor coldkey: its round trips in each subnet, their cost, proceeds and result in TAO with USD beside.'

/** The networks the tool takes: the input schema's enum. */
export const WALLET_RECORD_NETWORKS = ['bittensor'] as const

export const LIMIT_DEFAULT = 25
export const LIMIT_MAX = 100
/** The days the server lists round trips for, back from today: its window is today and the 400 days before. */
export const LISTED_DAYS = 400

/** The wallet trades tool, named where the single trades of a coldkey help. */
const WALLET_TRADES = 'trade_bittensor_wallet_trades'

export const WALLET_RECORD_RULE =
  'A round trip is one position in a subnet\'s alpha: bought (or received), then paid back or closed by selling. ' +
  'judged round trips are the ones fully priced, with nothing sold beyond what was bought; won is the judged ones with realized above 0. ' +
  'A cell says when the coldkey entered (launch, early, live) and how fast it sold (fast, steady); the row with cell "all" counts every cell. ' +
  'Every amount is in TAO in the _native fields, with USD beside in the _usd fields at the day\'s TAO price: say "about N TAO (about M USD)". ' +
  'income_native is TAO from alpha the coldkey earned and never bought: it is no trade and never counts as won. ' +
  'A round trip with handed_in_units or spent_units true is shown and not judged. ' +
  'realized_native counts closed round trips only: read open_realized_native (the result so far of positions still open) and withdrawn_cost_native (the cost of units that left without a sale) beside it before calling the coldkey a winner; a record with a large withdrawn cost holds part of its result outside this record: a transfer to another key, or liquidity added. ' +
  'round_trips_on_bag counts round trips that began on a bag held at cost 0, which round_trips_won never counts. ' +
  'A round trip with began_on_bag true counts neither as judged nor as won, whatever its judged field says. A field the server does not send is null, never 0. ' +
  'State the record with its numbers; never call the coldkey skilled, lucky, a bot or a manipulator from this alone, and never advise. ' +
  'Write every key in full, all 48 characters, with its case as written.'

const WALLET_RECORD_RULE_USD =
  'A round trip is one position in a token: bought (or received), then paid back or closed by selling. ' +
  'judged round trips are the ones fully priced, with nothing sold beyond what was bought; won is the judged ones with realized above 0. ' +
  'A cell says when the wallet entered (launch, early, live) and how fast it sold (fast, steady); the row with cell "all" counts every cell. ' +
  'State the record with its numbers; never call the wallet skilled, lucky, a bot or a manipulator from this alone, and never advise. ' +
  'Say "about N USD", with USD after the number. Write every address in full, all 42 characters.'

const PAGING_RULE =
  'When round_trips is a full page, next_to_day is set: call again with to_day = next_to_day for older rows; rows can repeat, tell them apart by day, token, tx_key, opened_tx_key and kind. ' +
  'day_cut, when set, names a day with more round trips than the page: call with from_day and to_day both that day and limit 100 to see them. ' +
  'Both calls stand ready in the answer\'s next reads. Stop when next_to_day and day_cut are both null: then every listed round trip is read. ' +
  `Round trips are listed for the last ${LISTED_DAYS} days only; the record's totals count further back.`

export const TRADE_WALLET_RECORD_DESCRIPTION =
  'Gives the trading record of one Bittensor coldkey (network bittensor): its round trips in each subnet, their cost, proceeds and result. ' +
  "wallet is the 48-character coldkey, its case as written. Every amount is in TAO, with USD beside at the day's TAO price. " +
  'income_native is TAO from alpha the coldkey earned and never bought: it is no trade and never counts as won. ' +
  'A round trip with alpha handed in by another key, or alpha that left without a sale, is shown and not judged. ' +
  'A round trip with began_on_bag true counts neither as judged nor as won, whatever its judged field says. ' +
  'realized_native counts closed round trips only: read open_realized_native (the result so far of positions still open) and withdrawn_cost_native (the cost of units that left without a sale) beside it before calling the coldkey a winner; a record with a large withdrawn cost holds part of its result outside this record: a transfer to another key, or liquidity added. ' +
  `from_day and to_day (YYYY-MM-DD, UTC) keep the round trips inside a day range; leave them out for the latest. Round trips are listed for the last ${LISTED_DAYS} days; a to_day before them is refused, and the record's totals count every day. limit is 1 to 100 round trips (default 25). ` +
  'The answer holds record (one row per cell and one with cell "all": round_trips_judged, round_trips_won, realized_native, realized_usd, income_native, open_realized_native, withdrawn_cost_native, round_trips_on_bag, open_cost_native, open_value_native, realized_native_90d, through_day and more) ' +
  'and round_trips, latest day first (day, token as alpha:<subnet>@<registered height>, subnet, registered_height, kind, position_kind, ended, cost_native, cost_usd, proceeds_native, proceeds_usd, realized_native, realized_usd, income_native, judged, handed_in_units, spent_units, withdrawn, sold_by_chain, began_on_bag, unpriced, cell, buys, sells). note says in one sentence what realized leaves out and the day the record counts through. ' +
  PAGING_RULE +
  ' The single trades of the coldkey are listed by trade_bittensor_wallet_trades. ' +
  'State the record with its numbers. Never call the coldkey skilled, lucky, a bot or a manipulator from this alone, and never advise. Write every key in full.'

export const WALLET_RECORD_ANNOTATIONS = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: false,
} as const

/** The input schema the proxy registers: network is one of WALLET_RECORD_NETWORKS. */
export const walletRecordInput = {
  network: z.enum(WALLET_RECORD_NETWORKS).describe('The network: bittensor.'),
  wallet: z.string().describe('The coldkey, the 48-character key, its case as written.'),
  from_day: z.string().optional().describe('Optional: the first UTC day of the round trips, YYYY-MM-DD.'),
  to_day: z
    .string()
    .optional()
    .describe('Optional: the last UTC day of the round trips, YYYY-MM-DD. For the next page, the next_to_day of the last answer.'),
  limit: z.number().optional().describe(`How many round trips to return, 1 to ${LIMIT_MAX} (default ${LIMIT_DEFAULT}).`),
}

/** The unit a record counts in: the network's own coin (TAO), or USD on an EVM network. */
export type Book = 'native' | 'usd'

export interface WalletRecordInput {
  network: string
  book: Book
  wallet: string
  fromDay: string | null
  toDay: string | null
  limit: number
  /** The oldest day the server lists round trips for: LISTED_DAYS before today, UTC. */
  firstListedDay: string
}

/** One row of the record: one cell, or "all". The _native amounts are TAO, null on the USD book. */
export interface RecordRow {
  cell: string
  round_trips_judged: number | null
  round_trips_won: number | null
  realized_native: number | null
  realized_usd: number | null
  income_native: number | null
  tokens: number | null
  early_entries: number | null
  early_entries_won: number | null
  positions_paid_back: number | null
  open_bags: number | null
  open_positions: number | null
  open_cost_native: number | null
  open_cost_usd: number | null
  open_value_native: number | null
  open_value_usd: number | null
  trades_per_active_day: number | null
  realized_native_90d: number | null
  realized_usd_90d: number | null
  round_trips_judged_90d: number | null
  round_trips_won_90d: number | null
  /** The result so far of positions still open, in TAO: realized_native leaves it out. */
  open_realized_native: number | null
  /** The cost in TAO of units that left without a sale (a transfer to another wallet, liquidity added). */
  withdrawn_cost_native: number | null
  /** Round trips that began on a bag held at cost 0: round_trips_won never counts them. */
  round_trips_on_bag: number | null
  through_day: string | null
}

/** One round trip, or a later sale of a paid-back bag. */
export interface RoundTripRow {
  day: string | null
  token: string | null
  subnet: number | null
  registered_height: number | null
  kind: string
  position_kind: string | null
  ended: string | null
  cost_native: number | null
  cost_usd: number | null
  proceeds_native: number | null
  proceeds_usd: number | null
  realized_native: number | null
  realized_usd: number | null
  income_native: number | null
  judged: boolean | null
  handed_in_units: boolean | null
  spent_units: boolean | null
  /** Units left without a sale. */
  withdrawn: boolean | null
  /** The chain sold the units itself. */
  sold_by_chain: boolean | null
  /** The round trip began on a bag held at cost 0. */
  began_on_bag: boolean | null
  /** A sale with no price, realizing 0. */
  unpriced: boolean | null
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
  unit: 'TAO' | 'USD'
  from_day: string | null
  to_day: string | null
  record: RecordRow[]
  round_trips: RoundTripRow[]
  next_to_day: string | null
  day_cut: string | null
  /** A day with more round trips than one read gives: the page holds its newest 100. */
  day_full: string | null
  /** What realized leaves out, in one sentence, when the record of all cells holds it; else null. */
  note: string | null
  hint: string | null
  rule: string
  /** A member of the batch that did not answer: the answer keeps the other one. */
  not_read: Array<{ part: 'record' | 'round_trips'; code: string; reason: string }>
}

export interface WalletRecordDependencies {
  /** One graph_query_batch through the proxy's remote client: each member is billed on its own. */
  graphQueryBatch: (args: { network: string; queries: Array<{ id: string; query: string }> }) => Promise<GraphAnswer>
  unavailable?: () => Promise<string | undefined> | string | undefined
  describeFailure: (err: unknown) => string
  /** The clock of the first listed day; the system clock when left out. */
  now?: () => Date
}

// ---------------------------------------------------------------- the input

const DAY = /^\d{4}-\d{2}-\d{2}$/
const networkSchema = z.enum(WALLET_RECORD_NETWORKS)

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

/** The book of a network: its own coin on a network of account keys, USD on an EVM network. */
const bookOf = (network: string): Book => (addressRuleOf(network).family === 'evm' ? 'usd' : 'native')

/** The UTC day `days` before a YYYY-MM-DD day. */
function daysBefore(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10)
}

/**
 * The arguments of trade_wallet_record, checked once: the typed input, or the error the host reads.
 * A number may arrive as text (`cia mcp call ... limit=40`). A to_day before the listed days is
 * refused before a read is paid: the server would list no round trip there. One day of slack
 * keeps a day the server's clock still lists.
 */
export function checkWalletRecordArgs(args: unknown, today: string = new Date().toISOString().slice(0, 10)): { input: WalletRecordInput } | { error: string } {
  const record = isRecord(args) ? args : {}
  const parsedNetwork = networkSchema.safeParse(typeof record.network === 'string' ? record.network.trim() : record.network)
  if (!parsedNetwork.success) return { error: `invalid_network: ${parsedNetwork.error.issues[0]?.message ?? 'network is bittensor.'}` }
  const network = parsedNetwork.data
  const key = parseNetworkAddress(network, record.wallet)
  if (!key.ok) return { error: `invalid_wallet: ${key.reason.replace(/^address is required/, 'wallet is required')}` }
  const from = dayOf('from_day', record.from_day)
  if ('error' in from) return from
  const to = dayOf('to_day', record.to_day)
  if ('error' in to) return to
  if (from.day !== null && to.day !== null && from.day > to.day) {
    return { error: `invalid_day_range: from_day ${from.day} is after to_day ${to.day}.` }
  }
  const firstListedDay = daysBefore(today, LISTED_DAYS)
  if (to.day !== null && to.day < daysBefore(firstListedDay, 1)) {
    return {
      error:
        `invalid_to_day: round trips are listed for the last ${LISTED_DAYS} days, from ${firstListedDay} on, and to_day ${to.day} is before that, so no read was sent. ` +
        "Leave out from_day and to_day for the record, whose totals count every day it holds.",
    }
  }
  let limit = LIMIT_DEFAULT
  if (given(record.limit)) {
    const n = typeof record.limit === 'number' ? record.limit : typeof record.limit === 'string' && /^\s*\d+\s*$/.test(record.limit) ? Number(record.limit) : NaN
    if (!Number.isInteger(n) || n < 1 || n > LIMIT_MAX) {
      return { error: `invalid_limit: limit is a whole number from 1 to ${LIMIT_MAX}, not ${JSON.stringify(record.limit)}.` }
    }
    limit = n
  }
  return { input: { network, book: bookOf(network), wallet: key.address, fromDay: from.day, toDay: to.day, limit, firstListedDay } }
}

// ---------------------------------------------------------------- the reads

/** The properties of the record read on each book: TAO first, USD beside, on the native book. */
const RECORD_PROPERTIES: Record<Book, readonly string[]> = {
  native: [
    'cell',
    'round_trips_judged',
    'round_trips_won',
    'realized_native',
    'realized_usd',
    'income_native',
    'tokens',
    'early_entries',
    'early_entries_won',
    'positions_paid_back',
    'open_bags',
    'open_positions',
    'open_cost_native',
    'open_cost_usd',
    'open_value_native',
    'open_value_usd',
    'trades_per_active_day',
    'realized_native_90d',
    'realized_usd_90d',
    'round_trips_judged_90d',
    'round_trips_won_90d',
    'open_realized_native',
    'withdrawn_cost_native',
    'round_trips_on_bag',
    'through_day',
  ],
  usd: [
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
  ],
}

const ROUND_TRIP_PROPERTIES: Record<Book, readonly string[]> = {
  native: [
    'day',
    'asset_contract',
    'row_kind',
    'position_kind',
    'ended',
    'cost_native',
    'cost_usd',
    'proceeds_native',
    'proceeds_usd',
    'realized_native',
    'realized_usd',
    'income_native',
    'judged',
    'handed_in_units',
    'spent_units',
    'withdrawn',
    'sold_by_chain',
    'began_on_bag',
    'unpriced',
    'cell',
    'buys',
    'sells',
    'tx_key',
    'opened_tx_key',
  ],
  usd: [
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
  ],
}

/** The rows of a record: six cells and "all". */
const RECORD_ROWS = 10

/** The wallet as the warehouse keys it: a lowercase 0x address, or a coldkey as written. Letters and digits only. */
function checkedWallet(wallet: string, book: Book): string {
  const shape = book === 'usd' ? /^0x[0-9a-f]{40}$/ : /^[1-9A-HJ-NP-Za-km-z]{48}$/
  if (!shape.test(wallet)) throw new Error(`wallet record: ${JSON.stringify(wallet)} is not a wallet of the ${book} book`)
  return wallet
}

function checkedDay(day: string): string {
  if (!DAY.test(day)) throw new Error(`wallet record: ${JSON.stringify(day)} is not a day`)
  return day
}

const itemsOf = (properties: readonly string[]): string => properties.map((p) => `t.${p} AS ${p}`).join(', ')

/** The TraderRecord read of one wallet. The wallet is checked before it is written into the text. */
export function recordQuery(wallet: string, book: Book): string {
  return `USE facts MATCH (t:TraderRecord {wallet_address: "${checkedWallet(wallet, book)}"}) RETURN ${itemsOf(RECORD_PROPERTIES[book])} LIMIT ${RECORD_ROWS}`
}

/** The TraderRoundTrip read of one wallet, inside the day range. */
export function roundTripsQuery(wallet: string, book: Book, fromDay: string | null, toDay: string | null, limit: number): string {
  const keys = [`wallet_address: "${checkedWallet(wallet, book)}"`]
  if (fromDay !== null) keys.push(`from_day: "${checkedDay(fromDay)}"`)
  if (toDay !== null) keys.push(`to_day: "${checkedDay(toDay)}"`)
  return `USE facts MATCH (t:TraderRoundTrip {${keys.join(', ')}}) RETURN ${itemsOf(ROUND_TRIP_PROPERTIES[book])} LIMIT ${limit}`
}

// ---------------------------------------------------------------- the rows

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

/** A subnet's alpha as the record names it: alpha:<subnet>@<registered height>. */
const ALPHA = /^alpha:(\d+)@(\d+)$/

/** One record row, or null when it names no cell. */
export function recordRowOf(row: Record<string, unknown>): RecordRow | null {
  const cell = textOrNull(row.cell)
  if (cell === null) return null
  return {
    cell,
    round_trips_judged: numberOrNull(row.round_trips_judged),
    round_trips_won: numberOrNull(row.round_trips_won),
    realized_native: numberOrNull(row.realized_native),
    realized_usd: numberOrNull(row.realized_usd),
    income_native: numberOrNull(row.income_native),
    tokens: numberOrNull(row.tokens),
    early_entries: numberOrNull(row.early_entries),
    early_entries_won: numberOrNull(row.early_entries_won),
    positions_paid_back: numberOrNull(row.positions_paid_back),
    open_bags: numberOrNull(row.open_bags),
    open_positions: numberOrNull(row.open_positions),
    open_cost_native: numberOrNull(row.open_cost_native),
    open_cost_usd: numberOrNull(row.open_cost_usd),
    open_value_native: numberOrNull(row.open_value_native),
    open_value_usd: numberOrNull(row.open_value_usd),
    trades_per_active_day: numberOrNull(row.trades_per_active_day),
    realized_native_90d: numberOrNull(row.realized_native_90d),
    realized_usd_90d: numberOrNull(row.realized_usd_90d),
    round_trips_judged_90d: numberOrNull(row.round_trips_judged_90d),
    round_trips_won_90d: numberOrNull(row.round_trips_won_90d),
    open_realized_native: numberOrNull(row.open_realized_native),
    withdrawn_cost_native: numberOrNull(row.withdrawn_cost_native),
    round_trips_on_bag: numberOrNull(row.round_trips_on_bag),
    through_day: dayOrNull(row.through_day),
  }
}

/** One round trip row, or null when it names no kind. A subnet's alpha keeps its text and gives its subnet and registration. */
export function roundTripRowOf(row: Record<string, unknown>): RoundTripRow | null {
  const kind = textOrNull(row.row_kind)
  if (kind === null) return null
  const alpha = ALPHA.exec(textOrNull(row.asset_contract) ?? '')
  return {
    day: dayOrNull(row.day),
    token: alpha ? alpha[0] : addressOrNull(row.asset_contract),
    subnet: alpha ? Number(alpha[1]) : null,
    registered_height: alpha ? Number(alpha[2]) : null,
    kind,
    position_kind: textOrNull(row.position_kind),
    ended: textOrNull(row.ended),
    cost_native: numberOrNull(row.cost_native),
    cost_usd: numberOrNull(row.cost_usd),
    proceeds_native: numberOrNull(row.proceeds_native),
    proceeds_usd: numberOrNull(row.proceeds_usd),
    realized_native: numberOrNull(row.realized_native),
    realized_usd: numberOrNull(row.realized_usd),
    income_native: numberOrNull(row.income_native),
    judged: booleanOrNull(row.judged),
    handed_in_units: booleanOrNull(row.handed_in_units),
    spent_units: booleanOrNull(row.spent_units),
    withdrawn: booleanOrNull(row.withdrawn),
    sold_by_chain: booleanOrNull(row.sold_by_chain),
    began_on_bag: booleanOrNull(row.began_on_bag),
    unpriced: booleanOrNull(row.unpriced),
    cell: textOrNull(row.cell),
    buys: numberOrNull(row.buys),
    sells: numberOrNull(row.sells),
    tx_key: numberOrNull(row.tx_key),
    opened_tx_key: numberOrNull(row.opened_tx_key),
  }
}

/** The day before a YYYY-MM-DD day. */
const dayBefore = (day: string): string => daysBefore(day, 1)

export interface Page {
  /** The to_day of the read of the older rows, or null when no older row is in the range asked. */
  nextToDay: string | null
  /** A day with more rows than the page: read whole with from_day and to_day that day and limit 100. */
  dayCut: string | null
  /** A day with more rows than the most one read gives: the page holds its newest LIMIT_MAX. */
  dayFull: string | null
}

/**
 * Where the next page starts. A page that is not full is the last. A full page that spans
 * several days ends on its oldest day, so the next page reads that day again (its rows can
 * repeat). A full page of one day cannot move on that way: the next page starts the day before,
 * unless the range asked starts on that day, and dayCut names the day for a read of it whole.
 * When the page is that read already, no read repeats it: dayFull names the day.
 * The page is judged on the rows the server sent (`sent`), before a row with no kind is dropped,
 * and no next read starts before the first listed day: it would pay for no row.
 */
export function nextPage(
  rows: RoundTripRow[],
  limit: number,
  range: { fromDay: string | null; toDay: string | null; firstListedDay?: string | null },
  sent: number = rows.length
): Page {
  const oldest = rows[rows.length - 1]?.day ?? null
  if (sent < limit || oldest === null) return { nextToDay: null, dayCut: null, dayFull: null }
  if (rows[0]?.day !== oldest) return { nextToDay: oldest, dayCut: null, dayFull: null }
  const before = dayBefore(oldest)
  const floor = [range.fromDay, range.firstListedDay].filter((day): day is string => typeof day === 'string').sort().pop()
  const nextToDay = floor !== undefined && before < floor ? null : before
  const wholeDay = range.fromDay === oldest && range.toDay === oldest && limit >= LIMIT_MAX
  return { nextToDay, dayCut: wholeDay ? null : oldest, dayFull: wholeDay ? oldest : null }
}

/** The days asked, in words, or '' for none. */
function rangeText(fromDay: string | null, toDay: string | null): string {
  if (fromDay !== null && toDay !== null) return ` from ${fromDay} to ${toDay}`
  if (fromDay !== null) return ` from ${fromDay}`
  if (toDay !== null) return ` up to ${toDay}`
  return ''
}

/** The day a server hint says the record is counted through ("folded through YYYY-MM-DD"), or null. */
export function throughDayOf(serverHint: string | null): string | null {
  return /\bthrough (\d{4}-\d{2}-\d{2})\b/.exec(serverHint ?? '')?.[1] ?? null
}

/**
 * The hint, or null. It is the client's own text: the day the record counts through is kept from
 * the record or the server's hint, and the sentence that names the single trades names the tool.
 * A record that holds nothing says so; a range with no round trip says so with the day the record
 * counts through, as no proof; a day of a full page of LIMIT_MAX may hold more; and the last page of
 * a read that reaches before the listed days says that the round trips are listed from that day on.
 * A part that was not read is never said to hold nothing.
 */
export function leadOf(
  input: WalletRecordInput,
  counts: { record: number; roundTrips: number; recordRead?: boolean; roundTripsRead?: boolean },
  page: Page,
  throughDay: string | null
): string | null {
  const range = rangeText(input.fromDay, input.toDay)
  const native = input.book === 'native'
  const who = native ? 'coldkey' : 'wallet'
  const recordRead = counts.recordRead !== false
  const tripsRead = counts.roundTripsRead !== false
  const listed = `Round trips are listed for the last ${LISTED_DAYS} days, from ${input.firstListedDay} on; the record's totals count every day it holds.`
  const reachesBack = input.fromDay === null || input.fromDay < input.firstListedDay
  const trades = native ? ` The single trades of the coldkey are listed by ${WALLET_TRADES}.` : ''
  const proof = native ? ' No round trip is no proof that the coldkey never traded: a position still open and alpha never sold write no round trip.' : ''
  if (recordRead && tripsRead && counts.record === 0 && counts.roundTrips === 0) {
    const through = throughDay === null ? '' : `; it counts through ${throughDay}`
    return `The record holds no round trip of this ${who}${range}${through}.${proof}${trades}`
  }
  if (tripsRead && counts.roundTrips === 0) {
    const through = throughDay === null ? '' : `; the record counts through ${throughDay}`
    const lead = range === '' ? `No round trip of this ${who} is listed${through}.` : `No round trip of this ${who} falls${range}${through}.`
    return `${lead}${proof}${reachesBack ? ` ${listed}` : ''}${trades}`
  }
  if (page.dayFull !== null) {
    return `Day ${page.dayFull} may hold more round trips than one page of ${LIMIT_MAX}: this page lists the newest ${LIMIT_MAX} of that day.${trades}`
  }
  if (tripsRead && page.nextToDay === null && page.dayCut === null && reachesBack) return listed
  return null
}

/** TAO with 9 fixed decimals, as many as a rao has: never 1e-7. */
const tao = (value: number): string => `${value.toFixed(9)} TAO`

/**
 * The sentence of what realized leaves out, from the record row over all cells: the result so far
 * of positions still open and the cost of units that left without a sale, each said only when it
 * is a number other than 0, then the day the record counts through when the server gives it.
 * Null when none is; a field the server did not send is null.
 */
export function noteOf(records: RecordRow[], serverThroughDay: string | null = null): string | null {
  const all = records.find((row) => row.cell === 'all')
  const said = (value: number | null | undefined): value is number => typeof value === 'number' && value !== 0
  const parts = [
    ...(said(all?.open_realized_native) ? [`positions still open hold a result of ${tao(all.open_realized_native)}`] : []),
    ...(said(all?.withdrawn_cost_native) ? [`units that cost ${tao(all.withdrawn_cost_native)} left without a sale`] : []),
  ]
  const through = all?.through_day ?? serverThroughDay
  const sentences = [
    ...(parts.length === 0 ? [] : [`realized counts closed round trips only: ${parts.join(', and ')}.`]),
    ...(through === null ? [] : [`The record counts through ${through}.`]),
  ]
  return sentences.length === 0 ? null : sentences.join(' ')
}

const NOT_AN_ANSWER = 'There is no answer, which is not "no trades".'
/** The classes of a failure that waiting can mend: the server was busy, slow, or did not answer. */
const WAITING_HELPS = new Set(['capacity', 'killed', 'failed'])

/**
 * The text of a failed read. A record the server holds no day of yet (facts_not_served, or
 * facts_no_anchor from a server before the record) says so in those words and
 * names the single trades; a failure that waiting can mend says to try again later; any other
 * failure, a refusal or an error with no code, says no more.
 */
export function failureText(read: string, cause: string, code: string | null): string {
  // A server before the record refuses a coldkey anchor with facts_no_anchor: it serves no record either.
  if (code === 'facts_not_served' || code === 'facts_no_anchor') {
    return (
      'facts_not_served: This server has no trading record of Bittensor coldkeys to read yet, so no record of this coldkey was read. ' +
      `${NOT_AN_ANSWER} The single trades of the coldkey are listed by ${WALLET_TRADES}.`
    )
  }
  const text = `The ${read} read failed: ${cause} ${NOT_AN_ANSWER}`
  const reading = readToolText(text)
  return reading.kind === 'error' && WAITING_HELPS.has(reading.detail.class) ? `${text} Try again later.` : text
}

// ---------------------------------------------------------------- the shell

type Read = { rows: Array<Record<string, unknown>>; hint: string | null } | { failure: string; code: string; reason: string }

/** A code at the head of a text ("query_timeout: ..."). */
const CODE_HEAD = /^([a-z][a-z0-9_]*):/

/** The rows of one batch member and the server's hint, or the text of its failure. */
export function rowsOfMember(member: Member | undefined, read: string): Read {
  if (member?.ok === true && Array.isArray(member.results)) {
    return { rows: member.results.filter(isRecord), hint: textOrNull((member as { hint?: unknown }).hint) }
  }
  const error = textOrNull(member?.error)
  const detail = isRecord((member as { error_detail?: unknown } | undefined)?.error_detail)
    ? ((member as { error_detail: Record<string, unknown> }).error_detail)
    : {}
  const code = textOrNull(detail.code) ?? CODE_HEAD.exec(error ?? '')?.[1] ?? null
  const cause = error ?? (member === undefined ? `the ${read} read is missing from the batch answer` : `the ${read} read did not answer`)
  // An error the server sent with no code names no cause: it gets the plain ending, never a sentence about the server or waiting.
  const failure = code === null ? `The ${read} read failed: ${cause} ${NOT_AN_ANSWER}` : failureText(read, cause, code)
  return { failure, code: CODE_HEAD.exec(failure)?.[1] ?? code ?? 'not_answered', reason: cause }
}

const RECORD_ID = 'record'
const ROUND_TRIPS_ID = 'round_trips'

/** The two members, read from one batch, or the failure of the whole batch. */
async function readBatch(
  deps: WalletRecordDependencies,
  network: string,
  queries: Array<{ id: string; query: string }>
): Promise<{ record: Read; trips: Read } | { failure: string }> {
  let answer: GraphAnswer
  try {
    answer = await deps.graphQueryBatch({ network, queries })
  } catch (err) {
    return { failure: failureText('wallet record', deps.describeFailure(err), null) }
  }
  if (answer.isError === true) {
    const code = serverCodeOf(answer)
    const cause = refusalOf(answer).text
    return { failure: code === null ? `The wallet record read failed: ${cause} ${NOT_AN_ANSWER}` : failureText('wallet record', cause, code) }
  }
  const members = membersOf(answer)
  return { record: rowsOfMember(members.get(RECORD_ID), 'wallet record'), trips: rowsOfMember(members.get(ROUND_TRIPS_ID), 'round trips') }
}

/**
 * trade_wallet_record. Every argument is checked before a read is sent. One batch holds both
 * reads; a member that failed is named in not_read and the other, paid, is kept. Both failed is
 * no answer. A page reads the record again: the tool cannot tell a first call from a page.
 */
async function readTradeWalletRecord(args: unknown, deps: WalletRecordDependencies): Promise<ToolOutcome> {
  const checked = checkWalletRecordArgs(args, (deps.now?.() ?? new Date()).toISOString().slice(0, 10))
  if ('error' in checked) return failedWith(checked.error)
  const input = checked.input
  const { network, book, wallet, fromDay, toDay, limit, firstListedDay } = input
  const unavailable = await deps.unavailable?.()
  if (unavailable) return failedWith(`No wallet record read was sent: ${unavailable}`)
  const read = await readBatch(deps, network, [
    { id: RECORD_ID, query: recordQuery(wallet, book) },
    { id: ROUND_TRIPS_ID, query: roundTripsQuery(wallet, book, fromDay, toDay, limit) },
  ])
  if ('failure' in read) return failedWith(read.failure)
  const { record, trips } = read
  if ('failure' in record && 'failure' in trips) return failedWith(record.failure)
  const recordRows = 'failure' in record ? [] : record.rows
  const tripRows = 'failure' in trips ? [] : trips.rows
  const records = recordRows.map(recordRowOf).filter((row): row is RecordRow => row !== null)
  const roundTrips = tripRows.map(roundTripRowOf).filter((row): row is RoundTripRow => row !== null)
  const page = nextPage(roundTrips, limit, { fromDay, toDay, firstListedDay }, tripRows.length)
  const serverHint = ('failure' in trips ? null : trips.hint) ?? ('failure' in record ? null : record.hint)
  const throughDay = records.find((row) => row.cell === 'all')?.through_day ?? throughDayOf(serverHint)
  const notRead = [
    ...('failure' in record ? [{ part: 'record' as const, code: record.code, reason: record.failure }] : []),
    ...('failure' in trips ? [{ part: 'round_trips' as const, code: trips.code, reason: trips.failure }] : []),
  ]
  const result: WalletRecordResult = {
    schema: WALLET_RECORD_SCHEMA,
    tool: TRADE_WALLET_RECORD_TOOL,
    network,
    wallet,
    unit: book === 'native' ? 'TAO' : 'USD',
    from_day: fromDay,
    to_day: toDay,
    record: records,
    round_trips: roundTrips,
    next_to_day: page.nextToDay,
    day_cut: page.dayCut,
    day_full: page.dayFull,
    note: book === 'native' ? noteOf(records, throughDayOf(serverHint)) : null,
    hint: leadOf(
      input,
      { record: records.length, roundTrips: roundTrips.length, recordRead: !('failure' in record), roundTripsRead: !('failure' in trips) },
      page,
      throughDay
    ),
    rule: `${book === 'native' ? WALLET_RECORD_RULE : WALLET_RECORD_RULE_USD} ${PAGING_RULE}`,
    not_read: notRead,
  }
  return answered(result)
}

/** trade_wallet_record: the reply in result.v2, built from what the read found. */
export async function handleTradeWalletRecord(args: unknown, deps: WalletRecordDependencies): Promise<ToolReply> {
  return respond(TRADE_WALLET_RECORD_TOOL, args, await readTradeWalletRecord(args, deps))
}
