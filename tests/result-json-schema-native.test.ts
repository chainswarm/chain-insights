// The published schema file states its rules in JSON Schema itself (if/then,
// const, enum, maxItems, prefixItems), so a plain JSON Schema checker that
// knows nothing of zod enforces them. A plain checker (Ajv, draft 2020-12)
// and the zod schemas must give the same verdict on every reply here: the
// recorded replies, the made-up good replies, and one bad reply per rule.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { describe, expect, it } from 'vitest'
import { NETWORKLESS_TOOLS, NOT_OFFERED_TOOLS, OFFERED_INVESTIGATION_TOOLS, isOfferedTool, type InvestigationTool } from '../src/mcp/result/core.js'
import { RESULT_SCHEMA_FILE } from '../src/mcp/result/json-schema.js'
import { checkReply } from '../src/mcp/result/tools.js'
import { keepGraphDraft, readGraphReply, settleGraphReply } from '../src/mcp/result/graph-wrap.js'
import { ResultStore } from '../src/mcp/result/store.js'
import { fitRecording, rawRecordings } from './helpers/recorded-replies.js'
import { madeUpAddress, sampleErrorReply, sampleReply, type Json } from './helpers/result-samples.js'

const root = join(import.meta.dirname, '..')
const doc = JSON.parse(readFileSync(join(root, RESULT_SCHEMA_FILE), 'utf8')) as Json & { $defs: Record<string, Json> }

/**
 * A plain checker: strict, every error, the x- keywords of the file known as
 * notes and nothing else. strictTypes is off: it asks for a type beside every
 * `properties` inside an if/then, which the rules leave to the shape itself.
 */
const ajv = new Ajv2020({ strict: true, strictTypes: false, allErrors: true })
ajv.addVocabulary(['x-tolerant', 'x-refinements', 'x-notes'])
ajv.addSchema(doc)
// One definition per offered tool: a tool not offered yet is not published.
const plain = Object.fromEntries(
  OFFERED_INVESTIGATION_TOOLS.map((tool) => [tool, ajv.compile({ $ref: `chain-insights.result.v2#/$defs/${tool}` })])
) as Record<InvestigationTool, ReturnType<typeof ajv.compile>>

function verdicts(tool: InvestigationTool, reply: unknown): { zod: boolean; plain: boolean } {
  return { zod: checkReply(tool, reply).ok, plain: plain[tool](reply) === true }
}

const error = { code: 'invalid_argument', rule: 'address', class: 'refused', fix: 'Pass an address.', example: '' }

function withBody(reply: Json, change: (body: Json) => Json): Json {
  return { ...reply, body: change(reply.body as Json) }
}

function withPage(reply: Json, change: Json): Json {
  return { ...reply, page: { ...(reply.page as Json), ...change } }
}

/** One bad reply per rule, each refused by zod: the plain checker must refuse it too. */
function badReplies(): Array<[string, InvestigationTool, Json]> {
  const deployer = sampleReply('aml_evm_deployer_screen')
  const address = sampleReply('aml_address_risk')
  const subnet = sampleReply('trade_bittensor_subnet_activity')
  const decode = sampleReply('dex_evm_decode_transaction')
  const query = sampleReply('graph_query')
  const sha = 'a'.repeat(64)
  return [
    ['error and body both set', 'aml_address_risk', { ...address, error_detail: error }],
    ['neither error nor body', 'aml_address_risk', { ...address, body: null }],
    ...NETWORKLESS_TOOLS.map((tool): [string, InvestigationTool, Json] => [`${tool} with a network`, tool, { ...sampleReply(tool), network: 'robinhood' }]),
    ['address risk on a token', 'aml_address_risk', withBody(address, (body) => ({ ...body, subject: { kind: 'token', id: madeUpAddress(1) } }))],
    ['no subject kind beside found true', 'aml_evm_deployer_screen', withBody(deployer, (body) => ({ ...body, subject: { kind: null, id: madeUpAddress(1) } }))],
    ['deployer screen on an address', 'aml_evm_deployer_screen', withBody(deployer, (body) => ({ ...body, subject: { kind: 'address', id: madeUpAddress(1) } }))],
    ['a word on the deployer screen', 'aml_evm_deployer_screen', withBody(deployer, (body) => ({ ...body, word: { scale: 'risk', value: 'low', set_by: 'rules' } }))],
    ['an exchange role on the address risk', 'aml_address_risk', withBody(address, (body) => ({ ...body, word: { scale: 'exchange_role', value: 'deposit', set_by: 'mark' } }))],
    [
      'a risk word on the deposit check',
      'aml_exchange_deposit_check',
      withBody(sampleReply('aml_exchange_deposit_check'), (body) => ({ ...body, word: { scale: 'risk', value: 'low', set_by: 'rules' } })),
    ],
    ['subnet rows outside its sections', 'trade_bittensor_subnet_activity', withBody(subnet, (body) => ({ ...body, rows: [{ a: 1 }] }))],
    ['subnet sections out of order', 'trade_bittensor_subnet_activity', withBody(subnet, (body) => ({ ...body, sections: [...(body.sections as Json[])].reverse() }))],
    ['subnet with three sections', 'trade_bittensor_subnet_activity', withBody(subnet, (body) => ({ ...body, sections: (body.sections as Json[]).slice(0, 3) }))],
    ['a window on one transaction', 'dex_evm_decode_transaction', withBody(decode, (body) => ({ ...body, window: { from_day: null, to_day: null, from_block: 1, to_block: 1 } }))],
    ['sums on one transaction', 'dex_evm_decode_transaction', withBody(decode, (body) => ({ ...body, sums: { swaps: 1 } }))],
    ['a data_url without handle local', 'graph_query', withPage(query, { handle: 'resource', data_url: 'http://127.0.0.1:1/api/result/x' })],
    ['something kept with handle none', 'graph_query', withPage(query, { handle: 'none', stored: true })],
    ['a resource with handle none', 'graph_query', withPage(query, { handle: 'none', resource: 'cia://result/x' })],
    ['raw without its sha256', 'graph_query', withPage(query, { handle: 'resource', raw: 'cia://result/x/raw', raw_sha256: null })],
    ['a sha256 without raw', 'graph_query', withPage(query, { handle: 'resource', raw: null, raw_sha256: sha })],
    [
      'a server word beside a known meaning',
      'graph_query',
      withBody(query, (body) => ({ ...body, columns: [{ name: 'x', meaning: 'address', source: 'server', server_word: 'percent' }] })),
    ],
    ['a server word beside a known class', 'aml_address_risk', { ...address, body: null, error_detail: { ...error, server_word: 'throttled' } }],
    ['a server word beside a known risk value', 'aml_address_risk', withBody(address, (body) => ({ ...body, word: { scale: 'risk', value: 'low', set_by: 'rules', server_word: 'severe' } }))],
    [
      'a server word beside a known standing',
      'aml_address_risk',
      withBody(address, (body) => ({ ...body, reasons: [{ plain: 'p', standing: 'proven', code: null, server_word: 'rumoured' }] })),
    ],
  ]
}

