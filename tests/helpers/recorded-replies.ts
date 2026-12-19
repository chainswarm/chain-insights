// The raw replies recorded in tests/fixtures/result-v2/raw, fitted into
// result.v2 by the proxy's own code, so the schema tests can run them through
// the schemas: the 21 dedicated tools through their reply builders
// (src/mcp/result/decide.ts), the two graph reads through the wrap
// (src/mcp/result/graph-wrap.ts), with a store of their own and pages of 200
// rows. A key of a dedicated tool's answer that no placement table names
// fails the fit, so a new key is seen.

import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { INVESTIGATION_TOOLS, type InvestigationTool } from '../../src/mcp/result/core.js'
import { outcomeOfReply, type DedicatedTool } from '../../src/mcp/result/build.js'
import { decideReply } from '../../src/mcp/result/decide.js'
import { keepGraphDraft, readGraphReply, settleGraphReply, type GraphTool } from '../../src/mcp/result/graph-wrap.js'
import { ResultStore } from '../../src/mcp/result/store.js'

export type Json = Record<string, unknown>

const root = join(import.meta.dirname, '..', '..')
export const RAW_DIR = join(root, 'tests', 'fixtures', 'result-v2', 'raw')

export interface RawRecording {
  readonly tool: InvestigationTool
  readonly file: string
  readonly arguments: Json
  readonly reply: Json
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

export type Fitted = { readonly ok: true; readonly reply: Json } | { readonly ok: false; readonly why: string }

function isJson(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A dedicated tool's recorded reply, through the proxy's own builder. */
function fitDedicated(rec: RawRecording, tool: DedicatedTool): Fitted {
  const decision = decideReply({ tool, arguments: rec.arguments, outcome: outcomeOfReply(tool, rec.reply) })
  if (decision.kind === 'output_invalid') return { ok: false, why: `the builder refused: ${decision.paths.join(', ')}` }
  if (decision.unnamed.length > 0) return { ok: false, why: `raw keys the fit does not name: ${decision.unnamed.join(', ')}` }
  return { ok: true, reply: decision.reply }
}

/** The key that signs cursors in the fits: fixed, so a fitted reply is the same on every run. */
export const FIT_CURSOR_KEY = Buffer.alloc(32, 7)

/** A graph read's recorded reply, through the wrap, kept in a store of its own. */
export function fitGraph(rec: RawRecording, tool: GraphTool, pageRows = 200): Fitted {
  const store = new ResultStore({ maxEntries: 50, maxBytes: 134_217_728 })
  const draft = readGraphReply(tool, rec.arguments, rec.reply)
  const decision = settleGraphReply(draft, keepGraphDraft(store, draft, pageRows), {
    pageRows,
    localResults: 'resource',
    cursorKey: FIT_CURSOR_KEY,
    dataUrl: null,
  })
  if (decision.kind === 'output_invalid') return { ok: false, why: `the wrap refused: ${decision.paths.join(', ')}` }
  return { ok: true, reply: decision.reply }
}

function isDedicated(tool: InvestigationTool): tool is DedicatedTool {
  return tool !== 'graph_query' && tool !== 'graph_query_batch'
}

/** One raw recording fitted into result.v2, or why it is not. */
export function fitRecording(rec: RawRecording): Fitted {
  return isDedicated(rec.tool) ? fitDedicated(rec, rec.tool) : fitGraph(rec, rec.tool)
}
