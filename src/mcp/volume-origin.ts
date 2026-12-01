/**
 * trade_volume_origin: who made a token's DEX volume, and who is net buying it.
 *
 * A local tool of the proxy: the shell around the pure rule set
 * (src/mcp/volume-origin-rules.ts). The input is what the user wrote, $PONS,
 * PONS or a 0x contract, validated once here. The reads, all through
 * graph_query_batch:
 *
 *   ticker   the Asset facts read of meta_token_lookup (verified first, then
 *            oldest); with no verified contract, the trades of the 20 oldest
 *            in one batch. resolve() picks the token or stops;
 *   batch 1  USE facts, five lookups anchored on the token: TokenWindow (the
 *            full sums), TokenDay (each day in full), TokenWallet (the 50
 *            biggest), TokenNetBuyer and TokenNetSeller (25 each, ranked over
 *            the whole window);
 *   batch 2  USE topology: the Address nodes of the listed wallets, at most 25
 *            a read; the token's liquidity added and removed, each one sum over
 *            every link; its 10 biggest pools;
 *   batch 3  the first payer of the 20 biggest plain wallets;
 *   batch 4  the adders and removers of the 10 biggest pools, this token's side.
 *
 * Batches 3 and 4 do not depend on each other and are sent together. A read
 * that is refused or times out is named in not_read, never shown as zero; a
 * read refused for the server's memory or CPU limit says the token could not
 * be read in one window. TokenWindow names the last closed day
 * (sealed_through) and TokenDay marks each day closed or open, so the answer
 * says which days are summed in full and which day is today so far.
 * The proxy adds up no rows of its own except the named wallets of a kind.
 */

import { DexRegistryError, normalizeDexNetwork } from './dex-registry.js'
import {
  addressOrNull,
  isRecord,
  memberAnswered,
  memberRefusal,
  memberRows,
  numberOrNull,
  strings,
  textOrNull,
} from './row-values.js'
import { exchangeRoleRead } from './graph-schema.js'
import { isEpochMs, utcText } from './timestamp-text.js'
import { assetQuery, membersOf, refusalOf, type GraphAnswer, type Member } from './token-lookup.js'
import {
  RULES_V1,
  WINDOW_LIMIT_CODES,
  decide,
  firstPayerWallets,
  notReadPart,
  parseAsOf,
  parseTokenInput,
  resolve,
  stoppedResult,
  unreadResult,
  type DayState,
  type TradeVolumeOriginResult,
  type AssetRow,
  type DayRow,
  type FirstPayer,
  type NotRead,
  type PoolParty,
  type Resolution,
  type TokenInput,
  type WalletNode,
  type WalletRow,
  type WindowRow,
} from './volume-origin-rules.js'

export { TRADE_VOLUME_ORIGIN_SCHEMA, VOLUME_ORIGIN_RULES } from './volume-origin-rules.js'

export const TRADE_VOLUME_ORIGIN_TOOL = 'trade_volume_origin' as const
export const TRADE_VOLUME_ORIGIN_TITLE = 'Token volume origin'

export const VOLUME_ORIGIN_ANSWER_RULE =
  'State the shares and name the wallets; you write the judgement, and never call a token safe, fake, manipulated, organic or a scam, ' +
  'and never give a buy, sell or hold call or a price call. Write every address in full, all 42 characters. ' +
  'Say "tokens worth about N USD", with USD after the number. Always name the tail (every wallet outside the 50 biggest, counted, never guessed). ' +
  'Liquidity cycling is lifetime, never the 30 days. A behaviour kind describes automation, not risk.'

