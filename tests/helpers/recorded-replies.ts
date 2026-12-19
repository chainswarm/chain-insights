// The raw replies recorded in tests/fixtures/result-v2/raw, fitted into
// result.v2, so the schema test can run them through the schemas.
//
// The 21 dedicated tools are built by the proxy's own reply builders
// (src/mcp/result/decide.ts): the fit and the builders share one placement
// table per tool, so they cannot drift. A key of a tool's answer that no
// table names fails the fit, so a new key is seen. The two graph reads keep
// their fit here until their wrap exists. It holds itself to what a builder
// may do:
//   - every value comes from the reply or from the call's own arguments; no
//     network, found, section or code is made up, and nothing is coerced
//     with String();
//   - each fit names every raw key it reads, moves to `detail`, or drops; a
//     raw key it does not name fails the fit, so a new key is seen;
//   - server values go through the proxy's own tolerant readers
//     (readServerColumn, readRiskWord, readStanding, readCount, readAmount).
// An error reply of every tool is fitted from its text with readToolText.

import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  INVESTIGATION_TOOLS,
  NETWORKLESS_TOOLS,
  RESULT_SCHEMA,
  TOOL_FAMILY,
  readAmount,
  readCount,
  readServerColumn,
  type InvestigationTool,
} from '../../src/mcp/result/core.js'
import { outcomeOfReply, type DedicatedTool } from '../../src/mcp/result/build.js'
import { decideReply } from '../../src/mcp/result/decide.js'
import { errorFromServer, readToolText } from '../../src/mcp/result/errors.js'
import { replyStructured, replyText } from '../../src/mcp/result/raw-outcome.js'

export type Json = Record<string, unknown>

const root = join(import.meta.dirname, '..', '..')
export const RAW_DIR = join(root, 'tests', 'fixtures', 'result-v2', 'raw')

export interface RawRecording {
  readonly tool: InvestigationTool
  readonly file: string
  readonly arguments: Json
  readonly reply: Json
}

export type Fitted = { readonly ok: true; readonly reply: Json } | { readonly ok: false; readonly why: string }

export class FitRefused extends Error {}

