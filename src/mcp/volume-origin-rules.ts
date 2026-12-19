/**
 * The rule set of trade_evm_volume_origin, `volume-origin@v1`: pure and synchronous.
 *
 * Two functions and their types, no read, no clock:
 *
 *   resolve()  what the user wrote ($PONS, PONS or a 0x contract) and the
 *              Asset rows of its symbol become one token, or a stop with the
 *              candidates: exactly one verified contract, else the oldest
 *              contract traded in the window, else no volume;
 *   decide()   the rows the shell read become the answer: the kind of each of
 *              the 50 biggest wallets by the first rule that matches, the
 *              shares, growth, concentration, net flow and liquidity cycling.
 *
 * Sums before limits: every total and every share denominator comes from a
 * full sum the graph server made (TokenWindow, TokenDay, one liquidity sum).
 * A list only names wallets. The only rows added up here are the named
 * wallets inside a kind, the named cyclers, and the full day rows of a week.
 * `tail` is the total minus the classified wallets, never a count of what a
 * list left out.
 *
 * The tool states, the host judges: no word for the whole token here.
 */

export const TRADE_VOLUME_ORIGIN_SCHEMA = 'chain-insights.trade-volume-origin.v1' as const
export const VOLUME_ORIGIN_RULES = 'volume-origin@v1' as const

/** The thresholds of volume-origin@v1. A change is a new version, never an edit in place. */
export const RULES_V1 = Object.freeze({
  /** The biggest wallets by volume that get a kind; every other wallet is tail. */
  classified_wallets: 50,
  /** The biggest plain wallets whose first payer is read. */
  first_payer_wallets: 20,
  /** Wallets that share one behaviour_group or one first payer to make a farm. */
  farm_members: 3,
  round_trip_min_swaps: 20,
  /** Bought and sold within this share of the larger side. */
  round_trip_band: 0.1,
  /** Swaps per active day, on average. */
  high_frequency_swaps_per_day: 100,
  /** Liquidity removed within this share of the liquidity added. */
  cycling_band: 0.1,
  /** Add and remove events of one party at one pool. */
  cycling_min_events: 50,
  /** The pools whose adders and removers are read. */
  pools: 10,
  /** The named wallets of a kind, and the other candidates of a ticker. */
  named: 3,
  /** The candidates of a ticker with no verified contract whose trades are counted. */
  oldest_candidates: 20,
  /** The verified contracts of one symbol whose trades are counted. */
  verified_candidates: 20,
  /** The share of the verified contracts' combined swaps the busiest must hold to be picked. */
  verified_busiest_share: 0.9,
})

export const FARM_BEHAVIOUR_KINDS: readonly string[] = ['SWAP_BOT_FARM_WALLET', 'WALLET_FARM_CONTROLLER']
export const RING_BEHAVIOUR_KIND = 'VOLUME_RING_HUB'
export const BOT_BEHAVIOUR_KIND = 'DEX_TRADER_BOT'

export const KINDS = [
  'contract_trader',
  'bot_farm',
  'volume_ring',
  'round_trip',
  'high_frequency',
  'spread',
  'tail',
] as const
export type Kind = (typeof KINDS)[number]
export type ResolvedBy = 'given_address' | 'verified' | 'verified_busiest' | 'oldest_traded'
export type StopReason = 'several_verified' | 'none_traded' | 'no_contract' | 'lookup_not_served'

// ---------------------------------------------------------------- the input

const ADDRESS_FORM = /^0x[0-9a-fA-F]{40}$/
const SYMBOL_FORM = /^[A-Za-z0-9]{1,20}$/

export type TokenInput =
  | { form: 'address'; written: string; address: string }
  | { form: 'symbol'; written: string; symbol: string }

/** What the user wrote, validated once: a 0x contract, or a ticker of 1 to 20 letters and digits (a leading $ dropped). */
export function parseTokenInput(raw: unknown): TokenInput | { error: string } {
  const written = typeof raw === 'string' ? raw.trim() : ''
  if (ADDRESS_FORM.test(written)) return { form: 'address', written, address: written.toLowerCase() }
  if (/^0x[0-9a-fA-F]*$/.test(written)) {
    return {
      error: `invalid_address: ${written} is not a full contract: 0x plus 40 hex characters. Ask the user for the whole address, or pass the ticker.`,
    }
  }
  const symbol = written.startsWith('$') ? written.slice(1) : written
  if (SYMBOL_FORM.test(symbol)) return { form: 'symbol', written, symbol }
  return {
    error:
      'invalid_token: token is required: the ticker as the user wrote it ($PONS or PONS, 1 to 20 letters and digits) ' +
      'or the token contract, 0x plus 40 hex characters.',
  }
}

/** How far back as_of may pin a window. */
export const AS_OF_MAX_DAYS_BACK = 365

/**
 * The optional as_of, validated once: a UTC day YYYY-MM-DD, not after today
 * and at most 365 days back. Absent means the latest 30 days.
 */