export const TRADE_VOLUME_ORIGIN_DESCRIPTION =
  'Answers who made one token\'s DEX volume over the last 30 days and who is net buying or selling it: is the volume real or organic, wash trading, bots, a pump, whales, net buying. ' +
  'Pass token as the user wrote it: $PONS, PONS or the 0x contract. The tool picks the verified contract itself (tickers collide, copies reuse a symbol); a listing (coingecko, uniswap, rhj_assets) wins over a contract verified by DEX pools alone, and resolution.verification_source names the source of the contract read; resolution says how it chose: verified, verified_busiest (several verified contracts, and this one made 90 percent or more of their swaps; the others are listed with their swaps), oldest_traded (no verified contract, the oldest one traded) or given_address, and copy_of_verified true means a given address is not the verified token of its symbol: say so first. ' +
  'When resolution.stopped is set there is no volume (two or more verified contracts with no clear busiest, none traded, no contract): name the candidates in full and ask which one. ' +
  'The answer: mix, the volume and swap shares of the 50 biggest wallets by kind (contract_trader: a contract or self-trading contract; bot_farm: wallets of one farm or one first payer; volume_ring; round_trip: bought and sold within 10 percent over 20 or more swaps; high_frequency; spread: a human pace in one main direction) and tail, every other wallet, the rest of the total; ' +
  'growth (the last 7 days against the 7 before, new wallets); concentration (the 10 and 50 biggest); net_flow (bought, sold and net per day, the 25 biggest net buyers and net sellers over the whole window, each with its kind); liquidity (lifetime: liquidity added and taken back by one party at one pool). ' +
  'as_of (YYYY-MM-DD, UTC) pins the 30 days that end on that day; leave it out for the latest 30 days. window gives the days read. ' +
  'Every total and every share comes from a full sum over the window (totals), never from a cut list. ' +
  'window.closed_through names the last closed day: every day through it is summed in full; a later day (window.open_days, net_flow.days day_state open) is still being written, and the last one is today so far, never a full day: window.days_note says it in one sentence, so say it with the numbers. ' +
  'A part in not_read was not read: never zero, never none. A part refused for the server\'s memory or CPU limit says this token could not be read in one window; say that, and do not send the same call again: it meets the same limit. ' +
  VOLUME_ORIGIN_ANSWER_RULE

export const TRADE_VOLUME_ORIGIN_ANNOTATIONS = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: false,
} as const
export const TRADE_VOLUME_ORIGIN_ARGS = ['network', 'token', 'as_of'] as const

/** The graph server admits at most 20 reads in one batch, and 25 addresses in one list read. */
export const BATCH_MEMBER_LIMIT = 20
export const ADDRESS_LIST_LIMIT = 25
/** The adders and the removers read per pool. */
export const POOL_PARTIES_READ = 10

export interface VolumeOriginDependencies {
  graphQueryBatch: (args: {
    network: string
    queries: Array<{ id: string; query: string }>
  }) => Promise<GraphAnswer>
  unavailable?: () => Promise<string | undefined> | string | undefined
  describeFailure: (err: unknown) => string
  /** The clock; the current time when absent. */
  now?: () => Date
}

export type TradeVolumeOriginToolResult = {
  content: Array<{ type: 'text'; text: string }>
  structuredContent?: Record<string, unknown>
  isError: boolean
}

// ---------------------------------------------------------------- the reads

const READ_ADDRESS = /^0x[0-9a-f]{40}$/

function assertToken(address: string): void {
  if (!READ_ADDRESS.test(address)) {
    throw new Error(`volume origin: ${JSON.stringify(address)} is not a lowercase 0x address`)
  }
}

const WINDOW_COLUMNS = [
  'swaps',
  'wallets',
  'bought_usd',
  'sold_usd',
  'unpriced_swaps',
  'wallets_7d',
  'wallets_prior_7d',
  'new_wallets_7d',
  'from_date',
  'to_date',
  'symbol',
  'sealed_through',
] as const
const DAY_COLUMNS = [
  'block_date',
  'swaps',
  'wallets',
  'bought_usd',
  'sold_usd',
  'net_usd',
  'unpriced_swaps',
  'price_usd',
  'day_state',
] as const
const WALLET_COLUMNS = ['wallet', 'swaps', 'days', 'bought_usd', 'sold_usd', 'net_usd'] as const

export type TokenLookup = 'TokenWindow' | 'TokenDay' | 'TokenWallet' | 'TokenNetBuyer' | 'TokenNetSeller'

const LOOKUP_COLUMNS: Record<TokenLookup, readonly string[]> = {
  TokenWindow: WINDOW_COLUMNS,
  TokenDay: DAY_COLUMNS,
  TokenWallet: WALLET_COLUMNS,
  TokenNetBuyer: WALLET_COLUMNS,
  TokenNetSeller: WALLET_COLUMNS,
}

/** The day-state properties, served by newer servers only. */
const DAY_STATE_COLUMNS: readonly string[] = ['sealed_through', 'day_state']