/** Good replies that sit at the edge of each rule: zod accepts them, the plain checker must too. */
function edgeReplies(): Array<[string, InvestigationTool, Json]> {
  const deployer = sampleReply('aml_evm_deployer_screen')
  const query = sampleReply('graph_query')
  return [
    ['no subject kind beside found false', 'aml_evm_deployer_screen', withBody({ ...deployer, found: false }, (body) => ({ ...body, subject: { kind: null, id: madeUpAddress(1) } }))],
    ['a deployer subject', 'aml_evm_deployer_screen', withBody(deployer, (body) => ({ ...body, subject: { kind: 'deployer', id: madeUpAddress(1) } }))],
    ['no word on the address risk', 'aml_address_risk', withBody(sampleReply('aml_address_risk'), (body) => ({ ...body, word: null }))],
    ['a kept raw reply', 'graph_query', withPage(query, { handle: 'resource', stored: true, resource: 'cia://result/x', raw: 'cia://result/x/raw', raw_sha256: 'b'.repeat(64) })],
    [
      'a server word beside unknown',
      'graph_query',
      withBody(query, (body) => ({ ...body, columns: [{ name: 'x', meaning: 'unknown', source: 'server', server_word: 'percent' }] })),
    ],
    ['a server class beside unknown', 'aml_address_risk', { ...sampleReply('aml_address_risk'), body: null, error_detail: { ...error, class: 'unknown', server_word: 'throttled' } }],
  ]
}

describe('schemas/result.v2.json, read by a plain JSON Schema checker', () => {
  it('compiles under a strict draft 2020-12 checker', () => {
    expect(doc.$schema).toBe('https://json-schema.org/draft/2020-12/schema')
    expect(Object.keys(plain)).toHaveLength(OFFERED_INVESTIGATION_TOOLS.length)
    for (const tool of NOT_OFFERED_TOOLS) expect(doc.$defs[tool], tool).toBeUndefined()
  })

  it.each(OFFERED_INVESTIGATION_TOOLS)('%s: the made-up good reply and its error reply pass both checkers', (tool) => {
    expect(verdicts(tool, sampleReply(tool))).toEqual({ zod: true, plain: true })
    expect(verdicts(tool, sampleErrorReply(tool, error))).toEqual({ zod: true, plain: true })
  })

  it('every recorded reply, fitted into result.v2, passes both checkers', () => {
    const disagree: string[] = []
    let checked = 0
    for (const rec of rawRecordings()) {
      const fitted = fitRecording(rec)
      // A tool not offered yet has no published definition; zod still checks it (result-recorded.test.ts).
      if (!fitted.ok || !isOfferedTool(rec.tool)) continue
      checked += 1
      const verdict = verdicts(rec.tool, fitted.reply)
      if (!verdict.zod || !verdict.plain) disagree.push(`${rec.file}: ${JSON.stringify(verdict)} ${JSON.stringify(plain[rec.tool].errors ?? [])}`)
    }
    console.log(`native_check recorded=${checked} disagree=${disagree.length}`)
    expect(checked).toBeGreaterThan(60)
    expect(disagree).toEqual([])
  })

  it.each(badReplies())('refuses with both checkers: %s', (_name, tool, reply) => {
    expect(verdicts(tool, reply)).toEqual({ zod: false, plain: false })
  })

  it.each(edgeReplies())('accepts with both checkers: %s', (_name, tool, reply) => {
    expect(verdicts(tool, reply)).toEqual({ zod: true, plain: true })
  })

  it('keeps x-refinements only for a rule JSON Schema cannot state: none today', () => {
    const left = Object.entries(doc.$defs).filter(([, def]) => 'x-refinements' in def).map(([name]) => name)
    expect(left).toEqual([])
  })

  it('says in x-notes what x-tolerant means', () => {
    const notes = doc['x-notes'] as Record<string, string>
    expect(notes['x-tolerant']).toMatch(/accepts .* unknown value .* reports it as `unknown`.*writer .* only the listed words/)
  })
})

