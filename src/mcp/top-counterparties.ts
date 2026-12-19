/**
 * aml_top_counterparties: the biggest receivers of one address, or its biggest
 * senders, over the last N UTC days.
 *
 * A local tool of the proxy. It runs the recipe "A window of days for one
 * address" of the chain-insights-cypher skill as one call:
 *
 *   1. one graph_query on USE topology, anchored on the address: its FLOWED_TO
 *      links in the asked direction that were active in the window, the 100
 *      biggest by lifetime total;
 *   2. a link first seen inside the window is exact: its lifetime totals are
 *      its window totals. A link first seen before the window straddles its
 *      start: its lifetime total is only an upper bound;
 *   3. a straddling link that could still reach the top list is read day by
 *      day on USE facts (one count() and sum() per day, one batch per pair, at
 *      most 20 days a batch), the biggest bound first, under a fixed budget of
 *      batch calls.
 *
 * The ranking is pure (windowOf, nextToRefine, rankCounterparties); the shell
 * at the bottom sends the reads. A read that fails is never a number: the
 * first read failing is the tool's "could not read" answer, and a day read
 * failing leaves its link an upper bound.
 */

import { answerHintFor } from './answer-hint.js'
import { DexRegistryError, normalizeDexNetwork } from './dex-registry.js'
import {
  addressOrNull,
  isRecord,
  memberAnswered,
  memberRefusal,
  memberRows,
  numberOrNull,
} from './row-values.js'
import { membersOf, refusalOf, type GraphAnswer } from './token-lookup.js'
import { addressInFullDescription, isReadAddress, parseNetworkAddress, type NetworkAddress } from './network-address.js'
import { answered, failedWith, respond, type ToolOutcome, type ToolReply } from './result/decide.js'

export const AML_TOP_COUNTERPARTIES_TOOL = 'aml_top_counterparties' as const
export const AML_TOP_COUNTERPARTIES_SCHEMA = 'chain-insights.aml-top-counterparties.v1' as const
export const AML_TOP_COUNTERPARTIES_TITLE = 'Top counterparties in a window'

export const AML_TOP_COUNTERPARTIES_DESCRIPTION =
  'Answers who received the most from one address, or who sent the most to it, in the last N days: top receivers, top senders, ' +
  'the biggest counterparties of an exchange wallet or any wallet in a window. One call answers it: do not rank by hand with graph_query or graph_query_batch. ' +
  'A bridge is not an address in the graph; for a bridge use aml_bridge_top_wallets. ' +
  'side is "receivers" (addresses this address paid, the default) or "senders" (addresses that paid it); days is 1 to 30 (default 7): the last days whole UTC days plus today so far; limit is 1 to 20 (default 10). ' +
  'It reads the money links of the address active in the window, anchored on the address, and the day totals of a link that started before the window, billed as any read. ' +
  'Each counterparty carries tokens_worth_usd and transfers in the window, and basis: exact (the link started in the window), day_reads (summed from the day totals) or at_most (an upper bound the tool could not narrow). ' +
  'complete false means a later place may change: say so. ' +
  `Write every address in full, ${addressInFullDescription()}, and say "tokens worth about N USD", never "sent N USD".`

export const AML_TOP_COUNTERPARTIES_ANNOTATIONS = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: false,
} as const
export const AML_TOP_COUNTERPARTIES_ARGS = ['network', 'address', 'side', 'days', 'limit'] as const

/** The two directions, as a closed set: receivers are the addresses it paid, senders the addresses that paid it. */
export const COUNTERPARTY_SIDES = ['receivers', 'senders'] as const
export type CounterpartySide = (typeof COUNTERPARTY_SIDES)[number]

export const DAYS_DEFAULT = 7
export const DAYS_MAX = 30
export const LIMIT_DEFAULT = 10
export const LIMIT_MAX = 20
/** The links the first read returns, biggest lifetime total first. */
export const CANDIDATES_READ = 100
/** The graph server admits at most 20 reads in one batch. */
export const DAY_READS_PER_BATCH = 20
/** The most graph_query_batch calls one answer sends for day reads. */
export const DAY_READ_BATCH_BUDGET = 12