/** The columns an older server serves: the same reads without the day states. */
const withoutDayStates = (columns: readonly string[]): readonly string[] =>
  columns.filter((column) => !DAY_STATE_COLUMNS.includes(column))
const OLDER_COLUMNS: Record<TokenLookup, readonly string[]> = {
  TokenWindow: withoutDayStates(WINDOW_COLUMNS),
  TokenDay: withoutDayStates(DAY_COLUMNS),
  TokenWallet: WALLET_COLUMNS,
  TokenNetBuyer: WALLET_COLUMNS,
  TokenNetSeller: WALLET_COLUMNS,
}

/** True when a refusal says the server does not serve a day-state property: an older server. */
export function refusesDayStates(reason: string): boolean {
  return /\b(sealed_through|day_state) is not served\b/.test(reason)
}

/**
 * One declared facts lookup of the token: the server fixes the window, the
 * order and the row count. as_of, a validated YYYY-MM-DD, pins the 30 days
 * that end on that day.
 */
export function tokenLookupQuery(
  lookup: TokenLookup,
  token: string,
  asOf: string | null = null,
  columns: readonly string[] = LOOKUP_COLUMNS[lookup]
): string {
  assertToken(token)
  if (asOf !== null && !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
    throw new Error(`volume origin: ${JSON.stringify(asOf)} is not a YYYY-MM-DD day`)
  }
  const anchor = asOf === null ? `{token: "${token}"}` : `{token: "${token}", as_of: "${asOf}"}`
  return (
    `USE facts MATCH (t:${lookup} ${anchor}) ` +
    `RETURN ${columns.map((column) => `t.${column} AS ${column}`).join(', ')}`
  )
}

/** The graph's facts of up to 25 wallets: contract, self-trading, behaviour. */
export function walletNodesQuery(addresses: readonly string[]): string {
  if (addresses.length === 0 || addresses.length > ADDRESS_LIST_LIMIT) {
    throw new Error(`volume origin: a list read holds 1 to ${ADDRESS_LIST_LIMIT} addresses`)
  }
  for (const address of addresses) assertToken(address)
  return (
    `USE topology MATCH (a:Address) WHERE a.address IN [${addresses.map((a) => `"${a}"`).join(', ')}] ` +
    'RETURN a.address AS address, labels(a) AS node_labels, a.is_contract AS is_contract, ' +
    `a.behaviour_kind AS behaviour_kind, a.behaviour_group AS behaviour_group LIMIT ${addresses.length}`
  )
}

/** Every liquidity link of the token on one side, summed: one row, no LIMIT before the sum. */
export function liquidityTotalQuery(token: string, side: 'added' | 'removed'): string {
  assertToken(token)
  const match =
    side === 'added'
      ? `(a:Address)-[r:ADDED_LIQUIDITY {asset: "${token}"}]->(p:Address)`
      : `(p:Address)-[r:REMOVED_LIQUIDITY {asset: "${token}"}]->(a:Address)`
  return (
    `USE topology MATCH ${match} ` +
    'RETURN sum(r.usd) AS usd, count(r.usd) AS priced, count(r) AS links, sum(r.event_count) AS events LIMIT 1'
  )
}

/** The token's biggest pools by liquidity added, this token's side. */
export function biggestPoolsQuery(token: string): string {
  assertToken(token)
  return (
    `USE topology MATCH (a:Address)-[r:ADDED_LIQUIDITY {asset: "${token}"}]->(p:Address) ` +
    'RETURN p.address AS pool, sum(r.usd) AS added_usd, sum(r.event_count) AS events ' +
    `ORDER BY added_usd DESC LIMIT ${RULES_V1.pools}`
  )
}

/** The first wallet that paid a wallet, with what the graph says of it. */
export function firstPayerQuery(wallet: string): string {
  assertToken(wallet)
  return (
    `USE topology MATCH (s:Address)-[f:FLOWED_TO]->(a:Address {address: "${wallet}"}) ` +
    `RETURN s.address AS payer, labels(s) AS node_labels, ${exchangeRoleRead('s')} AS exchange_role, ` +
    'f.first_seen_timestamp AS first_seen_timestamp ORDER BY f.first_seen_timestamp ASC LIMIT 1'
  )
}

