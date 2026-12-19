import { describe, expect, it } from 'vitest'

import type { GraphAnswer } from '../src/mcp/token-lookup.js'
import {
  AML_BRIDGE_TOP_WALLETS_DESCRIPTION,
  AML_BRIDGE_TOP_WALLETS_TOOL,
  HEAD_QUERY,
  WALLET_ROWS_READ,
  blockQuery,
  endpointsQuery,
  groupEndpoints,
  guessHeight,
  handleAmlBridgeTopWallets,
  isComplete,
  parseBridgeTopWalletsArgs,
  rankWallets,
  walletRowOf,
  walletsQuery,
  windowStartHeight,
  windowStartMs,
  type BridgeTopWalletsDependencies,
  type WalletRow,
} from '../src/mcp/bridge-top-wallets.js'
import { AML_TOP_COUNTERPARTIES_DESCRIPTION } from '../src/mcp/top-counterparties.js'
import { readV2 } from './helpers/v2-reply.js'

// The window, the pick and the ranking are pure; the shell runs against an
// in-memory graph port whose answers are written here. No server, no driver.

const NOW = new Date('2026-12-02T10:30:00Z')
const START = Date.parse('2026-11-25T00:00:00Z')
const ENDPOINT = '0xa0941841c32f587d376343464099399fbdb2e834'
const LONG_ENDPOINT = `0x${'ab'.repeat(32)}`
const FROM = 120_000_000

const addr = (n: number): string => `0x${n.toString(16).padStart(40, '0')}`

function walletRow(n: number, events: number, firstHeight: number, asset = '0x500a02a20b0b0a3f3efccfc0559543f5743bd1c4', kind = 'TOKEN_DEPOSIT'): WalletRow {
  return { wallet: addr(n), kind, asset, events, amount_raw_sum: '15466407759625000000000000', first_height: firstHeight, last_height: FROM + 10 }
}

describe('aml_bridge_top_wallets: the window', () => {
  it('starts days whole UTC days before today', () => {
    expect(windowStartMs(NOW.getTime(), 7)).toBe(START)
  })

  it('finds the start height from the head, the guess block and their rate', () => {
    // 10 blocks a second: 864,000 a day. The head is 10:30 on 2 December.
    const head = { height: 100_000_000, timestamp: NOW.getTime() }
    const guess = { height: 95_800_000, timestamp: NOW.getTime() - 420_000_000 }
    const blocksBack = Math.round((NOW.getTime() - START) / 100)
    expect(windowStartHeight(head, guess, guess.height, START)).toBe(100_000_000 - blocksBack)
  })

  it('falls back to the guess height with no guess block or a rate that is not positive', () => {
    const head = { height: 5_000_000, timestamp: NOW.getTime() }
    expect(windowStartHeight(head, null, 800_000, START)).toBe(800_000)
    expect(windowStartHeight(head, { height: 5_000_000, timestamp: NOW.getTime() - 1000 }, 800_000, START)).toBe(800_000)
    expect(windowStartHeight(head, { height: 4_000_000, timestamp: NOW.getTime() + 1000 }, 800_000, START)).toBe(800_000)
  })

  it('never goes below block 1', () => {
    expect(guessHeight(1_000_000, 7)).toBe(1)
    expect(guessHeight(10_000_000, 7)).toBe(10_000_000 - 7 * 600_000)
    const head = { height: 1_000, timestamp: NOW.getTime() }
    expect(windowStartHeight(head, { height: 1, timestamp: NOW.getTime() - 1_000_000 }, 1, START)).toBe(1)
    expect(windowStartHeight(head, null, 0, START)).toBe(1)
  })
})

describe('aml_bridge_top_wallets: the reads', () => {
  it('reads the head and one block by height on USE chain', () => {
    expect(HEAD_QUERY).toBe('USE chain MATCH (h:Head) RETURN h.block_height AS height, h.block_timestamp AS ts LIMIT 1')
    expect(blockQuery(123)).toBe('USE chain MATCH (b:Block {block_height: 123}) RETURN b.block_height AS height, b.block_timestamp AS ts')
  })

  it('reads arrivals from the Chain node, and flips both reads for departures', () => {
    expect(endpointsQuery('arrivals', FROM)).toBe(
      `USE topology MATCH (c:Chain)-[r:BRIDGED]->(a:Address) WHERE r.last_height >= ${FROM} ` +
        'RETURN c.network AS remote_network, c.address AS endpoint, r.kind AS kind, count(a) AS wallets, sum(r.events) AS events ORDER BY wallets DESC LIMIT 20'
    )
    expect(endpointsQuery('departures', FROM)).toContain('MATCH (a:Address)-[r:BRIDGED]->(c:Chain) WHERE')
    expect(walletsQuery('arrivals', ENDPOINT, null, FROM)).toBe(
      `USE topology MATCH (c:Chain {address: "${ENDPOINT}"})-[r:BRIDGED]->(a:Address) WHERE r.last_height >= ${FROM} ` +
        'RETURN a.address AS wallet, r.kind AS kind, r.asset AS asset, r.events AS events, r.amount_raw_sum AS amount_raw_sum, ' +
        'r.first_height AS first_height, r.last_height AS last_height ORDER BY r.events DESC LIMIT 200'
    )
    expect(walletsQuery('departures', ENDPOINT, null, FROM)).toContain(`MATCH (a:Address)-[r:BRIDGED]->(c:Chain {address: "${ENDPOINT}"}) WHERE`)
  })

  it('adds the remote chain condition when it is known', () => {
    expect(walletsQuery('arrivals', ENDPOINT, 'base', FROM)).toContain(`WHERE r.last_height >= ${FROM} AND c.network = "base" RETURN`)
  })
})

