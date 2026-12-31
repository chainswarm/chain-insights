/**
 * What one raw reply of an investigation tool says, read from its content:
 * the subject was found, it was not found, the result is empty, the tool
 * refused the call, or the call failed for a cause that is not the call's own
 * (a rate limit, a timeout, a dead endpoint, a payment).
 *
 *   isError, a refusal of the arguments   refusal
 *   isError, a text that says "not there" not_found
 *   isError, any other cause              failed, with the cause's code
 *   success                               found, not_found or empty, by the
 *                                         tool's own content (CONTENT below)
 *
 * The reply builders set `found` from it, and the recording check counts a
 * recorded reply for a case only when its content is that case. Pure.
 */

import type { InvestigationTool } from './core.js'
import { errorFromServer, readToolText } from './errors.js'

export const CASE_KINDS = ['found', 'not_found', 'empty', 'refusal'] as const
export type CaseKind = (typeof CASE_KINDS)[number]

/** Who refused: the SDK's input check of the declared arguments, or the tool (or the server behind it). */
export type RefusedBy = 'sdk' | 'tool'

export type RawOutcome =
  | { readonly case: 'refusal'; readonly by: RefusedBy; readonly why: string }
  | { readonly case: Exclude<CaseKind, 'refusal'>; readonly why: string }
  | { readonly case: 'failed'; readonly code: string; readonly why: string }

/** A refusal for money is no refusal of the call's arguments: the call was never judged. */
const PAYMENT_CODES = new Set(['payment_required', 'free_tier_spent', 'payment_failed'])
/** A refusal for the graph's state, not for the call: the same call answers once the family catches up. */
const STATE_CODES = new Set(['family_behind'])

type Json = Record<string, unknown>

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function list(value: unknown): unknown[] | null {
  return Array.isArray(value) ? value : null
}

function size(value: unknown): number {
  return Array.isArray(value) ? value.length : 0
}

/** The text blocks of a reply, joined. */
export function replyText(reply: unknown): string {
  const content = isRecord(reply) ? list(reply.content) ?? [] : []
  return content
    .map((block) => (isRecord(block) && typeof block.text === 'string' ? block.text : ''))
    .filter((text) => text !== '')
    .join('\n')
}

