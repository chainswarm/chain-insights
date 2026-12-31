/**
 * The replies of the eleven trade tools: ranked or dated rows over a window,
 * their sums, and named sections, built from each tool's own answer.
 *
 *   tool                      window            rows             sums / sections
 *   trade_evm_volume_origin       from_utc, to_utc  mix              the numbers of totals
 *   trade_smart_flow          day               rows
 *   trade_token_smart_money   day               rows
 *   trade_wallet_record       from_day, to_day  record           section round_trips
 *   trade_bittensor_subnet_activity     start, end        none             sections summary, wallets,
 *                                                                trades, sandwiches
 *   trade_bittensor_wallet_trades       start, end        trades           none
 *   aml_money_trail              payment           observed transfers
 *   aml_exposure              address           paths and direct contacts
 *   aml_top_counterparties    from_day, to_day  counterparties   candidates_read
 *   aml_bridge_top_wallets    from_day, to_day  wallets          rows_read
 *   dex_evm_decode_transaction    none              movements        section swaps
 *
 * A read-on value of a tool (`next_to_day`) is a `next` read with the same
 * tool, never a cursor. A cut list (`complete: false`, `next_to_day`, `day_cut`) sets
 * `page.truncated`; a list that may be cut (`possibly_truncated`) is a part
 * not read. Each key's place is in one table per tool.
 */

import type { AmlBridgeTopWalletsResult } from '../bridge-top-wallets.js'
import type { SmartMoneyResult } from '../smart-money.js'
import type { AmlTopCounterpartiesResult } from '../top-counterparties.js'
import type { Totals, TradeVolumeOriginResult, Window } from '../volume-origin-rules.js'
import type { WalletRecordResult } from '../wallet-record.js'
import type { WalletTradesResult } from '../wallet-trades.js'
import { readCount } from './core.js'
import { SUBNET_SECTIONS } from './bodies.js'
import {
  BuildRefused,
  dayOf,
  decideWith,
  detailIn,
  namedKeys,
  networkOf,
  notReadOf,
  objectOf,
  pageOf,
  pick,
  records,
  reply,
  replyOf,
  text,
  unnamedOf,
  type BuildContext,
  type BuildReply,
  type DedicatedTool,
  type Json,
  type Placement,
  type Placements,
  type ReplyDecision,
  type ToolBuilder,
} from './build.js'
import { rawOutcome } from './raw-outcome.js'

export type TradeTool =
  | 'trade_evm_volume_origin'
  | 'trade_smart_flow'
  | 'trade_token_smart_money'
  | 'trade_wallet_record'
  | 'trade_bittensor_subnet_activity'
  | 'trade_bittensor_wallet_trades'
  | 'aml_money_trail'
  | 'aml_exposure'
  | 'aml_top_counterparties'
  | 'aml_bridge_top_wallets'
  | 'dex_evm_decode_transaction'

function windowOf(fromDay: string | null, toDay: string | null, fromBlock: number | null = null): Json {
  return { from_day: fromDay, to_day: toDay, from_block: fromBlock, to_block: null }
}

/** found of a trade answer, by its content: false when the tool names no subject it settled on. */
function foundByContent(tool: DedicatedTool, structured: Json): boolean | null {
  const verdict = rawOutcome(tool, { structuredContent: structured })
  return verdict.case === 'not_found' ? false : verdict.case === 'found' || verdict.case === 'empty' ? true : null
}

// ---------------------------------------------------------------------------
// trade_evm_volume_origin

export const VOLUME_ORIGIN_PLACES = {
  schema: 'dropped',
  network: 'core',
  token: 'detail',
  resolution: 'detail',
  rules: 'detail',
  window: 'body',
  mix: 'body',
  growth: 'detail',
  concentration: 'detail',
  liquidity: 'detail',
  net_flow: 'detail',
  totals: 'body',
  not_read: 'not_read',
} as const satisfies Placements<TradeVolumeOriginResult>

/** The numbers of `totals` are sums; its text, `source`, goes to detail.totals_source. */
export const VOLUME_TOTALS_PLACES = {
  swaps: 'body',
  wallets: 'body',
  volume_usd: 'body',
  net_usd: 'body',
  liquidity_added_usd: 'body',
  liquidity_removed_usd: 'body',
  source: 'detail',
} as const satisfies Placements<Totals>

const VOLUME_TOTALS_SUMS = Object.entries(VOLUME_TOTALS_PLACES)
  .filter(([, placement]) => placement === 'body')
  .map(([key]) => key)

