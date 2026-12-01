import { describe, expect, it } from 'vitest'

import {
  KINDS,
  RULES_V1,
  cyclersOf,
  ONE_WINDOW_TEXT,
  dayStates,
  decide,
  farmsOf,
  firstPayerWallets,
  kindOf,
  notReadPart,
  parseAsOf,
  parseTokenInput,
  resolve,
  type AssetRow,
  type DayRow,
  type DecideInput,
  type FirstPayer,
  type Resolution,
  type TokenInput,
  type WalletNode,
  type WalletRow,
} from '../src/mcp/volume-origin-rules.js'

// Drawn cases of the rule set volume-origin@v1. Every input is written here,
// in memory: no graph, no driver, no clock.

const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}`
const PONS = '0x39dbed3a2bd333467115de45665cc57f813c4571'
const COPY = '0x10cc6bd38112cac182db90b6a71d8bb5939526ba'

const symbolInput = (symbol: string): TokenInput => ({ form: 'symbol', written: `$${symbol}`, symbol })
const asset = (
  contract: string,
  verified: boolean,
  at: number,
  symbol = 'PONS',
  source: string | null = verified ? 'coingecko' : null
): AssetRow => ({
  contract,
  symbol,
  verified,
  verification_source: source,
  first_seen_utc: `2026-0${at}-01T00:00:00Z`,
})

const wallet = (n: number, over: Partial<WalletRow> = {}): WalletRow => ({
  address: addr(n),
  swaps: 5,
  days: 5,
  bought_usd: 1_000,
  sold_usd: 0,
  net_usd: 1_000,
  ...over,
})
const node = (n: number, over: Partial<WalletNode> = {}): WalletNode => ({
  address: addr(n),
  contract: false,
  self_trader: false,
  behaviour_kind: null,
  behaviour_group: null,
  ...over,
})
const noFarms = { groups: new Set<string>(), payers: new Set<string>() }

describe('the input is validated once', () => {
  it('takes a ticker with or without $, and a contract in any case', () => {
    expect(parseTokenInput('$PONS')).toEqual({ form: 'symbol', written: '$PONS', symbol: 'PONS' })
    expect(parseTokenInput(' PONS ')).toEqual({ form: 'symbol', written: 'PONS', symbol: 'PONS' })
    expect(parseTokenInput(PONS.toUpperCase().replace('0X', '0x'))).toEqual({
      form: 'address',
      written: PONS.toUpperCase().replace('0X', '0x'),
      address: PONS,
    })
  })

  it.each(['', '$', 'PO NS', 'A'.repeat(21), '0x1234', 'PONS"', 42, null])(
    'refuses %j before any read',
    (raw) => {
      expect(parseTokenInput(raw)).toHaveProperty('error')
    }
  )
})

describe('as_of is validated once', () => {
  it('takes a UTC day up to today and 365 days back, and is absent by default', () => {
    expect(parseAsOf(undefined, '2026-11-30')).toEqual({ as_of: null })
    expect(parseAsOf('2026-11-29', '2026-11-30')).toEqual({ as_of: '2026-11-29' })
    expect(parseAsOf('2026-11-30', '2026-11-30')).toEqual({ as_of: '2026-11-30' })
    expect(parseAsOf('2025-11-30', '2026-11-30')).toEqual({ as_of: '2025-11-30' })
  })

  it.each(['2026-12-01', '2025-11-29', '2026-02-30', '29-11-2026', '2026-11-29T00:00:00Z', 20261129, ''])(
    'refuses %j',
    (raw) => {
      expect(parseAsOf(raw, '2026-11-30')).toHaveProperty('error')
    }
  )
})

describe('resolve(): a ticker becomes the verified contract', () => {
  it('picks the one verified contract, and names the others', () => {
    const out = resolve({
      input: symbolInput('PONS'),
      assets: [asset(PONS, true, 1), asset(COPY, false, 2), asset(addr(3), false, 3)],
      contracts_with_symbol: 3,
    })
    expect(out.step).toBe('read')
    if (out.step !== 'read') return
    expect(out.token).toBe(PONS)
    expect(out.resolution).toMatchObject({
      input: '$PONS',
      resolved_by: 'verified',
      symbol: 'PONS',
      contracts_with_symbol: 3,
      copy_of_verified: false,
      stopped: null,
    })
    expect(out.resolution.others.map((c) => c.contract)).toEqual([COPY, addr(3)])
  })

  it('a listed contract wins over one verified by DEX pools alone, even a busier one', () => {
    const out = resolve({
      input: symbolInput('PONS'),
      assets: [asset(COPY, true, 1, 'PONS', 'dex_pools'), asset(PONS, true, 2, 'PONS', 'dex_pools, coingecko')],
      contracts_with_symbol: 2,
      swaps: new Map<string, number | null>([
        [COPY, 900_000],
        [PONS, 10],
      ]),
    })
    expect(out.step).toBe('read')
    if (out.step !== 'read') return
    expect(out.token).toBe(PONS)
    expect(out.resolution).toMatchObject({ resolved_by: 'verified', verification_source: 'dex_pools, coingecko' })
    expect(out.resolution.others.map((c) => c.contract)).toEqual([COPY])
  })

  it('with no listed contract, the ones verified by DEX pools alone count, busiest at 90 percent', () => {
    const assets = [asset(COPY, true, 1, 'PONS', 'dex_pools'), asset(PONS, true, 2, 'PONS', 'dex_pools')]
    expect(resolve({ input: symbolInput('PONS'), assets, contracts_with_symbol: 2 })).toEqual({
      step: 'count_trades',
      contracts: [COPY, PONS],
    })
    const out = resolve({
      input: symbolInput('PONS'),
      assets,
      contracts_with_symbol: 2,
      swaps: new Map<string, number | null>([
        [COPY, 5],
        [PONS, 995],
      ]),
    })
    expect(out.step === 'read' && [out.token, out.resolution.resolved_by, out.resolution.verification_source]).toEqual([
      PONS,
      'verified_busiest',
      'dex_pools',
    ])
  })

  it('a given address verified by DEX pools alone is a copy when a listed contract holds its symbol', () => {
    const out = resolve({
      input: { form: 'address', written: COPY, address: COPY },
      assets: [asset(PONS, true, 1, 'PONS', 'uniswap,rhj_assets'), asset(COPY, true, 2, 'PONS', 'dex_pools')],
      contracts_with_symbol: 2,
    })
    expect(out.step === 'read' && out.resolution).toMatchObject({
      copy_of_verified: true,
      verification_source: 'dex_pools',
    })
  })

  it('with two or more verified, counts the trades of each verified contract first', () => {
    const out = resolve({
      input: symbolInput('PONS'),
      assets: [asset(PONS, true, 1), asset(COPY, true, 2), asset(addr(3), false, 3)],
      contracts_with_symbol: 3,
    })
    expect(out).toEqual({ step: 'count_trades', contracts: [PONS, COPY] })
  })

  it('picks the busiest verified contract when it made 90 percent or more of their swaps (AI)', () => {
    const AI = '0x2e8c31162b855a2ffa90f6f8634643ad6f111e18'
    const AI_OTHER = '0x1e0aaaf3fdb5c0de3574d215e7081177ec0f96a3'
    const assets = [asset(AI_OTHER, true, 1, 'AI'), asset(AI, true, 2, 'AI'), asset(addr(3), false, 3, 'AI')]
    const swaps = new Map<string, number | null>([
      [AI, 587_434],
      [AI_OTHER, 23],
    ])
    const out = resolve({ input: symbolInput('AI'), assets, contracts_with_symbol: 3, swaps })
    expect(out.step).toBe('read')
    if (out.step !== 'read') return
    expect(out.token).toBe(AI)
    expect(out.resolution.resolved_by).toBe('verified_busiest')
    expect(out.resolution.others.map((c) => [c.contract, c.swaps_30d])).toEqual([[AI_OTHER, 23]])
  })

  it('asks when no verified contract made 90 percent of their swaps, and lists them with their swaps', () => {
    const swaps = new Map<string, number | null>([
      [PONS, 890],
      [COPY, 110],
    ])
    const out = resolve({
      input: symbolInput('PONS'),
      assets: [asset(PONS, true, 1), asset(COPY, true, 2)],
      contracts_with_symbol: 2,
      swaps,
    })
    expect(out.step).toBe('stop')
    if (out.step !== 'stop') return
    expect(out.resolution.stopped).toBe('several_verified')
    expect(out.resolution.resolved_by).toBeNull()
    expect(out.resolution.candidates.map((c) => [c.contract, c.swaps_30d])).toEqual([
      [PONS, 890],
      [COPY, 110],
    ])
  })

  it('never picks among verified contracts when one count is missing or none traded', () => {
    const missing = resolve({
      input: symbolInput('PONS'),
      assets: [asset(PONS, true, 1), asset(COPY, true, 2)],
      contracts_with_symbol: 2,
      swaps: new Map<string, number | null>([
        [PONS, 1_000],
        [COPY, null],
      ]),
    })
    expect(missing.step === 'stop' && missing.resolution.stopped).toBe('several_verified')
    const quiet = resolve({
      input: symbolInput('PONS'),
      assets: [asset(PONS, true, 1), asset(COPY, true, 2)],
      contracts_with_symbol: 2,
      swaps: new Map<string, number | null>([
        [PONS, 0],
        [COPY, 0],
      ]),
    })
    expect(quiet.step === 'stop' && quiet.resolution.stopped).toBe('several_verified')
  })

  it('with none verified, asks for the trades of the 20 oldest, then takes the oldest traded', () => {
    const rows = Array.from({ length: 25 }, (_, at) => asset(addr(100 + at), false, (at % 9) + 1))
    const first = resolve({ input: symbolInput('PONS'), assets: rows, contracts_with_symbol: 25 })
    expect(first).toEqual({
      step: 'count_trades',
      contracts: rows.slice(0, RULES_V1.oldest_candidates).map((row) => row.contract),
    })
    const swaps = new Map<string, number | null>([
      [addr(100), 0],
      [addr(101), null],
      [addr(102), 7],
      [addr(103), 900],
      [addr(104), 40],
      [addr(105), 2],
    ])
    const out = resolve({ input: symbolInput('PONS'), assets: rows, contracts_with_symbol: 25, swaps })
    expect(out.step).toBe('read')
    if (out.step !== 'read') return
    expect(out.token).toBe(addr(102))
    expect(out.resolution.resolved_by).toBe('oldest_traded')
    expect(out.resolution.others.map((c) => [c.contract, c.swaps_30d])).toEqual([
      [addr(103), 900],
      [addr(104), 40],
      [addr(105), 2],
    ])
  })

  it('stops when none of the oldest traded', () => {
    const rows = [asset(addr(1), false, 1), asset(addr(2), false, 2)]
    const swaps = new Map<string, number | null>([
      [addr(1), 0],
      [addr(2), 0],
    ])
    const out = resolve({ input: symbolInput('PONS'), assets: rows, contracts_with_symbol: 2, swaps })
    expect(out.step).toBe('stop')
    if (out.step !== 'stop') return
    expect(out.resolution.stopped).toBe('none_traded')
    expect(out.resolution.candidates).toHaveLength(2)
  })

  it('stops with no contract, and with a lookup that was not served', () => {
    const none = resolve({ input: symbolInput('NOPE'), assets: [], contracts_with_symbol: 0 })
    expect(none.step === 'stop' && none.resolution.stopped).toBe('no_contract')
    const unserved = resolve({ input: symbolInput('NOPE'), assets: null, contracts_with_symbol: null })
    expect(unserved.step === 'stop' && unserved.resolution.stopped).toBe('lookup_not_served')
  })

  it("reads a given address as given, and says when it copies a verified token's symbol", () => {
    const input: TokenInput = { form: 'address', written: COPY, address: COPY }
    const out = resolve({
      input,
      assets: [asset(PONS, true, 1), asset(COPY, false, 2)],
      contracts_with_symbol: 2,
    })
    expect(out.step).toBe('read')
    if (out.step !== 'read') return
    expect(out.token).toBe(COPY)
    expect(out.resolution).toMatchObject({ resolved_by: 'given_address', copy_of_verified: true, symbol: 'PONS' })
    expect(out.resolution.others[0]?.contract).toBe(PONS)
  })

  it('a given verified address is no copy; an address with no rows is not one either', () => {
    const verified = resolve({
      input: { form: 'address', written: PONS, address: PONS },
      assets: [asset(PONS, true, 1), asset(COPY, false, 2)],
      contracts_with_symbol: 2,
    })
    expect(verified.step === 'read' && verified.resolution.copy_of_verified).toBe(false)
    const bare = resolve({
      input: { form: 'address', written: COPY, address: COPY },
      assets: [],
      contracts_with_symbol: null,
    })
    expect(bare.step === 'read' && bare.resolution.copy_of_verified).toBe(false)
  })
})

describe('kindOf(): the first rule that matches wins', () => {
  const farm = node(1, { behaviour_kind: 'SWAP_BOT_FARM_WALLET' })

  it('a contract or a self-trading contract is contract_trader, whatever it matches after', () => {
    const roundTrip = wallet(1, { swaps: 50, bought_usd: 1000, sold_usd: 1000 })
    expect(kindOf(roundTrip, { ...farm, contract: true }, noFarms, undefined)).toBe('contract_trader')
    expect(kindOf(roundTrip, { ...farm, self_trader: true }, noFarms, undefined)).toBe('contract_trader')
  })

  it('a farm behaviour kind, a shared group or a shared first payer is bot_farm, before a ring', () => {
    const row = wallet(1)
    expect(kindOf(row, farm, noFarms, undefined)).toBe('bot_farm')
    expect(kindOf(row, node(1, { behaviour_kind: 'WALLET_FARM_CONTROLLER' }), noFarms, undefined)).toBe('bot_farm')
    const grouped = node(1, { behaviour_kind: 'VOLUME_RING_HUB', behaviour_group: 'g:1' })
    expect(kindOf(row, grouped, { groups: new Set(['g:1']), payers: new Set() }, undefined)).toBe('bot_farm')
    const payer: FirstPayer = { payer: addr(9), service: false }
    expect(kindOf(row, node(1), { groups: new Set(), payers: new Set([addr(9)]) }, payer)).toBe('bot_farm')
  })

  it('a first payer that is an exchange, a pool or a protocol makes no farm', () => {
    const payer: FirstPayer = { payer: addr(9), service: true }
    expect(kindOf(wallet(1), node(1), { groups: new Set(), payers: new Set([addr(9)]) }, payer)).toBe('spread')
  })

  it('VOLUME_RING_HUB is volume_ring, before a round trip', () => {
    const row = wallet(1, { swaps: 50, bought_usd: 1000, sold_usd: 1000 })
    expect(kindOf(row, node(1, { behaviour_kind: 'VOLUME_RING_HUB' }), noFarms, undefined)).toBe('volume_ring')
  })

  it('20 or more swaps with bought and sold within 10 percent is round_trip, before high frequency', () => {
    const bot = node(1, { behaviour_kind: 'DEX_TRADER_BOT' })
    expect(kindOf(wallet(1, { swaps: 20, bought_usd: 1000, sold_usd: 905 }), bot, noFarms, undefined)).toBe('round_trip')
    expect(kindOf(wallet(1, { swaps: 19, bought_usd: 1000, sold_usd: 1000 }), node(1), noFarms, undefined)).toBe('spread')
    expect(kindOf(wallet(1, { swaps: 40, bought_usd: 1000, sold_usd: 880 }), node(1), noFarms, undefined)).toBe('spread')
  })

  it('DEX_TRADER_BOT, or 100 swaps a day on average, is high_frequency; the rest is spread', () => {
    expect(kindOf(wallet(1), node(1, { behaviour_kind: 'DEX_TRADER_BOT' }), noFarms, undefined)).toBe('high_frequency')
    expect(kindOf(wallet(1, { swaps: 300, days: 3 }), node(1), noFarms, undefined)).toBe('high_frequency')
    expect(kindOf(wallet(1, { swaps: 299, days: 3 }), node(1), noFarms, undefined)).toBe('spread')
  })
})

describe('farms and first payers', () => {
  it('three wallets that share a group or a plain first payer make a farm; two do not', () => {
    const rows = [1, 2, 3, 4, 5].map((n) => wallet(n))
    const nodes = new Map([
      [addr(1), node(1, { behaviour_group: 'g:a' })],
      [addr(2), node(2, { behaviour_group: 'g:a' })],
      [addr(3), node(3, { behaviour_group: 'g:a' })],
      [addr(4), node(4, { behaviour_group: 'g:b' })],
      [addr(5), node(5, { behaviour_group: 'g:b' })],
    ])
    const payers = new Map<string, FirstPayer>([
      [addr(1), { payer: addr(77), service: false }],
      [addr(2), { payer: addr(77), service: false }],
      [addr(4), { payer: addr(77), service: false }],
      [addr(3), { payer: addr(88), service: true }],
      [addr(5), { payer: addr(88), service: true }],
    ])
    const farms = farmsOf(rows, nodes, payers)
    expect([...farms.groups]).toEqual(['g:a'])
    expect([...farms.payers]).toEqual([addr(77)])
  })

  it('first payers are read for the 20 biggest wallets that are no contract', () => {
    const rows = Array.from({ length: 30 }, (_, at) => wallet(at + 1, { bought_usd: 10_000 - at }))
    const nodes = new Map(rows.map((row, at) => [row.address, node(at + 1, { contract: at < 3 })]))
    nodes.delete(addr(4))
    const picked = firstPayerWallets(rows, nodes)
    expect(picked).toHaveLength(RULES_V1.first_payer_wallets)
    expect(picked[0]).toBe(addr(5))
    expect(picked).not.toContain(addr(1))
    expect(picked).not.toContain(addr(4))
  })
})

describe('liquidity cycling', () => {
  it('a party that takes back within 10 percent of what it added, over 50 or more events, cycles', () => {
    const pool = addr(500)
    const cyclers = cyclersOf(
      [
        { pool, address: addr(1), usd: 981_000_000, events: 501 },
        { pool, address: addr(2), usd: 1_000, events: 80 },
        { pool, address: addr(3), usd: 5_000, events: 10 },
      ],
      [
        { pool, address: addr(1), usd: 980_000_000, events: 501 },
        { pool, address: addr(2), usd: 500, events: 80 },
        { pool, address: addr(3), usd: 5_000, events: 10 },
      ]
    )
    expect(cyclers.map((c) => c.address)).toEqual([addr(1)])
    expect(cyclers[0]?.events).toBe(1002)
  })
})

// ---------------------------------------------------------------- decide()

const TODAY = '2026-11-30'
const day = (date: string, swaps: number, bought: number, sold: number, price = 1): DayRow => ({
  date,
  swaps,
  wallets: 1,
  bought_usd: bought,
  sold_usd: sold,
  net_usd: bought - sold,
  unpriced_swaps: 0,
  price_usd: price,
  day_state: null,
})
const resolution: Resolution = {
  input: '$PONS',
  resolved_by: 'verified',
  symbol: 'PONS',
  contracts_with_symbol: 2,
  copy_of_verified: false,
  verification_source: 'coingecko',
  others: [],
  stopped: null,
  candidates: [],
}

/** 60 wallets: 1 contract, 3 of one farm group, 1 round trip, 1 bot, the rest spread; a small tail beyond. */
function drawn(): DecideInput {
  const wallets: WalletRow[] = Array.from({ length: 50 }, (_, at) =>
    wallet(at + 1, { bought_usd: 2_000 - at * 10, sold_usd: 0, net_usd: 2_000 - at * 10, swaps: 4 })
  )
  wallets[4] = wallet(5, { swaps: 30, bought_usd: 1_000, sold_usd: 960, net_usd: 40 })
  const nodes = new Map<string, WalletNode>(wallets.map((row, at) => [row.address, node(at + 1)]))
  nodes.set(addr(1), node(1, { contract: true }))
  for (const n of [2, 3, 4]) nodes.set(addr(n), node(n, { behaviour_group: 'SWAP_BOT_FARM_WALLET:0xabc' }))
  nodes.set(addr(6), node(6, { behaviour_kind: 'DEX_TRADER_BOT' }))
  // The low-volume big net buyer: 63 swaps, bought 94,894 USD, sold 1,324 USD, not among the 50 by volume.
  const buyer = wallet(900, { swaps: 63, days: 9, bought_usd: 94_894, sold_usd: 1_324, net_usd: 93_570 })
  nodes.set(buyer.address, node(900))
  const days: DayRow[] = []
  // 31 days: 2026-10-30 .. 2026-11-30, the window sums below are their sums.
  for (let at = 30; at >= 0; at -= 1) {
    const date = new Date(Date.parse(`${TODAY}T00:00:00Z`) - at * 86_400_000).toISOString().slice(0, 10)
    days.push(day(date, at < 8 ? 20 : 10, at < 8 ? 6_000 : 3_000, 1_000, at < 8 ? 2 : 1))
  }
  const swaps = days.reduce((n, d) => n + d.swaps, 0)
  const bought = days.reduce((n, d) => n + d.bought_usd!, 0)
  const sold = days.reduce((n, d) => n + d.sold_usd!, 0)
  return {
    network: 'robinhood',
    token: PONS,
    resolution,
    today: TODAY,
    now_utc: `${TODAY}T12:00:00Z`,
    as_of: null,
    window: {
      swaps,
      wallets: 400,
      bought_usd: bought,
      sold_usd: sold,
      unpriced_swaps: 0,
      wallets_7d: 120,
      wallets_prior_7d: 80,
      new_wallets_7d: 30,
      from_date: null,
      to_date: null,
      sealed_through: null,
    },
    days,
    wallets,
    net_buyers: [buyer, wallets[0]!],
    net_sellers: [wallets[4]!],
    nodes,
    first_payers: new Map(),
    liquidity: { added_usd: 1_000_000_000, removed_usd: 990_000_000 },
    adders: [{ pool: addr(500), address: addr(1), usd: 981_000_000, events: 501 }],
    removers: [{ pool: addr(500), address: addr(1), usd: 981_000_000, events: 501 }],
    not_read: [],
  }
}

describe('decide(): sums before limits', () => {
  it('the kind shares plus tail add up to 1, for volume and for swaps', () => {
    const out = decide(drawn())
    const kinds = out.mix.map((share) => share.kind)
    expect(kinds).toEqual(['contract_trader', 'bot_farm', 'round_trip', 'high_frequency', 'spread', 'tail'])
    expect(kinds.every((kind) => (KINDS as readonly string[]).includes(kind))).toBe(true)
    const volume = out.mix.reduce((n, share) => n + (share.volume_share ?? 0), 0)
    const swaps = out.mix.reduce((n, share) => n + (share.swap_share ?? 0), 0)
    expect(Math.abs(volume - 1)).toBeLessThan(0.001)
    expect(Math.abs(swaps - 1)).toBeLessThan(0.001)
    const tail = out.mix.at(-1)!
    expect(tail.wallets).toBe(400 - 50)
    expect(tail.biggest).toEqual([])
    expect(tail.volume_share).toBeGreaterThan(0)
  })

  it('every denominator is the window: the shares never come from the named rows alone', () => {
    const input = drawn()
    const out = decide(input)
    const top50 = input.wallets!.reduce((n, row) => n + (row.bought_usd ?? 0) + (row.sold_usd ?? 0), 0)
    const total = input.window.bought_usd! + input.window.sold_usd!
    expect(out.totals?.volume_usd).toBe(total)
    expect(out.concentration?.top_50_volume_share).toBeCloseTo(top50 / total, 3)
    expect(out.totals?.net_usd).toBe(input.window.bought_usd! - input.window.sold_usd!)
  })

  it('the day rows add up to the totals: swaps and net', () => {
    const out = decide(drawn())
    const days = out.net_flow!.days
    expect(days).toHaveLength(31)
    expect(days.reduce((n, d) => n + d.swaps, 0)).toBe(out.totals!.swaps)
    expect(days.reduce((n, d) => n + d.net_usd!, 0)).toBeCloseTo(out.totals!.net_usd!, 2)
    expect(out.net_flow!.net_30d).toBe(out.totals!.net_usd)
    expect(out.not_read).toEqual([])
  })

  it('days that do not add up to the window are named, and the window total stands', () => {
    const input = drawn()
    input.days = input.days!.slice(1)
    const out = decide(input)
    expect(out.not_read.map((entry) => entry.code)).toContain('sums_differ')
    expect(out.totals!.swaps).toBe(input.window.swaps)
  })

  it('today still trading between the two reads is no sums_differ, a gap larger than today is', () => {
    const input = drawn()
    const days = input.days!
    const last = days[days.length - 1]!
    input.window.swaps += 10_000
    days[days.length - 1] = { ...last, day_state: 'open', swaps: last.swaps + 10_000 + 3 }
    expect(decide(input).not_read.map((entry) => entry.code)).not.toContain('sums_differ')
    days[days.length - 1] = { ...last, day_state: 'closed', swaps: last.swaps + 10_000 + 3 }
    expect(decide(input).not_read.map((entry) => entry.code)).toContain('sums_differ')
    days[days.length - 1] = { ...last, day_state: 'open', swaps: last.swaps + 10_000 + 3 }
    days.splice(0, 1)
    expect(decide(input).not_read.map((entry) => entry.code)).toContain('sums_differ')
  })

  it('a low-volume big net buyer stays listed, with its kind', () => {
    const out = decide(drawn())
    const buyer = out.net_flow!.net_buyers[0]!
    expect(buyer).toMatchObject({
      address: addr(900),
      bought_usd: 94_894,
      sold_usd: 1_324,
      net_usd: 93_570,
      swaps: 63,
      kind: 'spread',
      in_top_50: false,
    })
    expect(out.net_flow!.net_buyers[1]).toMatchObject({ kind: 'contract_trader', in_top_50: true })
  })

  it('growth reads the last 7 days against the 7 before, and the new wallets', () => {
    const out = decide(drawn())
    expect(out.growth).toMatchObject({
      last_7_days: { from_date: '2026-11-23', to_date: TODAY, swaps: 160, wallets: 120 },
      prior_7_days: { from_date: '2026-11-16', to_date: '2026-11-22', swaps: 70, wallets: 80 },
      wallets_change: 0.5,
      new_wallets_share: 0.25,
      price_change: 1,
    })
    expect(out.growth!.volume_change).toBeCloseTo(56_000 / 28_000 - 1, 4)
  })

  it('liquidity cycling is lifetime, its denominator the full liquidity sum', () => {
    const out = decide(drawn())
    expect(out.liquidity).toEqual({
      scope: 'lifetime',
      cycled_share: 0.981,
      biggest: [
        { address: addr(1), pool: addr(500), added_usd: 981_000_000, removed_usd: 981_000_000, events: 1002 },
      ],
    })
  })

  it('a wallet whose node was not read counts in tail and is named in not_read, never guessed', () => {
    const input = drawn()
    const nodes = new Map(input.nodes)
    nodes.delete(addr(1))
    const out = decide({ ...input, nodes })
    expect(out.mix.map((share) => share.kind)).not.toContain('contract_trader')
    expect(out.mix.at(-1)!.wallets).toBe(400 - 49)
    expect(out.not_read.map((entry) => entry.part)).toContain('wallet_kinds')
    const volume = out.mix.reduce((n, share) => n + (share.volume_share ?? 0), 0)
    expect(Math.abs(volume - 1)).toBeLessThan(0.001)
  })

  it('a pinned window takes its days from the window row, and growth counts back from its last day', () => {
    const input = drawn()
    const pinned = input.days!.map((d) => ({ ...d, date: new Date(Date.parse(`${d.date}T00:00:00Z`) - 10 * 86_400_000).toISOString().slice(0, 10) }))
    const out = decide({
      ...input,
      as_of: '2026-11-20',
      days: pinned,
      window: { ...input.window, from_date: '2026-10-21', to_date: '2026-11-20' },
    })
    expect(out.window).toMatchObject({
      from_utc: '2026-10-21T00:00:00Z',
      to_utc: '2026-11-20T23:59:59Z',
      as_of: '2026-11-20',
    })
    expect(out.growth).toMatchObject({
      last_7_days: { from_date: '2026-11-13', to_date: '2026-11-20', swaps: 160 },
      prior_7_days: { from_date: '2026-11-06', to_date: '2026-11-12', swaps: 70 },
    })
  })

  it('an empty window answers zero swaps with an empty mix', () => {
    const input = drawn()
    const out = decide({
      ...input,
      window: { ...input.window, swaps: 0, wallets: 0, bought_usd: null, sold_usd: null },
      days: [],
      wallets: [],
      net_buyers: [],
      net_sellers: [],
    })
    expect(out.window).toMatchObject({ swaps: 0, wallets: 0, volume_usd: null, from_utc: '2026-10-31T00:00:00Z' })
    expect(out.mix).toEqual([])
    expect(out.growth).toBeNull()
    expect(out.net_flow).toBeNull()
    expect(out.not_read).toEqual([])
    expect(out.rules).toBe('volume-origin@v1')
    expect(out.schema).toBe('chain-insights.trade-volume-origin.v1')
  })
})

// ---------------------------------------------------------------- closed days and today

describe('closed days and today so far', () => {
  const cases: Array<{
    name: string
    sealed: string | null
    from: string
    last: string
    today: string
    want: { closed_through: string; open_days: string[]; days_note: string } | null
  }> = [
    {
      name: 'an older server names no closed day: nothing extra',
      sealed: null,
      from: '2026-11-01',
      last: '2026-12-01',
      today: '2026-12-01',
      want: null,
    },
    {
      name: 'closed through yesterday: today is so far',
      sealed: '2026-11-30',
      from: '2026-11-01',
      last: '2026-12-01',
      today: '2026-12-01',
      want: {
        closed_through: '2026-11-30',
        open_days: ['2026-12-01'],
        days_note: 'Closed days run through 2026-11-30, each summed in full; 2026-12-01 is today so far, not a full day.',
      },
    },
    {
      name: 'the seal two days behind: the days before today are not closed yet',
      sealed: '2026-11-28',
      from: '2026-11-01',
      last: '2026-12-01',
      today: '2026-12-01',
      want: {
        closed_through: '2026-11-28',
        open_days: ['2026-11-29', '2026-11-30', '2026-12-01'],
        days_note:
          'Closed days run through 2026-11-28, each summed in full; 2026-12-01 is today so far, not a full day; 2026-11-29 to 2026-11-30 are not closed yet.',
      },
    },
    {
      name: 'a pinned past window inside the closed days: every day is closed',
      sealed: '2026-11-30',
      from: '2026-10-21',
      last: '2026-11-20',
      today: '2026-12-01',
      want: {
        closed_through: '2026-11-30',
        open_days: [],
        days_note: 'Every day of the window is closed and summed in full (closed days run through 2026-11-30).',
      },
    },
    {
      name: 'a pinned past day after the seal: not closed yet, never today',
      sealed: '2026-11-28',
      from: '2026-10-30',
      last: '2026-11-29',
      today: '2026-12-01',
      want: {
        closed_through: '2026-11-28',
        open_days: ['2026-11-29'],
        days_note: 'Closed days run through 2026-11-28, each summed in full; 2026-11-29 is not closed yet.',
      },
    },
  ]
  it.each(cases)('$name', ({ sealed, from, last, today, want }) => {
    expect(dayStates(sealed, from, last, today)).toEqual(want)
  })

  it('decide() carries the closed days and each day state into the answer', () => {
    const input = drawn()
    const days = input.days!.map((d) => ({ ...d, day_state: d.date === TODAY ? ('open' as const) : ('closed' as const) }))
    const out = decide({ ...input, days, window: { ...input.window, sealed_through: '2026-11-29' } })
    expect(out.window).toMatchObject({
      closed_through: '2026-11-29',
      open_days: [TODAY],
      days_note: `Closed days run through 2026-11-29, each summed in full; ${TODAY} is today so far, not a full day.`,
    })
    expect(out.net_flow!.days.at(-1)).toMatchObject({ date: TODAY, day_state: 'open' })
    expect(out.net_flow!.days[0]).toMatchObject({ day_state: 'closed' })
  })

  it('decide() adds no day fields when the server names none', () => {
    const out = decide(drawn())
    expect(out.window).not.toHaveProperty('closed_through')
    expect(out.window).not.toHaveProperty('days_note')
    expect(out.net_flow!.days[0]).not.toHaveProperty('day_state')
  })
})

describe('a part not read', () => {
  const cases = [
    {
      name: 'the memory limit: the token could not be read in one window',
      code: 'facts_query_memory_limit',
      reason: 'facts_query_memory_limit: the sealed part of TokenWallet passed the memory limit',
      want: `${ONE_WINDOW_TEXT}: facts_query_memory_limit: the sealed part of TokenWallet passed the memory limit`,
    },
    {
      name: 'the CPU limit: the token could not be read in one window',
      code: 'facts_query_cpu_limit',
      reason: 'facts_query_cpu_limit: the open part of TokenDay passed the CPU limit',
      want: `${ONE_WINDOW_TEXT}: facts_query_cpu_limit: the open part of TokenDay passed the CPU limit`,
    },
    {
      name: 'any other refusal keeps its reason',
      code: 'query_timeout',
      reason: 'query_timeout: the read took too long',
      want: 'query_timeout: the read took too long',
    },
  ]
  it.each(cases)('$name', ({ code, reason, want }) => {
    const part = notReadPart('wallets', { code, reason })
    expect(part).toEqual({ part: 'wallets', code, reason: want })
    expect(part.reason).not.toMatch(/again|retry/i)
  })
})
