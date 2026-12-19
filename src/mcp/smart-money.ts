/**
 * trade_smart_flow and trade_token_smart_money: what smart wallets traded.
 *
 * Local tools of the proxy over the smart money reads of the Chain Insights
 * Graph facts layer:
 *
 *   trade_smart_flow         one USE facts SmartFlow read of one UTC day: one
 *                            row per token and style the smart wallets traded;
 *   trade_token_smart_money  one USE facts SmartToken read of one token by its
 *                            contract address: one row per day and style,
 *                            newest day first.
 *
 * A wallet is smart when its own past round trips (bought, then sold) pass the
 * back-tested bar of its trading style: sniper, fast_trader, early_steady or
 * timed_buyer. The list of the day before counts a day's trades. The tools
 * state what those wallets traded; they never advise.
 *
 * The input is checked once here (checkSmartFlowArgs, checkTokenSmartMoneyArgs),
 * the reads and the rows are pure (smartFlowQuery, tokenSmartQuery, flowRowOf),
 * and the shell at the bottom sends one read. A read that fails is never zero.
 */

import { DexRegistryError, normalizeDexNetwork } from './dex-registry.js'
import { addressOrNull, isRecord, numberOrNull, textOrNull } from './row-values.js'
import { refusalOf, type GraphAnswer } from './token-lookup.js'
import { answered, failedWith, respond, type ToolOutcome, type ToolReply } from './result/decide.js'

export const TRADE_SMART_FLOW_TOOL = 'trade_smart_flow' as const
export const TRADE_TOKEN_SMART_MONEY_TOOL = 'trade_token_smart_money' as const
export const SMART_MONEY_SCHEMA = 'chain-insights.smart-money.v1' as const
export const TRADE_SMART_FLOW_TITLE = 'Smart money flow of a day'
export const TRADE_TOKEN_SMART_MONEY_TITLE = 'Smart money in a token'

/** The four trading styles of the smart list, as a closed set. */
export const SMART_STYLES = ['sniper', 'fast_trader', 'early_steady', 'timed_buyer'] as const
export type SmartStyle = (typeof SMART_STYLES)[number]

export const LIMIT_DEFAULT = 25
export const LIMIT_MAX = 100

export const SMART_MONEY_RULE =
  'A wallet is smart when its own past round trips (bought, then sold) pass the back-tested bar of its trading style: ' +
  'sniper (buys at launch), fast_trader (in and out within days), early_steady (early, then held) or timed_buyer (buys a live token at the right time). Wallets that trade like bots are left out. ' +
  'State what the smart wallets traded, with the numbers; never give a buy, sell or hold call or a price call, and never say a token will rise. ' +
  'Say "about N USD", with USD after the number. Write every address in full, all 42 characters.'

export const TRADE_SMART_FLOW_DESCRIPTION =
  'Answers what smart money traded on one UTC day: which tokens smart wallets bought or sold, how many of them, and for how many USD. ' +
  'day is YYYY-MM-DD (UTC); leave it out for yesterday. style keeps one trading style; leave it out for all four. limit is 1 to 100 (default 25), most smart buyers first. ' +
  'Each row: the token contract, the style, smart_wallets (wallets of the style on the list), buyers, sellers, early_buyers (bought at launch or early), bought_usd, sold_usd, net_usd, realized_usd and trades. ' +
  'No rows means no smart wallet traded that day, or the day is not served yet: say which you cannot tell. ' +
  SMART_MONEY_RULE

export const TRADE_TOKEN_SMART_MONEY_DESCRIPTION =
  'Answers what smart money did in one token, day by day: how many smart wallets bought or sold it, and for how many USD, newest day first. ' +
  'token is the 0x contract address; for a ticker, use meta_evm_token_lookup first. style keeps one trading style; leave it out for all four. limit is 1 to 100 (default 25). ' +
  'Each row: the day, the style, smart_wallets, buyers, sellers, early_buyers, bought_usd, sold_usd, net_usd, realized_usd and trades. ' +
  'No rows means no smart wallet traded the token on a served day. ' +
  SMART_MONEY_RULE

export const SMART_MONEY_ANNOTATIONS = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: false,
} as const

export interface SmartFlowInput {
  network: string
  day: string
  style: SmartStyle | null
  limit: number
}

export interface TokenSmartMoneyInput {
  network: string
  token: string
  style: SmartStyle | null
  limit: number
}

/** One row of a smart flow read. */
export interface SmartFlowRow {
  day: string | null
  token: string | null
  style: string
  smart_wallets: number | null
  buyers: number | null
  sellers: number | null
  early_buyers: number | null
  bought_usd: number | null
  sold_usd: number | null
  net_usd: number | null
  realized_usd: number | null
  trades: number | null
}

