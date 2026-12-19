// The whole result stays on this machine: the rows behind both doors (the
// local HTTP door and the MCP resource) with one digest, the graph server's
// raw text byte for byte, a bounded store, a foreign Host refused.
import { createHash } from 'node:crypto'
import { request } from 'node:http'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { afterEach, describe, expect, it } from 'vitest'
import { UNKNOWN_RESULT, registerResultResources } from '../src/mcp/result/doors.js'
import { runGraphRead, type GraphPaging } from '../src/mcp/result/graph-wrap.js'
import { ResultStore, rowsDigest } from '../src/mcp/result/store.js'
import { startViewServer, type ViewServer } from '../src/mcp/view-server.js'
import { rawRecordings, type Json } from './helpers/recorded-replies.js'

const KEY = Buffer.alloc(32, 5)
const ROWS = Array.from({ length: 10_000 }, (_, index) => ({ n: index, worth: index * 1.5 }))

const closers: Array<() => Promise<void>> = []
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

function serverReply(rows: Json[]): Json {
  const structured = { schema: 'chain-insights.result.v1', tool: 'graph_query', hint: null, facts: { query: { results: rows, count: rows.length } } }
  return { content: [{ type: 'text', text: JSON.stringify(structured) }], structuredContent: structured }
}

function get(port: number, path: string, host = `127.0.0.1:${port}`): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method: 'GET', path, headers: { host } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end()
  })
}

async function doors(store: ResultStore): Promise<{ view: ViewServer; client: Client }> {
  const view = await startViewServer({ html: () => '<html></html>', runTool: async () => ({}), store })
  closers.push(() => view.close())
  const server = new McpServer({ name: 'store-doors', version: '0.0.0' })
  registerResultResources(server, store)
  const client = new Client({ name: 'store-doors-client', version: '0.0.0' })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverSide), client.connect(clientSide)])
  closers.push(() => client.close(), () => server.close())
  return { view, client }
}

function resourceText(result: { contents: Array<{ text?: unknown }> }): string {
  const text = result.contents[0]?.text
  if (typeof text !== 'string') throw new Error('no text content')
  return text
}