const DAY_MS = 86_400_000

export type CounterpartyBasis = 'exact' | 'day_reads' | 'at_most'

export interface TopCounterpartiesInput {
  network: string
  address: NetworkAddress
  side: CounterpartySide
  days: number
  limit: number
}

export interface CounterpartyWindow {
  /** The first whole UTC day, YYYY-MM-DD. */
  from_day: string
  /** Today, YYYY-MM-DD, read so far. */
  to_day: string
  /** The whole days before today. */
  days: number
  start_ms: number
  end_ms: number
}

/** One FLOWED_TO link of the first read: lifetime totals. */
export interface CandidateLink {
  address: string
  transfers: number
  usd: number
  unpriced: number
  first_seen: number
  last_seen: number
}

/** The window totals of one link, summed from its day reads. */
export interface DayTotals {
  transfers: number
  usd: number
  unpriced: number
}

export interface Counterparty {
  address: string
  tokens_worth_usd: number
  transfers: number
  basis: CounterpartyBasis
  unpriced_transfers?: number
}

export interface AmlTopCounterpartiesResult {
  schema: typeof AML_TOP_COUNTERPARTIES_SCHEMA
  tool: typeof AML_TOP_COUNTERPARTIES_TOOL
  network: string
  address: string
  side: CounterpartySide
  window: { from_day: string; to_day: string; days: number }
  counterparties: Counterparty[]
  candidates_read: number
  complete: boolean
  /** The day reads the server did not answer: each link, the code and the server's words. The link stays at_most. */
  not_read: Array<{ part: 'day_reads'; code: string; reason: string; address: string }>
  hint: string
}

export interface TopCounterpartiesDependencies {
  graphQuery: (args: { network: string; query: string }) => Promise<GraphAnswer>
  graphQueryBatch: (args: {
    network: string
    queries: Array<{ id: string; query: string }>
  }) => Promise<GraphAnswer>
  unavailable?: () => Promise<string | undefined> | string | undefined
  describeFailure: (err: unknown) => string
  /** The clock; the current time when absent. */
  now?: () => Date
}

// ---------------------------------------------------------------- the input

const DAY_TEXT = /^\d{4}-\d{2}-\d{2}$/

/** A whole number from a number or a text of digits; null for anything else. */
function wholeNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isInteger(value) ? value : null
  if (typeof value === 'string' && /^\s*-?\d+\s*$/.test(value)) return Number(value.trim())
  return null
}

/** The arguments, checked once: the typed input, or the error the host reads. */
export function parseTopCounterpartiesArgs(args: unknown): { input: TopCounterpartiesInput } | { error: string } {
  const record = isRecord(args) ? args : {}
  let network: string
  try {
    network = normalizeDexNetwork(record.network)
  } catch (err) {
    return { error: err instanceof DexRegistryError ? err.message : `invalid_network: ${(err as Error).message}` }
  }
  const parsed = parseNetworkAddress(network, record.address)
  if (!parsed.ok) {
    return {
      error:
        `invalid_address: ${parsed.reason} ` +
        'A name is not an address: call meta_exchange_lookup or meta_evm_token_lookup for its address first.',
    }
  }
  let side: CounterpartySide = 'receivers'
  if (record.side !== undefined && record.side !== null) {
    const given = typeof record.side === 'string' ? record.side.trim().toLowerCase() : ''
    if (!(COUNTERPARTY_SIDES as readonly string[]).includes(given)) {
      return { error: `invalid_side: side is "receivers" (the addresses it paid) or "senders" (the addresses that paid it), not ${JSON.stringify(record.side)}.` }
    }
    side = given as CounterpartySide
  }
  let days = DAYS_DEFAULT
  if (record.days !== undefined && record.days !== null) {
    const given = wholeNumber(record.days)
    if (given === null || given < 1 || given > DAYS_MAX) {
      return { error: `invalid_days: days is a whole number from 1 to ${DAYS_MAX}, not ${JSON.stringify(record.days)}.` }
    }
    days = given
  }
  let limit = LIMIT_DEFAULT
  if (record.limit !== undefined && record.limit !== null) {
    const given = wholeNumber(record.limit)
    if (given === null || given < 1 || given > LIMIT_MAX) {
      return { error: `invalid_limit: limit is a whole number from 1 to ${LIMIT_MAX}, not ${JSON.stringify(record.limit)}.` }
    }
    limit = given
  }
  return { input: { network, address: parsed.address, side, days, limit } }
}