export function parseAsOf(raw: unknown, today: string): { as_of: string | null } | { error: string } {
  if (raw === undefined || raw === null) return { as_of: null }
  const text = typeof raw === 'string' ? raw.trim() : ''
  const valid =
    /^\d{4}-\d{2}-\d{2}$/.test(text) &&
    !Number.isNaN(Date.parse(`${text}T00:00:00Z`)) &&
    new Date(`${text}T00:00:00Z`).toISOString().slice(0, 10) === text
  if (!valid) {
    return { error: 'invalid_as_of: as_of is a UTC day, YYYY-MM-DD, such as 2026-11-29. Leave it out for the latest 30 days.' }
  }
  if (text > today) return { error: `invalid_as_of: ${text} is in the future; the latest day is ${today}.` }
  if (text < daysBefore(today, AS_OF_MAX_DAYS_BACK)) {
    return { error: `invalid_as_of: ${text} is more than ${AS_OF_MAX_DAYS_BACK} days back; the earliest day is ${daysBefore(today, AS_OF_MAX_DAYS_BACK)}.` }
  }
  return { as_of: text }
}

// ---------------------------------------------------------------- resolve()

/** One Asset row of a symbol, in the server's order: verified first, then oldest first. */
export interface AssetRow {
  contract: string
  symbol: string | null
  verified: boolean
  /** Who verified it: comma-joined sources such as coingecko, uniswap, rhj_assets or dex_pools. */
  verification_source: string | null
  first_seen_utc: string | null
}

export interface Candidate {
  contract: string
  symbol: string | null
  verified: boolean
  verification_source: string | null
  first_seen_utc: string | null
  /** Swaps in the window; null when not counted. */
  swaps_30d: number | null
}

export interface Resolution {
  /** As the user wrote it. */
  input: string
  resolved_by: ResolvedBy | null
  symbol: string | null
  /** The verification source of the contract read; null when it is not verified, or none was read. */
  verification_source: string | null
  /** Contracts that carry the symbol, counted by the server; null when unknown. */
  contracts_with_symbol: number | null
  /** True when an address was given and a verified token with the same symbol is another contract. */
  copy_of_verified: boolean
  /** Other contracts of the symbol, busiest first when counted, full addresses: at most 3, or every other verified one when resolved_by is verified_busiest. */
  others: Candidate[]
  /** Set when no token was chosen: there is no volume in the answer. */
  stopped: StopReason | null
  /** With a stop: the contracts to ask about. */
  candidates: Candidate[]
}

export interface ResolveInput {
  input: TokenInput
  /** The Asset rows of the symbol; null when the lookup was not served. */
  assets: AssetRow[] | null
  contracts_with_symbol: number | null
  /** Swaps in the window of the oldest candidates, once counted. */
  swaps?: ReadonlyMap<string, number | null>
}

export type Resolved =
  | { step: 'read'; token: string; resolution: Resolution }
  | { step: 'count_trades'; contracts: string[] }
  | { step: 'stop'; resolution: Resolution }

/** The sources that list a token: a verification by one of them is a listing, not only a price from pools. */
export const LISTING_SOURCES: readonly string[] = ['coingecko', 'uniswap', 'rhj_assets']

/** True when the verification names a listing source (coingecko, uniswap or rhj_assets), in any order. */
export function isListed(row: Pick<AssetRow, 'verified' | 'verification_source'>): boolean {
  if (!row.verified || !row.verification_source) return false
  return row.verification_source
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .some((part) => LISTING_SOURCES.includes(part))
}

/**
 * The verified contracts resolve() trusts: the listed ones when any exist,
 * else the ones verified by DEX pools alone (priced from pools, which proves
 * no origin). Server order is kept.
 */
export function trustedVerified(rows: readonly AssetRow[]): AssetRow[] {
  const verified = rows.filter((row) => row.verified)
  const listed = verified.filter(isListed)
  return listed.length > 0 ? listed : verified
}

const candidateOf = (row: AssetRow, swaps: number | null = null): Candidate => ({
  contract: row.contract,
  symbol: row.symbol,
  verified: row.verified,
  verification_source: row.verification_source,
  first_seen_utc: row.first_seen_utc,
  swaps_30d: swaps,
})

/** Busiest first; uncounted last; ties keep the server's order. */
function busiestFirst(candidates: Candidate[]): Candidate[] {
  return candidates
    .map((candidate, at) => ({ candidate, at }))
    .sort((a, b) => (b.candidate.swaps_30d ?? -1) - (a.candidate.swaps_30d ?? -1) || a.at - b.at)
    .map(({ candidate }) => candidate)
}

/**
 * The token to read. "Verified" means trustedVerified(): the listed contracts
 * when any exist, else those verified by DEX pools alone.
 * A symbol: exactly one verified contract; two or more, the busiest when it
 * made 90 % of their swaps; with none, the
 * oldest contract traded in the window (asks for the trades of the oldest 20
 * first); with two or more verified, or none traded, a stop. An address is
 * read as given, and copy_of_verified says when a verified token with the
 * same symbol is another contract.
 */
