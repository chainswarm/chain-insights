// Reads a tool's reply in chain-insights.result.v2, for the tests of each
// tool: the reply is first checked against its tool's own schema, so every
// test that reads a reply through here also proves the reply is valid.
//
//   reply   the whole reply: the core keys and the body
//   body    the body of the tool's family; {} on an error reply
//   detail  body.detail: the tool's own keys that have no place of their own
//   error   error_detail: code, rule, class, fix, example; null on a success

import { RESULT_SCHEMA, isInvestigationTool } from '../../src/mcp/result/core.js'
import { checkReply } from '../../src/mcp/result/tools.js'

export type Json = Record<string, unknown>

export interface V2Reply<D = Json, B = Json> {
  readonly reply: Json
  readonly body: B
  readonly detail: D
  readonly error: { code: string; rule: string; class: string; fix: string; example: string } | null
  readonly isError: boolean
  readonly text: string
}

function isJson(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The v2 reply of a tool call result, checked against its own schema. `D`
 * names the keys the test reads in `detail`, `B` those of the body: the
 * tool's own answer type fits, as the detail holds its keys.
 */
export function readV2<D = Json, B = Json>(result: unknown): V2Reply<D, B> {
  if (!isJson(result) || !isJson(result.structuredContent)) throw new Error('the result holds no structured reply')
  const reply = result.structuredContent
  if (reply.schema !== RESULT_SCHEMA) throw new Error(`the reply is not ${RESULT_SCHEMA}`)
  const tool = typeof reply.tool === 'string' ? reply.tool : ''
  if (!isInvestigationTool(tool)) throw new Error(`the reply names no investigation tool: ${tool}`)
  const check = checkReply(tool, reply)
  if (!check.ok) throw new Error(`the ${tool} reply fails its own schema at ${check.paths.join(', ')}`)
  const body = isJson(reply.body) ? reply.body : {}
  const detail = isJson(body.detail) ? body.detail : {}
  const content = Array.isArray(result.content) ? result.content : []
  const first: unknown = content[0]
  return {
    reply,
    body: body as B,
    detail: detail as D,
    error: isJson(reply.error_detail) ? (reply.error_detail as V2Reply['error']) : null,
    isError: result.isError === true,
    text: isJson(first) && typeof first.text === 'string' ? first.text : '',
  }
}

// ---------------------------------------------------------------------------
// Views of one tool's facts, read from their places in result.v2.
//
// A tool test asserts the facts a tool found. Each view below reads every
// fact from the place the tool's placement table gives it (src/mcp/result/
// judgement.ts, meta.ts): the core (found, network, not_read, hint), the body
// (subject, word, exposure, candidates) and body.detail (the rest). The reply
// is checked against its schema first. `T` is the tool's own answer type.

type Word = { scale: string; value: string; set_by: string; server_word?: string }

function viewOf(result: unknown): { reply: Json; body: Json; detail: Json } {
  const { reply, body, detail } = readV2(result)
  return { reply, body, detail }
}

/**
 * A judgement tool's facts: subject id, found, exposure, not_read and hint
 * from their places, and the risk block with its word and who set it back
 * from `body.word` (the rest of the block, its reasons whole, is in
 * detail.risk).
 */
export function judgementView<T>(result: unknown, subjectKey: string): T {
  const { reply, body, detail } = viewOf(result)
  const subject = isJson(body.subject) ? body.subject : {}
  const word = isJson(body.word) ? (body.word as Word) : null
  const risk = isJson(detail.risk) ? detail.risk : null
  return {
    ...detail,
    tool: reply.tool,
    network: reply.network,
    found: reply.found,
    not_read: reply.not_read,
    hint: reply.hint,
    exposure: body.exposure,
    ...(subjectKey === '' ? {} : { [subjectKey]: subject.id }),
    ...(risk && word?.scale === 'risk' ? { risk: { ...risk, word: word.server_word ?? word.value, set_by: word.set_by } } : {}),
    // An exchange role: the marked role is the word set by a mark; the misfit facts are the reasons' sentences.
    ...(word?.scale === 'exchange_role'
      ? {
          exchange_role: word.set_by === 'mark' ? word.value : null,
          does_not_fit_deposit: (Array.isArray(body.reasons) ? body.reasons : []).map((reason) => (isJson(reason) ? reason.plain : null)),
        }
      : {}),
  } as T
}

/** A registry or token lookup's facts: the candidates, the matched entry, the registry source and version. */
export function catalogueView<T>(result: unknown): T {
  const { reply, body, detail } = viewOf(result)
  const source = isJson(body.source) ? body.source : {}
  const { match, ...rest } = detail
  return {
    ...rest,
    network: reply.network,
    hint: reply.hint,
    candidates: body.candidates,
    ...('match' in detail ? { matched: match } : {}),
    registry_version: source.version === null || source.version === undefined ? null : Number(source.version),
    registry_source: source.name,
    ...(source.recorded_on === null || source.recorded_on === undefined ? {} : { recorded_on: source.recorded_on }),
  } as T
}

/** The words of an error reply's cause: its fix, where the error object keeps the tool's own words. */
export function errorWords(result: unknown): string {
  const { error } = readV2(result)
  if (error === null) throw new Error('the reply is no error')
  return error.fix
}

/** The core keys of every reply, in their order. */
export const CORE_KEYS = ['schema', 'tool', 'family', 'network', 'found', 'through_block', 'not_read', 'next', 'page', 'hint', 'error_detail', 'body']

/**
 * An error reply in one line, `code(rule): fix`: the code and the argument or
 * rule it names, then the tool's own words. `invalid_address: ...` of a tool
 * reads `invalid_argument(address): ...`.
 */
export function errorLine(result: unknown): string {
  const { error } = readV2(result)
  if (error === null) throw new Error('the reply is no error')
  return `${error.code}(${error.rule}): ${error.fix}`
}

/** The token lookup's read-on facts, from the page and the next read: the match count, a cut list, the next offset. */
export function tokenLookupView<T>(result: unknown): T {
  const { reply } = readV2(result)
  const page = isJson(reply.page) ? reply.page : {}
  const next = Array.isArray(reply.next) ? reply.next.filter(isJson) : []
  const onward = next.find((read) => read.tool === 'meta_token_lookup')
  return {
    ...catalogueView<Json>(result),
    match_count: page.total,
    truncated: page.truncated,
    next_offset: isJson(onward?.arguments) ? onward.arguments.offset : null,
  } as T
}