/** The window's days make the body's window; the whole raw window stays in detail.window. */
export const VOLUME_WINDOW_PLACES = {
  from_utc: 'body',
  to_utc: 'body',
  as_of: 'detail',
  swaps: 'detail',
  wallets: 'detail',
  volume_usd: 'detail',
  unpriced_swaps: 'detail',
  closed_through: 'detail',
  open_days: 'detail',
  days_note: 'detail',
} as const satisfies Placements<Window>

function sumOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

const volumeOrigin: ToolBuilder = {
  build: ({ structured }, ctx) => {
    const raw = structured ?? {}
    unnamedOf(ctx, '', raw, namedKeys(VOLUME_ORIGIN_PLACES))
    const window = objectOf(raw.window)
    if (window) unnamedOf(ctx, 'window', window, namedKeys(VOLUME_WINDOW_PLACES))
    const totals = objectOf(raw.totals)
    const totalsExtra = totals ? unnamedOf(ctx, 'totals', totals, namedKeys(VOLUME_TOTALS_PLACES)) : {}
    const sums = totals ? Object.fromEntries(VOLUME_TOTALS_SUMS.filter((key) => key in totals).map((key) => [key, sumOf(totals[key])])) : {}
    const rows = records(raw.mix)
    return reply(
      replyOf('trade_evm_volume_origin', {
        network: networkOf(ctx.tool, raw, ctx.arguments),
        found: foundByContent(ctx.tool, raw),
        through_block: null,
        not_read: notReadOf(ctx, raw.not_read),
        page: pageOf(rows.length, rows.length, false),
        body: {
          // The window's days; the raw window, with its counts, stays in detail.
          window: window === null ? null : windowOf(dayOf(window.from_utc), dayOf(window.to_utc)),
          rows,
          sums,
          sections: [],
          detail: {
            ...detailIn(raw, VOLUME_ORIGIN_PLACES),
            ...(window ? { window } : {}),
            ...(totals ? { totals_source: totals.source, ...(Object.keys(totalsExtra).length > 0 ? { totals_extra: totalsExtra } : {}) } : {}),
          },
        },
      })
    )
  },
}

// ---------------------------------------------------------------------------
// trade_smart_flow, trade_token_smart_money

export const SMART_MONEY_PLACES = {
  schema: 'dropped',
  tool: 'dropped',
  network: 'core',
  day: 'body',
  token: 'detail',
  style: 'detail',
  rows: 'body',
  rule: 'detail',
} as const satisfies Placements<SmartMoneyResult>

const smartMoney: ToolBuilder = {
  build: ({ structured }, ctx) => {
    const raw = structured ?? {}
    unnamedOf(ctx, '', raw, namedKeys(SMART_MONEY_PLACES))
    const day = dayOf(raw.day)
    const rows = records(raw.rows)
    return reply(
      replyOf(ctx.tool, {
        network: networkOf(ctx.tool, raw, ctx.arguments),
        found: null,
        through_block: null,
        not_read: [],
        page: pageOf(rows.length, rows.length, false),
        body: {
          window: day === null ? null : windowOf(day, day),
          rows,
          sums: {},
          sections: [],
          detail: detailIn(raw, SMART_MONEY_PLACES),
        },
      })
    )
  },
}

// ---------------------------------------------------------------------------
// trade_wallet_record

export const WALLET_RECORD_PLACES = {
  schema: 'dropped',
  tool: 'dropped',
  network: 'core',
  wallet: 'detail',
  unit: 'detail',
  from_day: 'body',
  to_day: 'body',
  record: 'body',
  round_trips: 'body',
  next_to_day: 'detail',
  day_cut: 'detail',
  day_full: 'detail',
  note: 'detail',
  hint: 'core',
  rule: 'detail',
  not_read: 'not_read',
} as const satisfies Placements<WalletRecordResult>

