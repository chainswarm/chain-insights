// The tool replies this repository already holds as recordings, fitted into
// result.v2 so the schema test can prove the schemas against real server data.
//
// The fit here is a test stand-in for the per-tool reply builders: it follows
// the body table of each tool family and nothing more. It reads server values
// through the same tolerant readers the proxy uses (readMeaning,
// readGraphFacts), so an unknown server word becomes `unknown`, never a
// rejection.

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  INVESTIGATION_TOOLS,
  readGraphFacts,
  readMeaning,
  type InvestigationTool,
} from '../../src/mcp/result/core.js'
import { coreOf, pageOf, type Json } from './result-samples.js'

const root = join(import.meta.dirname, '..', '..')
const mocks = join(root, 'plugin', 'evals', 'mocks', 'chain-insights')

export interface RecordedReply {
  tool: InvestigationTool
  source: string
  reply: Json
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(join(root, path), 'utf8')) as unknown
}

function isJson(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The structured content of a recorded call: its own, or the JSON of its one text block. */
function structuredOf(call: unknown): Json {
  if (!isJson(call)) throw new Error('a recorded call is an object')
  if (isJson(call.structuredContent)) return call.structuredContent
  const content = Array.isArray(call.content) ? call.content : []
  const first: unknown = content[0]
  if (isJson(first) && typeof first.text === 'string') {
    const parsed: unknown = JSON.parse(first.text)
    if (isJson(parsed)) return parsed
  }
  if (typeof call.schema === 'string') return call
  throw new Error('a recorded call holds no structured content')
}

type QueryPart = { columns: Json[]; columns_source: 'server' | 'none'; rows: Json[]; usage: Json; page: Json; not_read: Json[] }

function queryPart(query: Json): QueryPart {
  const rows = Array.isArray(query.results) ? query.results.filter(isJson) : []
  const served = Array.isArray(query.columns) ? query.columns.filter(isJson) : null
  const columns = served
    ? served.map((column) => ({ ...column, source: 'server', ...readMeaning(column.meaning) }))
    : [...new Set(rows.flatMap((row) => Object.keys(row)))].map((name) => ({ name, meaning: 'unknown', source: 'server' }))
  const cut = query.truncated === true
  const count = typeof query.count === 'number' ? query.count : null
  return {
    columns,
    columns_source: served ? 'server' : 'none',
    rows,
    usage: {
      billed_units: typeof query.billable_units === 'number' ? query.billable_units : null,
      billed_by: typeof query.tier === 'string' ? query.tier : null,
      elapsed_ms: typeof query.elapsed_ms === 'number' ? query.elapsed_ms : null,
    },
    page: pageOf(rows.length, cut ? null : count, cut),
    not_read: cut ? [{ part: 'rows', code: 'cut_by_server', reason: 'The server cut the rows.' }] : [],
  }
}

function fitGraphQuery(structured: Json): Json {
  const facts = readGraphFacts(structured.facts)
  const part = queryPart(facts.query ?? {})
  return coreOf('graph_query', {
    network: 'robinhood',
    found: null,
    through_block: null,
    page: part.page,
    not_read: part.not_read,
    body: { columns: part.columns, columns_source: part.columns_source, rows: part.rows, usage: part.usage },
  })
}

function fitGraphQueryBatch(structured: Json): Json {
  const facts = readGraphFacts(structured.facts)
  const members = (facts.queries ?? []).map((member) => {
    const part = queryPart(member)
    return {
      id: typeof member.id === 'string' ? member.id : '',
      columns: part.columns,
      columns_source: part.columns_source,
      rows: part.rows,
      page: part.page,
      not_read: part.not_read,
      error_detail: null,
      usage: part.usage,
    }
  })
  return coreOf('graph_query_batch', { network: 'robinhood', found: null, through_block: null, body: { members } })
}

function fitNetworkCapabilities(structured: Json): Json {
  const facts = readGraphFacts(structured.facts)
  const capabilities = isJson(facts.capabilities) ? facts.capabilities : {}
  const networks = Array.isArray(capabilities.networks) ? capabilities.networks.filter(isJson) : []
  const { networks: _networks, ...rest } = capabilities
  return coreOf('meta_network_capabilities', {
    found: null,
    through_block: null,
    page: pageOf(networks.length),
    body: {
      kind: 'catalogue',
      matched: networks.length > 0,
      candidates: networks,
      source: { name: 'graph server', version: null, recorded_on: null, cached: null },
      detail: rest,
    },
  })
}

const DEPOSIT_TOP = new Set(['schema', 'tool', 'network', 'address', 'found', 'exchange_role', 'does_not_fit_deposit', 'hint'])

function fitDepositCheck(flat: Json): Json {
  const inferred = flat.inferred === true
  const role = typeof flat.exchange_role === 'string' ? flat.exchange_role
    : inferred && typeof flat.inferred_role === 'string' ? flat.inferred_role : 'none'
  const reasons = Array.isArray(flat.does_not_fit_deposit) ? flat.does_not_fit_deposit : []
  return coreOf('aml_exchange_deposit_check', {
    network: flat.network,
    found: flat.found,
    through_block: null,
    hint: typeof flat.hint === 'string' ? flat.hint : null,
    body: {
      subject: { kind: 'address', id: flat.address },
      word: { scale: 'exchange_role', value: role, set_by: inferred ? 'model' : role === 'none' ? 'none' : 'mark' },
      reasons: reasons.map((plain) => ({ plain: String(plain), standing: 'proven', code: null })),
      exposure: null,
      detail: Object.fromEntries(Object.entries(flat).filter(([key]) => !DEPOSIT_TOP.has(key))),
    },
  })
}

const SUBNET_SECTIONS = ['summary', 'wallets', 'trades', 'sandwiches'] as const
const SUBNET_TOP = new Set(['schema', 'network', 'hint', 'not_read', 'possibly_truncated', 'topology_through_block', ...SUBNET_SECTIONS])

function fitSubnetActivity(flat: Json): Json {
  const heights = isJson(flat.topology_through_block)
    ? Object.values(flat.topology_through_block).filter((value): value is number => typeof value === 'number')
    : []
  const window = isJson(flat.window) ? flat.window : {}
  const day = (value: unknown): string | null => (typeof value === 'string' ? value.slice(0, 10) : null)
  const cut = Array.isArray(flat.possibly_truncated) ? flat.possibly_truncated : []
  const notRead = (Array.isArray(flat.not_read) ? flat.not_read.filter(isJson) : []).map((part) => ({
    part: String(part.part),
    code: String(part.code),
    reason: String(part.reason),
  }))
  return coreOf('trade_subnet_activity', {
    network: flat.network,
    found: true,
    through_block: heights.length > 0 ? Math.min(...heights) : null,
    hint: typeof flat.hint === 'string' ? flat.hint : null,
    not_read: [
      ...notRead,
      ...cut.map((part) => ({ part: String(part), code: 'may_be_cut', reason: 'The list may be cut.' })),
    ],
    body: {
      window: { from_day: day(window.start_timestamp_utc), to_day: day(window.end_timestamp_utc), from_block: null, to_block: null },
      rows: [],
      sums: {},
      sections: SUBNET_SECTIONS.map((name) => ({
        name,
        rows: Array.isArray(flat[name]) ? flat[name].filter(isJson) : [],
        sums: {},
      })),
      detail: Object.fromEntries(Object.entries(flat).filter(([key]) => !SUBNET_TOP.has(key))),
    },
  })
}

function fitSessionContext(state: Json): Json {
  return coreOf('meta_session_context', { found: null, through_block: null, body: { kind: 'state', state } })
}

/** The JSON body of a fixed eval stand-in file: the text after its front matter. */
function mockBody(file: string): Json {
  const text = readFileSync(join(mocks, file), 'utf8').replace(/^---[\s\S]*?---\s*/, '')
  const parsed: unknown = JSON.parse(text)
  if (!isJson(parsed)) throw new Error(`${file} holds no JSON object`)
  return parsed
}

export function recordedReplies(): RecordedReply[] {
  const out: RecordedReply[] = []

  const answers = readJson('tests/fixtures/flows_scene/graph-query-answers.json')
  if (isJson(answers)) {
    for (const [query, call] of Object.entries(answers)) {
      out.push({ tool: 'graph_query', source: `flows_scene: ${query.slice(0, 48)}`, reply: fitGraphQuery(structuredOf(call)) })
    }
  }

  const schemaReplies = readJson('tests/fixtures/graph-schema-replies-20261006.json')
  if (isJson(schemaReplies) && isJson(schemaReplies.replies)) {
    for (const [key, call] of Object.entries(schemaReplies.replies)) {
      const structured = structuredOf(call)
      out.push(
        key === 'network_capabilities'
          ? { tool: 'meta_network_capabilities', source: 'graph-schema-replies: network_capabilities', reply: fitNetworkCapabilities(structured) }
          : { tool: 'graph_query', source: `graph-schema-replies: ${key.slice(0, 48)}`, reply: fitGraphQuery(structured) }
      )
    }
  }

  const deployer = readJson('tests/fixtures/deployer-screen-graph.json')
  if (isJson(deployer) && isJson(deployer.cases)) {
    for (const [name, item] of Object.entries(deployer.cases)) {
      if (isJson(item) && isJson(item.response)) {
        out.push({ tool: 'graph_query', source: `deployer-screen-graph: ${name}`, reply: fitGraphQuery(item.response) })
      }
    }
  }

  const batch = readJson('tests/fixtures/meta-dex-lookup-aero-batch-20261024.json')
  if (isJson(batch)) {
    out.push({ tool: 'graph_query_batch', source: 'meta-dex-lookup-aero-batch', reply: fitGraphQueryBatch(structuredOf(batch.reply)) })
  }

  const depositDir = join(mocks, 'fixtures', 'deposit-check')
  for (const file of readdirSync(depositDir).sort()) {
    const flat: unknown = JSON.parse(readFileSync(join(depositDir, file), 'utf8'))
    if (isJson(flat)) out.push({ tool: 'aml_exchange_deposit_check', source: `deposit-check: ${file}`, reply: fitDepositCheck(flat) })
  }

  const subnet: unknown = JSON.parse(readFileSync(join(mocks, 'fixtures', 'subnet-partial.json'), 'utf8'))
  if (isJson(subnet)) out.push({ tool: 'trade_subnet_activity', source: 'subnet-partial', reply: fitSubnetActivity(subnet) })

  out.push({ tool: 'meta_session_context', source: 'meta_session_context stand-in', reply: fitSessionContext(mockBody('meta_session_context.md')) })

  return out
}

export function toolsWithoutRecording(replies: readonly RecordedReply[]): InvestigationTool[] {
  const recorded = new Set(replies.map((reply) => reply.tool))
  return INVESTIGATION_TOOLS.filter((tool) => !recorded.has(tool))
}