describe('the result store', () => {
  it('both doors return the 10,000 rows with one digest, and nothing leaves the process', async () => {
    const store = new ResultStore({ maxEntries: 50, maxBytes: 134_217_728 })
    const { view, client } = await doors(store)
    let calls = 0
    const paging: GraphPaging = { pageRows: 200, localResults: 'on', cursorKey: KEY, dataUrl: (id) => view.dataUrl(id) }
    const { decision } = await runGraphRead({
      tool: 'graph_query',
      arguments: { network: 'robinhood', query: 'q' },
      store,
      paging,
      call: async () => (calls += 1, serverReply(ROWS)),
    })
    const page = decision.reply.page as Json
    expect(page).toMatchObject({ handle: 'local', stored: true, returned: 200 })
    const id = String(page.resource).replace('cia://result/', '')
    const overHttp = await get(view.port, `/api/result/${id}`)
    const overMcp = resourceText(await client.readResource({ uri: String(page.resource) }))
    expect(overHttp.status).toBe(200)
    const httpDoc = JSON.parse(overHttp.body) as Json
    const mcpDoc = JSON.parse(overMcp) as Json
    console.log(`store rows_http=${(httpDoc.rows as Json[]).length} rows_resource=${(mcpDoc.rows as Json[]).length} digest_equal=${httpDoc.digest === mcpDoc.digest}`)
    expect(httpDoc).toMatchObject({ schema: 'chain-insights.result-rows.v1', id, tool: 'graph_query', network: 'robinhood', count: 10_000 })
    expect(httpDoc.digest).toBe(rowsDigest(ROWS))
    expect(mcpDoc.digest).toBe(httpDoc.digest)
    expect((mcpDoc.rows as Json[]).length).toBe(10_000)
    expect(String(page.data_url)).toBe(`http://127.0.0.1:${view.port}/api/result/${id}`)
    expect(calls).toBe(1)
  })

  it('the raw resource returns the recorded server text byte for byte, and its SHA-256 is page.raw_sha256', async () => {
    const store = new ResultStore({ maxEntries: 50, maxBytes: 134_217_728 })
    const { client } = await doors(store)
    for (const file of ['graph_query/found.robinhood.json', 'graph_query_batch/found.bittensor.json']) {
      const rec = rawRecordings().find((item) => item.file === file)
      if (!rec || (rec.tool !== 'graph_query' && rec.tool !== 'graph_query_batch')) throw new Error(`no recording ${file}`)
      const { decision } = await runGraphRead({
        tool: rec.tool,
        arguments: rec.arguments,
        store,
        paging: { pageRows: 200, localResults: 'resource', cursorKey: KEY, dataUrl: null },
        call: async () => rec.reply,
      })
      const page = decision.reply.page as Json
      const served = ((rec.reply.content as Json[]) ?? []).map((block) => String(block.text)).join('\n')
      const raw = resourceText(await client.readResource({ uri: String(page.raw) }))
      expect(raw, file).toBe(served)
      expect(createHash('sha256').update(raw, 'utf8').digest('hex'), file).toBe(page.raw_sha256)
    }
  })

  it('keeps the server text exactly: its spaces, its line ends and every block', async () => {
    const store = new ResultStore({ maxEntries: 5, maxBytes: 134_217_728 })
    const { client } = await doors(store)
    const reply = serverReply(ROWS.slice(0, 2))
    const blocks = [`  ${String((reply.content as Json[])[0]?.text)}\n`, 'a second block\r\n']
    const { decision } = await runGraphRead({
      tool: 'graph_query',
      arguments: { network: 'robinhood', query: 'q' },
      store,
      paging: { pageRows: 200, localResults: 'resource', cursorKey: KEY, dataUrl: null },
      call: async () => ({ ...reply, content: blocks.map((text) => ({ type: 'text', text })) }),
    })
    const page = decision.reply.page as Json
    const raw = resourceText(await client.readResource({ uri: String(page.raw) }))
    expect(raw).toBe(blocks.join('\n'))
    expect(createHash('sha256').update(raw, 'utf8').digest('hex')).toBe(page.raw_sha256)
  })

  it('refuses a foreign Host with 403, and answers a dropped id with unknown result on both doors', async () => {
    const store = new ResultStore({ maxEntries: 1, maxBytes: 134_217_728 })
    const { view, client } = await doors(store)
    const first = store.keep({ rows: { tool: 'graph_query', network: 'robinhood', through_block: null, columns: [], columns_source: 'none', rows: [{ n: 1 }], cut_by_server: false } })
    if (!first.kept) throw new Error('not kept')
    expect((await get(view.port, `/api/result/${first.entry.id}`, 'example.com')).status).toBe(403)
    store.keep({ raw: ['another'] })
    const dropped = await get(view.port, `/api/result/${first.entry.id}`)
    expect(dropped).toEqual({ status: 404, body: JSON.stringify({ error: UNKNOWN_RESULT }) })
    await expect(client.readResource({ uri: `cia://result/${first.entry.id}` })).rejects.toThrow(/unknown result/)
  })

  it('drops the oldest first to fit its bytes, and keeps nothing of a result above the byte bound', () => {
    const store = new ResultStore({ maxEntries: 50, maxBytes: 2_000 })
    const a = store.keep({ raw: ['a'.repeat(900)] })
    const b = store.keep({ raw: ['b'.repeat(900)] })
    const c = store.keep({ raw: ['c'.repeat(900)] })
    expect([a.kept, b.kept, c.kept]).toEqual([true, true, true])
    expect(a.kept && store.get(a.entry.id)).toBeUndefined()
    expect(store.heldBytes).toBeLessThanOrEqual(2_000)
    expect(store.keep({ raw: ['d'.repeat(3_000)] })).toEqual({ kept: false })
    expect(store.size).toBe(2)
  })

  it('a reply above the byte bound says stored false and raw null, and offers no cursor', async () => {
    const store = new ResultStore({ maxEntries: 50, maxBytes: 1_048_576 })
    const { decision } = await runGraphRead({
      tool: 'graph_query',
      arguments: { network: 'robinhood', query: 'q' },
      store,
      paging: { pageRows: 200, localResults: 'resource', cursorKey: KEY, dataUrl: null },
      call: async () => serverReply(ROWS.map((row) => ({ ...row, pad: 'x'.repeat(200) }))),
    })
    expect(decision.reply.page).toMatchObject({ stored: false, raw: null, raw_sha256: null, cursor: null, resource: null, truncated: true })
    expect(decision.reply.hint).toMatch(/The rest is not kept\. Reading it is a new paid query\./)
    expect(store.size).toBe(0)
  })

  it('the digest does not depend on the order of the rows or of their keys', () => {
    expect(rowsDigest([{ a: 1, b: 2 }, { a: 3, b: 4 }])).toBe(rowsDigest([{ b: 4, a: 3 }, { b: 2, a: 1 }]))
    expect(rowsDigest([{ a: 1 }])).toMatch(/^sha256:[0-9a-f]{64}$/)
  })
})