export function resolve(input: ResolveInput): Resolved {
  const { assets, contracts_with_symbol: count } = input
  const base = {
    input: input.input.written,
    contracts_with_symbol: count,
    copy_of_verified: false,
    verification_source: null,
    others: [] as Candidate[],
    stopped: null,
    candidates: [] as Candidate[],
  }
  if (input.input.form === 'address') {
    const address = input.input.address
    const rows = assets ?? []
    const own = rows.find((row) => row.contract === address)
    const trusted = trustedVerified(rows)
    const verifiedOthers = trusted.filter((row) => row.contract !== address)
    const others = [
      ...verifiedOthers,
      ...rows.filter((row) => !trusted.includes(row) && row.contract !== address),
    ]
    return {
      step: 'read',
      token: address,
      resolution: {
        ...base,
        resolved_by: 'given_address',
        symbol: own?.symbol ?? rows[0]?.symbol ?? null,
        verification_source: own?.verification_source ?? null,
        copy_of_verified: (own === undefined || !trusted.includes(own)) && verifiedOthers.length > 0,
        others: others.slice(0, RULES_V1.named).map((row) => candidateOf(row)),
      },
    }
  }

  const symbol = input.input.symbol
  if (assets === null) {
    return { step: 'stop', resolution: { ...base, resolved_by: null, symbol, stopped: 'lookup_not_served' } }
  }
  if (assets.length === 0) {
    return { step: 'stop', resolution: { ...base, resolved_by: null, symbol, stopped: 'no_contract' } }
  }
  const verified = trustedVerified(assets)
  if (verified.length >= 2) {
    // Several verified: the busiest is picked only when it holds 90 % or more of their swaps.
    const counted = verified.slice(0, RULES_V1.verified_candidates)
    if (!input.swaps) return { step: 'count_trades', contracts: counted.map((row) => row.contract) }
    const ranked = busiestFirst(counted.map((row) => candidateOf(row, input.swaps!.get(row.contract) ?? null)))
    const stop: Resolved = {
      step: 'stop',
      resolution: {
        ...base,
        resolved_by: null,
        symbol: verified[0]!.symbol ?? symbol,
        stopped: 'several_verified',
        candidates: ranked,
      },
    }
    // A verified contract not counted, or past the 20 counted, could be the busiest: never pick then.
    if (verified.length > counted.length || ranked.some((c) => c.swaps_30d === null)) return stop
    const combined = ranked.reduce((n, c) => n + (c.swaps_30d ?? 0), 0)
    const busiest = ranked[0]!
    if (combined === 0 || (busiest.swaps_30d ?? 0) < RULES_V1.verified_busiest_share * combined) return stop
    return {
      step: 'read',
      token: busiest.contract,
      resolution: {
        ...base,
        resolved_by: 'verified_busiest',
        symbol: busiest.symbol ?? symbol,
        verification_source: busiest.verification_source,
        others: ranked.slice(1),
      },
    }
  }
  if (verified.length === 1) {
    const chosen = verified[0]!
    return {
      step: 'read',
      token: chosen.contract,
      resolution: {
        ...base,
        resolved_by: 'verified',
        symbol: chosen.symbol ?? symbol,
        verification_source: chosen.verification_source,
        others: assets
          .filter((row) => row.contract !== chosen.contract)
          .slice(0, RULES_V1.named)
          .map((row) => candidateOf(row)),
      },
    }
  }

  // No verified contract: the oldest one traded in the window.
  const oldest = assets.slice(0, RULES_V1.oldest_candidates)
  if (!input.swaps) return { step: 'count_trades', contracts: oldest.map((row) => row.contract) }
  const counted = oldest.map((row) => candidateOf(row, input.swaps!.get(row.contract) ?? null))
  const chosen = counted.find((candidate) => (candidate.swaps_30d ?? 0) > 0)
  if (!chosen) {
    return {
      step: 'stop',
      resolution: {
        ...base,
        resolved_by: null,
        symbol: oldest[0]!.symbol ?? symbol,
        stopped: 'none_traded',
        candidates: counted,
      },
    }
  }
  return {
    step: 'read',
    token: chosen.contract,
    resolution: {
      ...base,
      resolved_by: 'oldest_traded',
      symbol: chosen.symbol ?? symbol,
      verification_source: chosen.verification_source,
      others: busiestFirst(counted.filter((c) => c.contract !== chosen.contract)).slice(
        0,
        RULES_V1.named
      ),
    },
  }
}

// ---------------------------------------------------------------- decide()

