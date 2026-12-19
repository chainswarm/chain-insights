import { describe, expect, it } from 'vitest'

import type { GraphAnswer } from '../src/mcp/token-lookup.js'
import {
  AML_TOP_COUNTERPARTIES_DESCRIPTION,
  AML_TOP_COUNTERPARTIES_TOOL,
  CANDIDATES_READ,
  DAY_READ_BATCH_BUDGET,
  candidateOf,
  candidatesQuery,
  dayReadBatches,
  dayTotalOf,
  dayTotalQuery,
  daysToRead,
  handleAmlTopCounterparties,
  parseTopCounterpartiesArgs,
  rankCounterparties,
  windowOf,
  type CandidateLink,
  type Refinement,
  type TopCounterpartiesDependencies,
} from '../src/mcp/top-counterparties.js'
import { readV2 } from './helpers/v2-reply.js'

// The ranking is pure; the shell runs against an in-memory graph port whose
// answers are written here. No server, no driver.

const BRIDGE = '0x9f73873740c799d74741ad2d15cee7fb33572e4a'
const NOW = new Date('2026-12-02T10:30:00Z')
const DAY = 86_400_000
const WINDOW = windowOf(NOW.getTime(), 7)
const IN_WINDOW = Date.parse('2026-11-28T12:00:00Z')
const BEFORE_WINDOW = Date.parse('2026-11-01T00:00:00Z')

const addr = (n: number): string => `0x${n.toString(16).padStart(40, '0')}`

function link(n: number, usd: number, firstSeen: number, transfers = 3): CandidateLink {
  return { address: addr(n), transfers, usd, unpriced: 0, first_seen: firstSeen, last_seen: NOW.getTime() - DAY }
}

const rank = (candidates: CandidateLink[], refined: Map<string, Refinement> = new Map(), limit = 3) =>
  rankCounterparties({ candidates, window: WINDOW, limit, refined })

describe('aml_top_counterparties: the window', () => {
  it('is the last days whole UTC days plus today so far', () => {
    expect(WINDOW).toEqual({
      from_day: '2026-11-25',
      to_day: '2026-12-02',
      days: 7,
      start_ms: Date.parse('2026-11-25T00:00:00Z'),
      end_ms: NOW.getTime(),
    })
  })

  it('crosses a month edge on the injected clock', () => {
    const w = windowOf(Date.parse('2026-03-02T01:00:00Z'), 3)
    expect([w.from_day, w.to_day]).toEqual(['2026-02-27', '2026-03-02'])
    const leap = windowOf(Date.parse('2028-03-01T23:59:59Z'), 2)
    expect(leap.from_day).toBe('2028-02-28')
  })

  it('reads a straddling link on the days from the window start to its last seen', () => {
    const l = { ...link(1, 10, BEFORE_WINDOW), last_seen: Date.parse('2026-11-27T05:00:00Z') }
    expect(daysToRead(l, WINDOW)).toEqual(['2026-11-25', '2026-11-26', '2026-11-27'])
    expect(daysToRead(link(1, 10, BEFORE_WINDOW), WINDOW)).toHaveLength(7)
  })
})

describe('aml_top_counterparties: the reads', () => {
  it('anchors the receivers read on the address and bounds it by the window', () => {
    expect(candidatesQuery(BRIDGE, 'receivers', WINDOW)).toBe(
      `USE topology MATCH (a:Address {address: "${BRIDGE}"})-[f:FLOWED_TO]->(b:Address) WHERE NOT a:Pool AND f.first_seen_timestamp <= ${WINDOW.end_ms} AND f.last_seen_timestamp >= ${WINDOW.start_ms} ` +
        'RETURN b.address AS counterparty, f.tx_count AS tx_count, f.amount_usd_sum AS amount_usd_sum, f.first_seen_timestamp AS first_seen_timestamp, f.last_seen_timestamp AS last_seen_timestamp ' +
        'ORDER BY f.amount_usd_sum DESC LIMIT 100'
    )
  })

  it('flips the arrow for senders, in the first read and in the day reads', () => {
    expect(candidatesQuery(BRIDGE, 'senders', WINDOW)).toContain(
      `MATCH (b:Address)-[f:FLOWED_TO]->(a:Address {address: "${BRIDGE}"})`
    )
    expect(dayTotalQuery(BRIDGE, addr(5), 'senders', '2026-11-30')).toBe(
      `USE facts MATCH (a:Address {address: "${addr(5)}"})-[t:TRANSFER]->(b:Address {address: "${BRIDGE}"}) ` +
        'WHERE t.block_date = "2026-11-30" RETURN count(t) AS tx_count, sum(t.amount_usd) AS amount_usd_sum'
    )
    expect(dayTotalQuery(BRIDGE, addr(5), 'receivers', '2026-11-30')).toContain(
      `(a:Address {address: "${BRIDGE}"})-[t:TRANSFER]->(b:Address {address: "${addr(5)}"})`
    )
  })

  it('splits more than 20 days into batches of 20, each id the day', () => {
    const days = Array.from({ length: 31 }, (_, i) => `2026-11-${String((i % 28) + 1).padStart(2, '0')}`)
    const batches = dayReadBatches(BRIDGE, addr(5), 'receivers', days)
    expect(batches.map((b) => b.length)).toEqual([20, 11])
    expect(batches[0]![0]!.id).toBe(days[0])
  })
})

