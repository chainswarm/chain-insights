/**
 * The reply of the host's graph reads, `graph_query` and `graph_query_batch`,
 * in `chain-insights.result.v2`. The graph server keeps its v1 reply; only
 * these two tools pass through this wrap. Every dedicated tool reads the raw
 * v1 reply itself.
 *
 *   server reply ──readGraphReply──▶ draft (every row, the server's text)
 *                                       │ keepGraphDraft: the store keeps
 *                                       │ the rows and the raw text
 *                                       ▼
 *                   settleGraphReply ──▶ a page of rows, the cursor, the hint
 *
 * Read tolerantly: a key of `facts` cia does not name passes unread; a column
 * meaning outside cia's words is `unknown` with the server's word. Column
 * meanings come from the server only. A server that sends no `columns` gives
 * every column `unknown` and `columns_source: "none"`; a row key the server
 * did not explain is still a column, `unknown` and `source: rows`. cia marks only its own
 * twins (`<column>_utc`, `<column>_eth`) as `source: cia`.
 */

import { answerHintFor, withAnswerHint } from '../answer-hint.js'
import { addBalanceText } from '../balance-text.js'
import { addTimestampText } from '../timestamp-text.js'
import { errorReply, replyOf, settleReply, type Json, type ReplyDecision } from './build.js'
import { graphSubjectMatches, readAmount, readCount, readServerColumn, readGraphFacts, type Column, type ErrorDetail, type RawGraphQuery } from './core.js'
import { errorFromServer, outputInvalid, readToolText } from './errors.js'
import { CURSOR_FIX, CURSOR_RULE, CURSOR_WITH_QUERY_FIX, makeCursor, readCursor, sliceRows } from './page.js'
import { replyStructured } from './raw-outcome.js'
import type { LocalResults } from './settings.js'
import type { KeptEntry, ResultStore } from './store.js'

export type GraphTool = 'graph_query' | 'graph_query_batch'

type Row = Record<string, unknown>

export interface GraphUsage {
  readonly billed_units: number | null
  readonly billed_by: string | null
  readonly elapsed_ms: number | null
}

/** One query of a graph reply, with every row the server sent. */
export interface GraphResult {
  /** The member id of a batch; null for graph_query. */
  readonly id: string | null
  readonly columns: readonly Column[]
  readonly columns_source: 'server' | 'none'
  readonly rows: readonly Row[]
  /** The server's count when it sent every row; null when it cut the result or counted nothing. */
  readonly total: number | null
  readonly cut_by_server: boolean
  readonly usage: GraphUsage | null
  /** A batch member the server did not answer. */
  readonly error_detail: ErrorDetail | null
}

export type GraphDraft =
  | { readonly kind: 'error'; readonly tool: GraphTool; readonly arguments: Json; readonly detail: ErrorDetail }
  | {
      readonly kind: 'answer'
      readonly tool: GraphTool
      readonly arguments: Json
      readonly network: string | null
      /** The server's hint, or the answer rules when it sent none. */
      readonly hint: string | null
      readonly results: readonly GraphResult[]
      /** The server's text blocks, unchanged. */
      readonly raw: readonly string[]
    }

