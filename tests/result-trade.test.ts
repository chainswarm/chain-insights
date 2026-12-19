// The eight trade tools reply in chain-insights.result.v2: one builder for the
// family (decideTradeReply), every recorded raw reply through it, the five
// loose fits of the family table, and the decoder's failed read as an error
// with its cause.
import { describe, expect, it } from 'vitest'
import { handleAmlBridgeTopWallets, type BridgeTopWalletsDependencies } from '../src/mcp/bridge-top-wallets.js'
import { handleDexDecodeTransaction } from '../src/mcp/dex-transaction.js'
import { answered, failedWith, outcomeOfReply, type Json } from '../src/mcp/result/build.js'
import { TOOL_FAMILY } from '../src/mcp/result/core.js'
import {
  BRIDGE_TOP_WALLETS_PLACES,
  DEX_DECODE_PLACES,
  SMART_MONEY_PLACES,
  SUBNET_ACTIVITY_PLACES,
  TOP_COUNTERPARTIES_PLACES,
  VOLUME_ORIGIN_PLACES,
  WALLET_RECORD_PLACES,
  decideTradeReply,
  type TradeTool,
} from '../src/mcp/result/trade.js'
import { TOOL_RESULT_SCHEMAS } from '../src/mcp/result/tools.js'
import { handleTradeSmartFlow, type SmartMoneyDependencies } from '../src/mcp/smart-money.js'
import { handleSubnetActivity } from '../src/mcp/subnet-activity.js'
import { handleAmlTopCounterparties, type TopCounterpartiesDependencies } from '../src/mcp/top-counterparties.js'
import { rawRecordings, type RawRecording } from './helpers/recorded-replies.js'
import { madeUpHash } from './helpers/result-samples.js'
import { readV2 } from './helpers/v2-reply.js'

const TRADE_TOOLS: TradeTool[] = [
  'trade_volume_origin',
  'trade_smart_flow',
  'trade_token_smart_money',
  'trade_wallet_record',
  'trade_subnet_activity',
  'aml_top_counterparties',
  'aml_bridge_top_wallets',
  'dex_decode_transaction',
]
const PLACES: Record<TradeTool, Readonly<Record<string, string>>> = {
  trade_volume_origin: VOLUME_ORIGIN_PLACES,
  trade_smart_flow: SMART_MONEY_PLACES,
  trade_token_smart_money: SMART_MONEY_PLACES,
  trade_wallet_record: WALLET_RECORD_PLACES,
  trade_subnet_activity: SUBNET_ACTIVITY_PLACES,
  aml_top_counterparties: TOP_COUNTERPARTIES_PLACES,
  aml_bridge_top_wallets: BRIDGE_TOP_WALLETS_PLACES,
  dex_decode_transaction: DEX_DECODE_PLACES,
}
const recordings = rawRecordings().filter((rec) => (TRADE_TOOLS as string[]).includes(rec.tool))

function decide(rec: RawRecording, change: (structured: Json) => Json = (structured) => structured) {
  const tool = rec.tool as TradeTool
  const outcome = outcomeOfReply(tool, rec.reply)
  return decideTradeReply({ tool, arguments: rec.arguments, outcome: outcome.kind === 'answer' ? answered(change(outcome.structured)) : outcome })
}

function replyOf(file: string, change?: (structured: Json) => Json): Json {
  const rec = recordings.find((item) => item.file === file)
  if (!rec) throw new Error(`no recording ${file}`)
  const decision = decide(rec, change)
  if (decision.kind !== 'replied') throw new Error(`${file}: ${decision.paths.join(', ')}`)
  return decision.reply
}

function body(reply: Json): Json {
  return reply.body as Json
}

/** Dependencies that refuse to be used: an argument refusal sends no read. The clock is the only one left unset. */
function untouched<T>(): T {
  return new Proxy(
    {},
    {
      get: (_target, name) =>
        name === 'now'
          ? undefined
          : () => {
              throw new Error('no read may be sent')
            },
    }
  ) as T
}

