import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  INVESTIGATION_TOOLS,
  RESULT_SCHEMA,
  TOOL_FAMILIES,
  TOOL_FAMILY,
  type InvestigationTool,
} from '../src/mcp/result/core.js'
import { TOOL_RESULT_SCHEMAS, checkReply } from '../src/mcp/result/tools.js'
import { errorFromServer, errorFromText } from '../src/mcp/result/errors.js'
import {
  NO_PAGE,
  coreOf,
  madeUpAddress,
  pageOf,
  sampleBody,
  sampleErrorReply,
  sampleReply,
  type Json,
} from './helpers/result-samples.js'
import { recordedReplies, toolsWithoutRecording } from './helpers/recorded-replies.js'

const root = join(import.meta.dirname, '..')

function accepts(tool: InvestigationTool, reply: unknown): boolean {
  return TOOL_RESULT_SCHEMAS[tool].safeParse(reply).success
}

function withBody(tool: InvestigationTool, change: (body: Json) => Json): Json {
  const reply = sampleReply(tool)
  return { ...reply, body: change(reply.body as Json) }
}

describe('result.v2: one core, one body per tool family', () => {
  it('names 23 tools in four families: query 2, meta 8, judgement 5, trade 8', () => {
    const counts = Object.fromEntries(
      TOOL_FAMILIES.map((family) => [family, INVESTIGATION_TOOLS.filter((tool) => TOOL_FAMILY[tool] === family).length])
    )
    expect(INVESTIGATION_TOOLS).toHaveLength(23)
    expect(Object.keys(TOOL_FAMILY).sort()).toEqual([...INVESTIGATION_TOOLS].sort())
    expect(counts).toEqual({ query: 2, meta: 8, judgement: 5, trade: 8 })
    expect(Object.keys(TOOL_RESULT_SCHEMAS).sort()).toEqual([...INVESTIGATION_TOOLS].sort())
  })

  it.each(INVESTIGATION_TOOLS)('%s accepts its made-up good reply and its error reply', (tool) => {
    expect(checkReply(tool, sampleReply(tool))).toEqual({ ok: true })
    const detail = { code: 'invalid_argument', rule: 'address', class: 'refused', fix: 'Pass an address.', example: '' }
    expect(checkReply(tool, sampleErrorReply(tool, detail))).toEqual({ ok: true })
  })

  it.each(INVESTIGATION_TOOLS)('%s refuses a stray key at the top of its body', (tool) => {
    const result = checkReply(tool, withBody(tool, (body) => ({ ...body, stray: 1 })))
    expect(result.ok).toBe(false)
    expect(!result.ok && result.paths).toContain('body.stray')
  })

  it.each(INVESTIGATION_TOOLS)('%s refuses a stray key at the top of the reply, and a missing core key', (tool) => {
    expect(accepts(tool, { ...sampleReply(tool), pools_truncated: true })).toBe(false)
    const { hint: _hint, ...withoutHint } = sampleReply(tool)
    expect(accepts(tool, withoutHint)).toBe(false)
  })

  it.each(INVESTIGATION_TOOLS)('%s refuses another tool name, another family and another schema', (tool) => {
    const other = INVESTIGATION_TOOLS.find((name) => TOOL_FAMILY[name] !== TOOL_FAMILY[tool]) ?? 'graph_query'
    const otherFamily = TOOL_FAMILIES.find((family) => family !== TOOL_FAMILY[tool])
    expect(accepts(tool, { ...sampleReply(tool), tool: other })).toBe(false)
    expect(accepts(tool, { ...sampleReply(tool), family: otherFamily })).toBe(false)
    expect(accepts(tool, { ...sampleReply(tool), schema: 'chain-insights.result.v1' })).toBe(false)
  })

  it.each(INVESTIGATION_TOOLS)('%s holds error_detail exactly when body is null', (tool) => {
    const detail = { code: 'timeout', rule: '', class: 'killed', fix: 'Send a narrower query.', example: '' }
    expect(accepts(tool, { ...sampleReply(tool), error_detail: detail })).toBe(false)
    expect(accepts(tool, { ...sampleReply(tool), body: null })).toBe(false)
  })

  it('keeps free parts free: rows, candidates, detail, exposure and state take any key', () => {
    expect(accepts('graph_query', withBody('graph_query', (body) => ({ ...body, rows: [{ anything: { deep: [1] } }] })))).toBe(true)
    expect(accepts('meta_dex_lookup', withBody('meta_dex_lookup', (body) => ({ ...body, candidates: [{ x: 1 }], detail: { y: 2 } })))).toBe(true)
    expect(accepts('aml_token_risk', withBody('aml_token_risk', (body) => ({ ...body, exposure: { z: 3 }, detail: { w: 4 } })))).toBe(true)
    expect(accepts('meta_session_context', withBody('meta_session_context', () => ({ kind: 'state', state: { any: true } })))).toBe(true)
  })

  it('refuses a stray key inside a strict part: a reason, a subject, a word, a window, a section, a member, a page', () => {
    const strayIn = (tool: InvestigationTool, change: (body: Json) => Json): boolean => accepts(tool, withBody(tool, change))
    expect(strayIn('aml_address_risk', (b) => ({ ...b, reasons: [{ plain: 'p', standing: 'proven', code: null, x: 1 }] }))).toBe(false)
    expect(strayIn('aml_address_risk', (b) => ({ ...b, subject: { kind: 'address', id: madeUpAddress(1), x: 1 } }))).toBe(false)
    expect(strayIn('aml_address_risk', (b) => ({ ...b, word: { scale: 'risk', value: 'low', set_by: 'rules', x: 1 } }))).toBe(false)
    expect(strayIn('trade_smart_flow', (b) => ({ ...b, window: { from_day: null, to_day: null, from_block: null, to_block: null, x: 1 } }))).toBe(false)
    expect(strayIn('trade_wallet_record', (b) => ({ ...b, sections: [{ name: 'round_trips', rows: [], sums: {}, x: 1 }] }))).toBe(false)
    expect(strayIn('graph_query_batch', (b) => ({ members: [{ ...(b.members as Json[])[0], x: 1 }] }))).toBe(false)
    expect(strayIn('meta_token_lookup', (b) => ({ ...b, source: { name: 'n', version: null, recorded_on: null, cached: null, x: 1 } }))).toBe(false)
    expect(accepts('graph_query', { ...sampleReply('graph_query'), page: { ...NO_PAGE, x: 1 } })).toBe(false)
  })

  it('keeps the rules of the page', () => {
    const page = (change: Json): boolean => accepts('graph_query', { ...sampleReply('graph_query'), page: { ...pageOf(2), ...change } })
    const id = 'AbCdEfGhIjKlMnOp'
    const sha = 'a'.repeat(64)
    expect(page({ handle: 'local', data_url: `http://127.0.0.1:41877/api/result/${id}`, resource: `cia://result/${id}`, stored: true })).toBe(true)
    expect(page({ handle: 'resource', data_url: 'http://127.0.0.1:1/api/result/x' })).toBe(false)
    expect(page({ handle: 'none', resource: `cia://result/${id}` })).toBe(false)
    expect(page({ handle: 'none', stored: true })).toBe(false)
    expect(page({ handle: 'none', cursor: `c1.${id}.200.${'0'.repeat(16)}` })).toBe(false)
    expect(page({ handle: 'local', stored: true, cursor: `c1.${id}.200.${'0'.repeat(16)}` })).toBe(true)
    expect(page({ handle: 'local', stored: true, cursor: `c1.${id}.200.zz` })).toBe(false)
    expect(page({ handle: 'local', raw: `cia://result/${id}/raw`, raw_sha256: null })).toBe(false)
    expect(page({ handle: 'local', raw: `cia://result/${id}/raw`, raw_sha256: sha })).toBe(true)
    expect(page({ handle: 'none', raw: `cia://result/${id}/raw`, raw_sha256: sha })).toBe(false)
    expect(page({ returned: -1 })).toBe(false)
  })

  it('keeps the rules of the core lists: at most 5 next reads, each to an investigation tool; part codes in lower case', () => {
    const next = { tool: 'aml_address_risk', arguments: { network: 'robinhood' }, why: 'Read the risk of the receiver.' }
    expect(accepts('graph_query', { ...sampleReply('graph_query'), next: Array(5).fill(next) })).toBe(true)
    expect(accepts('graph_query', { ...sampleReply('graph_query'), next: Array(6).fill(next) })).toBe(false)
    expect(accepts('graph_query', { ...sampleReply('graph_query'), next: [{ ...next, tool: 'wallet_balance' }] })).toBe(false)
    expect(accepts('graph_query', { ...sampleReply('graph_query'), not_read: [{ part: 'rows', code: 'Cut', reason: 'r' }] })).toBe(false)
  })

  it('gives the four tools that take no network a null network', () => {
    for (const tool of ['meta_rules', 'meta_help', 'meta_network_capabilities', 'meta_session_context'] as const) {
      expect(accepts(tool, { ...sampleReply(tool), network: 'robinhood' })).toBe(false)
    }
  })

  it('resolves the loose fits', () => {
    // A ranked list of partners is trade rows, with no word.
    expect(accepts('aml_top_counterparties', withBody('aml_top_counterparties', (b) => ({ ...b, word: null })))).toBe(false)
    // The deployer screen gives no word, and its subject is a token or a deployer.
    expect(accepts('aml_deployer_screen', withBody('aml_deployer_screen', (b) => ({ ...b, word: { scale: 'risk', value: 'low', set_by: 'rules' } })))).toBe(false)
    expect(accepts('aml_deployer_screen', withBody('aml_deployer_screen', (b) => ({ ...b, subject: { kind: 'token', id: madeUpAddress(1) } })))).toBe(true)
    expect(accepts('aml_deployer_screen', withBody('aml_deployer_screen', (b) => ({ ...b, subject: { kind: 'address', id: madeUpAddress(1) } })))).toBe(false)
    // The deposit check gives a role, never a risk word.
    expect(accepts('aml_exchange_deposit_check', withBody('aml_exchange_deposit_check', (b) => ({ ...b, word: { scale: 'risk', value: 'low', set_by: 'rules' } })))).toBe(false)
    // The three risk tools give a risk word on their own subject.
    expect(accepts('aml_address_risk', withBody('aml_address_risk', (b) => ({ ...b, word: { scale: 'exchange_role', value: 'deposit', set_by: 'mark' } })))).toBe(false)
    expect(accepts('aml_transaction_risk', withBody('aml_transaction_risk', (b) => ({ ...b, subject: { kind: 'address', id: madeUpAddress(1) } })))).toBe(false)
    // The subnet read: no main rows, four sections in their fixed order.
    expect(accepts('trade_subnet_activity', withBody('trade_subnet_activity', (b) => ({ ...b, rows: [{ x: 1 }] })))).toBe(false)
    expect(accepts('trade_subnet_activity', withBody('trade_subnet_activity', (b) => ({ ...b, sections: [...(b.sections as Json[])].reverse() })))).toBe(false)
    expect(accepts('trade_subnet_activity', withBody('trade_subnet_activity', (b) => ({ ...b, sections: (b.sections as Json[]).slice(1) })))).toBe(false)
    // One decoded transaction: no window, no sums.
    expect(accepts('dex_decode_transaction', withBody('dex_decode_transaction', (b) => ({ ...b, window: { from_day: null, to_day: null, from_block: 1, to_block: 1 } })))).toBe(false)
    expect(accepts('dex_decode_transaction', withBody('dex_decode_transaction', (b) => ({ ...b, sums: { usd: 1 } })))).toBe(false)
    // The text tools give text, the session tool its state.
    expect(accepts('meta_rules', withBody('meta_rules', () => sampleBody('meta_session_context')))).toBe(false)
    expect(accepts('meta_session_context', withBody('meta_session_context', () => sampleBody('meta_rules')))).toBe(false)
    expect(accepts('meta_schema', withBody('meta_schema', () => sampleBody('meta_help')))).toBe(false)
    // graph_query holds one result, graph_query_batch its members.
    expect(accepts('graph_query', withBody('graph_query', () => sampleBody('graph_query_batch')))).toBe(false)
    expect(accepts('graph_query_batch', withBody('graph_query_batch', () => sampleBody('graph_query')))).toBe(false)
  })

  it('keeps a server word only beside unknown', () => {
    const column = (value: Json): boolean =>
      accepts('graph_query', withBody('graph_query', (b) => ({ ...b, columns: [{ name: 'x', source: 'server', ...value }] })))
    expect(column({ meaning: 'unknown', server_word: 'percent' })).toBe(true)
    expect(column({ meaning: 'address', server_word: 'percent' })).toBe(false)
    expect(column({ meaning: 'percent' })).toBe(false)
    const word = (value: Json): boolean => accepts('aml_address_risk', withBody('aml_address_risk', (b) => ({ ...b, word: { scale: 'risk', set_by: 'rules', ...value } })))
    expect(word({ value: 'unknown', server_word: 'severe' })).toBe(true)
    expect(word({ value: 'high', server_word: 'severe' })).toBe(false)
    expect(word({ value: 'severe' })).toBe(false)
  })

  it('proves the schemas on every recorded reply, and every error case', () => {
    const recorded = recordedReplies()
    const rejected = recorded.flatMap(({ tool, source, reply }) => {
      const result = checkReply(tool, reply)
      return result.ok ? [] : [`${tool} (${source}): ${result.paths.join(', ')}`]
    })

    const codes = (JSON.parse(readFileSync(join(root, 'tests/fixtures/server-refusal-codes.json'), 'utf8')) as {
      codes: Array<{ code: string; class: string }>
    }).codes
    const texts = [
      'invalid_address: address must be 0x plus 40 hex characters',
      'invalid_network: "x" is not a network identifier',
      'Missing required argument: query',
      'Payment required for graph_query. This tool costs USDC on Base via x402 micropayments.',
      'MCP call failed: MCP error -32001: Request timed out',
      'Chain Insights Graph is not connected at http://127.0.0.1:8012/mcp. Restart the Chain Insights MCP proxy after the endpoint is reachable.',
      'Network capabilities failed: bad gateway',
    ]
    const errorReplies = [
      ...codes.map(({ code, class: errorClass }) => errorFromServer({ code, class: errorClass, rule: '', fix: 'f', example: '' })),
      ...texts.map((text) => errorFromText(text)),
    ].map((detail) => sampleErrorReply('graph_query', detail as unknown as Json))
    const errorRejected = errorReplies.filter((reply) => !checkReply('graph_query', reply).ok)

    const families = TOOL_FAMILIES.map(
      (family) => `${family}:${INVESTIGATION_TOOLS.filter((tool) => TOOL_FAMILY[tool] === family).length}`
    ).join(',')
    const without = toolsWithoutRecording(recorded)
    console.log(
      `tools=${INVESTIGATION_TOOLS.length} families=${families} recorded_replies=${recorded.length} ` +
        `rejected=${rejected.length + errorRejected.length} error_cases=${errorReplies.length}`
    )
    console.log(`tools_with_recording=${INVESTIGATION_TOOLS.length - without.length} tools_without_recording=${without.length}: ${without.join(' ')}`)

    expect(rejected).toEqual([])
    expect(errorRejected).toEqual([])
    expect(recorded.length).toBeGreaterThan(0)
    expect(errorReplies.length).toBe(codes.length + texts.length)
  })

  it('names the schema and the families as cia makes them', () => {
    expect(RESULT_SCHEMA).toBe('chain-insights.result.v2')
    expect(coreOf('graph_query').schema).toBe(RESULT_SCHEMA)
  })
})