function isJson(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** The text blocks of a server reply, as they came. */
function textBlocks(reply: unknown): string[] {
  const content = isJson(reply) && Array.isArray(reply.content) ? reply.content : []
  return content.flatMap((block) => (isJson(block) && block.type === 'text' && typeof block.text === 'string' ? [block.text] : []))
}

/** A row with the twins cia writes: `<column>_utc` beside a timestamp, `<column>_eth` beside a wei balance. */
function withTwins(row: Row): Row {
  return addBalanceText(addTimestampText(row))
}

/** The keys cia added to a row: in the twinned row, not in the server's. */
function twinKeys(server: Row, twinned: Row): string[] {
  return Object.keys(twinned).filter((key) => !(key in server))
}

function readUsage(raw: RawGraphQuery): GraphUsage | null {
  const usage = {
    billed_units: readAmount(raw.billed_units ?? raw.billable_units),
    billed_by: text(raw.billed_by),
    elapsed_ms: readAmount(raw.elapsed_ms),
  }
  return usage.billed_units === null && usage.billed_by === null && usage.elapsed_ms === null ? null : usage
}

/** One query of the raw reply: its rows twinned, its columns, its honest total. */
function readQuery(raw: RawGraphQuery, id: string | null, errorDetail: ErrorDetail | null): GraphResult {
  const serverRows = raw.results ?? []
  const rows = serverRows.map(withTwins)
  const twins = new Set(serverRows.flatMap((row, index) => twinKeys(row, rows[index] ?? row)))
  const served = Array.isArray(raw.columns) ? raw.columns.map(readServerColumn).filter((column): column is Column => column !== null) : null
  // A row key the server did not explain (it sent no meanings, or only some) is a column read from the rows,
  // meaning unknown: never dropped, never claimed as the server's.
  const explained = new Set((served ?? []).map((column) => column.name))
  const fromRows: Column[] = [...new Set(serverRows.flatMap((row) => Object.keys(row)))]
    .filter((name) => !explained.has(name))
    .map((name) => ({ name, meaning: 'unknown', source: 'rows' }))
  const serverColumns: Column[] = [...(served ?? []), ...fromRows]
  const named = new Set(serverColumns.map((column) => column.name))
  const twinColumns: Column[] = [...twins]
    .filter((name) => !named.has(name))
    .map((name) => (name.endsWith('_utc') ? { name, meaning: 'time', source: 'cia' } : { name, meaning: 'unknown', source: 'cia' }))
  const cut = raw.truncated === true
  return {
    id,
    columns: [...serverColumns, ...twinColumns],
    columns_source: served ? 'server' : 'none',
    rows,
    total: cut ? null : (readCount(raw.count) ?? rows.length),
    cut_by_server: cut,
    usage: readUsage(raw),
    error_detail: errorDetail,
  }
}

/** The error object of a reply the server refused, or of a text the proxy answered with. */
function errorOf(reply: unknown): ErrorDetail {
  const structured = replyStructured(reply)
  const detail = errorFromServer(structured?.error_detail)
  if (detail !== null) return detail
  const reading = readToolText(textBlocks(reply).join('\n'))
  return reading.kind === 'error' ? reading.detail : { code: 'upstream_failed', rule: '', class: 'failed', fix: textBlocks(reply).join(' '), example: '' }
}

/**
 * The error of one query the server did not answer, in the server's member
 * shape: `ok: false`, an `error`, an `error_detail` (an object or its text),
 * or `_meta.query.refused`. The same shape for a batch member and for the one
 * query of graph_query. Null for a query the server answered.
 */
function memberError(member: Json): ErrorDetail | null {
  const meta = isJson(member._meta) && isJson(member._meta.query) ? member._meta.query : null
  const refused = meta !== null && meta.refused === true
  if (member.ok !== false && member.error == null && member.error_detail == null && !refused) return null
  const fromServer = errorFromServer(member.error_detail)
  if (fromServer !== null) return fromServer
  const words = text(member.error_detail) ?? text(member.error) ?? ''
  const reading = readToolText(words)
  if (words !== '' && reading.kind === 'error' && reading.pattern !== 'unknown_text') return reading.detail
  const refusal = refused ? errorFromServer({ code: meta?.refusal_code }) : null
  if (refusal !== null) return refusal
  return { code: 'upstream_failed', rule: '', class: 'failed', fix: words || 'The graph server did not answer this query. Send the same call again.', example: '' }
}

/**
 * The error a reply carries whatever its `isError` says: an error object, an
 * `error` key, a refusal code at the top, or `ok: false`. Null for a reply
 * that carries none. A refusal is never read as no rows.
 */
function carriedError(structured: Json, reply: unknown): ErrorDetail | null {
  const fromDetail = errorFromServer(structured.error_detail)
  if (fromDetail !== null) return fromDetail
  if (structured.error_detail !== undefined && structured.error_detail !== null) return errorOf(reply)
  if (structured.error !== undefined && structured.error !== null) {
    const fromObject = errorFromServer(structured.error)
    if (fromObject !== null) return fromObject
    const reading = readToolText(text(structured.error) ?? '')
    return reading.kind === 'error' ? reading.detail : { code: 'upstream_failed', rule: '', class: 'failed', fix: text(structured.error) ?? '', example: '' }
  }
  if (typeof structured.code === 'string') return errorFromServer(structured)
  if (structured.ok === false) return { code: 'upstream_failed', rule: '', class: 'failed', fix: 'The graph server answered ok: false with no error. Send the same call again.', example: '' }
  return null
}

/** The key path a reply misses to be a graph result, or null when it is one. Names a key, never a value. */
function missingShape(tool: GraphTool, structured: Json): string | null {
  const facts = structured.facts
  if (!isJson(facts)) return 'facts'
  if (tool === 'graph_query_batch') return Array.isArray(facts.queries) ? null : 'facts.queries'
  if (!isJson(facts.query)) return 'facts.query'
  return Array.isArray(facts.query.results) ? null : 'facts.query.results'
}

/** Reads one raw graph reply: every row, every column, the server's text. Pure. */
export function readGraphReply(tool: GraphTool, args: Json, reply: unknown): GraphDraft {
  const failed = (detail: ErrorDetail): GraphDraft => ({ kind: 'error', tool, arguments: args, detail })
  if (isJson(reply) && reply.isError === true) return failed(errorOf(reply))
  const structured = replyStructured(reply)
  if (structured === null) {
    // No result at all: a refusal text is that refusal, anything else a reply cia cannot read.
    const reading = readToolText(textBlocks(reply).join('\n'))
    return failed(reading.kind === 'error' && reading.pattern !== 'unknown_text' ? reading.detail : outputInvalid(tool, ['structuredContent']))
  }
  const carried = carriedError(structured, reply)
  if (carried !== null) return failed(carried)
  const missing = missingShape(tool, structured)
  if (missing !== null) return failed(outputInvalid(tool, [missing]))
  // The one query of graph_query may carry the member shape of an error too: it is an error, never no rows.
  if (tool === 'graph_query' && isJson(structured.facts) && isJson(structured.facts.query)) {
    const inside = memberError(structured.facts.query)
    if (inside !== null) return failed(inside)
  }
  const network = text(args.network)
  if (!graphSubjectMatches(network, structured)) return failed(outputInvalid(tool, ['facts.subject.network']))
  const facts = readGraphFacts(structured.facts)
  const hinted = withAnswerHint(structured)
  const hint = isJson(hinted) ? text(hinted.hint) : null
  const raw = textBlocks(reply)
  if (tool === 'graph_query') {
    return { kind: 'answer', tool, arguments: args, network, hint: hint ?? answerHintFor(network ?? ''), results: [readQuery(facts.query ?? {}, null, null)], raw }
  }
  const members = Array.isArray(facts.queries) ? facts.queries : []
  const rawMembers = isJson(structured.facts) && Array.isArray(structured.facts.queries) ? structured.facts.queries : []
  const results = members.map((member, index) => {
    const source = isJson(rawMembers[index]) ? rawMembers[index] : {}
    return readQuery(member, text(member.id) ?? `query${index + 1}`, memberError(source))
  })
  return { kind: 'answer', tool, arguments: args, network, hint: hint ?? answerHintFor(network ?? ''), results, raw }
}

/** What the store kept of one draft. */
export interface KeptDraft {
  /** graph_query: the rows and the raw text. graph_query_batch: the raw text. */
  readonly whole: KeptEntry | null
  /** graph_query_batch: the rows of each member that passes its page, else null. */
  readonly members: readonly (KeptEntry | null)[]
}

const NOTHING_KEPT: KeptDraft = { whole: null, members: [] }

function keptRows(draft: Extract<GraphDraft, { kind: 'answer' }>, result: GraphResult) {
  return {
    tool: draft.tool,
    network: draft.network,
    through_block: null,
    columns: result.columns,
    columns_source: result.columns_source,
    rows: result.rows,
    cut_by_server: result.cut_by_server,
  }
}

/**
 * Keeps a draft on this machine: every raw graph reply, small or large, and
 * the rows of each result that passes its page. Nothing with `off`.
 */
export function keepGraphDraft(store: ResultStore | null, draft: GraphDraft, pageRows: number): KeptDraft {
  if (store === null || draft.kind === 'error') return NOTHING_KEPT
  if (draft.tool === 'graph_query') {
    const result = draft.results[0]
    // A reply with no text block has no raw copy to claim: the rows alone are kept.
    const raw = draft.raw.length > 0 ? { raw: draft.raw } : {}
    const outcome = store.keep({ ...raw, ...(result ? { rows: keptRows(draft, result) } : {}) })
    return { whole: outcome.kept ? outcome.entry : null, members: [] }
  }
  const outcome = draft.raw.length > 0 ? store.keep({ raw: draft.raw }) : ({ kept: false } as const)
  const members = draft.results.map((result) => {
    if (result.rows.length <= pageRows) return null
    const kept = store.keep({ rows: keptRows(draft, result) })
    return kept.kept ? kept.entry : null
  })
  return { whole: outcome.kept ? outcome.entry : null, members }
}

/** How replies are paged and where their kept rows are read. */
export interface GraphPaging {
  readonly pageRows: number
  readonly localResults: LocalResults
  readonly cursorKey: Buffer
  /** The local door of a kept result, when its port is open (`on`). */
  readonly dataUrl: ((id: string) => string) | null
}

const READ_RULE = 'For a question about every row, ask the graph for a count or a sum.'
const NOT_KEPT = 'The rest is not kept. Reading it is a new paid query.'

function count(value: number): string {
  return value.toLocaleString('en-US')
}

/**
 * The line a page adds to the hint. It never invites a read of every row: a
 * question about every row is a count or a sum.
 */
export function pagingHint(page: { returned: number; total: number | null; truncated: boolean }, cut: boolean, kept: boolean): string | null {
  if (cut) return 'The server cut the result: narrow the query, or ask the graph for a count or a sum.'
  if (!page.truncated) return null
  const share = `${count(page.returned)} of ${page.total === null ? 'more' : count(page.total)} rows are here`
  return kept ? `${share}; the whole result is kept on this machine for the host. ${READ_RULE}` : `${share}. ${NOT_KEPT} ${READ_RULE}`
}

function joinHint(...parts: Array<string | null>): string | null {
  const text = parts.filter((part): part is string => part !== null && part !== '').join(' ')
  return text === '' ? null : text
}

/** The page of one result, read from `offset`, with what is kept of it. */
function pageFor(result: { rows: readonly Row[]; total: number | null; cut_by_server: boolean }, offset: number, entry: KeptEntry | null, raw: KeptEntry | null, paging: GraphPaging) {
  const slice = sliceRows(result.rows, offset, paging.pageRows)
  const truncated = slice.more || result.cut_by_server
  const handle = paging.localResults === 'off' ? 'none' : paging.localResults === 'on' && paging.dataUrl !== null ? 'local' : 'resource'
  const rowsKept = handle !== 'none' && entry !== null && entry.rows !== undefined
  const rawKept = handle !== 'none' && raw !== null && raw.raw_sha256 !== null
  // A cursor only for rows kept on this machine, never for rows the server did not send.
  const cursor = rowsKept && slice.more && !result.cut_by_server ? makeCursor(paging.cursorKey, entry.id, offset + slice.rows.length) : null
  const page = {
    returned: slice.rows.length,
    total: result.total,
    truncated,
    cursor,
    handle,
    data_url: rowsKept && handle === 'local' && paging.dataUrl ? paging.dataUrl(entry.id) : null,
    resource: rowsKept ? `cia://result/${entry.id}` : null,
    stored: rowsKept || rawKept,
    raw: rawKept ? `cia://result/${raw.id}/raw` : null,
    raw_sha256: rawKept ? raw.raw_sha256 : null,
  }
  return { rows: slice.rows, page, kept: rowsKept }
}

const CUT_NOT_READ = { part: 'rows', code: 'cut_by_server', reason: 'The server cut the result at its bound: the rows past it were not sent.' }

/** The v2 reply of a draft, with what the store kept. Pure. */
export function settleGraphReply(draft: GraphDraft, kept: KeptDraft, paging: GraphPaging): ReplyDecision {
  if (draft.kind === 'error') return settleReply(draft.tool, draft.arguments, errorReply(draft.tool, draft.arguments, draft.detail), [])
  if (draft.tool === 'graph_query') {
    const result = draft.results[0] ?? { id: null, columns: [], columns_source: 'none' as const, rows: [], total: 0, cut_by_server: false, usage: null, error_detail: null }
    const { rows, page, kept: rowsKept } = pageFor(result, 0, kept.whole, kept.whole, paging)
    return settleReply(
      'graph_query',
      draft.arguments,
      replyOf('graph_query', {
        network: draft.network,
        found: null,
        through_block: null,
        not_read: result.cut_by_server ? [CUT_NOT_READ] : [],
        page,
        hint: joinHint(draft.hint, pagingHint(page, result.cut_by_server, rowsKept)),
        body: { columns: result.columns, columns_source: result.columns_source, rows, usage: result.usage },
      }),
      []
    )
  }
  const members = draft.results.map((result, index) => {
    const { rows, page } = pageFor(result, 0, kept.members[index] ?? null, null, paging)
    return {
      id: result.id ?? `query${index + 1}`,
      columns: result.columns,
      columns_source: result.columns_source,
      rows,
      page,
      not_read: result.cut_by_server ? [CUT_NOT_READ] : [],
      error_detail: result.error_detail,
      usage: result.usage,
    }
  })
  const cut = draft.results.some((result) => result.cut_by_server)
  const anyTruncated = members.some((member) => member.page.truncated)
  const anyKept = members.some((member) => member.page.resource !== null)
  const top = pageFor({ rows: members, total: members.length, cut_by_server: false }, 0, null, kept.whole, { ...paging, pageRows: Math.max(paging.pageRows, members.length) })
  return settleReply(
    'graph_query_batch',
    draft.arguments,
    replyOf('graph_query_batch', {
      network: draft.network,
      found: null,
      through_block: null,
      not_read: [],
      page: top.page,
      hint: joinHint(
        draft.hint,
        cut ? pagingHint({ returned: 0, total: null, truncated: true }, true, false) : null,
        anyTruncated && !cut ? (anyKept ? `A member holds more rows than its page; the whole of it is kept on this machine for the host. ${READ_RULE}` : `A member holds more rows than its page. ${NOT_KEPT} ${READ_RULE}`) : null
      ),
      body: { members },
    }),
    []
  )
}

/** The reply of a cursor: the next page of a kept result, read from the store with no server call. Pure. */
export function readOnReply(args: Json, entry: KeptEntry | undefined, offset: number, paging: GraphPaging): ReplyDecision {
  const rows = entry?.rows
  if (!entry || !rows || rows.network !== text(args.network) || offset > rows.rows.length) {
    return settleReply('graph_query', args, errorReply('graph_query', args, { code: 'invalid_argument', rule: CURSOR_RULE, class: 'refused', fix: CURSOR_FIX, example: '' }), [])
  }
  const result = { rows: rows.rows, total: rows.cut_by_server ? null : rows.rows.length, cut_by_server: rows.cut_by_server }
  const { rows: slice, page, kept } = pageFor(result, offset, entry, entry, paging)
  const first = offset + 1
  const last = offset + slice.length
  return settleReply(
    'graph_query',
    args,
    replyOf('graph_query', {
      network: rows.network,
      found: null,
      through_block: rows.through_block,
      not_read: rows.cut_by_server ? [CUT_NOT_READ] : [],
      page,
      hint: joinHint(`Rows ${count(first)} to ${count(last)} of ${count(rows.rows.length)}, read from this machine at no cost.`, page.truncated ? pagingHint(page, false, kept) : null),
      body: { columns: [...rows.columns], columns_source: rows.columns_source, rows: slice, usage: null },
    }),
    []
  )
}

/** The refusal of a graph read that failed before any reply, in the proxy's own words. */
export function graphFailureReply(tool: GraphTool, args: Json, failureText: string): ReplyDecision {
  return settleGraphReply({ kind: 'error', tool, arguments: args, detail: errorOf({ isError: true, content: [{ type: 'text', text: failureText }] }) }, NOTHING_KEPT, {
    pageRows: 1,
    localResults: 'off',
    cursorKey: Buffer.alloc(32),
    dataUrl: null,
  })
}

/** One host graph read: a cursor read from the store, or a call to the graph server and its wrap. */
export interface GraphRead {
  readonly tool: GraphTool
  /** The arguments as the host sent them, the cursor included. */
  readonly arguments: Json
  /** The store, or null with `CIA_LOCAL_RESULTS=off`. */
  readonly store: ResultStore | null
  readonly paging: GraphPaging
  /** Sends the read to the graph server; never called for a cursor. */
  readonly call: () => Promise<unknown>
}

/** The reply of a graph read, and the entry kept for it (the id a drawn answer shares). */
export interface GraphReadOutcome {
  readonly decision: ReplyDecision
  readonly kept: KeptEntry | null
}

/**
 * Runs one host graph read. A `cursor` is read from the store and sends
 * nothing: a cursor this process did not make, or of a result no longer
 * kept, is refused with no call. Anything else calls the server once.
 */
export async function runGraphRead(read: GraphRead): Promise<GraphReadOutcome> {
  if (read.tool === 'graph_query' && read.arguments.cursor !== undefined && read.arguments.query !== undefined) {
    // A cursor reads a kept result; a query asks a new one. Both together would answer one and drop the other.
    return {
      decision: settleReply('graph_query', read.arguments, errorReply('graph_query', read.arguments, { code: 'invalid_argument', rule: CURSOR_RULE, class: 'refused', fix: CURSOR_WITH_QUERY_FIX, example: '' }), []),
      kept: null,
    }
  }
  if (read.tool === 'graph_query' && read.arguments.cursor !== undefined) {
    const named = readCursor(read.paging.cursorKey, read.arguments.cursor)
    const entry = named === null || read.store === null ? undefined : read.store.get(named.id)
    return { decision: readOnReply(read.arguments, entry, named?.offset ?? 0, read.paging), kept: entry ?? null }
  }
  const draft = readGraphReply(read.tool, read.arguments, await read.call())
  const kept = keepGraphDraft(read.store, draft, read.paging.pageRows)
  return { decision: settleGraphReply(draft, kept, read.paging), kept: kept.whole }
}