describe('the graph replies the wrap builds, through both checkers', () => {
  const key = Buffer.alloc(32, 4)
  const serverReply = (query: Json) => {
    const structured = { schema: 'chain-insights.result.v1', tool: 'graph_query', hint: null, facts: { query } }
    return { content: [{ type: 'text', text: JSON.stringify(structured) }], structuredContent: structured }
  }
  const rows = (n: number) => Array.from({ length: n }, (_, index) => ({ n: index, last_seen_timestamp: 1_760_000_000_000 + index }))
  const wrapped = (tool: 'graph_query' | 'graph_query_batch', reply: unknown, localResults: 'on' | 'resource' | 'off' = 'resource') => {
    const store = localResults === 'off' ? null : new ResultStore({ maxEntries: 10, maxBytes: 134_217_728 })
    const draft = readGraphReply(tool, { network: 'robinhood' }, reply)
    return settleGraphReply(draft, keepGraphDraft(store, draft, 200), {
      pageRows: 200,
      localResults,
      cursorKey: key,
      dataUrl: localResults === 'on' ? (id) => `http://127.0.0.1:1/api/result/${id}` : null,
    }).reply
  }
  const batch = {
    content: [{ type: 'text', text: 'batch' }],
    structuredContent: {
      schema: 'chain-insights.result.v1',
      tool: 'graph_query_batch',
      facts: {
        queries: [
          { id: 'big', ok: true, results: rows(300), count: 300 },
          { id: 'cut', ok: true, results: rows(2), count: 2, truncated: true },
          { id: 'failed', ok: false, error: 'query_timeout: the read ran past 10 s' },
        ],
      },
    },
  }
  const cases: Array<[string, InvestigationTool, Json]> = [
    ['a good small reply', 'graph_query', wrapped('graph_query', serverReply({ results: rows(3), count: 3 }))],
    ['a paged reply with its cursor, kept', 'graph_query', wrapped('graph_query', serverReply({ results: rows(500), count: 500 }))],
    ['a paged reply with its local door', 'graph_query', wrapped('graph_query', serverReply({ results: rows(500), count: 500 }), 'on')],
    ['a paged reply, nothing kept', 'graph_query', wrapped('graph_query', serverReply({ results: rows(500), count: 500 }), 'off')],
    ['a reply the server cut', 'graph_query', wrapped('graph_query', serverReply({ results: rows(300), count: 300, truncated: true }))],
    ['an error reply', 'graph_query', wrapped('graph_query', { isError: true, content: [{ type: 'text', text: 'family_behind: the money family is far behind' }] })],
    ['a batch: a paged member, a cut member, a failed member', 'graph_query_batch', wrapped('graph_query_batch', batch)],
  ]

  it.each(cases)('accepts with both checkers: %s', (_name, tool, reply) => {
    expect(verdicts(tool, reply)).toEqual({ zod: true, plain: true })
  })

  it('the cases hold what they name', () => {
    const paged = cases[1]?.[2] as Json
    expect((paged.page as Json).cursor).toEqual(expect.stringMatching(/^c1\./))
    const cut = cases[4]?.[2] as Json
    expect(cut).toMatchObject({ page: { total: null, cursor: null }, not_read: [{ code: 'cut_by_server' }] })
  })

  it.each([
    ['a cursor with handle none', (reply: Json) => withPage(reply, { handle: 'none', resource: null, raw: null, raw_sha256: null, stored: false })],
    ['a cursor that is no c1 cursor', (reply: Json) => withPage(reply, { cursor: 'next' })],
    ['a member with a stray key', (reply: Json) => reply],
  ] as const)('refuses with both checkers: %s', (name, change) => {
    if (name === 'a member with a stray key') {
      const reply = cases[6]?.[2] as Json
      const body = reply.body as Json
      const bad = { ...reply, body: { members: [{ ...((body.members as Json[])[0] as Json), stray: 1 }] } }
      expect(verdicts('graph_query_batch', bad)).toEqual({ zod: false, plain: false })
      return
    }
    expect(verdicts('graph_query', change(cases[1]?.[2] as Json))).toEqual({ zod: false, plain: false })
  })
})