/** TokenWindow: one row, every swap of the window. */
export interface WindowRow {
  swaps: number
  wallets: number
  bought_usd: number | null
  sold_usd: number | null
  unpriced_swaps: number
  wallets_7d: number | null
  wallets_prior_7d: number | null
  new_wallets_7d: number | null
  /** The first and the last UTC day of the window, as the server fixed it; null when not served. */
  from_date: string | null
  to_date: string | null
  /** The last closed day of the server, YYYY-MM-DD; null when the server names none (an older server, or no day closed yet). */
  sealed_through: string | null
}

/** A closed day is summed in full and will not change; an open day is still being written (today so far). */
export type DayState = 'closed' | 'open'

/** TokenDay: one row per UTC day, each summed in full. */
/** The share of the open days that may change between the day read and the window read. */
export const OPEN_DAY_DRIFT = 0.02

export interface DayRow {
  date: string
  swaps: number
  wallets: number
  bought_usd: number | null
  sold_usd: number | null
  net_usd: number | null
  unpriced_swaps: number
  price_usd: number | null
  /** As the server marked the day; null when it marks none. */
  day_state: DayState | null
}

/** TokenWallet, TokenNetBuyer, TokenNetSeller: one wallet summed over the whole window. */
export interface WalletRow {
  address: string
  swaps: number
  /** Days with a swap. */
  days: number
  bought_usd: number | null
  sold_usd: number | null
  net_usd: number | null
}

/** What the graph says of one wallet. */
export interface WalletNode {
  address: string
  /** A contract, or :SelfTrader. */
  contract: boolean
  self_trader: boolean
  behaviour_kind: string | null
  behaviour_group: string | null
}

/** The wallet that paid a wallet first, and whether it is an exchange, a pool or a protocol. */
export interface FirstPayer {
  payer: string
  service: boolean
}

/** One party of one pool, this token's side, lifetime. */
export interface PoolParty {
  pool: string
  address: string
  usd: number | null
  events: number
}

export interface NotRead {
  part: string
  code: string
  reason: string
  pool?: string
}

/** The refusals of a read too big for the server's limits: the same call meets the same limit. */
export const WINDOW_LIMIT_CODES: readonly string[] = ['facts_query_memory_limit', 'facts_query_cpu_limit']

export const ONE_WINDOW_TEXT = 'this token could not be read in one window'

/**
 * A part that was not read. A refusal for the server's memory or CPU limit
 * says the token could not be read in one window, with the server's words;
 * any other refusal keeps its reason.
 */
export function notReadPart(part: string, refusal: { code: string; reason: string }, pool?: string): NotRead {
  const reason = WINDOW_LIMIT_CODES.includes(refusal.code)
    ? `${ONE_WINDOW_TEXT}: ${refusal.reason}`
    : refusal.reason
  return { part, code: refusal.code, reason, ...(pool ? { pool } : {}) }
}

export interface DecideInput {
  network: string
  token: string
  resolution: Resolution
  /** Today's UTC date, YYYY-MM-DD. */
  today: string
  now_utc: string
  /** The day the window ends on when pinned; null for the latest 30 days. */
  as_of: string | null
  window: WindowRow
  /** null when the day read did not answer. */
  days: DayRow[] | null
  /** The 50 biggest by volume; null when not read. */
  wallets: WalletRow[] | null
  net_buyers: WalletRow[] | null
  net_sellers: WalletRow[] | null
  /** The nodes read, by address. A wallet missing here was not read. */
  nodes: ReadonlyMap<string, WalletNode>
  /** The first payers read, by wallet. */
  first_payers: ReadonlyMap<string, FirstPayer>
  /** The full liquidity sums of the token, lifetime; null when not read. */
  liquidity: { added_usd: number | null; removed_usd: number | null } | null
  adders: PoolParty[]
  removers: PoolParty[]
  not_read: NotRead[]
}

export interface Window {
  from_utc: string
  to_utc: string
  /** The day the window was pinned to; null for the latest 30 days. */
  as_of: string | null
  swaps: number
  wallets: number
  volume_usd: number | null
  unpriced_swaps: number
  /** The last closed day: every day through it is summed in full. Absent when the server names none. */
  closed_through?: string
  /** The days of the window after closed_through, still being written; the last is today so far. Absent with closed_through. */
  open_days?: string[]
  /** Which days are closed and which are so far, in one sentence. Absent with closed_through. */
  days_note?: string
}

export interface Wallet {
  address: string
  volume_usd: number | null
  bought_usd: number | null
  sold_usd: number | null
  swaps: number
}

export interface KindShare {
  kind: Kind
  /** null when the window holds no priced volume. */
  volume_share: number | null
  swap_share: number | null
  wallets: number
  biggest: Wallet[]
}

export interface Week {
  from_date: string
  to_date: string
  swaps: number
  volume_usd: number | null
  net_usd: number | null
  wallets: number | null
}

export interface Growth {
  last_7_days: Week
  prior_7_days: Week
  volume_change: number | null
  wallets_change: number | null
  new_wallets_share: number | null
  price_change: number | null
}