const walletRecord: ToolBuilder = {
  build: ({ structured }, ctx) => {
    const raw = structured ?? {}
    unnamedOf(ctx, '', raw, namedKeys(WALLET_RECORD_PLACES))
    const network = networkOf(ctx.tool, raw, ctx.arguments)
    const rows = records(raw.record)
    const nextDay = dayOf(raw.next_to_day)
    const cutDay = dayOf(raw.day_cut)
    const wallet = raw.wallet
    // The call's own from_day and limit carry over to the read of older rows.
    const carried = {
      ...(ctx.arguments.from_day === undefined ? {} : { from_day: ctx.arguments.from_day }),
      ...(ctx.arguments.limit === undefined ? {} : { limit: ctx.arguments.limit }),
    }
    const next = [
      ...(nextDay === null
        ? []
        : [{ tool: 'trade_wallet_record', arguments: { network, wallet, ...carried, to_day: nextDay }, why: 'The round trips before this page.' }]),
      ...(cutDay === null
        ? []
        : [
            {
              tool: 'trade_wallet_record',
              arguments: { network, wallet, from_day: cutDay, to_day: cutDay, limit: 100 },
              why: 'The round trips of the day this page cut.',
            },
          ]),
    ]
    return reply(
      replyOf('trade_wallet_record', {
        network,
        found: null,
        through_block: null,
        // A member of the batch that did not answer; the answer keeps the other.
        not_read: notReadOf(ctx, raw.not_read),
        // The page before this one, and the rest of a cut day, are reads of the same tool: never a cursor.
        next,
        // The page counts round trips. One with a read of older rows, or a cut day, may hold fewer round trips than the record.
        page: pageOf(records(raw.round_trips).length, null, next.length > 0 || cutDay !== null || dayOf(raw.day_full) !== null),
        hint: text(raw.hint),
        body: {
          window: windowOf(dayOf(raw.from_day), dayOf(raw.to_day)),
          rows,
          sums: {},
          sections: [{ name: 'round_trips', rows: records(raw.round_trips), sums: {} }],
          detail: detailIn(raw, WALLET_RECORD_PLACES),
        },
      })
    )
  },
}

// ---------------------------------------------------------------------------
// trade_bittensor_subnet_activity

/** The keys of the subnet answer (subnet-activity.ts activityResult), the four sections among them. */
export const SUBNET_ACTIVITY_PLACES = {
  schema: 'dropped',
  network: 'core',
  subnet: 'detail',
  owner: 'detail',
  // The whole window (hours, not only days) and the height of each family stay in detail.
  window: 'detail',
  topology_through_block: 'detail',
  summary: 'body',
  wallets: 'body',
  trades: 'body',
  sandwiches: 'body',
  possibly_truncated: 'not_read',
  not_read: 'not_read',
  hint: 'core',
} as const satisfies Readonly<Record<string, Placement>>

function emptySections(): Json[] {
  return SUBNET_SECTIONS.map((name) => ({ name, rows: [], sums: {} }))
}

const subnetActivity: ToolBuilder = {
  build: ({ structured }, ctx) => {
    const raw = structured ?? {}
    unnamedOf(ctx, '', raw, namedKeys(SUBNET_ACTIVITY_PLACES))
    const notRead = notReadOf(ctx, raw.not_read)
    // A section is never made up: one the answer lacks must be named as not read.
    const sections = SUBNET_SECTIONS.map((name) => {
      if (!(name in raw) && !notRead.some((entry) => entry.part === name)) {
        throw new BuildRefused(name, `section ${name} is neither in the answer nor in not_read`)
      }
      const value = raw[name]
      return { name, rows: name === 'summary' ? (objectOf(value) ? [value] : []) : records(value), sums: {} }
    })
    const heights = objectOf(raw.topology_through_block)
    const known = heights ? Object.values(heights).map(readCount).filter((height) => height !== null) : []
    const cut = Array.isArray(raw.possibly_truncated) ? raw.possibly_truncated : []
    const window = objectOf(raw.window) ?? {}
    // A success names the registration it matched; an unknown subnet is a not-found text.
    if (!objectOf(raw.subnet)) throw new BuildRefused('subnet', 'a success with no subnet registration')
    return reply(
      replyOf('trade_bittensor_subnet_activity', {
        network: networkOf(ctx.tool, raw, ctx.arguments),
        found: true,
        through_block: known.length > 0 ? Math.min(...known) : null,
        hint: text(raw.hint),
        not_read: [
          ...notRead,
          ...cut.map((part, index) => {
            if (typeof part !== 'string') throw new BuildRefused(`possibly_truncated.${index}`, 'a part that is no text')
            return { part, code: 'may_be_cut', reason: 'The list may be cut.' }
          }),
        ],
        page: pageOf(0, null, false),
        body: {
          window: windowOf(dayOf(window.start_timestamp_utc), dayOf(window.end_timestamp_utc)),
          rows: [],
          sums: {},
          sections,
          detail: detailIn(raw, SUBNET_ACTIVITY_PLACES),
        },
      })
    )
  },
  // "No active registration matched": the subnet is not there. A success with found false.
  notFound: (ctx: BuildContext) =>
    replyOf('trade_bittensor_subnet_activity', {
      network: networkOf(ctx.tool, null, ctx.arguments),
      found: false,
      through_block: null,
      not_read: [],
      page: pageOf(0, null, false),
      body: { window: null, rows: [], sums: {}, sections: emptySections(), detail: {} },
    }),
}

