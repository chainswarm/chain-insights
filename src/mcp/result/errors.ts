/**
 * The error object of `chain-insights.result.v2`: `code`, `rule`, `class`,
 * `fix`, `example`. It is the graph server's refusal shape, used also for the
 * failures cia finds itself.
 *
 * A tool today answers a failure with bare text, often inside a wrapper of its
 * own read (`The address risk read failed: MCP call failed: ...`). `readToolText`
 * peels every wrapper and reads the cause wherever it stands:
 *
 *   cause in the text                          code                class
 *   a graph server code (`family_behind: ...`) the server's code   its pinned class
 *   `invalid_<argument>: ...`, SDK -32602,     invalid_argument    refused
 *     `Missing required argument`, an argument
 *     conflict of a tool
 *   `invalid_network: ...`, `network_not_...`  invalid_network     refused
 *   `Payment required for <tool>. ...`,        payment_required    refused
 *     `Payment required — ...`
 *   `x402 payment failed: ...`, a payer wallet payment_failed      refused
 *     that is the payee's
 *   `Free use is full right now.`, `The free   free_tier_spent     refused
 *     tier for today is used up`
 *   too many requests, 429, `is limiting`      rate_limited        capacity
 *   timed out, SDK -32001                      timeout             killed
 *   not connected, transport words             graph_unreachable   failed
 *   a read of cia that did not answer          upstream_failed     failed
 *
 * Not found is never an error: a text that says the subject is not there
 * (`<address> is not in the robinhood topology graph`) reads as `not_found`.
 *
 * A refusal object of the graph server passes through with its own code. Its
 * class is read tolerantly: a word other than the four becomes `unknown`, and
 * the server's word stays in `server_word`.
 */

import { readErrorClass, type ErrorClass, type ErrorDetail } from './core.js'

export const LOCAL_ERROR_CODES = {
  invalid_argument: 'refused',
  invalid_network: 'refused',
  payment_required: 'refused',
  free_tier_spent: 'refused',
  payment_failed: 'refused',
  rate_limited: 'capacity',
  timeout: 'killed',
  graph_unreachable: 'failed',
  upstream_failed: 'failed',
  output_invalid: 'failed',
} as const satisfies Record<string, Exclude<ErrorClass, 'unknown'>>
export type LocalErrorCode = keyof typeof LOCAL_ERROR_CODES

/**
 * The refusal codes the graph server sends today, with their class: the list
 * pinned in tests/fixtures/server-refusal-codes.json. A code in a text is
 * recovered with this class.
 */
export const SERVER_REFUSAL_CODES = {
  invalid_scope: 'refused',
  invalid_network: 'refused',
  missing_network: 'refused',
  unsupported_topology_dialect: 'refused',
  anchor_missing: 'refused',
  family_behind: 'refused',
  transfer_search_unbounded: 'refused',
  aggregate_unanchored: 'refused',
  cartesian_product: 'refused',
  hop_budget: 'refused',
  route_search_refused: 'refused',
  limit_missing: 'refused',
  unsupported_expression_shape: 'refused',
  query_too_large: 'refused',
  query_timeout: 'killed',
  query_memory_limit: 'killed',
  topology_busy: 'capacity',
  topology_query_failed: 'failed',
  money_flow_facts_forbidden: 'refused',
  facts_no_anchor: 'refused',
  facts_pair_required: 'refused',
  facts_day_required: 'refused',
  facts_window_too_wide: 'refused',
  facts_hops_refused: 'refused',
  facts_order_not_served: 'refused',
  facts_plan_refused: 'refused',
  facts_not_served: 'refused',
  facts_query_memory_limit: 'killed',
  facts_query_timeout: 'killed',
  facts_query_cpu_limit: 'killed',
  facts_busy: 'capacity',
  facts_query_failed: 'failed',
  chain_not_a_lookup: 'refused',
  chain_key_invalid: 'refused',
  chain_not_served: 'refused',
  chain_range_refused: 'refused',
  chain_block_out_of_range: 'refused',
  chain_batch_too_large: 'refused',
  chain_query_timeout: 'killed',
  chain_response_too_large: 'killed',
  chain_busy: 'capacity',
  chain_node_error: 'failed',
  chain_unavailable: 'failed',
} as const satisfies Record<string, Exclude<ErrorClass, 'unknown'>>
export type ServerRefusalCode = keyof typeof SERVER_REFUSAL_CODES

const CODE_PATTERN = /^[a-z][a-z0-9_]*$/

function detailOf(code: LocalErrorCode, rule: string, fix: string): ErrorDetail {
  return { code, rule, class: LOCAL_ERROR_CODES[code], fix, example: '' }
}

function isServerCode(code: string): code is ServerRefusalCode {
  return Object.hasOwn(SERVER_REFUSAL_CODES, code)
}