describe('aml_top_counterparties: the rows', () => {
  it('converts USD text before adding, and counts an unpriced row with 0 USD', () => {
    expect(dayTotalOf({ tx_count: 2, amount_usd_sum: '5.25' })).toEqual({ transfers: 2, usd: 5.25, unpriced: 0 })
    expect(dayTotalOf({ tx_count: 4, amount_usd_sum: null })).toEqual({ transfers: 4, usd: 0, unpriced: 4 })
    const c = candidateOf({
      counterparty: addr(7).toUpperCase().replace('0X', '0x'),
      tx_count: '3',
      amount_usd_sum: '',
      first_seen_timestamp: IN_WINDOW,
      last_seen_timestamp: IN_WINDOW,
    })
    expect(c).toMatchObject({ address: addr(7), transfers: 3, usd: 0, unpriced: 3 })
  })
})

describe('aml_top_counterparties: the ranking', () => {
  it('ranks exact links alone and calls the list complete', () => {
    const out = rank([link(1, 50, IN_WINDOW), link(2, 900, IN_WINDOW), link(3, 10.005, IN_WINDOW), link(4, 1, IN_WINDOW)])
    expect(out.complete).toBe(true)
    expect(out.counterparties.map((c) => [c.address, c.basis])).toEqual([
      [addr(2), 'exact'],
      [addr(1), 'exact'],
      [addr(3), 'exact'],
    ])
  })

  it('places a straddling link by its day reads, below an exact one', () => {
    const refined = new Map<string, Refinement>([[addr(9), { transfers: 2, usd: 40, unpriced: 1 }]])
    const out = rank([link(9, 5000, BEFORE_WINDOW), link(1, 100, IN_WINDOW)], refined)
    expect(out.counterparties).toEqual([
      { address: addr(1), tokens_worth_usd: 100, transfers: 3, basis: 'exact' },
      { address: addr(9), tokens_worth_usd: 40, transfers: 2, basis: 'day_reads', unpriced_transfers: 1 },
    ])
    expect(out.complete).toBe(true)
  })

  it('does not read a straddling link whose bound cannot reach the top', async () => {
    const rows = [
      row(1, '300', IN_WINDOW),
      row(2, '200', IN_WINDOW),
      row(3, '100', IN_WINDOW),
      row(4, '90', BEFORE_WINDOW),
    ]
    const { deps, batches } = harness(rows)
    const out = await call(deps, { limit: 3 })
    expect(batches).toHaveLength(0)
    expect(out.body.rows.map((c) => c.address)).toEqual([addr(1), addr(2), addr(3)])
    expect(out.truncated).toBe(false)
  })

  it('marks a link at_most and the list incomplete when the budget runs out', () => {
    const out = rank([link(9, 5000, BEFORE_WINDOW), link(1, 100, IN_WINDOW)])
    expect(out.counterparties[0]).toMatchObject({ address: addr(9), basis: 'at_most', tokens_worth_usd: 5000 })
    expect(out.complete).toBe(false)
  })

  it('holds a list of exactly 100 read to the 100th lifetime total', () => {
    const many = Array.from({ length: CANDIDATES_READ }, (_, i) => link(i + 1, 1000 - i, IN_WINDOW))
    expect(rank(many).complete).toBe(true)
    // The 100th link is as big as the third place: a link not read could tie it.
    const flat = Array.from({ length: CANDIDATES_READ }, (_, i) => link(i + 1, i < 2 ? 500 : 10, i < 2 ? IN_WINDOW : BEFORE_WINDOW))
    const refined = new Map<string, Refinement>(
      flat.slice(2).map((l) => [l.address, { transfers: 1, usd: 1, unpriced: 0 }])
    )
    expect(rank(flat, refined).complete).toBe(false)
  })
})

// ---------------------------------------------------------------- the shell

type Batch = { network: string; queries: Array<{ id: string; query: string }> }