function isJson(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function records(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter(isJson) : []
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** Every raw recording of every tool, as written by scripts/record-result-fixtures.mjs. */
export function rawRecordings(dir = RAW_DIR): RawRecording[] {
  const out: RawRecording[] = []
  if (!existsSync(dir)) return out
  for (const tool of INVESTIGATION_TOOLS) {
    const toolDir = join(dir, tool)
    if (!existsSync(toolDir)) continue
    for (const file of readdirSync(toolDir).sort()) {
      const body: unknown = JSON.parse(readFileSync(join(toolDir, file), 'utf8'))
      if (!isJson(body) || !isJson(body.reply)) continue
      out.push({ tool, file: `${tool}/${file}`, arguments: isJson(body.arguments) ? body.arguments : {}, reply: body.reply })
    }
  }
  return out
}

/** Fails the fit when the raw object holds a key the fit does not name. */
function onlyKeys(where: string, raw: Json, named: readonly string[]): void {
  const unknown = Object.keys(raw).filter((key) => !named.includes(key))
  if (unknown.length > 0) throw new FitRefused(`${where}: raw keys the fit does not name: ${unknown.join(', ')}`)
}

const NO_PAGE = {
  returned: 0,
  total: null,
  truncated: false,
  cursor: null,
  handle: 'none',
  data_url: null,
  resource: null,
  stored: false,
  raw: null,
  raw_sha256: null,
} as const

function page(returned: number, total: number | null, truncated: boolean): Json {
  return { ...NO_PAGE, returned, total, truncated }
}

/** The network of the reply: its own key, else the call's argument; null for the tools that take none. */
function networkOf(tool: InvestigationTool, raw: Json | null, args: Json): string | null {
  if ((NETWORKLESS_TOOLS as readonly string[]).includes(tool)) return null
  return text(raw?.network) ?? text(args.network)
}

function core(tool: InvestigationTool, values: Json): Json {
  return {
    schema: RESULT_SCHEMA,
    tool,
    family: TOOL_FAMILY[tool],
    next: [],
    hint: null,
    error_detail: null,
    ...values,
  }
}

// ---------------------------------------------------------------------------
// query

/** Raw graph keys with no home in the body table of design.md: dropped, by name. */
const QUERY_DROPPED = ['billable_units', 'timeout_seconds', 'units', 'untrusted_text', '_meta', 'query', 'tier', 'chain', 'ok', 'id', 'error', 'error_detail']
const GRAPH_TOP = ['schema', 'tool', 'hint', 'facts', 'view_url']
const FACTS_DROPPED = ['routing', 'subject', 'chain', 'batch']

function queryPart(where: string, raw: Json): Json {
  onlyKeys(where, raw, ['results', 'count', 'truncated', 'columns', 'billed_units', 'billed_by', 'elapsed_ms', ...QUERY_DROPPED])
  const rows = records(raw.results)
  const served = Array.isArray(raw.columns) ? raw.columns : null
  const columns = served
    ? served.map(readServerColumn).filter((column) => column !== null)
    : [...new Set(rows.flatMap((row) => Object.keys(row)))].map((name) => readServerColumn({ name }))
  const cut = raw.truncated === true
  return {
    columns,
    columns_source: served ? 'server' : 'none',
    rows,
    usage: {
      billed_units: readAmount(raw.billed_units),
      billed_by: text(raw.billed_by),
      elapsed_ms: readAmount(raw.elapsed_ms),
    },
    page: page(rows.length, cut ? null : readCount(raw.count), cut),
    not_read: cut ? [{ part: 'rows', code: 'cut_by_server', reason: 'The server cut the rows.' }] : [],
  }
}

function fitGraphQuery(rec: RawRecording, raw: Json): Json {
  onlyKeys(rec.file, raw, GRAPH_TOP)
  const facts = isJson(raw.facts) ? raw.facts : {}
  onlyKeys(`${rec.file} facts`, facts, ['query', ...FACTS_DROPPED])
  const part = queryPart(`${rec.file} facts.query`, isJson(facts.query) ? facts.query : {})
  return core('graph_query', {
    network: networkOf('graph_query', null, rec.arguments),
    found: null,
    through_block: null,
    not_read: part.not_read,
    page: part.page,
    hint: text(raw.hint),
    body: { columns: part.columns, columns_source: part.columns_source, rows: part.rows, usage: part.usage },
  })
}

function fitGraphQueryBatch(rec: RawRecording, raw: Json): Json {
  onlyKeys(rec.file, raw, GRAPH_TOP)
  const facts = isJson(raw.facts) ? raw.facts : {}
  onlyKeys(`${rec.file} facts`, facts, ['queries', ...FACTS_DROPPED])
  const members = records(facts.queries).map((member) => {
    const id = text(member.id)
    if (id === null) throw new FitRefused(`${rec.file}: a member with no id`)
    const part = queryPart(`${rec.file} member ${id}`, member)
    const failed = member.ok !== true
    const reading = failed ? readToolText(text(member.error) ?? '') : null
    const errorDetail = failed
      ? (errorFromServer(member.error_detail) ?? (reading?.kind === 'error' ? reading.detail : null))
      : null
    if (failed && errorDetail === null) throw new FitRefused(`${rec.file}: member ${id} failed with no error`)
    return {
      id,
      columns: part.columns,
      columns_source: part.columns_source,
      rows: part.rows,
      page: part.page,
      not_read: part.not_read,
      error_detail: errorDetail,
      usage: part.usage,
    }
  })
  return core('graph_query_batch', {
    network: networkOf('graph_query_batch', null, rec.arguments),
    found: null,
    through_block: null,
    not_read: [],
    page: page(members.length, members.length, false),
    hint: text(raw.hint),
    body: { members },
  })
}

// ---------------------------------------------------------------------------

type Fit = (rec: RawRecording, raw: Json) => Json

const GRAPH_FITS: Partial<Record<InvestigationTool, Fit>> = {
  graph_query: fitGraphQuery,
  graph_query_batch: fitGraphQueryBatch,
}

/** A dedicated tool's recorded reply, through the proxy's own builder. */
function fitDedicated(rec: RawRecording, tool: DedicatedTool): Fitted {
  const decision = decideReply({ tool, arguments: rec.arguments, outcome: outcomeOfReply(tool, rec.reply) })
  if (decision.kind === 'output_invalid') return { ok: false, why: `the builder refused: ${decision.paths.join(', ')}` }
  if (decision.unnamed.length > 0) return { ok: false, why: `raw keys the fit does not name: ${decision.unnamed.join(', ')}` }
  return { ok: true, reply: decision.reply }
}

/** The error reply of a graph read: body null, the error read from the server object or the text. */
function fitError(rec: RawRecording): Fitted {
  const structured = replyStructured(rec.reply)
  const detail = errorFromServer(structured?.error_detail)
  const reading = detail === null ? readToolText(replyText(rec.reply)) : null
  if (reading?.kind === 'not_found') return { ok: false, why: 'a not-found text of a graph read' }
  const errorDetail = detail ?? (reading?.kind === 'error' ? reading.detail : null)
  return {
    ok: true,
    reply: core(rec.tool, {
      network: networkOf(rec.tool, null, rec.arguments),
      found: null,
      through_block: null,
      not_read: [],
      page: page(0, null, false),
      error_detail: errorDetail,
      body: null,
    }),
  }
}

function isDedicated(tool: InvestigationTool): tool is DedicatedTool {
  return tool !== 'graph_query' && tool !== 'graph_query_batch'
}

/** One raw recording fitted into result.v2, or why it is not. */
export function fitRecording(rec: RawRecording): Fitted {
  if (isDedicated(rec.tool)) return fitDedicated(rec, rec.tool)
  if (rec.reply.isError === true) return fitError(rec)
  const fit = GRAPH_FITS[rec.tool]
  if (fit === undefined) return { ok: false, why: 'no fit yet' }
  const raw = replyStructured(rec.reply)
  if (raw === null) return { ok: false, why: 'no structured content' }
  try {
    return { ok: true, reply: fit(rec, raw) }
  } catch (error) {
    if (error instanceof FitRefused) return { ok: false, why: error.message }
    throw error
  }
}