export interface SmartMoneyResult {
  schema: typeof SMART_MONEY_SCHEMA
  tool: typeof TRADE_SMART_FLOW_TOOL | typeof TRADE_TOKEN_SMART_MONEY_TOOL
  network: string
  day?: string
  token?: string
  style: SmartStyle | null
  rows: SmartFlowRow[]
  rule: string
}

export interface SmartMoneyDependencies {
  graphQuery: (args: { network: string; query: string }) => Promise<GraphAnswer>
  unavailable?: () => Promise<string | undefined> | string | undefined
  describeFailure: (err: unknown) => string
  /** The clock; the current time when absent. */
  now?: () => Date
}

// ---------------------------------------------------------------- the input

const DAY = /^\d{4}-\d{2}-\d{2}$/
const TOKEN = /^0x[0-9a-fA-F]{40}$/

const given = (value: unknown): boolean => value !== undefined && value !== null && value !== ''

/** Yesterday, UTC, as YYYY-MM-DD. */
export function yesterday(now: Date): string {
  return new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10)
}

function networkOf(record: Record<string, unknown>): { network: string } | { error: string } {
  try {
    return { network: normalizeDexNetwork(record.network) }
  } catch (err) {
    return { error: err instanceof DexRegistryError ? err.message : `invalid_network: ${(err as Error).message}` }
  }
}

function styleOf(value: unknown): { style: SmartStyle | null } | { error: string } {
  if (!given(value)) return { style: null }
  const text = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!(SMART_STYLES as readonly string[]).includes(text)) {
    return { error: `invalid_style: style is one of ${SMART_STYLES.join(', ')}, not ${JSON.stringify(value)}.` }
  }
  return { style: text as SmartStyle }
}

function limitOf(value: unknown): { limit: number } | { error: string } {
  if (!given(value)) return { limit: LIMIT_DEFAULT }
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\s*\d+\s*$/.test(value) ? Number(value) : NaN
  if (!Number.isInteger(n) || n < 1 || n > LIMIT_MAX) {
    return { error: `invalid_limit: limit is a whole number from 1 to ${LIMIT_MAX}, not ${JSON.stringify(value)}.` }
  }
  return { limit: n }
}

/** The arguments of trade_smart_flow, checked once: the typed input, or the error the host reads. */
export function checkSmartFlowArgs(args: unknown, now: Date): { input: SmartFlowInput } | { error: string } {
  const record = isRecord(args) ? args : {}
  const network = networkOf(record)
  if ('error' in network) return network
  let day = yesterday(now)
  if (given(record.day)) {
    const text = typeof record.day === 'string' ? record.day.trim() : ''
    const parsed = DAY.test(text) ? new Date(`${text}T00:00:00Z`) : null
    if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
      return { error: `invalid_day: day is a UTC date, YYYY-MM-DD, not ${JSON.stringify(record.day)}.` }
    }
    day = text
  }
  const style = styleOf(record.style)
  if ('error' in style) return style
  const limit = limitOf(record.limit)
  if ('error' in limit) return limit
  return { input: { network: network.network, day, style: style.style, limit: limit.limit } }
}

/** The arguments of trade_token_smart_money, checked once. */
export function checkTokenSmartMoneyArgs(args: unknown): { input: TokenSmartMoneyInput } | { error: string } {
  const record = isRecord(args) ? args : {}
  const network = networkOf(record)
  if ('error' in network) return network
  const token = typeof record.token === 'string' ? record.token.trim() : ''
  if (!TOKEN.test(token)) {
    return {
      error: `invalid_token: token is the 0x contract address, 42 characters, not ${JSON.stringify(record.token)}. For a ticker, call meta_evm_token_lookup first.`,
    }
  }
  const style = styleOf(record.style)
  if ('error' in style) return style
  const limit = limitOf(record.limit)
  if ('error' in limit) return limit
  return { input: { network: network.network, token: token.toLowerCase(), style: style.style, limit: limit.limit } }
}

// ---------------------------------------------------------------- the reads

const FLOW_ITEMS =
  's.day AS day, s.asset_contract AS token, s.style AS style, s.smart_wallets AS smart_wallets, s.buyers AS buyers, s.sellers AS sellers, ' +
  's.early_buyers AS early_buyers, s.bought_usd AS bought_usd, s.sold_usd AS sold_usd, s.net_usd AS net_usd, s.realized_usd AS realized_usd, s.trades AS trades'

/** The rows a read fetches: every style, so a kept style still gets its own limit. */
export const ROWS_READ = 100

/** The SmartFlow read of one day. The day is checked before it is written into the text. */
export function smartFlowQuery(day: string): string {
  if (!DAY.test(day)) throw new Error(`smart money: ${JSON.stringify(day)} is not a day`)
  return `USE facts MATCH (s:SmartFlow {day: "${day}"}) RETURN ${FLOW_ITEMS} LIMIT ${ROWS_READ}`
}