describe('trade tools: every recorded raw reply through the family builder', () => {
  it('names the eight trade tools of the family table, the loose fits among them', () => {
    expect(TRADE_TOOLS.every((tool) => TOOL_FAMILY[tool] === 'trade')).toBe(true)
    expect(Object.values(TOOL_FAMILY).filter((family) => family === 'trade')).toHaveLength(8)
  })

  it.each(TRADE_TOOLS)('%s: each recorded raw reply builds a reply that passes its own declared schema', (tool) => {
    const own = recordings.filter((rec) => rec.tool === tool)
    expect(own.length).toBeGreaterThan(0)
    const failed: string[] = []
    for (const rec of own) {
      const decision = decide(rec)
      if (decision.kind !== 'replied') failed.push(`${rec.file}: output_invalid at ${decision.paths.join(', ')}`)
      else if (decision.unnamed.length > 0) failed.push(`${rec.file}: unnamed ${decision.unnamed.join(', ')}`)
      else if (!TOOL_RESULT_SCHEMAS[tool].safeParse(decision.reply).success) failed.push(`${rec.file}: refused by the declared schema`)
    }
    console.log(`trade ${tool} recorded=${own.length} passed=${own.length - failed.length}`)
    expect(failed).toEqual([])
  })

  it.each(TRADE_TOOLS)('%s: a key its table sends to detail lands in detail unchanged', (tool) => {
    for (const rec of recordings.filter((item) => item.tool === tool && item.reply.isError !== true)) {
      const outcome = outcomeOfReply(tool, rec.reply)
      const decision = decide(rec)
      if (outcome.kind !== 'answer' || decision.reply.error_detail !== null) continue
      const detail = body(decision.reply).detail as Json
      for (const [key, place] of Object.entries(PLACES[tool])) {
        if (place === 'detail' && key in outcome.structured) expect(detail[key], `${rec.file} ${key}`).toEqual(outcome.structured[key])
      }
    }
  })
})

describe('trade tools: the loose fits', () => {
  it('aml_top_counterparties: ranked rows, no word; the window days in detail; an incomplete read sets page.truncated', () => {
    const reply = replyOf('aml_top_counterparties/found.bittensor.json')
    expect(reply.family).toBe('trade')
    expect(body(reply)).not.toHaveProperty('word')
    expect((body(reply).rows as Json[]).length).toBeGreaterThan(0)
    expect((body(reply).detail as Json).window_days).toBe(7)
    const cut = replyOf('aml_top_counterparties/found.bittensor.json', (structured) => ({ ...structured, complete: false }))
    expect(cut.page).toMatchObject({ truncated: true })
    expect(JSON.stringify(cut)).not.toContain('"complete"')
  })

  it('aml_bridge_top_wallets: the window start height is from_block; rows_read is a sum', () => {
    const reply = replyOf('aml_bridge_top_wallets/found.robinhood.json')
    expect(body(reply).window).toMatchObject({ from_block: expect.any(Number), to_block: null })
    expect(body(reply).sums).toMatchObject({ rows_read: expect.any(Number) })
  })

  it('trade_subnet_activity: no main rows, the four sections in order, a may-be-cut list as a part not read', () => {
    const reply = replyOf('trade_subnet_activity/found.bittensor.json', (structured) => ({ ...structured, possibly_truncated: ['trades'] }))
    expect(body(reply).rows).toEqual([])
    expect((body(reply).sections as Json[]).map((section) => section.name)).toEqual(['summary', 'wallets', 'trades', 'sandwiches'])
    expect(reply.not_read).toContainEqual({ part: 'trades', code: 'may_be_cut', reason: 'The list may be cut.' })
    expect(reply.through_block).toEqual(expect.any(Number))
  })

  it('trade_subnet_activity: "No active registration matched" is a subject not found, never an error', async () => {
    const result = await handleSubnetActivity(
      { network: 'bittensor', subnet: 'no such subnet name' },
      {
        capabilities: async () => ({
          structuredContent: { facts: { capabilities: { networks: [{ network: 'bittensor', layers: { facts: { enabled: true, subnet_reads: [] } } }] } } },
        }),
        graphQueryBatch: async () => ({ structuredContent: { facts: { queries: [{ id: 'registration', ok: true, results: [] }] } } }),
        describeFailure: (err) => String(err),
      }
    )
    const { reply, body: subnet, isError } = readV2<Json, Json>(result)
    expect(isError).toBe(false)
    expect(reply.found).toBe(false)
    expect((subnet.sections as Json[]).map((section) => [section.name, section.rows])).toEqual([
      ['summary', []],
      ['wallets', []],
      ['trades', []],
      ['sandwiches', []],
    ])
  })

  it('dex_decode_transaction: no window, no sums, the movements as rows and a swaps section', () => {
    const reply = replyOf('dex_decode_transaction/found.robinhood.json')
    expect(reply.found).toBe(true)
    expect(body(reply)).toMatchObject({ window: null, sums: {} })
    expect((body(reply).sections as Json[]).map((section) => section.name)).toEqual(['swaps'])
  })

  it('trade_wallet_record: the page before is a next read with to_day, never a cursor; a day cut sets page.truncated', () => {
    const reply = replyOf('trade_wallet_record/found.robinhood.json', (structured) => ({ ...structured, day_cut: '2026-07-29' }))
    expect(reply.next).toEqual([expect.objectContaining({ tool: 'trade_wallet_record', arguments: expect.objectContaining({ to_day: '2026-07-29' }) })])
    expect(reply.page).toMatchObject({ cursor: null, truncated: true })
  })

  it('trade_volume_origin: the numbers of totals are sums, its text in detail; no token settled is found false', () => {
    const reply = replyOf('trade_volume_origin/found.robinhood.json')
    expect(body(reply).sums).toMatchObject({ swaps: expect.any(Number) })
    expect(Object.values(body(reply).sums as Json).every((value) => value === null || typeof value === 'number')).toBe(true)
    expect((body(reply).detail as Json).totals_source).toEqual(expect.any(String))
    expect(replyOf('trade_volume_origin/not_found.robinhood.json').found).toBe(false)
  })
})