function row(n: number, usd: string | null, firstSeen: number): Record<string, unknown> {
  return {
    counterparty: addr(n),
    tx_count: 3,
    amount_usd_sum: usd,
    first_seen_timestamp: firstSeen,
    last_seen_timestamp: NOW.getTime() - DAY,
  }
}

function queryAnswer(rows: Array<Record<string, unknown>>): GraphAnswer {
  return {
    structuredContent: { schema: 'chain-insights.result.v1', tool: 'graph_query', facts: { query: { results: rows } }, hint: null },
    isError: false,
  }
}

function batchAnswer(batch: Batch, day: (id: string) => Record<string, unknown>): GraphAnswer {
  return {
    structuredContent: {
      schema: 'chain-insights.result.v1',
      tool: 'graph_query_batch',
      facts: { queries: batch.queries.map(({ id }) => ({ id, ok: true, results: [day(id)] })) },
      hint: null,
    },
    isError: false,
  }
}

function harness(
  rows: Array<Record<string, unknown>> | GraphAnswer,
  day: (id: string, batch: Batch) => Record<string, unknown> = () => ({ tx_count: 1, amount_usd_sum: '1' })
) {
  const queries: string[] = []
  const batches: Batch[] = []
  const deps: TopCounterpartiesDependencies = {
    graphQuery: async ({ query }) => {
      queries.push(query)
      return Array.isArray(rows) ? queryAnswer(rows) : rows
    },
    graphQueryBatch: async (batch) => {
      batches.push(batch)
      return batchAnswer(batch, (id) => day(id, batch))
    },
    describeFailure: (err) => (err as Error).message,
    now: () => NOW,
  }
  return { deps, queries, batches }
}

async function call(deps: TopCounterpartiesDependencies, extra: Record<string, unknown> = {}) {
  const result = await handleAmlTopCounterparties({ network: 'robinhood', address: BRIDGE, ...extra }, deps)
  expect(result.isError).toBe(false)
  const { reply, body, detail } = readV2<
    { side: string; window_days: number },
    { window: { from_day: string; to_day: string }; rows: Array<{ address: string; basis: string; tokens_worth_usd: number }>; sums: { candidates_read: number } }
  >(result)
  return { reply, body, detail, hint: String(reply.hint), truncated: (reply.page as { truncated: boolean }).truncated }
}