function serverDetail(code: ServerRefusalCode, fix: string): ErrorDetail {
  return { code, rule: '', class: SERVER_REFUSAL_CODES[code], fix, example: '' }
}

// ---------------------------------------------------------------------------
// The wrappers a tool puts around a cause

/**
 * The words a tool puts before the cause of a failure. The read's own name
 * (`address risk`, `bridge`) is kept: an unknown cause names the read.
 */
const READ_WRAPPER = /^(?:The (.+?) read failed|No (.+?) read was sent|The (token lookup) failed|(Network capabilities) failed|(Usage status) failed|(Balance) failed): /s
const CALL_WRAPPER = /^MCP call failed: ?/s
const TRANSPORT_WRAPPER = /^(?:Streamable HTTP error|Error POSTing to endpoint|Input validation error|SSE error): ?/is
const JSON_RPC_WRAPPER = /^MCP error (-?\d+): /s

interface Peeled {
  /** The text after every wrapper. */
  readonly cause: string
  /** The read the first wrapper names, as a rule word: `address_risk`. */
  readonly read: string | null
  /** The JSON-RPC error code an SDK wrapper names: -32602, -32001. */
  readonly rpc: number | null
  /**
   * True when the SDK code stands inside a wrapper of one of cia's own reads:
   * then it answers cia's inner call, not the arguments the caller sent.
   */
  readonly rpcInsideRead: boolean
}

function ruleWord(words: string): string {
  return words.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
}

function peel(text: string): Peeled {
  let cause = text.trim()
  let read: string | null = null
  let rpc: number | null = null
  let readWrapped = false
  let rpcInsideRead = false
  for (let step = 0; step < 8; step += 1) {
    const wrapped = READ_WRAPPER.exec(cause)
    if (wrapped) {
      const name = wrapped.slice(1).find((part) => part !== undefined) ?? ''
      read ??= ruleWord(name)
      readWrapped = true
      cause = cause.slice(wrapped[0].length).trim()
      continue
    }
    const sdk = JSON_RPC_WRAPPER.exec(cause)
    if (sdk) {
      if (rpc === null) {
        rpc = Number(sdk[1])
        rpcInsideRead = readWrapped
      }
      cause = cause.slice(sdk[0].length).trim()
      continue
    }
    const call = CALL_WRAPPER.exec(cause)
    if (call) {
      read ??= 'mcp_call'
      cause = cause.slice(call[0].length).trim()
      continue
    }
    const transport = TRANSPORT_WRAPPER.exec(cause)
    if (transport) {
      cause = cause.slice(transport[0].length).trim()
      continue
    }
    break
  }
  return { cause, read, rpc, rpcInsideRead }
}

// ---------------------------------------------------------------------------
// What a text says

/** What one text of a tool says: an error with its detail, or that the subject is not there. */
export type TextReading =
  | { readonly kind: 'error'; readonly detail: ErrorDetail; readonly pattern: TextPattern }
  | { readonly kind: 'not_found'; readonly pattern: TextPattern }

/**
 * The name of the rule that read a text. `unknown_text` is the catch-all: a
 * text no rule knows. A text a tool makes today never reads to it.
 */
export const TEXT_PATTERNS = [
  'sdk_invalid_params',
  'inner_invalid_params',
  'missing_argument',
  'network_prefix',
  'server_code',
  'argument_prefix',
  'graph_query_failed',
  'member_unanswered',
  'server_code_inside',
  'rate_limited',
  'timeout',
  'payment_required',
  'graph_unreachable',
  'argument_conflict',
  'argument_text',
  'network_not_live',
  'not_found',
  'capabilities_unread',
  'card_dictionary',
  'registry_unavailable',
  'batch_member',
  'head_unread',
  'token_unsettled',
  'session_unsent',
  'read_failed',
  'unknown_server_code',
  'unknown_text',
] as const
export type TextPattern = (typeof TEXT_PATTERNS)[number]

const NETWORK_PREFIXES = new Set(['invalid_network', 'invalid_remote_network', 'network_not_covered', 'network_not_served'])
const LEADING_CODE = /^([a-z][a-z0-9_]*): ?(.*)$/s
const SERVER_CODE_INSIDE = new RegExp(`\\b(${Object.keys(SERVER_REFUSAL_CODES).join('|')})\\b`)

/** The server's rate-limit phrases, and 429 only as an HTTP status: never a bare number. */
const RATE_WORDS = /too many requests|rate.?limit|is limiting requests|(?:HTTP|status|code)\W{0,3}429\b|\b429 Too Many/i
const RETRY_AFTER = /(?:retry after|wait) (\d+) seconds?/i
const TIMEOUT_WORDS = /timed out|aborted due to timeout|\btimeout\b/i
/** The words of a transport failure (src/mcp/transport-error.ts) and of a proxy with no graph. */
const UNREACHABLE_WORDS =
  /Chain Insights Graph is not connected at|Chain Insights Graph unreachable at|Chain Insights Graph setup unavailable at|Could not reach the Chain Insights Graph endpoint|fetch failed|socket hang up|other side closed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET/i