export interface Concentration {
  top_10_volume_share: number | null
  top_50_volume_share: number | null
}

export interface CyclingParty {
  address: string
  pool: string
  added_usd: number | null
  removed_usd: number | null
  events: number
}

export interface LiquidityCycling {
  scope: 'lifetime'
  /** Liquidity added by the cycling parties, of every liquidity added to the token; null when not read or unpriced. */
  cycled_share: number | null
  biggest: CyclingParty[]
}

export interface DayFlow {
  date: string
  swaps: number
  bought_usd: number | null
  sold_usd: number | null
  net_usd: number | null
  price_usd: number | null
  /** closed: summed in full; open: so far. Absent when the server marks none. */
  day_state?: DayState
}

export interface FlowWallet {
  address: string
  bought_usd: number | null
  sold_usd: number | null
  net_usd: number | null
  swaps: number
  /** The kind by the same rules; null when the wallet's node was not read. */
  kind: Kind | null
  /** True when the wallet is one of the 50 biggest by volume, counted in mix. */
  in_top_50: boolean
}

export interface NetFlow {
  days: DayFlow[]
  net_7d: number | null
  net_30d: number | null
  net_buyers: FlowWallet[]
  net_sellers: FlowWallet[]
}

export interface Totals {
  swaps: number
  wallets: number
  volume_usd: number | null
  net_usd: number | null
  liquidity_added_usd: number | null
  liquidity_removed_usd: number | null
  source: string
}

export interface TradeVolumeOriginResult {
  schema: typeof TRADE_VOLUME_ORIGIN_SCHEMA
  network: string
  /** The contract read; null when the resolution stopped. */
  token: string | null
  resolution: Resolution
  rules: typeof VOLUME_ORIGIN_RULES
  window: Window | null
  mix: KindShare[]
  growth: Growth | null
  concentration: Concentration | null
  liquidity: LiquidityCycling | null
  net_flow: NetFlow | null
  totals: Totals | null
  not_read: NotRead[]
}

export const TOTALS_SOURCE =
  'full sums over every swap of the window (TokenWindow, TokenDay) and one sum over every liquidity link of the token; never a sum of listed rows'

/** YYYY-MM-DD, days after a YYYY-MM-DD date. */
function daysAfter(date: string, days: number): string {
  return daysBefore(date, -days)
}

/**
 * Which days of a window are closed and which are so far. Null when the
 * server names no closed day: an older server says nothing extra.
 */
export function dayStates(
  sealedThrough: string | null,
  fromDate: string,
  lastDay: string,
  today: string
): { closed_through: string; open_days: string[]; days_note: string } | null {
  if (sealedThrough === null) return null
  const open: string[] = []
  for (let day = sealedThrough < fromDate ? fromDate : daysAfter(sealedThrough, 1); day <= lastDay; day = daysAfter(day, 1)) {
    open.push(day)
  }
  if (open.length === 0) {
    return {
      closed_through: sealedThrough,
      open_days: open,
      days_note: `Every day of the window is closed and summed in full (closed days run through ${sealedThrough}).`,
    }
  }
  const last = open.at(-1)!
  const span = (days: string[]): string =>
    days.length === 1 ? `${days[0]} is not closed yet` : `${days[0]} to ${days.at(-1)} are not closed yet`
  const rest =
    last === today
      ? `${last} is today so far, not a full day${open.length > 1 ? `; ${span(open.slice(0, -1))}` : ''}`
      : span(open)
  return {
    closed_through: sealedThrough,
    open_days: open,
    days_note: `Closed days run through ${sealedThrough}, each summed in full; ${rest}.`,
  }
}

/** The answer of a resolution that stopped: candidates, no volume. */
export function stoppedResult(network: string, resolution: Resolution, notRead: NotRead[] = []): TradeVolumeOriginResult {
  return {
    schema: TRADE_VOLUME_ORIGIN_SCHEMA,
    network,
    token: null,
    resolution,
    rules: VOLUME_ORIGIN_RULES,
    window: null,
    mix: [],
    growth: null,
    concentration: null,
    liquidity: null,
    net_flow: null,
    totals: null,
    not_read: notRead,
  }
}

/**
 * The answer when the window sum itself was refused for the server's memory
 * or CPU limit: the token is named, no volume is shown, and not_read says the
 * token could not be read in one window. Never "no volume".
 */
export function unreadResult(
  network: string,
  token: string,
  resolution: Resolution,
  notRead: NotRead[]
): TradeVolumeOriginResult {
  return { ...stoppedResult(network, resolution, notRead), token }
}

const round = (value: number, places = 4): number => {
  const factor = 10 ** places
  return Math.round(value * factor) / factor
}
const usdRound = (value: number | null): number | null => (value === null ? null : round(value, 2))
const sumOrNull = (values: Array<number | null>): number | null => {
  const known = values.filter((value): value is number => value !== null)
  return known.length === 0 ? null : known.reduce((a, b) => a + b, 0)
}
const ratio = (part: number | null, whole: number | null): number | null =>
  part === null || whole === null || whole === 0 ? null : part / whole