// ---------------------------------------------------------------- the window

const dayText = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

/** The last `days` whole UTC days plus today so far, from the clock's time in epoch ms. */
export function windowOf(nowMs: number, days: number): CounterpartyWindow {
  const todayStart = Math.floor(nowMs / DAY_MS) * DAY_MS
  const start = todayStart - days * DAY_MS
  return { from_day: dayText(start), to_day: dayText(nowMs), days, start_ms: start, end_ms: nowMs }
}

/** True when the link started inside the window: its lifetime totals are its window totals. */
export const isExact = (link: CandidateLink, window: CounterpartyWindow): boolean =>
  link.first_seen >= window.start_ms

/** The UTC days a straddling link is read on: from the window start to the earlier of its last seen and now. */
export function daysToRead(link: CandidateLink, window: CounterpartyWindow): string[] {
  const from = Math.max(link.first_seen, window.start_ms)
  const to = Math.min(link.last_seen, window.end_ms)
  const out: string[] = []
  for (let day = Math.floor(from / DAY_MS) * DAY_MS; day <= to; day += DAY_MS) out.push(dayText(day))
  return out
}

// ---------------------------------------------------------------- the reads

function assertReadAddress(address: string): void {
  if (!isReadAddress(address)) {
    throw new Error(`top counterparties: ${JSON.stringify(address)} is not a lowercase 0x address or an SS58 account key`)
  }
}

/** The first read: the address's FLOWED_TO links in the asked direction that were active in the window. */
export function candidatesQuery(address: string, side: CounterpartySide, window: CounterpartyWindow): string {
  assertReadAddress(address)
  const anchor = `(a:Address {address: "${address}"})`
  const match = side === 'receivers' ? `${anchor}-[f:FLOWED_TO]->(b:Address)` : `(b:Address)-[f:FLOWED_TO]->${anchor}`
  return (
    `USE topology MATCH ${match} WHERE NOT a:Pool AND f.first_seen_timestamp <= ${window.end_ms} AND f.last_seen_timestamp >= ${window.start_ms} ` +
    'RETURN b.address AS counterparty, f.tx_count AS tx_count, f.amount_usd_sum AS amount_usd_sum, ' +
    'f.first_seen_timestamp AS first_seen_timestamp, f.last_seen_timestamp AS last_seen_timestamp ' +
    `ORDER BY f.amount_usd_sum DESC LIMIT ${CANDIDATES_READ}`
  )
}

/** One day of one pair on USE facts: the count and the USD sum of its transfers. */
export function dayTotalQuery(address: string, counterparty: string, side: CounterpartySide, day: string): string {
  assertReadAddress(address)
  assertReadAddress(counterparty)
  if (!DAY_TEXT.test(day)) throw new Error(`top counterparties: ${JSON.stringify(day)} is not a YYYY-MM-DD day`)
  const [from, to] = side === 'receivers' ? [address, counterparty] : [counterparty, address]
  return (
    `USE facts MATCH (a:Address {address: "${from}"})-[t:TRANSFER]->(b:Address {address: "${to}"}) ` +
    `WHERE t.block_date = "${day}" RETURN count(t) AS tx_count, sum(t.amount_usd) AS amount_usd_sum`
  )
}

