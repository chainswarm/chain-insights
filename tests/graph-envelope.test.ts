// The host's graph reads in result.v2: the server's v1 reply read
// tolerantly, column meanings from the server only, cia's own twins marked,
// and a result the server cut said plainly, with no cursor.
import { describe, expect, it } from 'vitest'
import { keepGraphDraft, readGraphReply, settleGraphReply, type GraphPaging } from '../src/mcp/result/graph-wrap.js'
import { ResultStore } from '../src/mcp/result/store.js'
import { checkReply } from '../src/mcp/result/tools.js'
import { fitGraph, rawRecordings, type Json } from './helpers/recorded-replies.js'

const KEY = Buffer.alloc(32, 1)
const PAGING: GraphPaging = { pageRows: 200, localResults: 'resource', cursorKey: KEY, dataUrl: null }

/** A raw graph_query reply as the server sends it: its JSON as the one text block. */
function serverReply(query: Json, extra: Json = {}): Json {
  const structured = { schema: 'chain-insights.result.v1', tool: 'graph_query', hint: null, facts: { query }, ...extra }
  return { content: [{ type: 'text', text: JSON.stringify(structured) }], structuredContent: structured }
}

function wrap(reply: unknown, tool: 'graph_query' | 'graph_query_batch' = 'graph_query', paging: GraphPaging = PAGING) {
  const store = new ResultStore({ maxEntries: 10, maxBytes: 134_217_728 })
  const draft = readGraphReply(tool, { network: 'robinhood' }, reply)
  const decision = settleGraphReply(draft, keepGraphDraft(store, draft, paging.pageRows), paging)
  return { decision, reply: decision.reply, store }
}

function body(reply: Json): Json {
  return reply.body as Json
}

describe('graph_query and graph_query_batch: every recorded raw reply through the wrap', () => {
  it.each(['graph_query', 'graph_query_batch'] as const)('%s: each recorded reply builds a reply that passes its own declared schema', (tool) => {
    const own = rawRecordings().filter((rec) => rec.tool === tool)
    expect(own.length).toBeGreaterThan(3)
    const failed = own.filter((rec) => {
      const fitted = fitGraph(rec, tool)
      return !fitted.ok || !checkReply(tool, fitted.reply).ok
    })
    console.log(`graph ${tool} recorded=${own.length} passed=${own.length - failed.length}`)
    expect(failed.map((rec) => rec.file)).toEqual([])
  })

  it('reads a recorded refusal as the server\'s own error, body null', () => {
    const rec = rawRecordings().find((item) => item.file === 'graph_query/refusal.robinhood.json')
    if (!rec) throw new Error('no recording')
    const fitted = fitGraph(rec, 'graph_query')
    expect(fitted.ok && fitted.reply).toMatchObject({ body: null, error_detail: { class: 'refused' } })
  })
})

describe('columns', () => {
  it('a server that sends no columns: every column unknown, read from the row keys, never claimed as the server\'s', () => {
    const { reply } = wrap(serverReply({ results: [{ address: '0x1', worth: 2 }], count: 1 }))
    expect(body(reply)).toMatchObject({
      columns_source: 'none',
      columns: [
        { name: 'address', meaning: 'unknown', source: 'rows' },
        { name: 'worth', meaning: 'unknown', source: 'rows' },
      ],
    })
  })

  it('columns_source and each column\'s source agree: server with the server\'s columns, none with columns from the row keys', () => {
    const silent = body(wrap(serverReply({ results: [{ behind_money: 12 }], count: 1 })).reply) as { columns_source: string; columns: Array<{ source: string }> }
    const sent = body(wrap(serverReply({ results: [{ behind_money: 12 }], count: 1, columns: [{ name: 'behind_money', meaning: 'number', source: 'server' }] })).reply) as {
      columns_source: string
      columns: Array<{ source: string }>
    }
    expect(silent.columns_source).toBe('none')
    expect(silent.columns.map((column) => column.source)).toEqual(['rows'])
    expect(sent.columns_source).toBe('server')
    expect(sent.columns.map((column) => column.source)).toEqual(['server'])
  })

  it('takes the server\'s meanings; a word from a later server is unknown with its word, a new key passes', () => {
    const { reply } = wrap(
      serverReply(
        {
          results: [{ receiver: '0x1', share: 0.5 }],
          count: 1,
          columns: [
            { name: 'receiver', meaning: 'address' },
            { name: 'share', meaning: 'percent', unit: '%' },
          ],
          shards: 3,
        },
        { routing: { layer: 'topology' }, a_new_key: true }
      )
    )
    expect(body(reply)).toMatchObject({
      columns_source: 'server',
      columns: [
        { name: 'receiver', meaning: 'address', source: 'server' },
        { name: 'share', meaning: 'unknown', server_word: 'percent', source: 'server', unit: '%' },
      ],
    })
    expect(checkReply('graph_query', reply)).toEqual({ ok: true })
  })

  it('marks only cia\'s own twins: the _utc beside a timestamp is time, source cia; a _utc the query named stays the server\'s', () => {
    const { reply } = wrap(
      serverReply({
        results: [{ last_seen_timestamp: 1_760_000_000_000, first_seen_utc: 1_750_000_000_000 }],
        count: 1,
        columns: [
          { name: 'last_seen_timestamp', meaning: 'time' },
          { name: 'first_seen_utc', meaning: 'time' },
        ],
      })
    )
    const columns = body(reply).columns as Json[]
    expect(columns).toEqual([
      { name: 'last_seen_timestamp', meaning: 'time', source: 'server' },
      { name: 'first_seen_utc', meaning: 'time', source: 'server' },
      { name: 'last_seen_timestamp_utc', meaning: 'time', source: 'cia' },
    ])
    expect((body(reply).rows as Json[])[0]).toMatchObject({ last_seen_timestamp_utc: '2025-10-09 08:53:20 UTC' })
  })
})

describe('a result the server cut', () => {
  it('has no total, names the cut as not read, offers no cursor, and the hint says to narrow or count', () => {
    const rows = Array.from({ length: 300 }, (_, index) => ({ n: index }))
    const { reply } = wrap(serverReply({ results: rows, count: 300, truncated: true }))
    expect(reply.page).toMatchObject({ total: null, truncated: true, cursor: null, returned: 200 })
    expect(reply.not_read).toEqual([{ part: 'rows', code: 'cut_by_server', reason: expect.any(String) }])
    expect(reply.hint).toMatch(/narrow the query, or ask the graph for a count or a sum/)
    expect(checkReply('graph_query', reply)).toEqual({ ok: true })
  })

  it('a batch member the server cut is named in its own not_read', () => {
    const structured = {
      schema: 'chain-insights.result.v1',
      tool: 'graph_query_batch',
      facts: {
        queries: [
          { id: 'a', ok: true, results: [{ n: 1 }], count: 1, truncated: true },
          { id: 'b', ok: false, error: 'query_timeout: the read ran past 10 s' },
        ],
      },
    }
    const { reply } = wrap({ content: [{ type: 'text', text: JSON.stringify(structured) }], structuredContent: structured }, 'graph_query_batch')
    const members = body(reply).members as Json[]
    expect(members[0]).toMatchObject({ id: 'a', not_read: [{ code: 'cut_by_server' }], page: { total: null, truncated: true } })
    expect(members[1]).toMatchObject({ id: 'b', error_detail: { code: 'query_timeout', class: 'killed' } })
    expect(checkReply('graph_query_batch', reply)).toEqual({ ok: true })
  })
})