describe('aml_bridge_top_wallets: the pick', () => {
  it('sums an endpoint over its kinds and picks the most wallets, ties by crossings', () => {
    const rows = [
      { remote_network: 'base', endpoint: addr(1), kind: 'TOKEN_DEPOSIT', wallets: 30, events: 100 },
      { remote_network: 'ethereum', endpoint: addr(2), kind: 'RETRYABLE_CREATED', wallets: 20, events: 50 },
      { remote_network: 'ethereum', endpoint: addr(2), kind: 'RETRY_ATTEMPT', wallets: 10, events: 60 },
      { remote_network: 'base', endpoint: addr(3), kind: 'TOKEN_DEPOSIT', wallets: '30', events: '400' },
      { remote_network: 'arbitrum', endpoint: addr(2), kind: 'TOKEN_DEPOSIT', wallets: 1, events: 1 },
    ]
    const out = groupEndpoints(rows)
    expect(out.map((e) => [e.endpoint, e.remote_network, e.wallets, e.crossings])).toEqual([
      [addr(3), 'base', 30, 400],
      [addr(2), 'ethereum', 30, 110],
      [addr(1), 'base', 30, 100],
      [addr(2), 'arbitrum', 1, 1],
    ])
    expect(out[1]!.kinds).toEqual(['RETRYABLE_CREATED', 'RETRY_ATTEMPT'])
  })
})

describe('aml_bridge_top_wallets: the ranking', () => {
  it('ranks wallets by crossings summed over their assets', () => {
    const out = rankWallets(
      [walletRow(1, 50, FROM + 1), walletRow(2, 40, FROM + 1), walletRow(2, 30, FROM + 2, 'NATIVE'), walletRow(3, 5, FROM + 1)],
      FROM,
      2
    )
    expect(out.map((w) => [w.address, w.crossings])).toEqual([
      [addr(2), 70],
      [addr(1), 50],
    ])
    expect(out[0]!.assets.map((a) => [a.asset, a.crossings])).toEqual([
      ['0x500a02a20b0b0a3f3efccfc0559543f5743bd1c4', 40],
      ['NATIVE', 30],
    ])
  })

  it('is exact only when every link of the wallet started in the window', () => {
    const out = rankWallets([walletRow(1, 5, FROM), walletRow(2, 5, FROM + 1), walletRow(2, 1, FROM - 1, 'NATIVE')], FROM, 10)
    expect(Object.fromEntries(out.map((w) => [w.address, w.basis]))).toEqual({ [addr(1)]: 'exact', [addr(2)]: 'at_most' })
  })

  it('is complete below 200 rows read', () => {
    expect(isComplete(WALLET_ROWS_READ - 1)).toBe(true)
    expect(isComplete(WALLET_ROWS_READ)).toBe(false)
  })

  it('keeps amounts as text, never a float', () => {
    const row = walletRowOf({
      wallet: addr(9).toUpperCase().replace('0X', '0x'),
      kind: 'TOKEN_DEPOSIT',
      asset: 'native',
      events: '3',
      amount_raw_sum: '15466407759625000000000001',
      first_height: FROM,
      last_height: FROM,
    })
    expect(row).toMatchObject({ wallet: addr(9), asset: 'NATIVE', events: 3, amount_raw_sum: '15466407759625000000000001' })
    expect(walletRowOf({ wallet: addr(1), events: 1, amount_raw_sum: 12, first_height: 1, last_height: 1 })!.amount_raw_sum).toBe('12')
  })
})

// ---------------------------------------------------------------- the shell

function queryAnswer(rows: Array<Record<string, unknown>>): GraphAnswer {
  return {
    structuredContent: { schema: 'chain-insights.result.v1', tool: 'graph_query', facts: { query: { results: rows } }, hint: null },
    isError: false,
  }
}

const HEAD = { height: 127_825_299, ts: Date.parse('2026-12-02T10:00:00Z') }

