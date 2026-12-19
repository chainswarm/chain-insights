// Column meanings, served by the graph server when a call asks for them: every
// upstream graph read asks with `_meta` "chain-insights/columns": true, the
// reply's columns take the server's meanings (source server), an unknown word
// reads as unknown with the server's word beside it, and a server that sends
// none (an older one) gives today's columns.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { COLUMNS_META_KEY, installColumnsMeta, withColumnsMeta, type ColumnsClient } from '../src/mcp/columns-meta.js'
import { MEANINGS } from '../src/mcp/result/core.js'
import { readGraphReply, keepGraphDraft, settleGraphReply } from '../src/mcp/result/graph-wrap.js'
import { checkReply } from '../src/mcp/result/tools.js'

/** The graph server's closed list of meanings (data-pipeline-graph internal/graphrag/mcp/columns/meaning.go), in its order. */
const SERVER_MEANINGS = ['address', 'amount_usd', 'amount_token', 'time', 'label', 'count', 'number', 'block', 'hash', 'text', 'unknown']
const ARGS = { network: 'robinhood', query: 'USE chain MATCH (h:Head) RETURN h.behind_money' }
const PAGING = { pageRows: 200, localResults: 'off' as const, cursorKey: Buffer.alloc(32, 1), dataUrl: null }

function replyOf(tool: 'graph_query' | 'graph_query_batch', facts: Record<string, unknown>) {
  const draft = readGraphReply(tool, ARGS, { content: [{ type: 'text', text: '{}' }], structuredContent: { schema: 'chain-insights.result.v1', facts } })
  return settleGraphReply(draft, keepGraphDraft(null, draft, 200), PAGING).reply as { body: Record<string, unknown> }
}

describe('the server\'s meanings', () => {
  it('are the eleven words of the published schema, in its order', () => {
    expect([...MEANINGS]).toEqual(SERVER_MEANINGS)
    const schema = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'schemas', 'result.v2.json'), 'utf8')) as { $defs?: Record<string, { enum?: string[] }>; definitions?: Record<string, { enum?: string[] }> }
    const text = JSON.stringify(schema)
    for (const word of SERVER_MEANINGS) expect(text, word).toContain(`"${word}"`)
  })

  it('a graph_query reply takes each served meaning, source server; an unknown word reads as unknown with the server word', () => {
    const columns = [...SERVER_MEANINGS.map((meaning, index) => ({ name: `c${index}`, meaning, source: 'server' })), { name: 'share', meaning: 'percent', source: 'server' }]
    const row = Object.fromEntries(columns.map((column) => [column.name, 1]))
    const reply = replyOf('graph_query', { query: { results: [row], count: 1, columns } })
    expect(reply.body.columns_source).toBe('server')
    const read = reply.body.columns as Array<Record<string, unknown>>
    expect(read.slice(0, 11)).toEqual(SERVER_MEANINGS.map((meaning, index) => ({ name: `c${index}`, meaning, source: 'server' })))
    expect(read[11]).toEqual({ name: 'share', meaning: 'unknown', server_word: 'percent', source: 'server' })
    expect(checkReply('graph_query', reply)).toEqual({ ok: true })
  })

  it('the Head read the staging check uses: behind_money is a number', () => {
    const reply = replyOf('graph_query', { query: { results: [{ behind_money: 12 }], count: 1, columns: [{ name: 'behind_money', meaning: 'number', source: 'server' }] } })
    expect(reply.body.columns).toEqual([{ name: 'behind_money', meaning: 'number', source: 'server' }])
  })

  it('a batch member takes its own served meanings', () => {
    const reply = replyOf('graph_query_batch', {
      queries: [
        { id: 'a', ok: true, results: [{ n: 1 }], count: 1, columns: [{ name: 'n', meaning: 'count', source: 'server' }] },
        { id: 'b', ok: true, results: [{ m: 'x' }], count: 1 },
      ],
    })
    const members = reply.body.members as Array<{ columns: unknown; columns_source: string }>
    expect(members[0]).toMatchObject({ columns: [{ name: 'n', meaning: 'count', source: 'server' }], columns_source: 'server' })
    expect(members[1]).toMatchObject({ columns: [{ name: 'm', meaning: 'unknown', source: 'rows' }], columns_source: 'none' })
  })

  it('an older server that sends no meanings gives today\'s columns: every row key, meaning unknown', () => {
    const reply = replyOf('graph_query', { query: { results: [{ a: 1, b: 'x' }], count: 1 } })
    expect(reply.body.columns_source).toBe('none')
    expect(reply.body.columns).toEqual([
      { name: 'a', meaning: 'unknown', source: 'rows' },
      { name: 'b', meaning: 'unknown', source: 'rows' },
    ])
  })

  it('a server that explains only some columns: every row key it skipped stays a column, meaning unknown, source rows', () => {
    const served = [
      { name: 'a', meaning: 'address', source: 'server' },
      { name: 'b', meaning: 'count', source: 'server' },
    ]
    const row = { a: '0x0000000000000000000000000000000000000001', b: 2, extra: 'x', last_seen_timestamp: 1760000000000 }
    const single = replyOf('graph_query', { query: { results: [row], count: 1, columns: served } })
    const batch = replyOf('graph_query_batch', { queries: [{ id: 'q', ok: true, results: [row], count: 1, columns: served }] })
    const member = (batch.body.members as Array<Record<string, unknown>>)[0] as Record<string, unknown>
    for (const body of [single.body, member]) {
      expect(body.columns_source).toBe('server')
      expect(body.columns).toEqual([
        { name: 'a', meaning: 'address', source: 'server' },
        { name: 'b', meaning: 'count', source: 'server' },
        { name: 'extra', meaning: 'unknown', source: 'rows' },
        { name: 'last_seen_timestamp', meaning: 'unknown', source: 'rows' },
        { name: 'last_seen_timestamp_utc', meaning: 'time', source: 'cia' },
      ])
    }
    expect(checkReply('graph_query', single)).toEqual({ ok: true })
    expect(checkReply('graph_query_batch', batch)).toEqual({ ok: true })
  })
})

describe('asking for them', () => {
  it('adds the key to a graph read, beside the _meta it already holds, and to no other tool', () => {
    expect(COLUMNS_META_KEY).toBe('chain-insights/columns')
    expect(withColumnsMeta({ name: 'graph_query', arguments: {} })).toEqual({ name: 'graph_query', arguments: {}, _meta: { 'chain-insights/columns': true } })
    expect(withColumnsMeta({ name: 'graph_query_batch', arguments: {}, _meta: { progressToken: 7 } })).toEqual({
      name: 'graph_query_batch',
      arguments: {},
      _meta: { progressToken: 7, 'chain-insights/columns': true },
    })
    expect(withColumnsMeta({ name: 'usage_status', arguments: {} })).toEqual({ name: 'usage_status', arguments: {} })
  })

  it('the CLI\'s graph client asks too: every graph read it sends carries the key, any other call does not', async () => {
    const sent: unknown[] = []
    const client: ColumnsClient = { callTool: async (params) => (sent.push(params), {}) }
    installColumnsMeta(client)
    await client.callTool({ name: 'graph_query', arguments: { network: 'robinhood', query: 'q' } })
    await client.callTool({ name: 'usage_status', arguments: {} })
    expect(sent).toEqual([
      { name: 'graph_query', arguments: { network: 'robinhood', query: 'q' }, _meta: { 'chain-insights/columns': true } },
      { name: 'usage_status', arguments: {} },
    ])
  })
})