const change = (now: number | null, before: number | null): number | null =>
  now === null || before === null || before === 0 ? null : round(now / before - 1)

/** A wallet's volume: the token it bought and sold, in USD; null when neither side is priced. */
export const volumeOf = (row: WalletRow): number | null =>
  row.bought_usd === null && row.sold_usd === null ? null : (row.bought_usd ?? 0) + (row.sold_usd ?? 0)

/** YYYY-MM-DD, days before a YYYY-MM-DD date. */
export function daysBefore(date: string, days: number): string {
  const at = Date.parse(`${date}T00:00:00Z`)
  return new Date(at - days * 86_400_000).toISOString().slice(0, 10)
}

/** The wallets whose first payer is read: the 20 biggest whose node was read and that are no contract. */
export function firstPayerWallets(
  wallets: readonly WalletRow[],
  nodes: ReadonlyMap<string, WalletNode>
): string[] {
  return byVolume(wallets)
    .slice(0, RULES_V1.classified_wallets)
    .filter((row) => {
      const node = nodes.get(row.address)
      return node !== undefined && !node.contract && !node.self_trader
    })
    .slice(0, RULES_V1.first_payer_wallets)
    .map((row) => row.address)
}

function byVolume(wallets: readonly WalletRow[]): WalletRow[] {
  return wallets
    .map((row, at) => ({ row, at }))
    .sort((a, b) => (volumeOf(b.row) ?? -1) - (volumeOf(a.row) ?? -1) || a.at - b.at)
    .map(({ row }) => row)
}

/** The farms of the classified wallets: a behaviour_group or a first payer (no exchange, pool or protocol) shared by 3 or more. */
export interface Farms {
  groups: ReadonlySet<string>
  payers: ReadonlySet<string>
}

export function farmsOf(
  classified: readonly WalletRow[],
  nodes: ReadonlyMap<string, WalletNode>,
  firstPayers: ReadonlyMap<string, FirstPayer>
): Farms {
  const count = (keys: Array<string | null>) => {
    const counts = new Map<string, number>()
    for (const key of keys) if (key) counts.set(key, (counts.get(key) ?? 0) + 1)
    return new Set([...counts].filter(([, n]) => n >= RULES_V1.farm_members).map(([key]) => key))
  }
  return {
    groups: count(classified.map((row) => nodes.get(row.address)?.behaviour_group ?? null)),
    payers: count(
      classified.map((row) => {
        const payer = firstPayers.get(row.address)
        return payer && !payer.service ? payer.payer : null
      })
    ),
  }
}

/** The kind of one wallet: the first rule of volume-origin@v1 that matches. */
export function kindOf(
  row: WalletRow,
  node: WalletNode,
  farms: Farms,
  firstPayer: FirstPayer | undefined
): Exclude<Kind, 'tail'> {
  if (node.contract || node.self_trader) return 'contract_trader'
  if (
    (node.behaviour_kind !== null && FARM_BEHAVIOUR_KINDS.includes(node.behaviour_kind)) ||
    (node.behaviour_group !== null && farms.groups.has(node.behaviour_group)) ||
    (firstPayer !== undefined && !firstPayer.service && farms.payers.has(firstPayer.payer))
  )
    return 'bot_farm'
  if (node.behaviour_kind === RING_BEHAVIOUR_KIND) return 'volume_ring'
  const bought = row.bought_usd ?? 0
  const sold = row.sold_usd ?? 0
  const larger = Math.max(bought, sold)
  if (
    row.swaps >= RULES_V1.round_trip_min_swaps &&
    larger > 0 &&
    Math.abs(bought - sold) <= RULES_V1.round_trip_band * larger
  )
    return 'round_trip'
  if (
    node.behaviour_kind === BOT_BEHAVIOUR_KIND ||
    row.swaps / Math.max(row.days, 1) >= RULES_V1.high_frequency_swaps_per_day
  )
    return 'high_frequency'
  return 'spread'
}

const walletOf = (row: WalletRow): Wallet => ({
  address: row.address,
  volume_usd: usdRound(volumeOf(row)),
  bought_usd: usdRound(row.bought_usd),
  sold_usd: usdRound(row.sold_usd),
  swaps: row.swaps,
})

function weekOf(days: readonly DayRow[], from: string, to: string, wallets: number | null): Week {
  const inside = days.filter((day) => day.date >= from && day.date <= to)
  const volume = sumOrNull(
    inside.map((day) =>
      day.bought_usd === null && day.sold_usd === null ? null : (day.bought_usd ?? 0) + (day.sold_usd ?? 0)
    )
  )
  return {
    from_date: from,
    to_date: to,
    swaps: inside.reduce((n, day) => n + day.swaps, 0),
    volume_usd: usdRound(volume),
    net_usd: usdRound(sumOrNull(inside.map((day) => day.net_usd))),
    wallets,
  }
}