/** An in-memory graph port: the head, the guess block, the endpoints and the wallets, by the read's shape. */
function harness(answers: {
  block?: Array<Record<string, unknown>>
  endpoints?: Array<Record<string, unknown>> | GraphAnswer
  wallets?: Array<Record<string, unknown>> | GraphAnswer
}) {
  const queries: string[] = []
  const reply = (value: Array<Record<string, unknown>> | GraphAnswer | undefined) =>
    Array.isArray(value) ? queryAnswer(value) : (value ?? queryAnswer([]))
  const deps: BridgeTopWalletsDependencies = {
    graphQuery: async ({ query }) => {
      queries.push(query)
      if (query.includes('(h:Head)')) return queryAnswer([HEAD])
      if (query.includes('(b:Block')) return reply(answers.block ?? [{ height: HEAD.height - 4_200_000, ts: HEAD.ts - 420_000_000 }])
      if (query.includes('count(a) AS wallets')) return reply(answers.endpoints)
      return reply(answers.wallets)
    },
    describeFailure: (err) => (err as Error).message,
    now: () => NOW,
  }
  return { deps, queries }
}

async function call(deps: BridgeTopWalletsDependencies, extra: Record<string, unknown> = {}) {
  const result = await handleAmlBridgeTopWallets({ network: 'robinhood', ...extra }, deps)
  expect(result.isError).toBe(false)
  type Wallet = { address: string; crossings: number; basis: string; assets: Array<{ amount_raw_sum: string | null }> }
  const { reply, body, detail } = readV2<
    {
      direction: string
      picked: { endpoint: string; remote_network: string | null; picked_by: string } | null
      endpoints?: Array<{ endpoint: string }>
      window: { days: number; from_about_utc: string }
    },
    { window: { from_day: string; to_day: string; from_block: number }; rows: Wallet[]; sums: { rows_read: number } }
  >(result)
  // Each value read from its place in result.v2: the window's start height is from_block, its day count and
  // start time are in detail.window, the wallets are the rows, an incomplete read is a truncated page.
  return {
    tool: String(reply.tool),
    direction: detail.direction,
    window: { from_height: body.window.from_block, from_day: body.window.from_day, to_day: body.window.to_day, ...detail.window },
    picked: detail.picked,
    endpoints: detail.endpoints,
    wallets: body.rows,
    rows_read: body.sums.rows_read,
    complete: !(reply.page as { truncated: boolean }).truncated,
    hint: String(reply.hint),
  }
}

const walletResult = (n: number, events: number, first: number) => ({
  wallet: addr(n),
  kind: 'TOKEN_DEPOSIT',
  asset: '0x500a02a20b0b0a3f3efccfc0559543f5743bd1c4',
  events,
  amount_raw_sum: '1000000000000000000',
  first_height: first,
  last_height: HEAD.height,
})

