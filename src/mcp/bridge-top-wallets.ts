/**
 * aml_bridge_top_wallets: the wallets that received the most from a bridge, or
 * sent the most out through one, over the last N UTC days.
 *
 * A local tool of the proxy, a sibling of aml_top_counterparties. A bridge is
 * no address in the graph: it is a `:Chain` endpoint node (`c.network` the
 * remote chain, `c.address` the endpoint) with `BRIDGED` links to the wallets
 * that used it. The links carry block heights only, no time and no USD:
 *
 *   1. the window start as a block height: the head and one block a guess
 *      back on USE chain, and the block rate between them;
 *   2. with no endpoint given, one USE topology read of the busiest endpoints
 *      in the asked direction active in the window, and the busiest is picked;
 *   3. one USE topology read of the wallets of that endpoint, anchored on it,
 *      ranked by crossings.
 *
 * The window, the pick and the ranking are pure (windowStartHeight,
 * groupEndpoints, rankWallets); the shell at the bottom sends the reads. A read
 * that fails is never a number: it is the tool's "could not read" answer.
 */

import { ANSWER_HINT } from './answer-hint.js'
import { DexRegistryError, normalizeDexNetwork } from './dex-registry.js'
import { addressOrNull, isRecord, numberOrNull, textOrNull } from './row-values.js'
import { utcText } from './timestamp-text.js'
import { refusalOf, type GraphAnswer } from './token-lookup.js'

export const AML_BRIDGE_TOP_WALLETS_TOOL = 'aml_bridge_top_wallets' as const
export const AML_BRIDGE_TOP_WALLETS_SCHEMA = 'chain-insights.aml-bridge-top-wallets.v1' as const
export const AML_BRIDGE_TOP_WALLETS_TITLE = 'Top bridge wallets in a window'

export const AML_BRIDGE_TOP_WALLETS_DESCRIPTION =
  'Answers which wallets received the most from a bridge, or bridged in or out the most, in the last N days: top bridge users, top bridge receivers, the busiest bridge, with or without a bridge named. ' +
  'A bridge is not an address in the graph: never look for it with graph_query and never pass a bridge to aml_top_counterparties. One call answers it: do not rank by hand. ' +
  'direction is "arrivals" (wallets that received tokens from a bridge, the default) or "departures" (wallets that sent tokens out through a bridge); days is 1 to 30 (default 7): the last days whole UTC days plus today so far; limit is 1 to 20 (default 10). ' +
  'endpoint is optional: the bridge endpoint as the graph names it; with none the tool picks the busiest endpoint of the window and says so. remote_network, only with endpoint, picks one remote chain of an endpoint that serves several. ' +
  'Each wallet carries crossings (bridge events), its assets with amounts in token base units, and basis: exact (every crossing is in the window) or at_most (the wallet used this bridge before the window too). ' +
  'There is no USD value on a bridge crossing: never say USD. Write every address in full, all 42 characters.'

export const AML_BRIDGE_TOP_WALLETS_ANNOTATIONS = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: false,
} as const
export const AML_BRIDGE_TOP_WALLETS_ARGS = ['network', 'direction', 'days', 'limit', 'endpoint', 'remote_network'] as const

/** The two directions, as a closed set: arrivals came in through the bridge, departures went out. */
export const BRIDGE_DIRECTIONS = ['arrivals', 'departures'] as const
export type BridgeDirection = (typeof BRIDGE_DIRECTIONS)[number]

export const DAYS_DEFAULT = 7
export const DAYS_MAX = 30
export const LIMIT_DEFAULT = 10
export const LIMIT_MAX = 20
/** The first guess of blocks per day back from the head, for the block read. */
export const GUESS_BLOCKS_PER_DAY = 600_000
/** The endpoint rows the busiest-endpoint read returns (one row per endpoint, remote chain and kind). */
export const ENDPOINT_ROWS_READ = 20
/** The endpoints the answer lists when the tool picked one. */
export const ENDPOINTS_SHOWN = 5
/** The wallet rows the wallet read returns, most crossings first. */
export const WALLET_ROWS_READ = 200

const DAY_MS = 86_400_000

export interface BridgeTopWalletsInput {
  network: string
  direction: BridgeDirection
  days: number
  limit: number
  /** The endpoint the caller named, or null: the tool picks the busiest. */
  endpoint: string | null
  /** The remote chain the caller named with the endpoint, or null. */
  remote_network: string | null
}