/** The structured content of a reply: its own, or the JSON object of its text. */
export function replyStructured(reply: unknown): Json | null {
  if (!isRecord(reply)) return null
  if (isRecord(reply.structuredContent)) return reply.structuredContent
  try {
    const parsed: unknown = JSON.parse(replyText(reply))
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function failed(code: string, why: string): RawOutcome {
  return { case: 'failed', code, why }
}

/** The verdict of one error: the server's object first, then the text. */
function errorOutcome(structured: Json | null, text: string): RawOutcome {
  const fromServer =
    errorFromServer(structured?.error_detail) ?? (typeof structured?.code === 'string' ? errorFromServer(structured) : null)
  if (fromServer === null) {
    const reading = readToolText(text)
    if (reading.kind === 'not_found') return { case: 'not_found', why: `the text says the subject is not there (${reading.pattern})` }
    return verdictOfDetail(reading.detail.code, reading.detail.class, reading.pattern, reading.pattern === 'sdk_invalid_params' ? 'sdk' : 'tool')
  }
  return verdictOfDetail(fromServer.code, fromServer.class, 'server object', 'tool')
}

function verdictOfDetail(code: string, errorClass: string, source: string, by: RefusedBy): RawOutcome {
  if (PAYMENT_CODES.has(code)) return failed(code, `a payment refusal (${source}): the call was never judged`)
  if (STATE_CODES.has(code)) return failed(code, `a refusal for the graph's state (${source}), not for the call`)
  if (errorClass === 'refused') return { case: 'refusal', by, why: `${code}, class refused (${source})` }
  return failed(code, `${code}, class ${errorClass} (${source})`)
}

type Content = (structured: Json, text: string) => RawOutcome

const outcome = (kind: Exclude<CaseKind, 'refusal'>, why: string): RawOutcome => ({ case: kind, why })
const byCount = (count: number, what: string): RawOutcome =>
  count > 0 ? outcome('found', `${count} ${what}`) : outcome('empty', `no ${what}`)
const byFound = (structured: Json): RawOutcome =>
  structured.found === true
    ? outcome('found', 'found is true')
    : structured.found === false
      ? outcome('not_found', 'found is false')
      : failed('output_invalid', 'the reply holds no found flag')

function graphQuery(structured: Json): RawOutcome {
  const facts = isRecord(structured.facts) ? structured.facts : {}
  const query = isRecord(facts.query) ? facts.query : {}
  const rows = list(query.results)
  return rows === null ? failed('output_invalid', 'the reply holds no rows') : byCount(rows.length, 'rows')
}

function graphQueryBatch(structured: Json): RawOutcome {
  const facts = isRecord(structured.facts) ? structured.facts : {}
  const members = (list(facts.queries) ?? []).filter(isRecord)
  if (members.length === 0) return failed('output_invalid', 'the reply holds no members')
  const unanswered = members.filter((member) => member.ok !== true)
  if (unanswered.length === 0) return byCount(members.reduce((sum, member) => sum + size(member.results), 0), 'rows in its members')
  const verdicts = unanswered.map((member) => errorOutcome(member, typeof member.error === 'string' ? member.error : ''))
  const notRefused = verdicts.find((verdict) => verdict.case !== 'refusal')
  if (notRefused === undefined) return { case: 'refusal', by: 'tool', why: `every unanswered member is refused: ${verdicts[0]?.why ?? ''}` }
  return notRefused.case === 'failed' ? notRefused : failed('output_invalid', `a member: ${notRefused.why}`)
}

function schemaLayers(structured: Json): RawOutcome {
  const layers = isRecord(structured.layers) ? Object.values(structured.layers).filter(isRecord) : []
  if (layers.length === 0) return failed('output_invalid', 'the reply holds no layers')
  return byCount(
    layers.reduce((sum, layer) => sum + Object.values(layer).reduce<number>((inner, value) => inner + size(value), 0), 0),
    'entries in its layers'
  )
}

function capabilities(structured: Json): RawOutcome {
  const facts = isRecord(structured.facts) ? structured.facts : {}
  const caps = isRecord(facts.capabilities) ? facts.capabilities : {}
  const networks = list(caps.networks)
  return networks === null ? failed('output_invalid', 'the reply holds no network list') : byCount(networks.length, 'networks')
}

function lookup(structured: Json): RawOutcome {
  if (isRecord(structured.matched)) return outcome('found', 'a match')
  return structured.matched === null ? outcome('not_found', 'no match') : failed('output_invalid', 'the reply holds no match key')
}

function tokenLookup(structured: Json): RawOutcome {
  const candidates = list(structured.candidates)
  if (candidates === null) return failed('output_invalid', 'the reply holds no candidates')
  if (candidates.length > 0) return outcome('found', `${candidates.length} candidates`)
  if (structured.match_count === 0) return outcome('not_found', 'match_count is 0')
  return outcome('empty', `no candidates past offset ${String(structured.offset)} of ${String(structured.match_count)} matches`)
}

function volumeOrigin(structured: Json): RawOutcome {
  if (structured.token === null) return outcome('not_found', 'no token was settled on')
  const totals = isRecord(structured.totals) ? structured.totals : null
  const swaps = typeof totals?.swaps === 'number' ? totals.swaps : 0
  return byCount(swaps + size(structured.mix), 'swaps and kinds')
}

function subnetActivity(structured: Json): RawOutcome {
  const parts = ['wallets', 'trades', 'sandwiches'].reduce((sum, key) => sum + size(structured[key]), 0)
  return byCount(parts + (isRecord(structured.summary) ? 1 : 0), 'section entries')
}

/**
 * `source_unavailable` is any failure of the decoder's inner read (a rate
 * limit, a timeout, a dead endpoint, no source) and also an admitted event
 * with no trace: never a not-found, never any case.
 */
function decoded(structured: Json): RawOutcome {
  if (structured.outcome === 'source_unavailable') return failed('upstream_failed', 'outcome source_unavailable: the inner read failed, cause unknown')
  return byCount(size(structured.movements) + size(structured.swaps), 'movements and swaps')
}

/** How the content of a success reply says found, not found or empty, per tool. */
function paymentOutcome(structured: Json, kind: 'payments' | 'paths'): RawOutcome {
  const body = isRecord(structured.body) ? structured.body : structured
  const state = isRecord(body.detail) ? body.detail.state : null
  const rows = list(body.rows)
  if (!rows || (kind === 'paths' ? state !== 'ready' : !['continue','waiting','caught-up','ended'].includes(String(state)) || !rows.length))
    return failed('incomplete', 'the source did not establish the requested result')
  return byCount(rows.length, kind)
}

const CONTENT: Record<InvestigationTool, Content> = {
  graph_query: graphQuery,
  graph_query_batch: graphQueryBatch,
  meta_schema: schemaLayers,
  meta_rules: (_structured, text) => byCount(text.trim().length, 'characters of text'),
  meta_help: (_structured, text) => byCount(text.trim().length, 'characters of text'),
  meta_network_capabilities: capabilities,
  meta_session_context: (structured) =>
    typeof structured.error === 'string'
      ? failed('upstream_failed', `the state holds an error: ${structured.error}`)
      : typeof structured.setting === 'string'
        ? outcome('found', 'the state of the settings')
        : failed('output_invalid', 'the reply holds no setting'),
  meta_evm_dex_lookup: lookup,
  meta_exchange_lookup: lookup,
  meta_evm_token_lookup: tokenLookup,
  aml_address_risk: byFound,
  aml_evm_token_risk: byFound,
  aml_transaction_risk: byFound,
  aml_exchange_deposit_check: byFound,
  aml_evm_deployer_screen: byFound,
  trade_evm_volume_origin: volumeOrigin,
  trade_smart_flow: (structured) => byCount(size(structured.rows), 'rows'),
  trade_token_smart_money: (structured) => byCount(size(structured.rows), 'rows'),
  trade_wallet_record: (structured) => byCount(size(structured.record) + size(structured.round_trips), 'record rows'),
  trade_bittensor_subnet_activity: subnetActivity,
  trade_bittensor_wallet_trades: (structured) => byCount(size(structured.trades), 'trades'),
  aml_money_trail: (structured) => paymentOutcome(structured, 'payments'),
  aml_exposure: (structured) => paymentOutcome(structured, 'paths'),
  aml_top_counterparties: (structured) => byCount(size(structured.counterparties), 'counterparties'),
  aml_bridge_top_wallets: (structured) => byCount(size(structured.wallets), 'wallets'),
  dex_evm_decode_transaction: decoded,
}

/** The words of the server's rate limit, wherever a part of a reply quotes it. */
const RATE_LIMIT_QUOTE = /too many requests|is limiting requests/i

/** The parts of a success reply where cia writes what it could not read: never its rows. */
const FAILURE_PARTS = ['not_read', 'notes', 'hint'] as const

/** The first text inside a value that quotes the rate limit, or null. */
function rateLimitQuote(value: unknown, depth = 0): string | null {
  if (typeof value === 'string') return RATE_LIMIT_QUOTE.test(value) ? value : null
  if (depth > 12 || typeof value !== 'object' || value === null) return null
  for (const item of Array.isArray(value) ? value : Object.values(value)) {
    const quote = rateLimitQuote(item, depth + 1)
    if (quote !== null) return quote
  }
  return null
}

/**
 * What one raw reply of `tool` says, from its content alone. A success whose
 * part quotes the rate limit (a note, a part not read) failed for that part:
 * it is no proof of its case.
 */
export function rawOutcome(tool: InvestigationTool, reply: unknown): RawOutcome {
  if (!isRecord(reply)) return failed('output_invalid', 'the reply is no object')
  const structured = replyStructured(reply)
  const text = replyText(reply)
  if (reply.isError === true) return errorOutcome(structured, text)
  const textTool = tool === 'meta_rules' || tool === 'meta_help'
  if (structured === null && !textTool) return failed('output_invalid', 'the reply holds no structured content')
  if (FAILURE_PARTS.some((part) => rateLimitQuote(structured?.[part]) !== null)) return failed('rate_limited', 'a part of the reply was cut by the rate limit')
  return CONTENT[tool](structured ?? {}, text)
}

/** True when a graph_query success reply carries no `columns` of its own. */
export function lacksColumns(reply: unknown): boolean {
  const structured = replyStructured(reply)
  const facts = isRecord(structured?.facts) ? structured.facts : {}
  const query = isRecord(facts.query) ? facts.query : null
  return query !== null && !('columns' in query)
}

