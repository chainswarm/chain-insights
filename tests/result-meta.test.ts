// The eight meta tools reply in chain-insights.result.v2: one builder for the
// family (decideMetaReply), every recorded raw reply through it, the text
// tools that keep plain text in their text block, and meta_schema, which
// never says found for a network it could not check.
import { describe, expect, it } from 'vitest'
import { buildGraphSchema, type GraphSchemaClient } from '../src/mcp/graph-schema.js'
import { handleMetaExchangeLookup } from '../src/mcp/exchange-tool.js'
import { answered, outcomeOfReply, textAnswer, type Json } from '../src/mcp/result/build.js'
import { TOOL_FAMILY } from '../src/mcp/result/core.js'
import { respond } from '../src/mcp/result/decide.js'
import { SCHEMA_NETWORK_PART, decideMetaReply, type MetaTool } from '../src/mcp/result/meta.js'
import { TOOL_RESULT_SCHEMAS } from '../src/mcp/result/tools.js'
import { rawRecordings, type RawRecording } from './helpers/recorded-replies.js'
import { readV2 } from './helpers/v2-reply.js'

const META_TOOLS: MetaTool[] = [
  'meta_schema',
  'meta_rules',
  'meta_help',
  'meta_network_capabilities',
  'meta_session_context',
  'meta_evm_dex_lookup',
  'meta_exchange_lookup',
  'meta_evm_token_lookup',
]
const recordings = rawRecordings().filter((rec) => (META_TOOLS as string[]).includes(rec.tool))

function decide(rec: RawRecording) {
  const tool = rec.tool as MetaTool
  return decideMetaReply({ tool, arguments: rec.arguments, outcome: outcomeOfReply(tool, rec.reply) })
}

function replyOf(file: string): Json {
  const rec = recordings.find((item) => item.file === file)
  if (!rec) throw new Error(`no recording ${file}`)
  const decision = decide(rec)
  if (decision.kind !== 'replied') throw new Error(`${file}: ${decision.paths.join(', ')}`)
  return decision.reply
}

function body(reply: Json): Json {
  return reply.body as Json
}

const NOW = () => new Date('2026-12-19T00:00:00.000Z')

/** A graph client: network_capabilities answers with `capabilities`, every graph read with no rows. */
function client(capabilities: () => unknown): GraphSchemaClient {
  return {
    async callTool(request) {
      if (request.name === 'network_capabilities') return capabilities()
      return { structuredContent: { facts: { query: { results: [], billed_units: 0 } } } }
    },
  }
}

describe('meta tools: every recorded raw reply through the family builder', () => {
  it('names the eight meta tools of the family table', () => {
    expect(META_TOOLS.every((tool) => TOOL_FAMILY[tool] === 'meta')).toBe(true)
    expect(Object.values(TOOL_FAMILY).filter((family) => family === 'meta')).toHaveLength(8)
  })

  it.each(META_TOOLS)('%s: each recorded raw reply builds a reply that passes its own declared schema', (tool) => {
    const own = recordings.filter((rec) => rec.tool === tool)
    expect(own.length).toBeGreaterThan(0)
    const failed: string[] = []
    for (const rec of own) {
      const decision = decide(rec)
      if (decision.kind !== 'replied') failed.push(`${rec.file}: output_invalid at ${decision.paths.join(', ')}`)
      else if (decision.unnamed.length > 0) failed.push(`${rec.file}: unnamed ${decision.unnamed.join(', ')}`)
      else if (!TOOL_RESULT_SCHEMAS[tool].safeParse(decision.reply).success) failed.push(`${rec.file}: refused by the declared schema`)
    }
    console.log(`meta ${tool} recorded=${own.length} passed=${own.length - failed.length}`)
    expect(failed).toEqual([])
  })
})

describe('meta tools: the text tools keep plain text', () => {
  it.each(['meta_rules', 'meta_help'] as const)('%s: the text block is the plain text; the reply holds it in body.text', (tool) => {
    const text = 'Rules first.\nThen the query.'
    const result = respond(tool, {}, textAnswer(text))
    const { reply, body: textBody } = readV2(result)
    expect(result.content).toEqual([{ type: 'text', text }])
    expect(reply).toMatchObject({ tool, family: 'meta', network: null })
    expect(textBody).toEqual({ kind: 'text', text })
  })

  it('every other meta tool sends the JSON of its reply as its text block', () => {
    const result = respond('meta_session_context', {}, answered({ shared: false, setting: 'off', mining: 'off' }))
    expect(JSON.parse(result.content[0]!.text)).toEqual(result.structuredContent)
    expect(result.structuredContent).toMatchObject({ body: { kind: 'state', state: { shared: false, setting: 'off' } } })
  })
})