// ---------------------------------------------------------------------------
// trade_bittensor_wallet_trades

/** The keys of the trades answer (wallet-trades.ts walletTradesResult). */
export const WALLET_TRADES_PLACES = {
  schema: 'dropped',
  tool: 'dropped',
  network: 'core',
  coldkey: 'detail',
  subnet: 'detail',
  // The whole window (hours, not only days) stays in detail; its days make the body's window.
  window: 'detail',
  trades: 'body',
  cut: 'core',
  // The arguments of the read of the older trades: they become the reply's next.
  next_page: 'core',
  hint: 'core',
} as const satisfies Placements<WalletTradesResult>

const walletTrades: ToolBuilder = {
  build: ({ structured }, ctx) => {
    const raw = structured ?? {}
    unnamedOf(ctx, '', raw, namedKeys(WALLET_TRADES_PLACES))
    const rows = records(raw.trades)
    const window = objectOf(raw.window) ?? {}
    const nextPage = objectOf(raw.next_page)
    return reply(
      replyOf('trade_bittensor_wallet_trades', {
        network: networkOf(ctx.tool, raw, ctx.arguments),
        found: null,
        through_block: null,
        not_read: [],
        // The older trades of a cut page are a read of the same tool: never a cursor.
        next:
          nextPage === null
            ? []
            : [
                {
                  tool: 'trade_bittensor_wallet_trades',
                  arguments: nextPage,
                  why: 'The older trades of the window. It repeats the oldest block of this page: drop the trades already held (same block_height, extrinsic_index and event_index) and any trade before the start of the window first asked. Stop when a page is not truncated, or when it holds a trade before the start of the window first asked.',
                },
              ],
        // A page as long as the limit, or one the server cut, may hold fewer trades than the window.
        page: pageOf(rows.length, null, raw.cut === true),
        hint: text(raw.hint),
        body: {
          window: windowOf(dayOf(window.start_timestamp_utc), dayOf(window.end_timestamp_utc)),
          rows,
          sums: {},
          sections: [],
          detail: detailIn(raw, WALLET_TRADES_PLACES),
        },
      })
    )
  },
}

// ---------------------------------------------------------------------------
// aml_top_counterparties, aml_bridge_top_wallets

export const TOP_COUNTERPARTIES_PLACES = {
  schema: 'dropped',
  tool: 'dropped',
  network: 'core',
  address: 'detail',
  side: 'detail',
  window: 'body',
  counterparties: 'body',
  candidates_read: 'body',
  complete: 'core',
  not_read: 'not_read',
  hint: 'core',
} as const satisfies Placements<AmlTopCounterpartiesResult>

function paymentReport(tool: 'aml_money_trail' | 'aml_exposure'): ToolBuilder {
  return {
    build: ({ structured }, ctx) => {
      const raw = structured ?? {}
      const rows = records(raw.rows)
      return reply(
        replyOf(tool, {
          network: networkOf(ctx.tool, raw, ctx.arguments),
          found: typeof raw.found === 'boolean' ? raw.found : null,
          through_block: readCount(raw.through_block),
          not_read: notReadOf(ctx, raw.not_read),
          next: records(raw.next),
          page: pageOf(rows.length, null, raw.truncated === true),
          hint: text(raw.hint),
          body: {
            window: null,
            rows,
            sums: {},
            sections: records(raw.sections),
            detail: objectOf(raw.detail) ?? {},
          },
        })
      )
    },
  }
}

const topCounterparties: ToolBuilder = {
  build: ({ structured }, ctx) => {
    const raw = structured ?? {}
    unnamedOf(ctx, '', raw, namedKeys(TOP_COUNTERPARTIES_PLACES))
    const window = objectOf(raw.window) ?? {}
    const windowExtra = unnamedOf(ctx, 'window', window, ['from_day', 'to_day', 'days'])
    const rows = records(raw.counterparties)
    return reply(
      replyOf('aml_top_counterparties', {
        network: networkOf(ctx.tool, raw, ctx.arguments),
        found: null,
        through_block: null,
        not_read: notReadOf(ctx, raw.not_read),
        page: pageOf(rows.length, null, raw.complete === false),
        hint: text(raw.hint),
        body: {
          window: windowOf(dayOf(window.from_day), dayOf(window.to_day)),
          rows,
          sums: { candidates_read: readCount(raw.candidates_read) },
          sections: [],
          // The window's day count is no day and no block: it stays in detail.
          detail: { ...detailIn(raw, TOP_COUNTERPARTIES_PLACES), window_days: readCount(window.days), ...windowExtra },
        },
      })
    )
  },
}