/** One point of the chain: a block height and its time in epoch ms. */
export interface ChainPoint {
  height: number
  timestamp: number
}

export interface BridgeWindow {
  /** The first block of the window: the links are kept when last_height >= it. */
  from_height: number
  /** The wanted start time, the first whole UTC day at 00:00; the height is about it. */
  from_about_utc: string
  /** The first whole UTC day, YYYY-MM-DD. */
  from_day: string
  /** Today, YYYY-MM-DD, read so far. */
  to_day: string
  /** The whole days before today. */
  days: number
}

export interface BridgeEndpoint {
  endpoint: string
  /** The remote chain, or null when the graph names none. */
  remote_network: string | null
  wallets: number
  crossings: number
  kinds: string[]
}

export type WalletBasis = 'exact' | 'at_most'

export interface WalletAsset {
  asset: string
  kind: string
  crossings: number
  /** The exact total in the token's base units, as text: never a float, never USD. */
  amount_raw_sum: string | null
}

export interface BridgeWallet {
  address: string
  crossings: number
  basis: WalletBasis
  assets: WalletAsset[]
}

/** One BRIDGED link of the wallet read. */
export interface WalletRow {
  wallet: string
  kind: string
  asset: string
  events: number
  amount_raw_sum: string | null
  first_height: number
  last_height: number
}

export interface AmlBridgeTopWalletsResult {
  schema: typeof AML_BRIDGE_TOP_WALLETS_SCHEMA
  tool: typeof AML_BRIDGE_TOP_WALLETS_TOOL
  network: string
  direction: BridgeDirection
  window: BridgeWindow
  picked: { endpoint: string; remote_network: string | null; picked_by: 'caller' | 'busiest' } | null
  endpoints?: BridgeEndpoint[]
  wallets: BridgeWallet[]
  rows_read: number
  complete: boolean
  hint: string
}

export interface BridgeTopWalletsDependencies {
  graphQuery: (args: { network: string; query: string }) => Promise<GraphAnswer>
  unavailable?: () => Promise<string | undefined> | string | undefined
  describeFailure: (err: unknown) => string
  /** The clock; the current time when absent. */
  now?: () => Date
}

export type AmlBridgeTopWalletsToolResult = {
  content: Array<{ type: 'text'; text: string }>
  structuredContent?: Record<string, unknown>
  isError: boolean
}

// ---------------------------------------------------------------- the input