const lastPrice = (days: readonly DayRow[], from: string, to: string): number | null =>
  [...days]
    .filter((day) => day.date >= from && day.date <= to && day.price_usd !== null && day.price_usd > 0)
    .sort((a, b) => a.date.localeCompare(b.date))
    .at(-1)?.price_usd ?? null

/** The liquidity parties that add and take back the same liquidity at one pool, biggest first. */
export function cyclersOf(adders: readonly PoolParty[], removers: readonly PoolParty[]): CyclingParty[] {
  const removed = new Map(removers.map((party) => [`${party.pool}|${party.address}`, party]))
  const cyclers: CyclingParty[] = []
  for (const adder of adders) {
    const remover = removed.get(`${adder.pool}|${adder.address}`)
    if (!remover || adder.usd === null || adder.usd <= 0 || remover.usd === null) continue
    const events = adder.events + remover.events
    if (events < RULES_V1.cycling_min_events) continue
    if (Math.abs(remover.usd - adder.usd) > RULES_V1.cycling_band * adder.usd) continue
    cyclers.push({
      address: adder.address,
      pool: adder.pool,
      added_usd: adder.usd,
      removed_usd: remover.usd,
      events,
    })
  }
  return cyclers.sort((a, b) => (b.added_usd ?? 0) - (a.added_usd ?? 0))
}