/** The SmartToken read of one token. The token is checked before it is written into the text. */
export function tokenSmartQuery(token: string): string {
  if (!/^0x[0-9a-f]{40}$/.test(token)) throw new Error(`smart money: ${JSON.stringify(token)} is not a lowercase 0x address`)
  return `USE facts MATCH (s:SmartToken {asset_contract: "${token}"}) RETURN ${FLOW_ITEMS} LIMIT ${ROWS_READ}`
}

/** One row of a read, or null when it names no style. */
export function flowRowOf(row: Record<string, unknown>): SmartFlowRow | null {
  const style = textOrNull(row.style)
  if (style === null) return null
  return {
    day: textOrNull(row.day),
    token: addressOrNull(row.token),
    style,
    smart_wallets: numberOrNull(row.smart_wallets),
    buyers: numberOrNull(row.buyers),
    sellers: numberOrNull(row.sellers),
    early_buyers: numberOrNull(row.early_buyers),
    bought_usd: numberOrNull(row.bought_usd),
    sold_usd: numberOrNull(row.sold_usd),
    net_usd: numberOrNull(row.net_usd),
    realized_usd: numberOrNull(row.realized_usd),
    trades: numberOrNull(row.trades),
  }
}

/** The rows of the answer: the kept style only, in the server's order, cut at the limit. */
export function keptRows(rows: SmartFlowRow[], style: SmartStyle | null, limit: number): SmartFlowRow[] {
  return rows.filter((row) => style === null || row.style === style).slice(0, limit)
}

// ---------------------------------------------------------------- the shell

/** The rows of a graph_query answer, or the reason it gave none. */
function rowsOfQuery(answer: GraphAnswer): { rows: Array<Record<string, unknown>> } | { failure: string } {
  const facts = isRecord(answer.structuredContent) ? answer.structuredContent.facts : undefined
  const query = isRecord(facts) ? facts.query : undefined
  const results = isRecord(query) ? query.results : undefined
  if (answer.isError !== true && Array.isArray(results)) return { rows: results.filter(isRecord) }
  return { failure: refusalOf(answer).text }
}

async function readRows(
  deps: SmartMoneyDependencies,
  network: string,
  query: string
): Promise<{ rows: SmartFlowRow[] } | { failure: string }> {
  const unavailable = await deps.unavailable?.()
  if (unavailable) return { failure: `No smart money read was sent: ${unavailable}` }
  try {
    const answer = rowsOfQuery(await deps.graphQuery({ network, query }))
    if ('failure' in answer) return answer
    return { rows: answer.rows.map(flowRowOf).filter((row): row is SmartFlowRow => row !== null) }
  } catch (err) {
    return { failure: deps.describeFailure(err) }
  }
}

const NOT_AN_ANSWER = 'There is no answer, which is not "no smart money": try again later.'

/** trade_smart_flow. Every argument is checked before a read is sent. */
async function readTradeSmartFlow(args: unknown, deps: SmartMoneyDependencies): Promise<ToolOutcome> {
  const checked = checkSmartFlowArgs(args, deps.now?.() ?? new Date())
  if ('error' in checked) return failedWith(checked.error)
  const { network, day, style, limit } = checked.input
  const read = await readRows(deps, network, smartFlowQuery(day))
  if ('failure' in read) return failedWith(`The smart money read failed: ${read.failure} ${NOT_AN_ANSWER}`)
  return answered({
    schema: SMART_MONEY_SCHEMA,
    tool: TRADE_SMART_FLOW_TOOL,
    network,
    day,
    style,
    rows: keptRows(read.rows, style, limit),
    rule: SMART_MONEY_RULE,
  })
}

/** trade_token_smart_money. Every argument is checked before a read is sent. */
async function readTradeTokenSmartMoney(args: unknown, deps: SmartMoneyDependencies): Promise<ToolOutcome> {
  const checked = checkTokenSmartMoneyArgs(args)
  if ('error' in checked) return failedWith(checked.error)
  const { network, token, style, limit } = checked.input
  const read = await readRows(deps, network, tokenSmartQuery(token))
  if ('failure' in read) return failedWith(`The smart money read failed: ${read.failure} ${NOT_AN_ANSWER}`)
  return answered({
    schema: SMART_MONEY_SCHEMA,
    tool: TRADE_TOKEN_SMART_MONEY_TOOL,
    network,
    token,
    style,
    rows: keptRows(read.rows, style, limit),
    rule: SMART_MONEY_RULE,
  })
}

/** trade_smart_flow: the reply in result.v2, built from what the read found. */
export async function handleTradeSmartFlow(args: unknown, deps: SmartMoneyDependencies): Promise<ToolReply> {
  return respond('trade_smart_flow', args, await readTradeSmartFlow(args, deps))
}

/** trade_token_smart_money: the reply in result.v2, built from what the read found. */
export async function handleTradeTokenSmartMoney(args: unknown, deps: SmartMoneyDependencies): Promise<ToolReply> {
  return respond('trade_token_smart_money', args, await readTradeTokenSmartMoney(args, deps))
}