const ENDPOINT_INPUT = /^0x(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/
const ENDPOINT_READ = /^0x(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const REMOTE_NETWORK = /^[a-z0-9][a-z0-9_.-]{0,63}$/

/** A whole number from a number or a text of digits; null for anything else. */
function wholeNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isInteger(value) ? value : null
  if (typeof value === 'string' && /^\s*-?\d+\s*$/.test(value)) return Number(value.trim())
  return null
}

const given = (value: unknown): boolean => value !== undefined && value !== null && value !== ''

/** The arguments, checked once: the typed input, or the error the host reads. */
export function parseBridgeTopWalletsArgs(args: unknown): { input: BridgeTopWalletsInput } | { error: string } {
  const record = isRecord(args) ? args : {}
  let network: string
  try {
    network = normalizeDexNetwork(record.network)
  } catch (err) {
    return { error: err instanceof DexRegistryError ? err.message : `invalid_network: ${(err as Error).message}` }
  }
  let direction: BridgeDirection = 'arrivals'
  if (given(record.direction)) {
    const text = typeof record.direction === 'string' ? record.direction.trim().toLowerCase() : ''
    if (!(BRIDGE_DIRECTIONS as readonly string[]).includes(text)) {
      return {
        error: `invalid_direction: direction is "arrivals" (wallets that received from a bridge) or "departures" (wallets that sent out through a bridge), not ${JSON.stringify(record.direction)}.`,
      }
    }
    direction = text as BridgeDirection
  }
  let days = DAYS_DEFAULT
  if (given(record.days)) {
    const n = wholeNumber(record.days)
    if (n === null || n < 1 || n > DAYS_MAX) {
      return { error: `invalid_days: days is a whole number from 1 to ${DAYS_MAX}, not ${JSON.stringify(record.days)}.` }
    }
    days = n
  }
  let limit = LIMIT_DEFAULT
  if (given(record.limit)) {
    const n = wholeNumber(record.limit)
    if (n === null || n < 1 || n > LIMIT_MAX) {
      return { error: `invalid_limit: limit is a whole number from 1 to ${LIMIT_MAX}, not ${JSON.stringify(record.limit)}.` }
    }
    limit = n
  }
  let endpoint: string | null = null
  if (given(record.endpoint)) {
    const text = typeof record.endpoint === 'string' ? record.endpoint.trim() : ''
    if (!ENDPOINT_INPUT.test(text)) {
      return {
        error:
          'invalid_endpoint: endpoint is the bridge endpoint as the graph names it: 0x plus 40 or 64 hex characters. ' +
          'Leave it out to let the tool pick the busiest bridge of the window.',
      }
    }
    endpoint = text.toLowerCase()
  }
  let remoteNetwork: string | null = null
  if (given(record.remote_network)) {
    if (endpoint === null) {
      return { error: 'invalid_remote_network: remote_network is taken only with endpoint, to pick one remote chain of that endpoint.' }
    }
    const text = typeof record.remote_network === 'string' ? record.remote_network.trim().toLowerCase() : ''
    if (!REMOTE_NETWORK.test(text)) {
      return { error: `invalid_remote_network: remote_network is a chain name such as "ethereum" or "base", not ${JSON.stringify(record.remote_network)}.` }
    }
    remoteNetwork = text
  }
  return { input: { network, direction, days, limit, endpoint, remote_network: remoteNetwork } }
}

// ---------------------------------------------------------------- the window

const dayText = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

/** The start of the window in epoch ms: `days` whole UTC days before today 00:00 UTC. */
export const windowStartMs = (nowMs: number, days: number): number => Math.floor(nowMs / DAY_MS) * DAY_MS - days * DAY_MS

/** The block read a guess back from the head: days times the guessed blocks per day, at least block 1. */
export const guessHeight = (headHeight: number, days: number): number =>
  Math.max(1, headHeight - days * GUESS_BLOCKS_PER_DAY)

/**
 * The first block of the window. From the head and the guess block, the rate
 * in blocks per millisecond, and the height at the window start. With no
 * guess block, or a rate that is not positive, the guess height itself.
 * Never below block 1.
 */
export function windowStartHeight(head: ChainPoint, guess: ChainPoint | null, guessAt: number, startMs: number): number {
  if (guess) {
    const elapsed = head.timestamp - guess.timestamp
    const rate = elapsed > 0 ? (head.height - guess.height) / elapsed : 0
    if (rate > 0 && Number.isFinite(rate)) return Math.max(1, Math.round(head.height - (head.timestamp - startMs) * rate))
  }
  return Math.max(1, guessAt)
}

/** The window as the answer names it. */
export function windowOf(nowMs: number, days: number, fromHeight: number): BridgeWindow {
  const start = windowStartMs(nowMs, days)
  return {
    from_height: fromHeight,
    from_about_utc: utcText(start),
    from_day: dayText(start),
    to_day: dayText(nowMs),
    days,
  }
}

// ---------------------------------------------------------------- the reads

export const HEAD_QUERY = 'USE chain MATCH (h:Head) RETURN h.block_height AS height, h.block_timestamp AS ts LIMIT 1'

function assertHeight(height: number): void {
  if (!Number.isSafeInteger(height) || height < 1) throw new Error(`bridge top wallets: ${height} is not a block height`)
}

/** One block by its height, on USE chain. */
export function blockQuery(height: number): string {
  assertHeight(height)
  return `USE chain MATCH (b:Block {block_height: ${height}}) RETURN b.block_height AS height, b.block_timestamp AS ts`
}

/** The busiest endpoints in the direction, with a link active since the window start. */
export function endpointsQuery(direction: BridgeDirection, fromHeight: number): string {
  assertHeight(fromHeight)
  const match = direction === 'arrivals' ? '(c:Chain)-[r:BRIDGED]->(a:Address)' : '(a:Address)-[r:BRIDGED]->(c:Chain)'
  return (
    `USE topology MATCH ${match} WHERE r.last_height >= ${fromHeight} ` +
    'RETURN c.network AS remote_network, c.address AS endpoint, r.kind AS kind, count(a) AS wallets, sum(r.events) AS events ' +
    `ORDER BY wallets DESC LIMIT ${ENDPOINT_ROWS_READ}`
  )
}

/** The wallets of one endpoint in the direction, anchored on the endpoint. */
export function walletsQuery(
  direction: BridgeDirection,
  endpoint: string,
  remoteNetwork: string | null,
  fromHeight: number
): string {
  if (!ENDPOINT_READ.test(endpoint)) throw new Error(`bridge top wallets: ${JSON.stringify(endpoint)} is not a lowercase endpoint`)
  if (remoteNetwork !== null && !REMOTE_NETWORK.test(remoteNetwork)) {
    throw new Error(`bridge top wallets: ${JSON.stringify(remoteNetwork)} is not a chain name`)
  }
  assertHeight(fromHeight)
  const anchor = `(c:Chain {address: "${endpoint}"})`
  const match = direction === 'arrivals' ? `${anchor}-[r:BRIDGED]->(a:Address)` : `(a:Address)-[r:BRIDGED]->${anchor}`
  const remote = remoteNetwork === null ? '' : ` AND c.network = "${remoteNetwork}"`
  return (
    `USE topology MATCH ${match} WHERE r.last_height >= ${fromHeight}${remote} ` +
    'RETURN a.address AS wallet, r.kind AS kind, r.asset AS asset, r.events AS events, r.amount_raw_sum AS amount_raw_sum, ' +
    'r.first_height AS first_height, r.last_height AS last_height ' +
    `ORDER BY r.events DESC LIMIT ${WALLET_ROWS_READ}`
  )
}

// ---------------------------------------------------------------- the rows

const countOf = (value: unknown): number => {
  const n = numberOrNull(value)
  return n !== null && n > 0 ? Math.floor(n) : 0
}

/** A chain point of a Head or Block row, or null when either value is missing. */
export function pointOf(row: Record<string, unknown> | undefined): ChainPoint | null {
  const height = numberOrNull(row?.height)
  const timestamp = numberOrNull(row?.ts)
  if (height === null || timestamp === null || height < 1) return null
  return { height: Math.floor(height), timestamp }
}

/** A base-unit amount as text, exactly as sent: a text stays as is, a whole number becomes its digits. */
export function rawAmountOf(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() === '' ? null : value.trim()
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value)
  return null
}