describe('aml_bridge_top_wallets: the call', () => {
  it('picks the busiest endpoint, reads its wallets and says so', async () => {
    const { deps, queries } = harness({
      endpoints: [
        { remote_network: 'ethereum', endpoint: addr(7), kind: 'TOKEN_DEPOSIT', wallets: 52, events: 2393 },
        { remote_network: 'base', endpoint: ENDPOINT, kind: 'TOKEN_DEPOSIT', wallets: 121, events: 7291 },
      ],
      wallets: [walletResult(1, 90, HEAD.height - 10), walletResult(2, 6891, 1)],
    })
    const out = await call(deps)
    expect(queries).toHaveLength(4)
    expect(out.tool).toBe(AML_BRIDGE_TOP_WALLETS_TOOL)
    expect(out.direction).toBe('arrivals')
    expect(out.picked).toEqual({ endpoint: ENDPOINT, remote_network: 'base', picked_by: 'busiest' })
    expect(out.endpoints!.map((e) => e.endpoint)).toEqual([ENDPOINT, addr(7)])
    expect(queries[3]).toContain(`(c:Chain {address: "${ENDPOINT}"})-[r:BRIDGED]->(a:Address) WHERE r.last_height >= ${out.window.from_height} AND c.network = "base"`)
    expect(out.window).toMatchObject({ from_about_utc: '2026-11-25 00:00:00 UTC', from_day: '2026-11-25', to_day: '2026-12-02', days: 7 })
    expect(out.wallets.map((w) => [w.address, w.crossings, w.basis])).toEqual([
      [addr(2), 6891, 'at_most'],
      [addr(1), 90, 'exact'],
    ])
    expect(out.wallets[0]!.assets[0]!.amount_raw_sum).toBe('1000000000000000000')
    expect(out.complete).toBe(true)
    expect(out.hint).toContain(ENDPOINT)
    expect(out.hint).toContain('busiest')
    expect(out.hint).toContain('at most')
    expect(out.hint).toContain('Never say USD')
  })

  it('skips the endpoint read when the caller names the endpoint', async () => {
    const { deps, queries } = harness({ wallets: [walletResult(1, 3, HEAD.height)] })
    const out = await call(deps, { endpoint: LONG_ENDPOINT.toUpperCase().replace('0X', '0x'), direction: 'departures' })
    expect(queries.some((q) => q.includes('count(a) AS wallets'))).toBe(false)
    expect(out.picked).toEqual({ endpoint: LONG_ENDPOINT, remote_network: null, picked_by: 'caller' })
    expect(out.endpoints).toBeUndefined()
    expect(queries[2]).toContain(`(a:Address)-[r:BRIDGED]->(c:Chain {address: "${LONG_ENDPOINT}"})`)
    expect(queries[2]).not.toContain('c.network')
  })

  it('answers zero endpoints in the window honestly, and ends the search', async () => {
    const { deps, queries } = harness({ endpoints: [] })
    const out = await call(deps)
    expect(queries).toHaveLength(3)
    expect(out.picked).toBeNull()
    expect(out.wallets).toEqual([])
    expect(out.hint).toContain('no bridge crossing in the window')
    expect(out.hint).toContain('Do not call again with other days or the other direction, and do not rank by hand.')
  })

  it('uses the guess height when the guess block is missing', async () => {
    const { deps } = harness({ block: [], endpoints: [] })
    const out = await call(deps, { days: 3 })
    expect(out.window.from_height).toBe(HEAD.height - 3 * 600_000)
  })

  it('answers a refused read as could not read, never as no crossing', async () => {
    const refused: GraphAnswer = { content: [{ type: 'text', text: 'query_timeout: the search ran out of time' }], isError: true }
    const { deps } = harness({ endpoints: refused })
    const result = await handleAmlBridgeTopWallets({ network: 'robinhood' }, deps)
    expect(result.isError).toBe(true)
    const { error } = readV2(result)
    expect(error).toMatchObject({ code: 'query_timeout', class: 'killed' })
    expect(error?.fix).toContain('not "no bridge crossing"')
  })

  it('answers a thrown wallet read as could not read', async () => {
    const { deps } = harness({})
    const inner = deps.graphQuery
    deps.graphQuery = async (args) => {
      if (args.query.includes('a.address AS wallet')) throw new Error('connection reset')
      return inner(args)
    }
    const result = await handleAmlBridgeTopWallets({ network: 'robinhood', endpoint: ENDPOINT }, deps)
    expect(result.isError).toBe(true)
    expect(readV2(result).error?.fix).toContain('connection reset')
  })
})

describe('aml_bridge_top_wallets: the input', () => {
  const parse = (extra: Record<string, unknown>) => parseBridgeTopWalletsArgs({ network: 'robinhood', ...extra })

  it('takes the defaults: arrivals, 7 days, 10 places, the busiest endpoint', () => {
    expect(parse({})).toEqual({
      input: { network: 'robinhood', direction: 'arrivals', days: 7, limit: 10, endpoint: null, remote_network: null },
    })
    expect(parse({ direction: 'Departures', days: '30', limit: 20, endpoint: ENDPOINT, remote_network: 'Base' })).toMatchObject({
      input: { direction: 'departures', days: 30, limit: 20, endpoint: ENDPOINT, remote_network: 'base' },
    })
  })

  it.each([
    [{ endpoint: '0x1234' }, /^invalid_endpoint/],
    [{ endpoint: `${ENDPOINT}") RETURN 1 //` }, /^invalid_endpoint/],
    [{ days: 0 }, /^invalid_days/],
    [{ days: 31 }, /^invalid_days/],
    [{ limit: 21 }, /^invalid_limit/],
    [{ direction: 'both' }, /^invalid_direction/],
    [{ remote_network: 'base' }, /^invalid_remote_network/],
    [{ endpoint: ENDPOINT, remote_network: 'base" OR 1=1' }, /^invalid_remote_network/],
  ])('refuses %j before any read', async (extra, error) => {
    const result = parse(extra)
    expect('error' in result && result.error).toMatch(error)
    const { deps, queries } = harness({})
    const answer = await handleAmlBridgeTopWallets({ network: 'robinhood', ...extra }, deps)
    expect(answer.isError).toBe(true)
    expect(queries).toHaveLength(0)
  })

  it('names the bridge questions and keeps them away from aml_top_counterparties', () => {
    expect(AML_BRIDGE_TOP_WALLETS_DESCRIPTION).toMatch(/A bridge is not an address in the graph/)
    expect(AML_BRIDGE_TOP_WALLETS_DESCRIPTION).toMatch(/never pass a bridge to aml_top_counterparties/)
    expect(AML_TOP_COUNTERPARTIES_DESCRIPTION).toMatch(/for a bridge use aml_bridge_top_wallets/)
  })
})