describe('dex_decode_transaction: a failed inner read is an error with its cause, never found false', () => {
  const args = { network: 'robinhood', tx_hash: madeUpHash(5) }

  it('a source read that times out is the error timeout', async () => {
    const { reply, error } = readV2(
      await handleDexDecodeTransaction(args, async () => {
        throw new Error('MCP error -32001: Request timed out')
      })
    )
    expect(error).toMatchObject({ code: 'timeout', class: 'killed' })
    expect(reply.found).toBeNull()
  })

  it('a source read the server limits is rate_limited', async () => {
    const { error } = readV2(
      await handleDexDecodeTransaction(args, async () => ({
        isError: true,
        content: [{ type: 'text', text: 'Too many requests from this address; retry after 9 seconds' }],
      }))
    )
    expect(error).toMatchObject({ code: 'rate_limited', class: 'capacity', fix: 'Wait 9 seconds, then send the same request once.' })
  })

  it('no source row is a failed read of the dex source, with the count in its words', async () => {
    const { reply, error } = readV2(await handleDexDecodeTransaction(args, async () => ({ structuredContent: { facts: { query: { results: [] } } } })))
    expect(error).toMatchObject({ code: 'upstream_failed', rule: 'dex_source', class: 'failed' })
    expect(error?.fix).toContain('0 source rows')
    expect(reply.found).not.toBe(false)
  })

  it('an answer that says only source_unavailable is an error, never found false', () => {
    const decision = decideTradeReply({
      tool: 'dex_decode_transaction',
      arguments: args,
      outcome: answered({ network: 'robinhood', tx_hash: args.tx_hash, block_hash: null, decoder: 'd', version: '1', outcome: 'source_unavailable', movements: [], swaps: [] }),
    })
    expect(decision.reply).toMatchObject({ found: null, body: null, error_detail: { code: 'upstream_failed', rule: 'dex_source' } })
  })

  it('missing arguments are refused: rule tx_hash', async () => {
    const { error } = readV2(await handleDexDecodeTransaction({ network: 'robinhood' }, untouched()))
    expect(error).toMatchObject({ code: 'invalid_argument', rule: 'tx_hash', class: 'refused' })
  })
})

describe('trade tools: errors carry a code', () => {
  it.each([
    ['trade_smart_flow', () => handleTradeSmartFlow({ network: 'robinhood', day: 'yesterday' }, untouched<SmartMoneyDependencies>())],
    ['aml_top_counterparties', () => handleAmlTopCounterparties({ network: 'robinhood', address: '0x12' }, untouched<TopCounterpartiesDependencies>())],
    ['aml_bridge_top_wallets', () => handleAmlBridgeTopWallets({ network: 'robinhood', days: 0 }, untouched<BridgeTopWalletsDependencies>())],
  ] as const)('%s refuses a bad argument with an error object, body null', async (tool, run) => {
    const { reply, error, isError } = readV2(await run())
    expect(isError).toBe(true)
    expect(reply).toMatchObject({ tool, family: 'trade', body: null })
    expect(error).toMatchObject({ code: 'invalid_argument', class: 'refused' })
  })

  it('a text no rule knows keeps the read in its rule and is upstream_failed', () => {
    const decision = decideTradeReply({
      tool: 'trade_wallet_record',
      arguments: { network: 'robinhood' },
      outcome: failedWith('The wallet record read failed: something new happened'),
    })
    expect(decision.reply.error_detail).toMatchObject({ code: 'upstream_failed', rule: 'wallet_record', class: 'failed' })
  })
})