const ENDPOINT_TEXT = /^0x[0-9a-fA-F]+$/

/** The endpoints read, grouped by endpoint and remote chain over their kinds, busiest first. */
export function groupEndpoints(rows: ReadonlyArray<Record<string, unknown>>): BridgeEndpoint[] {
  const groups = new Map<string, BridgeEndpoint>()
  for (const row of rows) {
    const endpoint = textOrNull(row.endpoint)?.toLowerCase()
    if (!endpoint || !ENDPOINT_TEXT.test(endpoint)) continue
    const remote = textOrNull(row.remote_network)?.toLowerCase() ?? null
    const key = `${endpoint}|${remote ?? ''}`
    const group = groups.get(key) ?? { endpoint, remote_network: remote, wallets: 0, crossings: 0, kinds: [] }
    group.wallets += countOf(row.wallets)
    group.crossings += countOf(row.events)
    const kind = textOrNull(row.kind)
    if (kind && !group.kinds.includes(kind)) group.kinds.push(kind)
    groups.set(key, group)
  }
  return [...groups.values()].sort(
    (a, b) =>
      b.wallets - a.wallets ||
      b.crossings - a.crossings ||
      a.endpoint.localeCompare(b.endpoint) ||
      (a.remote_network ?? '').localeCompare(b.remote_network ?? '')
  )
}

/** A token contract in lowercase, or the words NATIVE and UNKNOWN as the graph writes them. */
function assetOf(value: unknown): string {
  const text = textOrNull(value)
  if (!text) return 'UNKNOWN'
  return /^0x/i.test(text) ? text.toLowerCase() : text.toUpperCase()
}

/** One link of the wallet read, or null for a row with no wallet or no heights. */
export function walletRowOf(row: Record<string, unknown>): WalletRow | null {
  const wallet = addressOrNull(row.wallet)
  const first = numberOrNull(row.first_height)
  const last = numberOrNull(row.last_height)
  if (!wallet || first === null || last === null) return null
  return {
    wallet,
    kind: textOrNull(row.kind) ?? 'UNKNOWN',
    asset: assetOf(row.asset),
    events: countOf(row.events),
    amount_raw_sum: rawAmountOf(row.amount_raw_sum),
    first_height: first,
    last_height: last,
  }
}