/** The day reads of one pair, at most DAY_READS_PER_BATCH in one batch, each id the day. */
export function dayReadBatches(
  address: string,
  counterparty: string,
  side: CounterpartySide,
  days: readonly string[]
): Array<Array<{ id: string; query: string }>> {
  const batches: Array<Array<{ id: string; query: string }>> = []
  for (let at = 0; at < days.length; at += DAY_READS_PER_BATCH) {
    batches.push(
      days.slice(at, at + DAY_READS_PER_BATCH).map((day) => ({ id: day, query: dayTotalQuery(address, counterparty, side, day) }))
    )
  }
  return batches
}

// ---------------------------------------------------------------- the rows

/**
 * A USD value as the graph sends it, a number or a text such as "5.23", as a
 * number; null when there is none (no price).
 */
export const usdOf = (value: unknown): number | null => numberOrNull(value)

const countOf = (value: unknown): number => {
  const n = numberOrNull(value)
  return n !== null && n > 0 ? Math.floor(n) : 0
}

/** One link of the first read, or null for a row with no counterparty or no times. */
export function candidateOf(row: Record<string, unknown>): CandidateLink | null {
  const address = addressOrNull(row.counterparty)
  const first = numberOrNull(row.first_seen_timestamp)
  const last = numberOrNull(row.last_seen_timestamp)
  if (!address || first === null || last === null) return null
  const transfers = countOf(row.tx_count)
  const usd = usdOf(row.amount_usd_sum)
  return { address, transfers, usd: usd ?? 0, unpriced: usd === null ? transfers : 0, first_seen: first, last_seen: last }
}

/** One day row of a pair: its transfers, its USD, and its transfers with no price when the day has no USD at all. */
export function dayTotalOf(row: Record<string, unknown> | undefined): DayTotals {
  const transfers = countOf(row?.tx_count)
  const usd = usdOf(row?.amount_usd_sum)
  return { transfers, usd: usd ?? 0, unpriced: usd === null ? transfers : 0 }
}

/** The days of one pair added up. */
export function sumDays(days: readonly DayTotals[]): DayTotals {
  return days.reduce(
    (sum, day) => ({ transfers: sum.transfers + day.transfers, usd: sum.usd + day.usd, unpriced: sum.unpriced + day.unpriced }),
    { transfers: 0, usd: 0, unpriced: 0 }
  )
}

// ---------------------------------------------------------------- the ranking

/** What the day reads gave for a straddling link: its totals, or `unread` when a day read failed. */
export type Refinement = DayTotals | 'unread'

export interface RankingState {
  candidates: readonly CandidateLink[]
  window: CounterpartyWindow
  limit: number
  refined: ReadonlyMap<string, Refinement>
}

/** The window values known for certain: exact links and links summed from their days. */
function settledValues(state: RankingState): number[] {
  const values: number[] = []
  for (const link of state.candidates) {
    if (isExact(link, state.window)) values.push(link.usd)
    else {
      const refined = state.refined.get(link.address)
      if (refined && refined !== 'unread') values.push(refined.usd)
    }
  }
  return values
}

/** True when a link whose window value is at most `bound` could still take a place in the top `limit`. */
function couldPlace(bound: number, settled: readonly number[], limit: number): boolean {
  return settled.filter((value) => value >= bound).length < limit
}

/** Straddling links, biggest upper bound first, address as the tie-break. */
function straddling(state: RankingState): CandidateLink[] {
  return state.candidates
    .filter((link) => !isExact(link, state.window))
    .sort((a, b) => b.usd - a.usd || a.address.localeCompare(b.address))
}

/**
 * The next straddling link to read day by day, or null when none left could
 * reach the top list. Bounds come in descending order, so the first that
 * cannot place stops the search.
 */