/** The biggest adders or removers of the token at one pool. */
export function poolTokenPartiesQuery(
  pool: string,
  token: string,
  side: 'adders' | 'removers'
): string {
  assertToken(pool)
  assertToken(token)
  const anchor = `(p:Address {address: "${pool}"})`
  const match =
    side === 'adders'
      ? `(a:Address)-[r:ADDED_LIQUIDITY {asset: "${token}"}]->${anchor}`
      : `${anchor}-[r:REMOVED_LIQUIDITY {asset: "${token}"}]->(a:Address)`
  return (
    `USE topology MATCH ${match} ` +
    'RETURN a.address AS address, sum(r.usd) AS usd, sum(r.event_count) AS events ' +
    `ORDER BY usd DESC LIMIT ${POOL_PARTIES_READ}`
  )
}

// ---------------------------------------------------------------- the rows

const count = (value: unknown): number => numberOrNull(value) ?? 0

function verifiedOf(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value === 1
  if (typeof value === 'string') return ['true', '1'].includes(value.trim().toLowerCase())
  return false
}

export function assetRowOf(row: Record<string, unknown>): AssetRow | null {
  const contract = addressOrNull(row.contract)
  if (!contract) return null
  const firstSeen = numberOrNull(row.first_seen_timestamp)
  return {
    contract,
    symbol: textOrNull(row.symbol),
    verified: verifiedOf(row.verified),
    verification_source: textOrNull(row.verification_source),
    first_seen_utc: isEpochMs(firstSeen) ? utcText(firstSeen) : null,
  }
}

export function windowRowOf(row: Record<string, unknown> | undefined): WindowRow {
  return {
    swaps: count(row?.swaps),
    wallets: count(row?.wallets),
    bought_usd: numberOrNull(row?.bought_usd),
    sold_usd: numberOrNull(row?.sold_usd),
    unpriced_swaps: count(row?.unpriced_swaps),
    wallets_7d: numberOrNull(row?.wallets_7d),
    wallets_prior_7d: numberOrNull(row?.wallets_prior_7d),
    new_wallets_7d: numberOrNull(row?.new_wallets_7d),
    from_date: dateOf(row?.from_date),
    to_date: dateOf(row?.to_date),
    // Empty on a server with no closed day, absent on an older server: both say nothing extra.
    sealed_through: dateOf(row?.sealed_through),
  }
}

/** A day's state as the server marked it; anything else is no mark. */
export function dayStateOf(value: unknown): DayState | null {
  const text = textOrNull(value)?.trim().toLowerCase()
  return text === 'closed' || text === 'open' ? text : null
}

/** A day as YYYY-MM-DD, from a date text or an epoch time. */
export function dateOf(value: unknown): string | null {
  const text = textOrNull(value)
  if (text && /^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10)
  const ms = numberOrNull(value)
  if (ms === null) return null
  return new Date(ms < 1e11 ? ms * 1000 : ms).toISOString().slice(0, 10)
}

export function dayRowOf(row: Record<string, unknown>): DayRow | null {
  const date = dateOf(row.block_date)
  if (!date) return null
  return {
    date,
    swaps: count(row.swaps),
    wallets: count(row.wallets),
    bought_usd: numberOrNull(row.bought_usd),
    sold_usd: numberOrNull(row.sold_usd),
    net_usd: numberOrNull(row.net_usd),
    unpriced_swaps: count(row.unpriced_swaps),
    price_usd: numberOrNull(row.price_usd),
    day_state: dayStateOf(row.day_state),
  }
}

export function walletRowOf(row: Record<string, unknown>): WalletRow | null {
  const address = addressOrNull(row.wallet)
  if (!address) return null
  return {
    address,
    swaps: count(row.swaps),
    days: count(row.days),
    bought_usd: numberOrNull(row.bought_usd),
    sold_usd: numberOrNull(row.sold_usd),
    net_usd: numberOrNull(row.net_usd),
  }
}

export function walletNodeOf(row: Record<string, unknown>): WalletNode | null {
  const address = addressOrNull(row.address)
  if (!address) return null
  const labels = strings(row.node_labels)
  return {
    address,
    contract: labels.includes('Contract') || verifiedOf(row.is_contract),
    self_trader: labels.includes('SelfTrader'),
    behaviour_kind: textOrNull(row.behaviour_kind),
    behaviour_group: textOrNull(row.behaviour_group),
  }
}

