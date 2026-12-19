// CIA_LOCAL_RESULTS: `on` keeps results and opens the local door, `resource`
// keeps them with no port, `off` keeps nothing: no cursor, no door, and the
// hint says plainly that reading on is a new paid query.
import { describe, expect, it } from 'vitest'
import { runGraphRead, type GraphPaging } from '../src/mcp/result/graph-wrap.js'
import { ResultStore } from '../src/mcp/result/store.js'
import { checkReply } from '../src/mcp/result/tools.js'
import type { Json } from './helpers/recorded-replies.js'

const KEY = Buffer.alloc(32, 2)

function serverReply(rows: number): Json {
  const results = Array.from({ length: rows }, (_, index) => ({ n: index }))
  const structured = { schema: 'chain-insights.result.v1', tool: 'graph_query', hint: null, facts: { query: { results, count: rows } } }
  return { content: [{ type: 'text', text: JSON.stringify(structured) }], structuredContent: structured }
}

describe('CIA_LOCAL_RESULTS=off', () => {
  it('20 drawn answers keep nothing, carry no cursor and no door, and say reading on is a new paid query', async () => {
    const paging: GraphPaging = { pageRows: 200, localResults: 'off', cursorKey: KEY, dataUrl: null }
    const replies: Json[] = []
    for (let index = 0; index < 20; index += 1) {
      const { decision, kept } = await runGraphRead({
        tool: 'graph_query',
        arguments: { network: 'robinhood', query: `q${index}` },
        store: null,
        paging,
        call: async () => serverReply(500),
      })
      expect(kept).toBeNull()
      replies.push(decision.reply)
    }
    for (const reply of replies) {
      expect(reply.page).toEqual({
        returned: 200,
        total: 500,
        truncated: true,
        cursor: null,
        handle: 'none',
        data_url: null,
        resource: null,
        stored: false,
        raw: null,
        raw_sha256: null,
      })
      expect(reply.hint).toContain('The rest is not kept. Reading it is a new paid query.')
      expect(checkReply('graph_query', reply)).toEqual({ ok: true })
    }
    console.log(`local_results=off answers=${replies.length} kept=0 cursors=${replies.filter((reply) => (reply.page as Json).cursor !== null).length}`)
  })

  it('a cursor sent anyway is refused, and nothing is sent', async () => {
    let calls = 0
    const { decision } = await runGraphRead({
      tool: 'graph_query',
      arguments: { network: 'robinhood', cursor: 'c1.AbCdEfGhIjKlMnOp.200.9f2c4e1a7b3d5c60' },
      store: null,
      paging: { pageRows: 200, localResults: 'off', cursorKey: KEY, dataUrl: null },
      call: async () => (calls += 1, serverReply(1)),
    })
    expect(calls).toBe(0)
    expect(decision.reply).toMatchObject({ error_detail: { rule: 'cursor' } })
  })
})

describe('CIA_LOCAL_RESULTS=resource and on', () => {
  it('resource keeps the result and its raw text, names the resource, and gives no local URL', async () => {
    const store = new ResultStore({ maxEntries: 5, maxBytes: 134_217_728 })
    const { decision } = await runGraphRead({
      tool: 'graph_query',
      arguments: { network: 'robinhood', query: 'q' },
      store,
      paging: { pageRows: 200, localResults: 'resource', cursorKey: KEY, dataUrl: null },
      call: async () => serverReply(500),
    })
    expect(decision.reply.page).toMatchObject({ handle: 'resource', stored: true, data_url: null, resource: expect.stringMatching(/^cia:\/\/result\//) })
    expect(decision.reply.hint).toContain('the whole result is kept on this machine for the host')
    expect(store.size).toBe(1)
  })

  it('on gives the local door of the open port', async () => {
    const store = new ResultStore({ maxEntries: 5, maxBytes: 134_217_728 })
    const { decision } = await runGraphRead({
      tool: 'graph_query',
      arguments: { network: 'robinhood', query: 'q' },
      store,
      paging: { pageRows: 200, localResults: 'on', cursorKey: KEY, dataUrl: (id) => `http://127.0.0.1:1/api/result/${id}` },
      call: async () => serverReply(500),
    })
    expect(decision.reply.page).toMatchObject({ handle: 'local', data_url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:1\/api\/result\//) })
  })
})