export function nextToRefine(state: RankingState): CandidateLink | null {
  const settled = settledValues(state)
  for (const link of straddling(state)) {
    if (state.refined.has(link.address)) continue
    return couldPlace(link.usd, settled, state.limit) ? link : null
  }
  return null
}

const cents = (usd: number): number => Math.round(usd * 100) / 100

/** The top list, and whether a later read could change it. */
export function rankCounterparties(state: RankingState): { counterparties: Counterparty[]; complete: boolean } {
  const settled = settledValues(state)
  const entries: Array<Counterparty & { value: number }> = []
  const entry = (address: string, totals: DayTotals, basis: CounterpartyBasis) => {
    entries.push({
      address,
      tokens_worth_usd: cents(totals.usd),
      transfers: totals.transfers,
      basis,
      ...(totals.unpriced > 0 ? { unpriced_transfers: totals.unpriced } : {}),
      value: totals.usd,
    })
  }
  for (const link of state.candidates) {
    if (isExact(link, state.window)) {
      entry(link.address, link, 'exact')
      continue
    }
    const refined = state.refined.get(link.address)
    if (refined && refined !== 'unread') {
      // A link whose days hold no transfer moved nothing in the window.
      if (refined.transfers > 0) entry(link.address, refined, 'day_reads')
      continue
    }
    if (couldPlace(link.usd, settled, state.limit)) entry(link.address, link, 'at_most')
  }
  entries.sort((a, b) => b.value - a.value || a.address.localeCompare(b.address))
  const top = entries.slice(0, state.limit)
  let complete = !entries.some((e) => e.basis === 'at_most')
  if (state.candidates.length >= CANDIDATES_READ) {
    // A link beyond the 100 read holds at most the smallest lifetime total read.
    const bound = Math.min(...state.candidates.map((link) => link.usd))
    const last = top[state.limit - 1]
    if (!last || last.value < bound) complete = false
  }
  return { counterparties: top.map(({ value: _value, ...rest }) => rest), complete }
}

// ---------------------------------------------------------------- the hint

function hintFor(result: Omit<AmlTopCounterpartiesResult, 'hint'>): string {
  const { address, side, window } = result
  const answerHint = answerHintFor(result.network)
  const who = side === 'receivers' ? `the addresses ${address} paid` : `the addresses that paid ${address}`
  const span = `from ${window.from_day} through ${window.to_day} (today so far, UTC)`
  if (result.counterparties.length === 0) {
    return (
      `${answerHint} Say: the graph shows no money link of ${who} ${span}: ${address} has no money link of that side in the window. ` +
      'A pool, a token contract, a router and a bridge hold no money links of their own, so an empty list for one of them is the answer. ' +
      'That covers this window only: never say the address was never active. ' +
      'Do not call again with other days or the other side, and do not rank by hand.'
    )
  }
  const parts = [
    `${answerHint} List ${who} ${span}, in this order, each address in full with "tokens worth about N USD" and its transfers.`,
    'basis exact and day_reads are the window totals; basis at_most is an upper bound: say "at most".',
  ]
  if (result.counterparties.some((c) => c.unpriced_transfers)) {
    parts.push('unpriced_transfers had no price that day: name them, never guess their value.')
  }
  parts.push(
    result.complete
      ? 'The list is complete for the window.'
      : 'complete is false: a place may change with more reads; say so in one line.'
  )
  parts.push('Do not rank again with graph_query.')
  return parts.join(' ')
}

// ---------------------------------------------------------------- the shell

const NOT_AN_ANSWER = 'This is not "no counterparties": send the same call again once.'

/** The rows of a graph_query answer, or the reason it gave none. */
function rowsOfQuery(answer: GraphAnswer): { rows: Array<Record<string, unknown>> } | { failure: string } {
  const facts = isRecord(answer.structuredContent) ? answer.structuredContent.facts : undefined
  const query = isRecord(facts) ? facts.query : undefined
  const results = isRecord(query) ? query.results : undefined
  if (answer.isError !== true && Array.isArray(results)) return { rows: results.filter(isRecord) }
  return { failure: refusalOf(answer).text }
}