describe('meta tools: a catalogue', () => {
  it('meta_evm_dex_lookup: family meta, kind catalogue, the candidates, the registry version in source.version', () => {
    const reply = replyOf('meta_evm_dex_lookup/found.robinhood.json')
    expect(reply).toMatchObject({ family: 'meta', found: true, body: { kind: 'catalogue', matched: true } })
    expect(body(reply).candidates).toEqual(expect.any(Array))
    expect((body(reply).source as Json).version).toMatch(/^\d+$/)
    expect((body(reply).detail as Json).match).toMatchObject({ dex: 'aero' })
  })

  it('meta_evm_token_lookup: the next candidates are a next read with offset, never a cursor', () => {
    const reply = replyOf('meta_evm_token_lookup/found.robinhood.json')
    expect(reply.next).toEqual([expect.objectContaining({ tool: 'meta_evm_token_lookup', arguments: expect.objectContaining({ offset: 15 }) })])
    expect(reply.page).toMatchObject({ cursor: null })
  })

  it('meta_exchange_lookup: a name it does not list is found false, a success', async () => {
    const { reply, isError } = readV2(
      await handleMetaExchangeLookup(
        { network: 'robinhood', name: 'no such exchange name' },
        { loadExchangeRegistry: async () => ({ document: { schema: 'x', version: 1, network: 'robinhood', recorded_on: '2026-12-19', rows: [] }, source: 'packaged' }) }
      )
    )
    expect(isError).toBe(false)
    expect(reply).toMatchObject({ found: false, body: { matched: false } })
  })
})

describe('meta_schema: a network it could not check is never found', () => {
  it('a capabilities read that fails is a part not read with the cause code, and found is null', async () => {
    const { document } = await buildGraphSchema({
      client: client(() => {
        throw new Error('fetch failed')
      }),
      network: 'robinhood',
      now: NOW,
    })
    const decision = decideMetaReply({ tool: 'meta_schema', arguments: { network: 'robinhood' }, outcome: answered(document) })
    expect(decision.kind).toBe('replied')
    expect(decision.reply.found).not.toBe(true)
    expect(decision.reply.not_read).toContainEqual({ part: SCHEMA_NETWORK_PART, code: 'graph_unreachable', reason: 'fetch failed' })
  })

  it('a capabilities read the server refuses for its rate is rate_limited, and found stays null', async () => {
    const { document } = await buildGraphSchema({
      client: client(() => ({ isError: true, content: [{ type: 'text', text: 'Too many requests from this address; retry after 4 seconds' }] })),
      network: 'robinhood',
      now: NOW,
    })
    const decision = decideMetaReply({ tool: 'meta_schema', arguments: { network: 'robinhood' }, outcome: answered(document) })
    expect(decision.reply.found).toBeNull()
    expect(decision.reply.not_read).toContainEqual(expect.objectContaining({ part: SCHEMA_NETWORK_PART, code: 'rate_limited' }))
  })

  it('a network the capabilities list is checked: its layers are found', async () => {
    const { document } = await buildGraphSchema({
      client: client(() => ({ structuredContent: { facts: { capabilities: { networks: [{ network: 'robinhood' }] } } } })),
      network: 'robinhood',
      now: NOW,
    })
    const decision = decideMetaReply({ tool: 'meta_schema', arguments: { network: 'robinhood' }, outcome: answered(document) })
    expect(decision.reply.found).toBe(true)
    expect((decision.reply.not_read as Json[]).map((entry) => entry.part)).not.toContain(SCHEMA_NETWORK_PART)
  })
})

describe('meta_session_context: a context not sent is an error, never a state', () => {
  it('the error of the share is the error object, body null', () => {
    const decision = decideMetaReply({
      tool: 'meta_session_context',
      arguments: {},
      outcome: answered({ shared: false, setting: 'on', mining: 'off', error: 'Could not send session context.' }),
    })
    expect(decision.reply).toMatchObject({ body: null, network: null, error_detail: { code: 'upstream_failed', rule: 'session_context' } })
  })
})
