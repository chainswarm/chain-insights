/**
 * The buy check of aml_evm_token_risk: three facts a trader reads before buying a
 * token. Each is a fact a host may cite; none changes the token's risk word.
 *
 *   contract        what the token's code lets its owner do: the USE facts
 *                   Contract read by the token address (capabilities and
 *                   observed). Zero rows means not classified yet, never safe;
 *   liquidity_pull  per pool of the token (the LIQUIDITY_PULL_POOLS biggest that
 *                   have their own address): the first liquidity adder, and the
 *                   share of what it added that it took back out after the
 *                   pool's first trade, with the time of its last removal;
 *   holders         the biggest holders: the USE facts Holder read by the token
 *                   contract. The share of the ten biggest is given only when
 *                   the total supply is known.
 *
 * The liquidity links are lifetime sums per party, pool and asset, with the
 * first and last block. So the share counts every removal of the first adder,
 * and is 0 when its last removal came at or before the pool's first trade.
 *
 * Pure: queries and the parts from rows. No read, no clock.
 */

import { assertReadAddress } from './address-read.js'
import { addressOrNull, numberOrNull, strings, textOrNull } from './row-values.js'

/** The pools a liquidity pull is read for, the biggest first. */
export const LIQUIDITY_PULL_POOLS = 5
/** The rows of the first-adders read, oldest link first. */
export const FIRST_ADDERS_READ_LIMIT = 200
/** The holders read. */
export const HOLDERS_READ_LIMIT = 10

/** What the code lets its owner do, and what the chain shows it did. */
export interface ContractPowers {
  capabilities: string[]
  observed: string[]
  /** False when the Contract read gave no row: not classified yet, never safe. */
  classified: boolean
}

export interface LiquidityPull {
  pool: string
  first_adder: string
  /** What the first adder added of this token, base units as text. */
  added_raw: string | null
  /** What it took back out of this pool, base units as text; "0" when it never removed. */
  removed_raw: string
  /**
   * removed over added, from 0 up (fees may take it above 1). 0 when every
   * removal came at or before the first trade; null when the pool's first
   * trade or the amounts are not known.
   */
  removed_share: number | null
  first_trade_height: number | null
  last_removal_height: number | null
  /** The time of its last removal, when that removal came after the first trade; else null. */
  removed_after_first_trade_utc: string | null
}

export interface Holder {
  address: string
  balance_raw: string
}

export interface HolderShare {
  top: Holder[]
  /** The ten biggest holders' share of the total supply; absent when the supply is not known. */
  top10_share?: number
  /** The lowest block every listed balance is applied through, or null. */
  through_block: number | null
}

/** The Contract read of a token: what its code lets its owner do. */
export function contractPowersQuery(token: string): string {
  assertReadAddress(token)
  return `USE facts MATCH (c:Contract {address: "${token}"}) RETURN c.capabilities AS capabilities, c.observed AS observed`
}

/** The Holder read of a token: its biggest holders. */
export function holdersQuery(token: string): string {
  assertReadAddress(token)
  return (
    `USE facts MATCH (h:Holder {asset_contract: "${token}"}) ` +
    'RETURN h.holder_address AS holder_address, h.balance_raw AS balance_raw, h.applied_through_height AS applied_through_height ' +
    `LIMIT ${HOLDERS_READ_LIMIT}`
  )
}

/** Every adder of the token, oldest link first: the first row of each pool is its first adder. */
export function firstAddersQuery(token: string): string {
  assertReadAddress(token)
  return (
    `USE topology MATCH (a:Address)-[r:ADDED_LIQUIDITY {asset: "${token}"}]->(p:Address) ` +
    'RETURN p.address AS pool, a.address AS address, r.first_seen_height AS first_seen_height, r.amount_raw_sum AS added_raw ' +
    `ORDER BY r.first_seen_height ASC LIMIT ${FIRST_ADDERS_READ_LIMIT}`
  )
}

/** What one party took out of one pool, of the token. */
export function removalQuery(token: string, pool: string, party: string): string {
  for (const address of [token, pool, party]) assertReadAddress(address)
  return (
    `USE topology MATCH (p:Address {address: "${pool}"})-[r:REMOVED_LIQUIDITY {asset: "${token}"}]->(a:Address {address: "${party}"}) ` +
    'RETURN r.amount_raw_sum AS removed_raw, r.first_seen_height AS first_seen_height, r.last_seen_height AS last_seen_height LIMIT 1'
  )
}

/** The first trade of one pool: the lowest first block of the swaps into it. */
export function firstTradeQuery(pool: string): string {
  assertReadAddress(pool)
  return (
    `USE topology MATCH (s:Address)-[sw:SWAPPED]->(p:Address {address: "${pool}"}) ` +
    'RETURN min(sw.first_seen_height) AS first_trade_height LIMIT 1'
  )
}