/**
 * The payment answers, by their first words, in this order: the free tier
 * spent (src/mcp/usage-status.ts, put before a payment text), a payment the
 * client tried and that failed (src/mcp/client.ts), a payment asked for
 * (src/mcp/client.ts, src/mcp/proxy.ts remoteCallFailureText).
 */
const PAYMENT_TEXTS: ReadonlyArray<readonly [RegExp, 'free_tier_spent' | 'payment_failed' | 'payment_required']> = [
  [/^(?:Free use is full right now\.|The free tier for today is used up)/, 'free_tier_spent'],
  [/^(?:x402 payment failed:|Local payment wallet matches the MCP payTo address)/, 'payment_failed'],
  [/^(?:Payment required\b|402\b)/i, 'payment_required'],
]

/** An argument conflict a tool refuses (dex-tool.ts, exchange-tool.ts). */
const ARGUMENT_CONFLICTS: ReadonlyArray<readonly [RegExp, string]> = [[/Give a name or an address, not both\./, 'name_or_address']]

/**
 * Argument texts in words: trade_bittensor_subnet_activity (subnet-activity.ts), meta_session_context
 * (session-context.ts), dex_evm_decode_transaction (dex-transaction.ts `pin`).
 */
const ARGUMENT_TEXTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/Use an end_timestamp in epoch milliseconds/, 'end_timestamp'],
  [/Use a subnet number between/, 'subnet'],
  [/Several active subnets match/, 'subnet'],
  [/Subnet discovery reached its limit/, 'subnet'],
  [/Give question or why/, 'question'],
  [/Supply network and tx_hash/, 'tx_hash'],
  [/Use one transaction or its original pinned FlowGap next_read/, 'next_read'],
]

/** A text that says the subject is not there: no error. */
const NOT_FOUND_TEXTS = [/ is not in the [a-z0-9_-]+ topology graph/, /No active registration matched/]

/** Reads of cia that did not answer, by the words of their text: the rule names the read. */
const UPSTREAM_TEXTS: ReadonlyArray<readonly [RegExp, TextPattern, string]> = [
  [/Network capabilities could not be read/, 'capabilities_unread', 'network_capabilities'],
  [/address card dictionary did not load/, 'card_dictionary', 'card_dictionary'],
  [/(?:exchange|dex) (?:lookup|registry) unavailable/i, 'registry_unavailable', 'registry'],
  [/the [a-z_]+ read (?:is missing from the batch answer|did not answer)/, 'batch_member', 'batch_member'],
  [/the chain head gave no height and time/, 'head_unread', 'head'],
  [/The token lookup did not settle on a contract/, 'token_unsettled', 'token_lookup'],
  [/Could not send session context|Session context sharing is disabled/, 'session_unsent', 'session_context'],
]

function error(detail: ErrorDetail, pattern: TextPattern): TextReading {
  return { kind: 'error', detail, pattern }
}

/** The argument an SDK input check names: `... at offset` gives `offset`. */
function sdkArgument(cause: string): string {
  return /\bat ([A-Za-z0-9_.[\]]+)\s*$/.exec(cause)?.[1] ?? 'arguments'
}

function rateFix(text: string): string {
  const seconds = RETRY_AFTER.exec(text)?.[1]
  return seconds === undefined
    ? 'Wait at least 5 seconds, then send the same request once.'
    : `Wait ${seconds} seconds, then send the same request once.`
}

/**
 * Reads one text a tool answers with: every wrapper peeled, the cause read
 * wherever it stands. Pure.
 */