export const BRIDGE_TOP_WALLETS_PLACES = {
  schema: 'dropped',
  tool: 'dropped',
  network: 'core',
  direction: 'detail',
  window: 'body',
  picked: 'detail',
  endpoints: 'detail',
  wallets: 'body',
  rows_read: 'body',
  complete: 'core',
  hint: 'core',
} as const satisfies Placements<AmlBridgeTopWalletsResult>

const bridgeTopWallets: ToolBuilder = {
  build: ({ structured }, ctx) => {
    const raw = structured ?? {}
    unnamedOf(ctx, '', raw, namedKeys(BRIDGE_TOP_WALLETS_PLACES))
    const window = objectOf(raw.window) ?? {}
    const windowExtra = unnamedOf(ctx, 'window', window, ['from_day', 'to_day', 'days', 'from_height', 'from_about_utc'])
    const rows = records(raw.wallets)
    return reply(
      replyOf('aml_bridge_top_wallets', {
        network: networkOf(ctx.tool, raw, ctx.arguments),
        found: null,
        through_block: null,
        not_read: [],
        page: pageOf(rows.length, null, raw.complete === false),
        hint: text(raw.hint),
        body: {
          // The window's first height is its from_block; its day count and start time stay in detail.
          window: windowOf(dayOf(window.from_day), dayOf(window.to_day), readCount(window.from_height)),
          rows,
          sums: { rows_read: readCount(raw.rows_read) },
          sections: [],
          detail: { ...detailIn(raw, BRIDGE_TOP_WALLETS_PLACES), window: { ...pick(window, ['days', 'from_about_utc']), ...windowExtra } },
        },
      })
    )
  },
}

// ---------------------------------------------------------------------------
// dex_evm_decode_transaction

export const DEX_DECODE_PLACES = {
  network: 'core',
  tx_hash: 'detail',
  block_hash: 'detail',
  decoder: 'detail',
  version: 'detail',
  outcome: 'detail',
  movements: 'body',
  swaps: 'body',
  reason: 'not_read',
} as const satisfies Readonly<Record<string, Placement>>

/** Why a transaction has no exchange source, when the answer gives no reason. */
export const DEX_NO_SOURCE = 'The graph holds no exchange source for this transaction.'

const dexDecode: ToolBuilder = {
  build: ({ structured }, ctx) => {
    const raw = structured ?? {}
    unnamedOf(ctx, '', raw, namedKeys(DEX_DECODE_PLACES))
    // No exchange source (design: found false, the part not read): the transaction is not decoded, and
    // the same call gives the same answer. A read that failed never comes here: it is an error.
    const missing = raw.outcome === 'source_unavailable'
    const rows = records(raw.movements)
    return reply(
      replyOf('dex_evm_decode_transaction', {
        network: networkOf(ctx.tool, raw, ctx.arguments),
        found: !missing,
        through_block: null,
        not_read: missing ? [{ part: 'source', code: 'source_unavailable', reason: text(raw.reason) ?? DEX_NO_SOURCE }] : [],
        page: pageOf(rows.length, rows.length, false),
        body: {
          window: null,
          rows,
          sums: {},
          sections: [{ name: 'swaps', rows: records(raw.swaps), sums: {} }],
          detail: detailIn(raw, DEX_DECODE_PLACES),
        },
      })
    )
  },
}

export const TRADE_BUILDERS: Record<TradeTool, ToolBuilder> = {
  trade_evm_volume_origin: volumeOrigin,
  trade_smart_flow: smartMoney,
  trade_token_smart_money: smartMoney,
  trade_wallet_record: walletRecord,
  trade_bittensor_subnet_activity: subnetActivity,
  trade_bittensor_wallet_trades: walletTrades,
  aml_money_trail: paymentReport('aml_money_trail'),
  aml_exposure: paymentReport('aml_exposure'),
  aml_top_counterparties: topCounterparties,
  aml_bridge_top_wallets: bridgeTopWallets,
  dex_evm_decode_transaction: dexDecode,
}

/** The reply of one call of a trade tool. Pure. */
export function decideTradeReply(command: BuildReply<TradeTool>): ReplyDecision {
  return decideWith(TRADE_BUILDERS, command)
}
