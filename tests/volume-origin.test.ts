import { describe, expect, it } from 'vitest'

import type { GraphAnswer } from '../src/mcp/token-lookup.js'
import {
  TRADE_VOLUME_ORIGIN_DESCRIPTION,
  handleTradeVolumeOrigin,
  refusesDayStates,
  type VolumeOriginDependencies,
} from '../src/mcp/volume-origin.js'
import { readV2 } from './helpers/v2-reply.js'

// The shell of trade_evm_volume_origin around an in-memory graph port: each call
// answers from a list written here. No server, no driver.

const PONS = '0x39dbed3a2bd333467115de45665cc57f813c4571'
const NOW = new Date('2026-12-01T10:00:00Z')

type Reply = Array<Record<string, unknown>> | { error: string }
type Batch = { network: string; queries: Array<{ id: string; query: string }> }

function answerOf(batch: Batch, replies: Record<string, Reply>): GraphAnswer {
  return {
    structuredContent: {
      schema: 'chain-insights.result.v1',
      tool: 'graph_query_batch',
      facts: {
        queries: batch.queries.map(({ id }) => {
          const reply = replies[id] ?? []
          return Array.isArray(reply)
            ? { id, ok: true, results: reply, count: reply.length }
            : { id, ok: false, error: reply.error, results: [] }
        }),
      },
      hint: null,
    },
    isError: false,
  }
}

/** One reply set per batch sent, in order. */
function harness(...batches: Array<Record<string, Reply>>) {
  const sent: Batch[] = []
  const deps: VolumeOriginDependencies = {
    graphQueryBatch: async (batch) => {
      sent.push(batch)
      return answerOf(batch, batches[sent.length - 1] ?? {})
    },
    describeFailure: (err) => (err as Error).message,
    now: () => NOW,
  }
  return { sent, deps }
}

const RETRY_HINT = /send the same call again once|try again|retry/i

describe('trade_evm_volume_origin: a read too big for one window', () => {
  const limits = [
    { code: 'facts_query_memory_limit', part: 'sealed' },
    { code: 'facts_query_cpu_limit', part: 'open' },
  ]
  it.each(limits)('$code on the window: the token is named, no volume, not_read says one window', async ({ code, part }) => {
    const error = `${code}: the ${part} part of TokenWindow passed the server's limit`
    const { sent, deps } = harness({
      window: { error },
      days: { error },
      wallets: [{ wallet: PONS, swaps: 1, days: 1, bought_usd: 1, sold_usd: 0, net_usd: 1 }],
    })
    const result = await handleTradeVolumeOrigin({ network: 'robinhood', token: PONS }, deps)
    expect(result.isError).toBe(false)
    expect(sent).toHaveLength(1)
    const { reply, body, detail } = readV2(result)
    // No window and no totals: the body's window is null, its sums empty, the token named in detail.
    expect(reply).toMatchObject({ tool: 'trade_evm_volume_origin', family: 'trade' })
    expect(body).toMatchObject({ window: null, sums: {} })
    expect(detail).toMatchObject({ token: PONS })
    expect(detail).not.toHaveProperty('totals_source')
    expect(reply.not_read).toEqual([
      { part: 'window', code, reason: `this token could not be read in one window: ${error}` },
      { part: 'days', code, reason: `this token could not be read in one window: ${error}` },
    ])
    expect(result.content[0]!.text).not.toMatch(RETRY_HINT)
  })

  it('another refusal of the window is an error with no retry hint', async () => {
    const { deps } = harness({ window: { error: 'query_timeout: the read took too long' } })
    const result = await handleTradeVolumeOrigin({ network: 'robinhood', token: PONS }, deps)
    expect(result.isError).toBe(true)
    const { error } = readV2(result)
    expect(error).toMatchObject({ code: 'query_timeout', class: 'killed' })
    expect(error?.fix).toContain('This is not "no volume".')
    expect(error?.fix).not.toMatch(RETRY_HINT)
  })
})

describe('trade_evm_volume_origin: closed days and today', () => {
  it('asks for sealed_through and day_state', async () => {
    const { sent, deps } = harness({ window: [{ swaps: 0, wallets: 0, sealed_through: '2026-11-30' }] })
    await handleTradeVolumeOrigin({ network: 'robinhood', token: PONS }, deps)
    const queries = new Map(sent[0]!.queries.map(({ id, query }) => [id, query]))
    expect(queries.get('window')).toContain('t.sealed_through AS sealed_through')
    expect(queries.get('days')).toContain('t.day_state AS day_state')
  })

  it('reads an older server again without them, once, and says nothing extra', async () => {
    const { sent, deps } = harness(
      {
        window: { error: 'facts_no_anchor: sealed_through is not served on a TokenWindow node: it serves swaps, wallets' },
        days: { error: 'facts_no_anchor: day_state is not served on a TokenDay node: it serves block_date, swaps' },
      },
      { window: [{ swaps: 0, wallets: 0, from_date: '2026-11-01', to_date: '2026-12-01' }] }
    )
    const result = await handleTradeVolumeOrigin({ network: 'robinhood', token: PONS }, deps)
    expect(result.isError).toBe(false)
    expect(sent).toHaveLength(2)
    expect(sent[1]!.queries.map(({ query }) => query).join(' ')).not.toMatch(/sealed_through|day_state/)
    // The raw window of the tool, with its counts and day notes, stays in detail.window.
    const window = readV2<{ window: Record<string, unknown> }>(result).detail.window
    expect(window).not.toHaveProperty('closed_through')
    expect(window).not.toHaveProperty('days_note')
  })

  it.each([
    ['facts_no_anchor: sealed_through is not served on a TokenWindow node: it serves swaps', true],
    ['facts_no_anchor: day_state is not served on a TokenDay node', true],
    ['facts_no_anchor: name the token by its contract', false],
  ])('an older server is told by its refusal: %s', (reason, older) => {
    expect(refusesDayStates(reason)).toBe(older)
  })
})

describe('trade_evm_volume_origin: the description', () => {
  it('carries the closed-day rule and the one-window rule, and no retry hint', () => {
    expect(TRADE_VOLUME_ORIGIN_DESCRIPTION).toContain('window.closed_through')
    expect(TRADE_VOLUME_ORIGIN_DESCRIPTION).toContain('today so far')
    expect(TRADE_VOLUME_ORIGIN_DESCRIPTION).toContain('could not be read in one window')
    expect(TRADE_VOLUME_ORIGIN_DESCRIPTION).not.toMatch(RETRY_HINT)
  })
})