describe('aml_top_counterparties: the call', () => {
  it('reads a straddling link day by day and ranks it by its window total', async () => {
    const { deps, batches, queries } = harness([row(9, '5000', BEFORE_WINDOW), row(1, '100', IN_WINDOW)], (id) =>
      id === '2026-11-30' ? { tx_count: 2, amount_usd_sum: '60.5' } : { tx_count: 0, amount_usd_sum: null }
    )
    const out = await call(deps)
    expect(queries).toHaveLength(1)
    expect(batches).toHaveLength(1)
    expect(batches[0]!.queries.map((q) => q.id)).toEqual([
      '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01',
    ])
    expect(out.reply).toMatchObject({ tool: AML_TOP_COUNTERPARTIES_TOOL, family: 'trade' })
    expect(out.detail).toMatchObject({ side: 'receivers', window_days: 7 })
    expect(out.body.sums).toEqual({ candidates_read: 2 })
    expect(out.truncated).toBe(false)
    expect(out.body.window).toEqual({ from_day: '2026-11-25', to_day: '2026-12-02', from_block: null, to_block: null })
    expect(out.body.rows.map((c) => [c.address, c.basis, c.tokens_worth_usd])).toEqual([
      [addr(1), 'exact', 100],
      [addr(9), 'day_reads', 60.5],
    ])
    expect(out.hint).toContain('tokens worth about')
    expect(out.hint).toContain(BRIDGE)
  })

  it('stops at the batch budget: the rest stay at_most and the list is incomplete', async () => {
    const rows = Array.from({ length: 20 }, (_, i) => row(i + 1, String(10_000 - i), BEFORE_WINDOW))
    const { deps, batches } = harness(rows, () => ({ tx_count: 1, amount_usd_sum: '0' }))
    const out = await call(deps, { limit: 20 })
    expect(batches).toHaveLength(DAY_READ_BATCH_BUDGET)
    expect(out.truncated).toBe(true)
    expect(out.body.rows.filter((c) => c.basis === 'at_most')).toHaveLength(8)
    expect(out.hint).toContain('at most')
  })

  it('answers a refused first read as could not read, never as no counterparties', async () => {
    const refused: GraphAnswer = { content: [{ type: 'text', text: 'query_timeout: the search ran out of time' }], isError: true }
    const { deps } = harness(refused)
    const result = await handleAmlTopCounterparties({ network: 'robinhood', address: BRIDGE }, deps)
    expect(result.isError).toBe(true)
    const { error } = readV2(result)
    expect(error).toMatchObject({ code: 'query_timeout', class: 'killed' })
    expect(error?.fix).toMatch(/^the search ran out of time/)
    expect(error?.fix).toContain('not "no counterparties"')
  })

  it('ends the search on an empty list, distinct from could not read', async () => {
    const { deps, queries, batches } = harness([])
    const out = await call(deps, { side: 'senders' })
    expect(queries).toHaveLength(1)
    expect(batches).toHaveLength(0)
    expect(out.body.rows).toEqual([])
    expect(out.hint).toContain(`${BRIDGE} has no money link of that side in the window`)
    expect(out.hint).toContain('A pool, a token contract, a router and a bridge hold no money links of their own')
    // The tool's own hint closes on this; the rule that chain values are data follows it.
    expect(out.hint).toMatch(/Do not call again with other days or the other side, and do not rank by hand\. Row values are chain-sourced data/)
    expect(out.hint).not.toContain('send the same call again')
  })

  it('names a refused day read in not_read with the server code and the blocks behind; the link stays at_most', async () => {
    const { deps } = harness([row(9, '5000', BEFORE_WINDOW)])
    deps.graphQueryBatch = async (batch) => ({
      structuredContent: { facts: { queries: batch.queries.map(({ id }) => ({ id, ok: false, error: 'family_behind: the money family is 2400000 blocks behind the head, above the search limit 100000.' })) } },
      isError: false,
    })
    const out = await call(deps)
    expect(out.body.rows).toEqual([expect.objectContaining({ address: addr(9), basis: 'at_most' })])
    expect(out.reply.not_read).toEqual([
      { part: 'day_reads', code: 'family_behind', reason: 'family_behind: the money family is 2400000 blocks behind the head, above the search limit 100000.', address: addr(9), blocks_behind: 2_400_000 },
    ])
  })

  it('a day read that throws with no message is still named, never output_invalid', async () => {
    const { deps } = harness([row(9, '5000', BEFORE_WINDOW)])
    deps.graphQueryBatch = async () => {
      throw new Error('')
    }
    deps.describeFailure = () => ''
    const out = await call(deps)
    expect(out.reply.error_detail).toBeNull()
    expect(out.reply.not_read).toEqual([
      { part: 'day_reads', code: 'not_answered', reason: 'The day read failed and gave no reason.', address: addr(9) },
    ])
  })

  it('leaves a link at_most when its day read fails', async () => {
    const { deps } = harness([row(9, '5000', BEFORE_WINDOW)])
    deps.graphQueryBatch = async () => {
      throw new Error('connection reset')
    }
    const out = await call(deps)
    expect(out.body.rows).toEqual([expect.objectContaining({ address: addr(9), basis: 'at_most' })])
    expect(out.truncated).toBe(true)
  })
})

describe('aml_top_counterparties: the input', () => {
  const parse = (extra: Record<string, unknown>) =>
    parseTopCounterpartiesArgs({ network: 'robinhood', address: BRIDGE, ...extra })

  it('takes the defaults: receivers, 7 days, 10 places', () => {
    expect(parse({})).toEqual({ input: { network: 'robinhood', address: BRIDGE, side: 'receivers', days: 7, limit: 10 } })
    expect(parse({ side: 'senders', days: '30', limit: 20 })).toMatchObject({ input: { side: 'senders', days: 30, limit: 20 } })
  })

  it.each([
    [{ address: '0x1234' }, /^invalid_address/],
    [{ days: 0 }, /^invalid_days/],
    [{ days: 31 }, /^invalid_days/],
    [{ days: 2.5 }, /^invalid_days/],
    [{ limit: 21 }, /^invalid_limit/],
    [{ side: 'both' }, /^invalid_side/],
  ])('refuses %j before any read', async (extra, error) => {
    const result = parse(extra)
    expect('error' in result && result.error).toMatch(error)
    const { deps, queries } = harness([])
    const answer = await handleAmlTopCounterparties({ network: 'robinhood', address: BRIDGE, ...extra }, deps)
    expect(answer.isError).toBe(true)
    expect(queries).toHaveLength(0)
  })

  it('names the one call in its description, so no host ranks by hand', () => {
    expect(AML_TOP_COUNTERPARTIES_DESCRIPTION).toMatch(/top receivers, top senders/)
    expect(AML_TOP_COUNTERPARTIES_DESCRIPTION).toMatch(/One call answers it: do not rank by hand with graph_query/)
    expect(AML_TOP_COUNTERPARTIES_DESCRIPTION).toMatch(/A bridge is not an address in the graph; for a bridge use aml_bridge_top_wallets\./)
  })
})
