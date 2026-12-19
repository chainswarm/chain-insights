import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveConfig } from '../src/config/index.js'
import { DEFAULT_GRAPH_MCP_ENDPOINT } from '../src/config/mcp-endpoint.js'
import {
  MINING_FORMAT_VERSION, answerSummary, createMiningRecorder, deleteAllSessions, listSessions,
  miningDir, parseSessionId, sessionPath,
} from '../src/mcp/mining.js'
import { shareSessionContext } from '../src/mcp/session-context.js'
import { PACKAGE_VERSION } from '../src/version.js'

const request = vi.fn<typeof fetch>()
const answerText = 'Two transfers reached the exchange.'
const answer = { content: [{ type: 'text', text: answerText }], structuredContent: { rows: [{}, {}] } }
let home: string

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'mining-'))
  vi.stubEnv('HOME', home)
  vi.stubGlobal('fetch', request.mockReset())
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

function session() {
  const id = randomUUID()
  const recorder = createMiningRecorder(
    { id, host: () => ({ name: 'test host', version: '2' }) },
    () => '9.9.9',
    (error) => { throw error }
  )
  const report = (input: Record<string, unknown>) =>
    shareSessionContext(input, DEFAULT_GRAPH_MCP_ENDPOINT, fetch, recorder)
  const call = (network: string) =>
    recorder.call({
      tool: 'graph_query', arguments: { network, query: 'MATCH (a) RETURN a LIMIT 1' },
      outcome: 'ok', answer: answerSummary(answer), durationMs: 7, served: [],
    })
  return { id, report, call }
}

/** Four user questions, with a reason and two tool calls in between. */
async function investigate({ report, call }: ReturnType<typeof session>) {
  const replies = [await report({ question: 'Question 1', plan: 'Plan 1', turn: 1, model: 'test model' })]
  await report({ why: 'Read the transfers first' })
  await call('robinhood')
  replies.push(await report({ question: 'Question 2' }))
  await call('base')
  replies.push(await report({ question: 'Question 3' }), await report({ question: 'Question 4' }))
  return replies
}

describe('the rows of an answer', () => {
  const v2 = (body: unknown) => ({ content: [{ type: 'text', text: 'x' }], structuredContent: { schema: 'chain-insights.result.v2', body } })

  it('counts body.rows of a result.v2 reply, the rows of the members of a batch, and none of an error', () => {
    expect(answerSummary(v2({ rows: [{}, {}, {}] })).rows).toBe(3)
    expect(answerSummary(v2({ members: [{ rows: [{}] }, { rows: [{}, {}] }] })).rows).toBe(3)
    expect(answerSummary(v2(null)).rows).toBeNull()
    expect(answerSummary(v2({ kind: 'text', text: 'rules' })).rows).toBeNull()
    // A top-level rows key of a result.v2 reply is no row of it.
    expect(answerSummary({ structuredContent: { schema: 'chain-insights.result.v2', rows: [{}], body: { rows: [] } } }).rows).toBe(0)
  })

  it('raises the file format to 3 for the new count', () => {
    expect(MINING_FORMAT_VERSION).toBe(3)
  })
})

describe('mining mode', () => {
  it('writes nothing and drops turn and why while mining is off', async () => {
    const replies = await investigate(session())
    expect(replies).toEqual(Array(4).fill({ shared: false, setting: 'off', mining: 'off' }))
    await expect(stat(miningDir())).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await listSessions()).toEqual([])
    expect(request).not.toHaveBeenCalled()
  })

  it('records a session of four turns in one private file and sends nothing', async () => {
    await saveConfig({ mining: 'on' })
    const recorded = session()
    const replies = await investigate(recorded)
    expect(replies).toEqual(Array(4).fill({ shared: false, setting: 'off', mining: 'on' }))

    expect(await readdir(miningDir())).toEqual([`${recorded.id}.jsonl`])
    const file = join(miningDir(), `${recorded.id}.jsonl`)
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect((await stat(miningDir())).mode & 0o777).toBe(0o700)

    const raw = await readFile(file, 'utf8')
    expect(raw).not.toContain(answerText)
    const events = raw.trimEnd().split('\n').map((line) => JSON.parse(line))
    expect(events.map((event) => `${event.event}:${event.turn ?? ''}`)).toEqual([
      'header:', 'turn:1', 'why:1', 'call:1', 'turn:2', 'call:2', 'turn:3', 'turn:4',
    ])
    expect(events[0]).toMatchObject({
      format_version: MINING_FORMAT_VERSION, session: recorded.id, cia_version: PACKAGE_VERSION,
      tools_release: '9.9.9', host: { name: 'test host', version: '2' },
    })
    expect(events[1]).toMatchObject({ request: 'Question 1', plan: 'Plan 1', model: 'test model', skills: [] })
    expect(events[2]).toMatchObject({ why: 'Read the transfers first' })
    expect(events[3]).toMatchObject({
      tool: 'graph_query', network: 'robinhood', outcome: 'ok', duration_ms: 7,
      answer: {
        rows: 2, tokens: Math.ceil(answerText.length / 4),
        sha256: createHash('sha256').update(answerText).digest('hex'),
      },
    })
    expect(request).not.toHaveBeenCalled()
  })

  it('stops recording as soon as mining is switched off', async () => {
    await saveConfig({ mining: 'on' })
    const recorded = session()
    await recorded.report({ question: 'Question 1' })
    await saveConfig({ mining: 'off' })
    await recorded.call('robinhood')
    expect((await listSessions())[0]).toMatchObject({ turns: 1, calls: 0 })
  })

  it('names the same session in the list and in the path, and refuses what is not a session id', async () => {
    await saveConfig({ mining: 'on' })
    const recorded = session()
    await investigate(recorded)
    const [entry, ...rest] = await listSessions()
    expect(rest).toEqual([])
    expect(entry).toMatchObject({ session: recorded.id, turns: 4, calls: 2, networks: ['base', 'robinhood'] })
    expect(entry!.bytes).toBe((await stat(entry!.path)).size)
    expect(await sessionPath(parseSessionId(entry!.session))).toBe(entry!.path)
    expect(() => parseSessionId('../config')).toThrow(/Not a session id/)
    await expect(sessionPath(parseSessionId(randomUUID()))).rejects.toThrow(/No recorded session/)
  })

  it('deletes every local session file and calls no server', async () => {
    await saveConfig({ mining: 'on' })
    await investigate(session())
    await investigate(session())
    expect(await deleteAllSessions()).toBe(2)
    expect(await listSessions()).toEqual([])
    expect(await deleteAllSessions()).toBe(0)
    expect(request).not.toHaveBeenCalled()
  })
})