/** The time of one block. */
export function blockTimeQuery(height: number): string {
  if (!Number.isSafeInteger(height) || height < 0) {
    throw new Error(`token buy check: ${height} is not a block height`)
  }
  return `USE chain MATCH (b:Block {block_height: ${height}}) RETURN b.block_timestamp AS block_timestamp`
}

/** The contract part from the Contract read rows: no row means not classified. */
export function contractPowersOf(rows: ReadonlyArray<Record<string, unknown>>): ContractPowers {
  const row = rows[0]
  return {
    capabilities: strings(row?.capabilities),
    observed: strings(row?.observed),
    classified: row !== undefined,
  }
}

/** The first adder of each pool, from the first-adders rows (oldest first, as read). */
export function firstAddersOf(
  rows: ReadonlyArray<Record<string, unknown>>
): Map<string, { address: string; added_raw: string | null; first_seen_height: number | null }> {
  const sorted = [...rows].sort(
    (a, b) =>
      (numberOrNull(a.first_seen_height) ?? Number.MAX_SAFE_INTEGER) -
      (numberOrNull(b.first_seen_height) ?? Number.MAX_SAFE_INTEGER)
  )
  const first = new Map<string, { address: string; added_raw: string | null; first_seen_height: number | null }>()
  for (const row of sorted) {
    const pool = addressOrNull(row.pool)
    const address = addressOrNull(row.address)
    if (!pool || !address || first.has(pool)) continue
    first.set(pool, {
      address,
      added_raw: rawOrNull(row.added_raw),
      first_seen_height: numberOrNull(row.first_seen_height),
    })
  }
  return first
}

/** An exact base-unit amount as text, or null. */
export function rawOrNull(value: unknown): string | null {
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : textOrNull(value)
  return text !== null && /^\d+$/.test(text) ? text : null
}

/** a over b as a number with four decimals, exact on base units; null when b is 0 or missing. */
export function shareOf(part: string | null, whole: string | null): number | null {
  if (part === null || whole === null) return null
  const denominator = BigInt(whole)
  if (denominator === 0n) return null
  return Number((BigInt(part) * 10_000n) / denominator) / 10_000
}

/**
 * The liquidity pull of one pool, from what was read. `removal` undefined
 * means the first adder never removed; `firstTrade` null means not known.
 */
export function liquidityPullOf(input: {
  pool: string
  adder: { address: string; added_raw: string | null }
  removal: Record<string, unknown> | undefined
  firstTradeHeight: number | null
  removalUtc: string | null
}): LiquidityPull {
  const removedRaw = input.removal ? (rawOrNull(input.removal.removed_raw) ?? '0') : '0'
  const lastRemoval = input.removal ? numberOrNull(input.removal.last_seen_height) : null
  const after =
    lastRemoval !== null && input.firstTradeHeight !== null && lastRemoval > input.firstTradeHeight
  const share =
    input.firstTradeHeight === null
      ? null
      : removedRaw === '0' || !after
        ? 0
        : shareOf(removedRaw, input.adder.added_raw)
  return {
    pool: input.pool,
    first_adder: input.adder.address,
    added_raw: input.adder.added_raw,
    removed_raw: removedRaw,
    removed_share: share,
    first_trade_height: input.firstTradeHeight,
    last_removal_height: lastRemoval,
    removed_after_first_trade_utc: after ? input.removalUtc : null,
  }
}

/** The holders part from the Holder read rows, with the top-10 share when the supply is known. */
export function holderShareOf(
  rows: ReadonlyArray<Record<string, unknown>>,
  totalSupplyRaw: string | null
): HolderShare {
  const top: Holder[] = []
  let through: number | null = null
  for (const row of rows) {
    const address = addressOrNull(row.holder_address)
    const balance = rawOrNull(row.balance_raw)
    if (!address || balance === null) continue
    top.push({ address, balance_raw: balance })
    const height = numberOrNull(row.applied_through_height)
    if (height !== null) through = through === null ? height : Math.min(through, height)
  }
  top.sort((a, b) => (BigInt(b.balance_raw) > BigInt(a.balance_raw) ? 1 : BigInt(b.balance_raw) < BigInt(a.balance_raw) ? -1 : 0))
  const kept = top.slice(0, HOLDERS_READ_LIMIT)
  const sum = kept.reduce((total, holder) => total + BigInt(holder.balance_raw), 0n)
  const share = shareOf(sum.toString(), rawOrNull(totalSupplyRaw))
  return { top: kept, ...(share !== null ? { top10_share: share } : {}), through_block: through }
}