/** The first payer of a wallet; an exchange, a pool or a protocol is a service, never a farm's operator. */
export function firstPayerOf(row: Record<string, unknown> | undefined): FirstPayer | null {
  const payer = addressOrNull(row?.payer)
  if (!payer) return null
  const labels = strings(row?.node_labels)
  return {
    payer,
    service:
      ['Exchange', 'Pool', 'Protocol'].some((label) => labels.includes(label)) ||
      textOrNull(row?.exchange_role) !== null,
  }
}

const plainNode = (address: string): WalletNode => ({
  address,
  contract: false,
  self_trader: false,
  behaviour_kind: null,
  behaviour_group: null,
})

function partiesOf(pool: string, rows: Array<Record<string, unknown>>): PoolParty[] {
  return rows.flatMap((row) => {
    const address = addressOrNull(row.address)
    return address ? [{ pool, address, usd: numberOrNull(row.usd), events: count(row.events) }] : []
  })
}

// ---------------------------------------------------------------- the shell

type Batch = Array<{ id: string; query: string }>

function errorResult(text: string): TradeVolumeOriginToolResult {
  return { content: [{ type: 'text', text }], isError: true }
}

function textResult(structured: TradeVolumeOriginResult): TradeVolumeOriginToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(structured, null, 2) }],
    structuredContent: structured as unknown as Record<string, unknown>,
    isError: false,
  }
}

/** Sends one batch; a call that throws or holds no reads answers every read as not read, with why. */
async function sendBatch(
  deps: VolumeOriginDependencies,
  network: string,
  queries: Batch
): Promise<Map<string, Member>> {
  if (queries.length === 0) return new Map()
  let answer: GraphAnswer
  try {
    answer = await deps.graphQueryBatch({ network, queries })
  } catch (err) {
    return failedMembers(queries, deps.describeFailure(err))
  }
  const members = membersOf(answer)
  if (members.size > 0) return members
  const text = answer.isError === true ? refusalOf(answer).text : 'the batch answer held no reads'
  return failedMembers(queries, text)
}

function failedMembers(queries: Batch, error: string): Map<string, Member> {
  return new Map(queries.map(({ id }) => [id, { id, ok: false, error }]))
}

function notReadOf(part: string, id: string, members: Map<string, Member>, pool?: string): NotRead | null {
  const member = members.get(id)
  if (memberAnswered(member)) return null
  return notReadPart(part, memberRefusal(id, member), pool)
}

/** The Asset rows of a symbol: the counted read, else the plain one, then by name when the symbol matches none. */
async function readAssets(
  deps: VolumeOriginDependencies,
  network: string,
  symbol: string
): Promise<{ rows: AssetRow[]; count: number | null } | { failed: string } | null> {
  let lastFailure: string | null = null
  for (const key of ['symbol', 'name'] as const) {
    for (const form of ['counted', 'plain'] as const) {
      const members = await sendBatch(deps, network, [{ id: 'assets', query: assetQuery(key, symbol, form) }])
      const member = members.get('assets')
      if (memberAnswered(member)) {
        const raw = memberRows(member)
        if (raw.length === 0) break
        const rows = raw.map(assetRowOf).filter((row): row is AssetRow => row !== null)
        const counted = form === 'counted' ? numberOrNull(raw[0]?.match_count) : null
        return { rows, count: counted ?? (raw.length > 25 ? null : rows.length) }
      }
      const refusal = memberRefusal('assets', member)
      lastFailure = refusal.reason
      // A stop, not a refusal: the same read may answer later.
      if (/(timeout|busy|unavailable|rate_limited|_failed$|not_answered)/.test(refusal.code)) {
        return { failed: refusal.reason }
      }
    }
  }
  return lastFailure === null ? { rows: [], count: 0 } : null
}