export function readToolText(text: string): TextReading {
  const { cause, read, rpc, rpcInsideRead } = peel(text)

  if (rpc === -32602 && rpcInsideRead) return error(detailOf('upstream_failed', read ?? '', cause), 'inner_invalid_params')
  if (rpc === -32602) return error(detailOf('invalid_argument', sdkArgument(cause), cause), 'sdk_invalid_params')

  const missing = /^Missing required argument: ([A-Za-z0-9_]+)/.exec(cause)
  if (missing) {
    return error(detailOf('invalid_argument', missing[1] ?? '', `Pass the argument ${missing[1] ?? ''}.`), 'missing_argument')
  }

  const leading = LEADING_CODE.exec(cause)
  if (leading) {
    const [, code = '', rest = ''] = leading
    if (NETWORK_PREFIXES.has(code)) {
      return error(detailOf('invalid_network', code === 'invalid_remote_network' ? 'remote_network' : 'network', rest), 'network_prefix')
    }
    if (isServerCode(code)) return error(serverDetail(code, rest), 'server_code')
    if (code.startsWith('invalid_')) return error(detailOf('invalid_argument', code.slice('invalid_'.length), rest), 'argument_prefix')
    if (code === 'graph_query_failed') {
      // A wrapper of the graph read: a cause inside it that a rule knows (a rate limit, a timeout) is the cause.
      const inner = readToolText(rest)
      if (inner.kind === 'error' && inner.pattern !== 'unknown_text' && inner.pattern !== 'read_failed') return inner
      return error(detailOf('upstream_failed', 'graph_query', rest), 'graph_query_failed')
    }
    if (code === 'not_served' || code === 'not_answered') return error(detailOf('upstream_failed', code, rest), 'member_unanswered')
  }

  // A payment answer, before any other word in it (its free-tier line says "Retry"): never a failure to retry.
  for (const [words, code] of PAYMENT_TEXTS) {
    if (words.test(cause)) return error(detailOf(code, code === 'free_tier_spent' ? 'free_tier' : 'payment', cause), 'payment_required')
  }

  const inside = SERVER_CODE_INSIDE.exec(cause)?.[1]
  if (inside !== undefined && isServerCode(inside)) return error(serverDetail(inside, cause), 'server_code_inside')

  if (RATE_WORDS.test(cause)) return error(detailOf('rate_limited', 'requests_per_address', rateFix(cause)), 'rate_limited')

  if (rpc === -32001 || TIMEOUT_WORDS.test(cause)) {
    return error(
      detailOf('timeout', 'request_timeout', 'The graph did not answer in time. Send a narrower query, or ask for a count.'),
      'timeout'
    )
  }


  if (UNREACHABLE_WORDS.test(cause)) return error(detailOf('graph_unreachable', 'endpoint', cause), 'graph_unreachable')

  for (const [words, rule] of ARGUMENT_CONFLICTS) {
    if (words.test(cause)) return error(detailOf('invalid_argument', rule, cause), 'argument_conflict')
  }
  for (const [words, rule] of ARGUMENT_TEXTS) {
    if (words.test(cause)) return error(detailOf('invalid_argument', rule, cause), 'argument_text')
  }
  if (/Check the live networks with meta_network_capabilities/.test(cause)) {
    return error(detailOf('invalid_network', 'network', cause), 'network_not_live')
  }

  if (NOT_FOUND_TEXTS.some((words) => words.test(cause))) return { kind: 'not_found', pattern: 'not_found' }

  for (const [words, pattern, rule] of UPSTREAM_TEXTS) {
    if (words.test(cause)) return error(detailOf('upstream_failed', rule, cause), pattern)
  }

  if (read !== null) return error(detailOf('upstream_failed', read, cause), 'read_failed')

  if (leading) {
    const [, code = '', rest = ''] = leading
    if (code.includes('_')) return error({ code, rule: '', class: 'unknown', fix: rest, example: '' }, 'unknown_server_code')
  }

  return error(detailOf('upstream_failed', '', cause), 'unknown_text')
}

// ---------------------------------------------------------------------------
// A refusal object

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** A server code in the code pattern: lower case, every other character `_`. Empty when nothing is left. */
function codeOf(raw: string): string {
  const code = raw.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^[^a-z]+/, '').replace(/_+$/, '')
  return CODE_PATTERN.test(code) ? code : ''
}

/**
 * A refusal object the graph server (or a payment refusal) sent, passed
 * through with its own code. A code outside the pattern (`chain.busy`) is
 * written in it (`chain_busy`); a code with no letter left is
 * `upstream_failed`. A class outside the four becomes `unknown` with the
 * server's word; a missing class of a local or pinned code takes that code's
 * class. Keys outside the error object are dropped. A value with no code text
 * is no refusal: null.
 */
export function errorFromServer(raw: unknown): ErrorDetail | null {
  if (!isRecord(raw) || typeof raw.code !== 'string' || raw.code.trim() === '') return null
  const code = codeOf(raw.code) || 'upstream_failed'
  const known: ErrorClass | undefined =
    (LOCAL_ERROR_CODES as Record<string, ErrorClass | undefined>)[code] ??
    (SERVER_REFUSAL_CODES as Record<string, ErrorClass | undefined>)[code]
  const read = raw.class === undefined && known !== undefined ? { class: known } : readErrorClass(raw.class)
  return {
    code,
    rule: textOf(raw.rule),
    ...read,
    fix: textOf(raw.fix),
    example: textOf(raw.example),
  }
}

/** The error of a reply that failed its own schema: the failing key paths, never a value. */
export function outputInvalid(tool: string, paths: readonly string[]): ErrorDetail {
  return detailOf(
    'output_invalid',
    paths.join(', '),
    `The ${tool} reply did not match its own schema. This is a fault of cia: send the same call again, and report it if it stays.`
  )
}