/** The wallets ranked by crossings, each with its assets; exact when every link of it started in the window. */
export function rankWallets(rows: readonly WalletRow[], fromHeight: number, limit: number): BridgeWallet[] {
  const byWallet = new Map<string, { crossings: number; exact: boolean; assets: WalletAsset[] }>()
  for (const row of rows) {
    const entry = byWallet.get(row.wallet) ?? { crossings: 0, exact: true, assets: [] }
    entry.crossings += row.events
    entry.exact = entry.exact && row.first_height >= fromHeight
    entry.assets.push({ asset: row.asset, kind: row.kind, crossings: row.events, amount_raw_sum: row.amount_raw_sum })
    byWallet.set(row.wallet, entry)
  }
  return [...byWallet.entries()]
    .map(([address, entry]) => ({
      address,
      crossings: entry.crossings,
      basis: (entry.exact ? 'exact' : 'at_most') as WalletBasis,
      assets: entry.assets.sort((a, b) => b.crossings - a.crossings || a.asset.localeCompare(b.asset) || a.kind.localeCompare(b.kind)),
    }))
    .sort((a, b) => b.crossings - a.crossings || a.address.localeCompare(b.address))
    .slice(0, limit)
}

/** True when the wallet read returned fewer rows than it asked for: no wallet was cut off. */
export const isComplete = (rowsRead: number): boolean => rowsRead < WALLET_ROWS_READ

// ---------------------------------------------------------------- the hint

const CLOSE_EMPTY =
  'Do not call again with other days or the other direction, and do not rank by hand.'

function hintFor(result: Omit<AmlBridgeTopWalletsResult, 'hint'>): string {
  const { direction, window } = result
  const span = `from about ${window.from_about_utc} (block ${window.from_height}) through today so far`
  const moved = direction === 'arrivals' ? 'received tokens from' : 'sent tokens out through'
  if (!result.picked) {
    return (
      `${ANSWER_HINT} Say: the graph shows no bridge crossing in the window (${direction}), ${span}. ` +
      `That is the answer for this window. ${CLOSE_EMPTY}`
    )
  }
  const bridge =
    `the bridge endpoint ${result.picked.endpoint}` +
    (result.picked.remote_network ? ` to ${result.picked.remote_network}` : '')
  if (result.wallets.length === 0) {
    return (
      `${ANSWER_HINT} Say: no wallet ${moved} ${bridge} in the window, ${span}. ` +
      `That is the answer for this window. ${CLOSE_EMPTY}`
    )
  }
  const parts = [
    `${ANSWER_HINT} List the wallets that ${moved} ${bridge}, ${span}, in this order, each address in full with its crossings.`,
  ]
  if (result.picked.picked_by === 'busiest') {
    parts.push('No bridge was named: say this is the busiest bridge endpoint of the window, and name the others in endpoints in one line.')
  }
  parts.push(
    'A bridge crossing has no price: say "crossings", and give an amount only as token base units of its asset, or not at all. Never say USD.'
  )
  if (result.wallets.some((w) => w.basis === 'at_most')) {
    parts.push('basis at_most: the wallet used this bridge before the window too, so its crossings are a lifetime count: say "at most".')
  }
  parts.push(
    result.complete
      ? 'The list is complete for the window.'
      : `complete is false: the read stopped at ${WALLET_ROWS_READ} links, so a wallet may be missing; say so in one line.`
  )
  parts.push('Do not rank again with graph_query.')
  return parts.join(' ')
}

// ---------------------------------------------------------------- the shell

function errorResult(text: string): AmlBridgeTopWalletsToolResult {
  return { content: [{ type: 'text', text }], isError: true }
}

function textResult(structured: AmlBridgeTopWalletsResult): AmlBridgeTopWalletsToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(structured, null, 2) }],
    structuredContent: structured as unknown as Record<string, unknown>,
    isError: false,
  }
}

const NOT_AN_ANSWER = 'This is not "no bridge crossing": send the same call again once.'