const SAFE_SYMBOL = /^[^"\\\u0000-\u001f\u007f]{1,64}$/

/** The resolution of a given address with the Asset rows of its symbol, or why it could not be checked. */
async function copyCheckOf(
  deps: VolumeOriginDependencies,
  network: string,
  input: TokenInput,
  symbol: string | null
): Promise<{ resolution: Resolution } | NotRead> {
  if (!symbol || !SAFE_SYMBOL.test(symbol)) {
    return {
      part: 'copy_check',
      code: 'no_symbol',
      reason: 'the token carries no symbol the lookup can read: whether a verified token holds its symbol is not known',
    }
  }
  const assets = await readAssets(deps, network, symbol)
  if (!assets || 'failed' in assets) {
    return {
      part: 'copy_check',
      code: assets ? 'not_answered' : 'not_served',
      reason: `the contracts of the symbol ${symbol} were not read: whether a verified token holds it is not known`,
    }
  }
  const resolved = resolve({ input, assets: assets.rows, contracts_with_symbol: assets.count })
  if (resolved.step !== 'read') {
    return { part: 'copy_check', code: 'not_answered', reason: 'the copy check did not settle' }
  }
  return { resolution: resolved.resolution }
}

type Chosen = { token: string; resolution: Resolution; notes: NotRead[] }

/** The resolution of what the user wrote; a stop or a failure ends the call. */
async function resolveToken(
  deps: VolumeOriginDependencies,
  network: string,
  input: TokenInput,
  asOf: string | null
): Promise<Chosen | TradeVolumeOriginToolResult> {
  if (input.form === 'address') {
    // The copy check needs the symbol, which the window read brings: see handleTradeVolumeOrigin.
    const resolved = resolve({ input, assets: [], contracts_with_symbol: null })
    if (resolved.step !== 'read') return errorResult('The token lookup did not settle on a contract.')
    return { token: resolved.token, resolution: resolved.resolution, notes: [] }
  }
  const assets = await readAssets(deps, network, input.symbol)
  if (assets && 'failed' in assets) {
    return errorResult(
      `The token lookup failed: ${assets.failed} This is not "no volume": ask the user for the token contract.`
    )
  }
  const rows = assets?.rows ?? null
  const contracts = assets?.count ?? null
  let resolved = resolve({ input, assets: rows, contracts_with_symbol: contracts })
  const notes: NotRead[] = []
  if (resolved.step === 'count_trades') {
    const members = await sendBatch(
      deps,
      network,
      resolved.contracts.map((contract, at) => ({
        id: `trades${at}`,
        query: tokenLookupQuery('TokenWindow', contract, asOf, ['swaps']),
      }))
    )
    const swaps = new Map<string, number | null>()
    resolved.contracts.forEach((contract, at) => {
      const member = members.get(`trades${at}`)
      swaps.set(contract, memberAnswered(member) ? count(memberRows(member)[0]?.swaps) : null)
    })
    const unanswered = resolved.contracts.filter((contract) => swaps.get(contract) === null)
    if (unanswered.length > 0) {
      notes.push({
        part: 'candidate_trades',
        code: 'not_answered',
        reason: `the trades of ${unanswered.length} of ${swaps.size} candidates were not read: the contract chosen may not be the one the rule picks with every count`,
      })
    }
    resolved = resolve({ input, assets: rows, contracts_with_symbol: contracts, swaps })
  }
  if (resolved.step === 'stop') return textResult(stoppedResult(network, resolved.resolution, notes))
  if (resolved.step !== 'read') return errorResult('The token lookup did not settle on a contract.')
  return { token: resolved.token, resolution: resolved.resolution, notes }
}

/** trade_volume_origin, {network, token}. Every argument is checked before a read is sent. */
export async function handleTradeVolumeOrigin(
  args: unknown,
  deps: VolumeOriginDependencies
): Promise<TradeVolumeOriginToolResult> {
  const record = isRecord(args) ? args : {}
  let network: string
  try {
    network = normalizeDexNetwork(record.network)
  } catch (err) {
    return errorResult(
      err instanceof DexRegistryError ? err.message : `invalid_network: ${(err as Error).message}`
    )
  }
  const input = parseTokenInput(record.token)
  if ('error' in input) return errorResult(input.error)
  const now = deps.now?.() ?? new Date()
  const parsedAsOf = parseAsOf(record.as_of, now.toISOString().slice(0, 10))
  if ('error' in parsedAsOf) return errorResult(parsedAsOf.error)
  const asOf = parsedAsOf.as_of

  const unavailable = await deps.unavailable?.()
  if (unavailable) {
    return errorResult(
      `No volume read was sent: ${unavailable} There is no answer, which is not "no volume".`
    )
  }

  const chosen = await resolveToken(deps, network, input, asOf)
  if ('content' in chosen) return chosen
  const { token } = chosen
  let resolution = chosen.resolution
  const notRead: NotRead[] = [...chosen.notes]

  // Batch 1: the five facts lookups of the token.
  const batch1 = (columns: Record<TokenLookup, readonly string[]>): Batch => [
    { id: 'window', query: tokenLookupQuery('TokenWindow', token, asOf, columns.TokenWindow) },
    { id: 'days', query: tokenLookupQuery('TokenDay', token, asOf, columns.TokenDay) },
    { id: 'wallets', query: tokenLookupQuery('TokenWallet', token, asOf, columns.TokenWallet) },
    { id: 'net_buyers', query: tokenLookupQuery('TokenNetBuyer', token, asOf, columns.TokenNetBuyer) },
    { id: 'net_sellers', query: tokenLookupQuery('TokenNetSeller', token, asOf, columns.TokenNetSeller) },
  ]
  let members1 = await sendBatch(deps, network, batch1(LOOKUP_COLUMNS))
  // An older server serves no day states: the same reads without them, and the answer says nothing extra.
  if (
    ['window', 'days'].some((id) => {
      const member = members1.get(id)
      return !memberAnswered(member) && refusesDayStates(memberRefusal(id, member).reason)
    })
  ) {
    members1 = await sendBatch(deps, network, batch1(OLDER_COLUMNS))
  }
  const windowMember = members1.get('window')
  if (!memberAnswered(windowMember)) {
    const refusal = memberRefusal('window', windowMember)
    if (WINDOW_LIMIT_CODES.includes(refusal.code)) {
      // Too big for one window: the token is named, every refused part is not_read, and no volume is shown.
      const refused = (['window', 'days', 'wallets', 'net_buyers', 'net_sellers'] as const).flatMap(
        (id) => notReadOf(id, id, members1) ?? []
      )
      return textResult(unreadResult(network, token, resolution, [...notRead, ...refused]))
    }
    return errorResult(`The volume read failed: ${refusal.reason} This is not "no volume".`)
  }
  const window = windowRowOf(memberRows(windowMember)[0])
  // A given address: the Asset rows of its symbol say whether a verified token holds the symbol.
  // Sent after batch 2, never beside it: the hosted free tier lets a caller hold one request
  // open, and a second request sent beside it is asked to pay.
  const copyCheck = () =>
    input.form === 'address'
      ? copyCheckOf(deps, network, input, textOrNull(memberRows(windowMember)[0]?.symbol))
      : Promise.resolve(null)
  const applyCopyCheck = (copied: Awaited<ReturnType<typeof copyCheck>>): void => {
    if (copied && 'resolution' in copied) resolution = copied.resolution
    else if (copied) notRead.push(copied)
  }
  const listOf = <T>(id: string, part: string, of: (row: Record<string, unknown>) => T | null): T[] | null => {
    const missing = notReadOf(part, id, members1)
    if (missing) {
      notRead.push(missing)
      return null
    }
    return memberRows(members1.get(id))
      .map(of)
      .filter((row): row is T => row !== null)
  }
  const days = listOf('days', 'days', dayRowOf)
  const wallets = listOf('wallets', 'wallets', walletRowOf)
  const netBuyers = listOf('net_buyers', 'net_buyers', walletRowOf)
  const netSellers = listOf('net_sellers', 'net_sellers', walletRowOf)

  const today = now.toISOString().slice(0, 10)
  const nowUtc = now.toISOString().replace(/\.\d{3}Z$/, 'Z')
  const base = {
    network,
    token,
    today,
    now_utc: nowUtc,
    as_of: asOf,
    window,
    days,
    wallets,
    net_buyers: netBuyers,
    net_sellers: netSellers,
    nodes: new Map<string, WalletNode>(),
    first_payers: new Map<string, FirstPayer>(),
    liquidity: null,
    adders: [] as PoolParty[],
    removers: [] as PoolParty[],
    not_read: notRead,
  }
  if (window.swaps === 0) {
    applyCopyCheck(await copyCheck())
    return textResult(decide({ ...base, resolution }))
  }

  // Batch 2: the nodes of the listed wallets, the liquidity sums and the biggest pools.
  const listed = [
    ...new Set([...(wallets ?? []), ...(netBuyers ?? []), ...(netSellers ?? [])].map((row) => row.address)),
  ]
  const chunks: string[][] = []
  for (let at = 0; at < listed.length; at += ADDRESS_LIST_LIMIT) {
    chunks.push(listed.slice(at, at + ADDRESS_LIST_LIMIT))
  }
  const nodeReads: Batch = chunks.map((chunk, at) => ({ id: `nodes${at}`, query: walletNodesQuery(chunk) }))
  const members2Pending = sendBatch(deps, network, [
    ...nodeReads,
    { id: 'liquidity_added', query: liquidityTotalQuery(token, 'added') },
    { id: 'liquidity_removed', query: liquidityTotalQuery(token, 'removed') },
    { id: 'pools', query: biggestPoolsQuery(token) },
  ])
  const members2 = await members2Pending
  applyCopyCheck(await copyCheck())
  const nodes = new Map<string, WalletNode>()
  chunks.forEach((chunk, at) => {
    const id = `nodes${at}`
    const missing = notReadOf('wallet_nodes', id, members2)
    if (missing) {
      notRead.push(missing)
      return
    }
    for (const row of memberRows(members2.get(id))) {
      const node = walletNodeOf(row)
      if (node) nodes.set(node.address, node)
    }
    // A wallet the graph holds no node for is a plain wallet with no behaviour.
    for (const address of chunk) {
      if (!nodes.has(address)) nodes.set(address, plainNode(address))
    }
  })
  let liquidity: { added_usd: number | null; removed_usd: number | null } | null = null
  const addedMissing = notReadOf('liquidity_total', 'liquidity_added', members2)
  const removedMissing = notReadOf('liquidity_removed_total', 'liquidity_removed', members2)
  if (addedMissing) notRead.push(addedMissing)
  if (removedMissing) notRead.push(removedMissing)
  if (!addedMissing) {
    liquidity = {
      added_usd: numberOrNull(memberRows(members2.get('liquidity_added'))[0]?.usd),
      removed_usd: removedMissing
        ? null
        : numberOrNull(memberRows(members2.get('liquidity_removed'))[0]?.usd),
    }
  }
  const poolsMissing = notReadOf('pools', 'pools', members2)
  if (poolsMissing) notRead.push(poolsMissing)
  const pools = memberRows(members2.get('pools'))
    .map((row) => addressOrNull(row.pool))
    .filter((pool): pool is string => pool !== null)
    .slice(0, RULES_V1.pools)

  // Batches 3 and 4, one after the other: the first payers of the biggest plain wallets, and the parties of the biggest pools.
  const payerWallets = firstPayerWallets(wallets ?? [], nodes)
  const members3 = await sendBatch(
    deps,
    network,
    payerWallets.map((wallet, at) => ({ id: `payer${at}`, query: firstPayerQuery(wallet) }))
  )
  const members4 = await sendBatch(
    deps,
    network,
    pools.flatMap((pool, at) => [
      { id: `adders${at}`, query: poolTokenPartiesQuery(pool, token, 'adders') },
      { id: `removers${at}`, query: poolTokenPartiesQuery(pool, token, 'removers') },
    ])
  )
  const firstPayers = new Map<string, FirstPayer>()
  const payersUnread = payerWallets.filter((wallet, at) => {
    if (!memberAnswered(members3.get(`payer${at}`))) return true
    const payer = firstPayerOf(memberRows(members3.get(`payer${at}`))[0])
    if (payer) firstPayers.set(wallet, payer)
    return false
  })
  if (payersUnread.length > 0) {
    const first = payerWallets.indexOf(payersUnread[0]!)
    notRead.push({
      part: 'first_payers',
      ...memberRefusal(`payer${first}`, members3.get(`payer${first}`)),
      reason: `the first payer of ${payersUnread.length} of ${payerWallets.length} wallets was not read: a farm by shared first payer may be missed`,
    })
  }
  const adders: PoolParty[] = []
  const removers: PoolParty[] = []
  pools.forEach((pool, at) => {
    for (const [side, list] of [
      ['adders', adders],
      ['removers', removers],
    ] as const) {
      const id = `${side}${at}`
      const missing = notReadOf(`liquidity_${side}`, id, members4, pool)
      if (missing) notRead.push(missing)
      else list.push(...partiesOf(pool, memberRows(members4.get(id))))
    }
  })

  return textResult(
    decide({ ...base, resolution, nodes, first_payers: firstPayers, liquidity, adders, removers })
  )
}