/** The answer, from the rows the shell read. Pure. */
export function decide(input: DecideInput): TradeVolumeOriginResult {
  const { window: w } = input
  // The window's last day: the server's, else the pinned day, else today. Growth counts back from it.
  const today = w.to_date ?? input.as_of ?? input.today
  const lastDayIsToday = today === input.today
  const notRead = [...input.not_read]
  const volume = w.bought_usd === null && w.sold_usd === null ? null : (w.bought_usd ?? 0) + (w.sold_usd ?? 0)
  const net = w.bought_usd === null && w.sold_usd === null ? null : (w.bought_usd ?? 0) - (w.sold_usd ?? 0)
  const totals: Totals = {
    swaps: w.swaps,
    wallets: w.wallets,
    volume_usd: usdRound(volume),
    net_usd: usdRound(net),
    liquidity_added_usd: usdRound(input.liquidity?.added_usd ?? null),
    liquidity_removed_usd: usdRound(input.liquidity?.removed_usd ?? null),
    source: TOTALS_SOURCE,
  }
  const windowOut: Window = {
    from_utc: `${w.from_date ?? daysBefore(today, 30)}T00:00:00Z`,
    to_utc: lastDayIsToday ? input.now_utc : `${today}T23:59:59Z`,
    as_of: input.as_of,
    swaps: w.swaps,
    wallets: w.wallets,
    volume_usd: totals.volume_usd,
    unpriced_swaps: w.unpriced_swaps,
    ...(dayStates(w.sealed_through, w.from_date ?? daysBefore(today, 30), today, input.today) ?? {}),
  }
  const result: TradeVolumeOriginResult = {
    ...stoppedResult(input.network, input.resolution),
    token: input.token,
    window: windowOut,
    totals,
  }
  if (w.swaps === 0) {
    result.not_read = notRead
    return result
  }

  // The kinds of the 50 biggest wallets.
  const classified = input.wallets ? byVolume(input.wallets).slice(0, RULES_V1.classified_wallets) : []
  const farms = farmsOf(classified, input.nodes, input.first_payers)
  const kinds = new Map<string, Exclude<Kind, 'tail'>>()
  const unread: string[] = []
  for (const row of classified) {
    const node = input.nodes.get(row.address)
    if (!node) {
      unread.push(row.address)
      continue
    }
    kinds.set(row.address, kindOf(row, node, farms, input.first_payers.get(row.address)))
  }
  if (unread.length > 0) {
    notRead.push({
      part: 'wallet_kinds',
      code: 'not_answered',
      reason: `${unread.length} of the ${classified.length} biggest wallets had no node read: they count in tail, never guessed`,
    })
  }

  if (input.wallets) {
    const mix: KindShare[] = []
    let volumeShares = 0
    let swapShares = 0
    let named = 0
    for (const kind of KINDS) {
      if (kind === 'tail') continue
      const rows = classified.filter((row) => kinds.get(row.address) === kind)
      if (rows.length === 0) continue
      const kindVolume = sumOrNull(rows.map(volumeOf))
      const volumeShare = volume === null ? null : round(ratio(kindVolume ?? 0, volume) ?? 0)
      const swapShare = round(ratio(rows.reduce((n, row) => n + row.swaps, 0), w.swaps) ?? 0)
      volumeShares += volumeShare ?? 0
      swapShares += swapShare
      named += rows.length
      mix.push({
        kind,
        volume_share: volumeShare,
        swap_share: swapShare,
        wallets: rows.length,
        biggest: rows.slice(0, RULES_V1.named).map(walletOf),
      })
    }
    mix.push({
      kind: 'tail',
      volume_share: volume === null ? null : round(1 - volumeShares),
      swap_share: round(1 - swapShares),
      wallets: Math.max(w.wallets - named, 0),
      biggest: [],
    })
    result.mix = mix
    result.concentration = {
      top_10_volume_share:
        volume === null ? null : round(ratio(sumOrNull(classified.slice(0, 10).map(volumeOf)) ?? 0, volume) ?? 0),
      top_50_volume_share:
        volume === null ? null : round(ratio(sumOrNull(classified.map(volumeOf)) ?? 0, volume) ?? 0),
    }
  }

  // Growth and the net flow per day.
  const days = input.days ? [...input.days].sort((a, b) => a.date.localeCompare(b.date)) : null
  if (days) {
    const lastFrom = daysBefore(today, 7)
    const priorFrom = daysBefore(today, 14)
    const priorTo = daysBefore(today, 8)
    const last = weekOf(days, lastFrom, today, w.wallets_7d)
    const prior = weekOf(days, priorFrom, priorTo, w.wallets_prior_7d)
    result.growth = {
      last_7_days: last,
      prior_7_days: prior,
      volume_change: change(last.volume_usd, prior.volume_usd),
      wallets_change: change(w.wallets_7d, w.wallets_prior_7d),
      new_wallets_share:
        w.new_wallets_7d === null || !w.wallets_7d ? null : round(w.new_wallets_7d / w.wallets_7d),
      price_change: change(lastPrice(days, lastFrom, today), lastPrice(days, priorFrom, priorTo)),
    }
    const daySwaps = days.reduce((n, day) => n + day.swaps, 0)
    const dayNet = sumOrNull(days.map((day) => day.net_usd))
    // Today is still trading: the day rows and the window are read a few seconds apart, so on
    // a busy token they may differ by the trades of those seconds (WETH, 2026-12-01: 148 of
    // 22.7M swaps). A gap is a fault when it is more than OPEN_DAY_DRIFT of the open days: a
    // missing or doubled day is far more.
    const open = days.filter((day) => day.day_state === 'open' || (day.day_state === null && day.date === today))
    const openSwaps = open.reduce((n, day) => n + day.swaps, 0)
    const openTurnover = open.reduce((n, day) => n + Math.abs(day.bought_usd ?? 0) + Math.abs(day.sold_usd ?? 0), 0)
    const swapGap = Math.abs(daySwaps - w.swaps)
    const netGap = net !== null && dayNet !== null ? Math.abs(dayNet - net) : 0
    if (swapGap > openSwaps * OPEN_DAY_DRIFT || netGap > Math.max(1, openTurnover * OPEN_DAY_DRIFT)) {
      notRead.push({
        part: 'days',
        code: 'sums_differ',
        reason: `the day rows add up to ${daySwaps} swaps and ${usdRound(dayNet)} USD net, the window to ${w.swaps} and ${usdRound(net)}: the totals are the window's`,
      })
    }
  }
  const flowOf = (row: WalletRow): FlowWallet => {
    const top = kinds.get(row.address)
    const node = input.nodes.get(row.address)
    return {
      address: row.address,
      bought_usd: usdRound(row.bought_usd),
      sold_usd: usdRound(row.sold_usd),
      net_usd: usdRound(row.net_usd),
      swaps: row.swaps,
      kind: top ?? (node ? kindOf(row, node, farms, input.first_payers.get(row.address)) : null),
      in_top_50: top !== undefined || unread.includes(row.address),
    }
  }
  result.net_flow = {
    days: (days ?? []).map((day) => ({
      date: day.date,
      swaps: day.swaps,
      bought_usd: usdRound(day.bought_usd),
      sold_usd: usdRound(day.sold_usd),
      net_usd: usdRound(day.net_usd),
      price_usd: day.price_usd,
      ...(day.day_state ? { day_state: day.day_state } : {}),
    })),
    net_7d: days ? weekOf(days, daysBefore(today, 7), today, null).net_usd : null,
    net_30d: totals.net_usd,
    net_buyers: (input.net_buyers ?? []).map(flowOf),
    net_sellers: (input.net_sellers ?? []).map(flowOf),
  }

  // Liquidity cycling, lifetime.
  const cyclers = cyclersOf(input.adders, input.removers)
  const added = input.liquidity?.added_usd ?? null
  result.liquidity = {
    scope: 'lifetime',
    cycled_share:
      input.liquidity === null
        ? null
        : added === null || added === 0
          ? null
          : round(Math.min((sumOrNull(cyclers.map((c) => c.added_usd)) ?? 0) / added, 1)),
    biggest: cyclers.slice(0, RULES_V1.named).map((c) => ({
      ...c,
      added_usd: usdRound(c.added_usd),
      removed_usd: usdRound(c.removed_usd),
    })),
  }
  result.not_read = notRead
  return result
}