/** Reads one pair day by day; `unread` when any day did not answer. */
async function readDays(
  deps: TopCounterpartiesDependencies,
  network: string,
  batches: Array<Array<{ id: string; query: string }>>,
  unread: (why: { code: string; reason: string }) => void
): Promise<Refinement> {
  const days: DayTotals[] = []
  for (const queries of batches) {
    let answer: GraphAnswer
    try {
      answer = await deps.graphQueryBatch({ network, queries })
    } catch (err) {
      // An error with no message still names the part: an empty reason is no reason.
      unread({ code: 'not_answered', reason: deps.describeFailure(err).trim() || 'The day read failed and gave no reason.' })
      return 'unread'
    }
    const members = membersOf(answer)
    for (const { id } of queries) {
      const member = members.get(id)
      if (!memberAnswered(member)) {
        // A refused day is named with the server's code and words, never a silent bound.
        unread(memberRefusal(id, member))
        return 'unread'
      }
      days.push(dayTotalOf(memberRows(member)[0]))
    }
  }
  return sumDays(days)
}

/** aml_top_counterparties, {network, address, side, days, limit}. Every argument is checked before a read is sent. */
async function readAmlTopCounterparties(
  args: unknown,
  deps: TopCounterpartiesDependencies
): Promise<ToolOutcome> {
  const parsed = parseTopCounterpartiesArgs(args)
  if ('error' in parsed) return failedWith(parsed.error)
  const { network, address, side, days, limit } = parsed.input
  const window = windowOf((deps.now?.() ?? new Date()).getTime(), days)

  const unavailable = await deps.unavailable?.()
  if (unavailable) {
    return failedWith(`No counterparty read was sent: ${unavailable} There is no answer yet, which is not "no counterparties": try again later.`)
  }

  let answer: GraphAnswer
  try {
    answer = await deps.graphQuery({ network, query: candidatesQuery(address, side, window) })
  } catch (err) {
    return failedWith(`The counterparty read failed: ${deps.describeFailure(err)} ${NOT_AN_ANSWER}`)
  }
  const read = rowsOfQuery(answer)
  if ('failure' in read) return failedWith(`The counterparty read failed: ${read.failure} ${NOT_AN_ANSWER}`)
  const candidates = read.rows.map(candidateOf).filter((link): link is CandidateLink => link !== null)

  const refined = new Map<string, Refinement>()
  const notRead: AmlTopCounterpartiesResult['not_read'] = []
  let calls = 0
  for (;;) {
    const next = nextToRefine({ candidates, window, limit, refined })
    if (!next) break
    const batches = dayReadBatches(address, next.address, side, daysToRead(next, window))
    if (calls + batches.length > DAY_READ_BATCH_BUDGET) break
    calls += batches.length
    refined.set(next.address, await readDays(deps, network, batches, (why) => notRead.push({ part: 'day_reads', ...why, address: next.address })))
  }

  const ranked = rankCounterparties({ candidates, window, limit, refined })
  const result: Omit<AmlTopCounterpartiesResult, 'hint'> = {
    schema: AML_TOP_COUNTERPARTIES_SCHEMA,
    tool: AML_TOP_COUNTERPARTIES_TOOL,
    network,
    address,
    side,
    window: { from_day: window.from_day, to_day: window.to_day, days: window.days },
    counterparties: ranked.counterparties,
    candidates_read: read.rows.length,
    complete: ranked.complete,
    not_read: notRead,
  }
  return answered({ ...result, hint: hintFor(result) })
}

/** aml_top_counterparties: the reply in result.v2, built from what the read found. */
export async function handleAmlTopCounterparties(args: unknown, deps: TopCounterpartiesDependencies): Promise<ToolReply> {
  return respond('aml_top_counterparties', args, await readAmlTopCounterparties(args, deps))
}
