// A graph reply is a bounded page. The rest of a kept result is read on with
// a signed cursor, from this machine: no server call, no unit. A cursor that
// reads nothing (of a dropped result, of another process, with one changed
// character) is refused and sends nothing either.
import { describe, expect, it } from 'vitest'
import { runGraphRead, type GraphPaging } from '../src/mcp/result/graph-wrap.js'
import { makeCursor, readCursor } from '../src/mcp/result/page.js'
import { parseResultSettings } from '../src/mcp/result/settings.js'
import { ResultStore } from '../src/mcp/result/store.js'
import { checkReply } from '../src/mcp/result/tools.js'
import type { Json } from './helpers/recorded-replies.js'

const KEY = Buffer.alloc(32, 3)
const ROWS = Array.from({ length: 10_000 }, (_, index) => ({ n: index, receiver: `0x${index.toString(16).padStart(40, '0')}` }))

function serverReply(rows: Json[]): Json {
  const structured = { schema: 'chain-insights.result.v1', tool: 'graph_query', hint: null, facts: { query: { results: rows, count: rows.length } } }
  return { content: [{ type: 'text', text: JSON.stringify(structured) }], structuredContent: structured }
}

function harness(pageRows = 200, key = KEY) {
  const store = new ResultStore({ maxEntries: 50, maxBytes: 134_217_728 })
  let calls = 0
  const paging: GraphPaging = { pageRows, localResults: 'resource', cursorKey: key, dataUrl: null }
  const read = (args: Json) =>
    runGraphRead({
      tool: 'graph_query',
      arguments: { network: 'robinhood', ...args },
      store,
      paging,
      call: async () => {
        calls += 1
        return serverReply(ROWS)
      },
    })
  return { store, read, calls: () => calls }
}

function page(reply: Json): Json {
  return reply.page as Json
}

function rows(reply: Json): Json[] {
  return (reply.body as Json).rows as Json[]
}

describe('the page', () => {
  it('10,000 rows give a page of 200, truncated, with a cursor and the whole result kept', async () => {
    const { read, calls } = harness()
    const { decision } = await read({ query: 'USE topology MATCH (a) RETURN a LIMIT 10000' })
    console.log(`page returned=${page(decision.reply).returned} truncated=${page(decision.reply).truncated}`)
    expect(page(decision.reply)).toMatchObject({ returned: 200, total: 10_000, truncated: true, stored: true, handle: 'resource' })
    expect(page(decision.reply).cursor).toMatch(/^c1\.[A-Za-z0-9_-]{16}\.200\.[0-9a-f]{16}$/)
    expect(rows(decision.reply)).toHaveLength(200)
    expect(calls()).toBe(1)
    expect(checkReply('graph_query', decision.reply)).toEqual({ ok: true })
  })

  it('CIA_RESULT_PAGE_ROWS=50 gives 50', async () => {
    const settings = parseResultSettings({ CIA_RESULT_PAGE_ROWS: '50' })
    if (!settings.ok) throw new Error(settings.line)
    const { read } = harness(settings.settings.page_rows)
    const { decision } = await read({ query: 'q' })
    expect(page(decision.reply)).toMatchObject({ returned: 50, truncated: true })
  })

  it('a result that fits its page has no cursor and is not truncated', async () => {
    const store = new ResultStore({ maxEntries: 5, maxBytes: 134_217_728 })
    const { decision } = await runGraphRead({
      tool: 'graph_query',
      arguments: { network: 'robinhood', query: 'q' },
      store,
      paging: { pageRows: 200, localResults: 'resource', cursorKey: KEY, dataUrl: null },
      call: async () => serverReply(ROWS.slice(0, 3)),
    })
    expect(page(decision.reply)).toMatchObject({ returned: 3, total: 3, truncated: false, cursor: null })
  })
})