/** The rows of a graph_query answer, or the reason it gave none. */
function rowsOfQuery(answer: GraphAnswer): { rows: Array<Record<string, unknown>> } | { failure: string } {
  const facts = isRecord(answer.structuredContent) ? answer.structuredContent.facts : undefined
  const query = isRecord(facts) ? facts.query : undefined
  const results = isRecord(query) ? query.results : undefined
  if (answer.isError !== true && Array.isArray(results)) return { rows: results.filter(isRecord) }
  return { failure: refusalOf(answer).text }
}

/** One graph_query, its rows or the text of its failure. */
async function read(
  deps: BridgeTopWalletsDependencies,
  network: string,
  query: string
): Promise<{ rows: Array<Record<string, unknown>> } | { failure: string }> {
  try {
    return rowsOfQuery(await deps.graphQuery({ network, query }))
  } catch (err) {
    return { failure: deps.describeFailure(err) }
  }
}

/** aml_bridge_top_wallets. Every argument is checked before a read is sent. */
export async function handleAmlBridgeTopWallets(
  args: unknown,
  deps: BridgeTopWalletsDependencies
): Promise<AmlBridgeTopWalletsToolResult> {
  const parsed = parseBridgeTopWalletsArgs(args)
  if ('error' in parsed) return errorResult(parsed.error)
  const { network, direction, days, limit } = parsed.input
  const nowMs = (deps.now?.() ?? new Date()).getTime()

  const unavailable = await deps.unavailable?.()
  if (unavailable) {
    return errorResult(`No bridge read was sent: ${unavailable} There is no answer yet, which is not "no bridge crossing": try again later.`)
  }

  // 1. The window start as a block height: the head, then one block a guess back.
  const headRead = await read(deps, network, HEAD_QUERY)
  if ('failure' in headRead) return errorResult(`The bridge read failed: ${headRead.failure} ${NOT_AN_ANSWER}`)
  const head = pointOf(headRead.rows[0])
  if (!head) return errorResult(`The bridge read failed: the chain head gave no height and time. ${NOT_AN_ANSWER}`)
  const guessAt = guessHeight(head.height, days)
  const guessRead = await read(deps, network, blockQuery(guessAt))
  const guess = 'rows' in guessRead ? pointOf(guessRead.rows[0]) : null
  const fromHeight = windowStartHeight(head, guess, guessAt, windowStartMs(nowMs, days))
  const window = windowOf(nowMs, days, fromHeight)

  // 2. The endpoint: the caller's, or the busiest of the window.
  let picked: AmlBridgeTopWalletsResult['picked']
  let endpoints: BridgeEndpoint[] | undefined
  if (parsed.input.endpoint !== null) {
    picked = { endpoint: parsed.input.endpoint, remote_network: parsed.input.remote_network, picked_by: 'caller' }
  } else {
    const endpointRead = await read(deps, network, endpointsQuery(direction, fromHeight))
    if ('failure' in endpointRead) return errorResult(`The bridge read failed: ${endpointRead.failure} ${NOT_AN_ANSWER}`)
    endpoints = groupEndpoints(endpointRead.rows).slice(0, ENDPOINTS_SHOWN)
    const busiest = endpoints[0]
    picked = busiest ? { endpoint: busiest.endpoint, remote_network: busiest.remote_network, picked_by: 'busiest' } : null
  }

  // 3. The wallets of the endpoint, ranked by crossings.
  let wallets: BridgeWallet[] = []
  let rowsRead = 0
  if (picked) {
    const remote = picked.remote_network !== null && REMOTE_NETWORK.test(picked.remote_network) ? picked.remote_network : null
    const walletRead = await read(deps, network, walletsQuery(direction, picked.endpoint, remote, fromHeight))
    if ('failure' in walletRead) return errorResult(`The bridge read failed: ${walletRead.failure} ${NOT_AN_ANSWER}`)
    rowsRead = walletRead.rows.length
    const rows = walletRead.rows.map(walletRowOf).filter((row): row is WalletRow => row !== null)
    wallets = rankWallets(rows, fromHeight, limit)
  }

  const result: Omit<AmlBridgeTopWalletsResult, 'hint'> = {
    schema: AML_BRIDGE_TOP_WALLETS_SCHEMA,
    tool: AML_BRIDGE_TOP_WALLETS_TOOL,
    network,
    direction,
    window,
    picked,
    ...(endpoints ? { endpoints } : {}),
    wallets,
    rows_read: rowsRead,
    complete: isComplete(rowsRead),
  }
  return textResult({ ...result, hint: hintFor(result) })
}
