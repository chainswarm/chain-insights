// A refusal is never read as no rows. A graph reply that carries an error
// object, an `error` key, a refusal code or `ok: false`, or that is not a
// result at all, is an error whatever its `isError` says; a shape the wrap
// cannot read is an `output_invalid` error, never an empty success.
import { describe, expect, it } from 'vitest'
import { readGraphReply, type GraphTool } from '../src/mcp/result/graph-wrap.js'

const ARGS = { network: 'robinhood', query: 'USE topology MATCH (a:Address) RETURN a.address LIMIT 1' }
const REFUSAL = { code: 'family_behind', rule: 'freshness', class: 'refused', fix: 'Name an address.', example: '' }
const reply = (structuredContent: unknown, text = '{}') => ({ content: [{ type: 'text', text }], structuredContent })

function errorCode(tool: GraphTool, raw: unknown): string | null {
  const draft = readGraphReply(tool, ARGS, raw)
  return draft.kind === 'error' ? draft.detail.code : null
}

describe('a graph reply that is no result is an error', () => {
  it.each<[string, unknown, string]>([
    ['error_detail with no isError', reply({ schema: 'chain-insights.result.v1', facts: { query: { results: [] } }, error_detail: REFUSAL }), 'family_behind'],
    ['error_detail with isError false', { ...reply({ facts: { query: { results: [] } }, error_detail: REFUSAL }), isError: false }, 'family_behind'],
    ['an error key as text', reply({ facts: { query: { results: [] } }, error: 'rate_limited: too many queries, wait 10 s' }), 'rate_limited'],
    ['an error key as an object', reply({ error: REFUSAL }), 'family_behind'],
    ['a refusal code at the top', reply({ code: 'family_behind', fix: 'Name an address.' }), 'family_behind'],
    ['ok false', reply({ ok: false, facts: { query: { results: [] } } }), 'upstream_failed'],
    ['no structured content and a refusal text', { content: [{ type: 'text', text: 'invalid_scope: query must begin with USE' }] }, 'invalid_scope'],
    ['no structured content and other text', { content: [{ type: 'text', text: 'hello' }] }, 'output_invalid'],
    ['no facts', reply({ schema: 'chain-insights.result.v1' }), 'output_invalid'],
    ['facts with no query', reply({ facts: { routing: {} } }), 'output_invalid'],
    ['a query with no results list', reply({ facts: { query: { count: 3 } } }), 'output_invalid'],
    ['results that are no list', reply({ facts: { query: { results: 'none' } } }), 'output_invalid'],
    ['not an object', 'rows', 'output_invalid'],
  ])('graph_query: %s', (_name, raw, code) => {
    expect(errorCode('graph_query', raw)).toBe(code)
  })

  // The server's member shape, as a batch member carries it, inside facts.query of a single read.
  it.each<[string, Record<string, unknown>, string]>([
    ['error_detail', { results: [], error_detail: REFUSAL }, 'family_behind'],
    ['error_detail as text', { results: [], error_detail: 'family_behind: the money family is 2,000,000 blocks behind' }, 'family_behind'],
    ['error as text', { results: [], error: 'family_behind: the money family is 2,000,000 blocks behind' }, 'family_behind'],
    ['ok false', { results: [], ok: false }, 'upstream_failed'],
    ['_meta.query.refused', { results: [], _meta: { query: { refused: true, refusal_code: 'invalid_scope' } } }, 'invalid_scope'],
  ])('graph_query: an error inside facts.query, %s, is an error', (_name, query, code) => {
    expect(errorCode('graph_query', reply({ schema: 'chain-insights.result.v1', facts: { query } }))).toBe(code)
  })

  it('a batch member refused only by _meta.query.refused is that member\'s error', () => {
    const draft = readGraphReply('graph_query_batch', ARGS, reply({ facts: { queries: [{ id: 'q1', results: [], _meta: { query: { refused: true, refusal_code: 'invalid_scope' } } }] } }))
    expect(draft.kind).toBe('answer')
    if (draft.kind !== 'answer') return
    expect(draft.results[0]?.error_detail).toMatchObject({ code: 'invalid_scope', class: 'refused' })
  })

  it.each<[string, unknown, string]>([
    ['error_detail with no isError', reply({ facts: { queries: [] }, error_detail: REFUSAL }), 'family_behind'],
    ['facts with no queries list', reply({ facts: { query: { results: [] } } }), 'output_invalid'],
  ])('graph_query_batch: %s', (_name, raw, code) => {
    expect(errorCode('graph_query_batch', raw)).toBe(code)
  })

  it('an empty result stays an answer: found nothing is no error', () => {
    expect(errorCode('graph_query', reply({ facts: { query: { results: [], count: 0 } } }))).toBeNull()
    expect(errorCode('graph_query_batch', reply({ facts: { queries: [] } }))).toBeNull()
  })

  it('an unreadable shape is a failure of cia, class failed, naming the missing key and never a value', () => {
    const draft = readGraphReply('graph_query', ARGS, reply({ facts: { query: { count: 3, secret_row: 'value' } } }))
    expect(draft.kind).toBe('error')
    if (draft.kind !== 'error') return
    expect(draft.detail).toMatchObject({ code: 'output_invalid', class: 'failed' })
    expect(draft.detail.rule).toBe('facts.query.results')
    expect(JSON.stringify(draft.detail)).not.toContain('value')
  })
})