describe('the cursor', () => {
  it('reads the next 200 rows from this machine: 0 server calls, and a cursor for the rest', async () => {
    const { read, calls } = harness()
    const first = await read({ query: 'q' })
    const cursor = page(first.decision.reply).cursor as string
    const next = await read({ cursor })
    expect(calls()).toBe(1)
    expect(rows(next.decision.reply).map((row) => row.n)).toEqual(ROWS.slice(200, 400).map((row) => row.n))
    expect(page(next.decision.reply)).toMatchObject({ returned: 200, total: 10_000, truncated: true })
    expect(page(next.decision.reply).cursor).toMatch(/\.400\./)
    expect(next.decision.reply.hint).toMatch(/^Rows 201 to 400 of 10,000, read from this machine at no cost\./)
    expect(checkReply('graph_query', next.decision.reply)).toEqual({ ok: true })
  })

  it('the last page has no cursor', async () => {
    const { read, store } = harness()
    const first = await read({ query: 'q' })
    const id = String(page(first.decision.reply).resource).replace('cia://result/', '')
    const last = await read({ cursor: makeCursor(KEY, id, 9_900) })
    expect(page(last.decision.reply)).toMatchObject({ returned: 100, truncated: false, cursor: null })
    expect(store.size).toBe(1)
  })

  it.each([
    ['of a dropped result', (cursor: string, id: string) => cursor.replace(id, 'AAAAAAAAAAAAAAAA')],
    ['of another process', (_cursor: string, id: string) => makeCursor(Buffer.alloc(32, 9), id, 200)],
    ['with one changed character', (cursor: string) => cursor.slice(0, -1) + (cursor.endsWith('0') ? '1' : '0')],
    ['with a changed offset', (cursor: string) => cursor.replace('.200.', '.400.')],
    ['written into returned data', () => 'c1.AbCdEfGhIjKlMnOp.200.9f2c4e1a7b3d5c60'],
    ['that is no cursor', () => 'next page please'],
  ])('a cursor %s is refused, rule cursor, with 0 server calls and 0 units', async (_name, change) => {
    const { read, calls } = harness()
    const first = await read({ query: 'q' })
    const cursor = page(first.decision.reply).cursor as string
    const id = cursor.split('.')[1] ?? ''
    const refused = await read({ cursor: change(cursor, id) })
    expect(calls()).toBe(1)
    expect(refused.decision.reply).toMatchObject({
      body: null,
      error_detail: { code: 'invalid_argument', rule: 'cursor', class: 'refused', fix: 'The rest is not kept. Reading it is a new paid query: send a narrower query or a count.' },
    })
    expect(checkReply('graph_query', refused.decision.reply)).toEqual({ ok: true })
  })

  it('a cursor of a result the store dropped finds nothing: refused, 0 calls', async () => {
    const store = new ResultStore({ maxEntries: 1, maxBytes: 134_217_728 })
    let calls = 0
    const paging: GraphPaging = { pageRows: 200, localResults: 'resource', cursorKey: KEY, dataUrl: null }
    const run = (args: Json) =>
      runGraphRead({ tool: 'graph_query', arguments: { network: 'robinhood', ...args }, store, paging, call: async () => (calls += 1, serverReply(ROWS)) })
    const first = await run({ query: 'q' })
    await run({ query: 'another' })
    const refused = await run({ cursor: page(first.decision.reply).cursor })
    expect(calls).toBe(2)
    expect(refused.decision.reply).toMatchObject({ error_detail: { rule: 'cursor' } })
  })

  it('a cursor holds no query: its parts are the version, the id, the offset and the tag', () => {
    const cursor = makeCursor(KEY, 'AbCdEfGhIjKlMnOp', 200)
    expect(cursor.split('.')).toHaveLength(4)
    expect(readCursor(KEY, cursor)).toEqual({ id: 'AbCdEfGhIjKlMnOp', offset: 200 })
    expect(readCursor(KEY, `${cursor}0`)).toBeNull()
  })
})

describe('a cursor and a query together', () => {
  it('are refused with a plain fix, send the cursor alone, and nothing is sent', async () => {
    const { read, calls } = harness()
    const first = await read({ query: 'q' })
    const cursor = page(first.decision.reply).cursor as string
    const both = await read({ cursor, query: 'USE topology MATCH (a:Address) RETURN a LIMIT 5' })
    expect(calls()).toBe(1)
    expect(both.kept).toBeNull()
    expect(both.decision.reply).toMatchObject({
      body: null,
      error_detail: { code: 'invalid_argument', rule: 'cursor', class: 'refused' },
    })
    expect(String((both.decision.reply.error_detail as Json).fix)).toMatch(/^Send the cursor alone/)
    expect(checkReply('graph_query', both.decision.reply)).toEqual({ ok: true })
  })
})

describe('the raw copy', () => {
  it('a reply with no text block claims no raw copy: page.raw and raw_sha256 are null', async () => {
    const store = new ResultStore({ maxEntries: 50, maxBytes: 134_217_728 })
    const paging: GraphPaging = { pageRows: 200, localResults: 'resource', cursorKey: KEY, dataUrl: null }
    const structured = { schema: 'chain-insights.result.v1', tool: 'graph_query', facts: { query: { results: ROWS.slice(0, 300), count: 300 } } }
    const out = await runGraphRead({ tool: 'graph_query', arguments: { network: 'robinhood', query: 'q' }, store, paging, call: async () => ({ content: [], structuredContent: structured }) })
    expect(page(out.decision.reply)).toMatchObject({ raw: null, raw_sha256: null, truncated: true })
    // The rows are still kept: the cursor reads on.
    expect(page(out.decision.reply).cursor).toMatch(/^c1\./)
    expect(checkReply('graph_query', out.decision.reply)).toEqual({ ok: true })
  })

  it('a reply with a text block keeps it, with its SHA-256', async () => {
    const { read } = harness()
    const first = await read({ query: 'q' })
    expect(page(first.decision.reply).raw).toMatch(/^cia:\/\/result\/[A-Za-z0-9_-]{16}\/raw$/)
    expect(page(first.decision.reply).raw_sha256).not.toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  })
})
