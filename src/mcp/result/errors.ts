/**
 * The error object of `chain-insights.result.v2`: `code`, `rule`, `class`,
 * `fix`, `example`. It is the graph server's refusal shape, used also for the
 * failures cia finds itself.
 *
 *   code                class     what cia sees today
 *   invalid_argument    refused   `invalid_<argument>: ...`, `Missing required argument: <name>`
 *   invalid_network     refused   `invalid_network: ...`, `invalid_remote_network: ...`, `network_not_covered: ...`,
 *                                 `network_not_served: ...`
 *   payment_required    refused   `Payment required for <tool>. ...`
 *   free_tier_spent     refused   a payment refusal object (its own code)
 *   payment_failed      refused   a payment refusal object (its own code)
 *   rate_limited        capacity  `<tool> was not run: Chain Insights Graph is limiting requests ...`
 *   timeout             killed    `MCP call failed: ... timed out`
 *   graph_unreachable   failed    `Chain Insights Graph is not connected at ...`, transport words
 *   upstream_failed     failed    `Network capabilities failed: ...`, `No address risk read was sent: ...`,
 *                                 `graph_query_failed: ...`, any other text
 *   output_invalid      failed    a reply that failed its own schema
 *
 * A refusal of the graph server passes through with its own code. Its class
 * is read tolerantly: a word other than the four becomes `unknown`, and the
 * server's word stays in `server_word`. Not found is never an error.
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

const CODE_PATTERN = /^[a-z][a-z0-9_]*$/

function detailOf(code: LocalErrorCode, rule: string, fix: string): ErrorDetail {
  return { code, rule, class: LOCAL_ERROR_CODES[code], fix, example: '' }
}

const NETWORK_PREFIXES = new Set(['invalid_network', 'invalid_remote_network', 'network_not_covered', 'network_not_served'])
const UPSTREAM_PREFIXES = new Set(['graph_query_failed'])

/** The words of a transport failure (src/mcp/transport-error.ts). */
const TRANSPORT_WORDS = /Could not reach the Chain Insights Graph endpoint|fetch failed|socket hang up|other side closed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET/i
const TIMEOUT_WORDS = /timed out|aborted due to timeout|\btimeout\b/i

/** Maps one bare-text error of a tool to its code and class. */
export function errorFromText(text: string): ErrorDetail {
  const prefixed = /^([a-z][a-z0-9_]*): (.*)$/s.exec(text)
  if (prefixed) {
    const [, prefix = '', rest = ''] = prefixed
    if (NETWORK_PREFIXES.has(prefix)) {
      return detailOf('invalid_network', prefix === 'invalid_remote_network' ? 'remote_network' : 'network', rest)
    }
    if (UPSTREAM_PREFIXES.has(prefix)) return detailOf('upstream_failed', '', rest)
    if (prefix.startsWith('invalid_')) return detailOf('invalid_argument', prefix.slice('invalid_'.length), rest)
  }

  const missing = /^Missing required argument: ([A-Za-z0-9_]+)/.exec(text)
  if (missing) return detailOf('invalid_argument', missing[1] ?? '', `Pass the argument ${missing[1] ?? ''}.`)

  if (text.startsWith('Payment required for ')) return detailOf('payment_required', 'payment', text)

  if (/ was not run: Chain Insights Graph is limiting requests/.test(text)) {
    const fix = /(Wait \d+ seconds?.*)$/s.exec(text)?.[1] ?? text
    return detailOf('rate_limited', 'requests_per_address', fix)
  }

  if (text.startsWith('Chain Insights Graph is not connected at ')) {
    return detailOf('graph_unreachable', 'endpoint', text)
  }

  const failed = /^MCP call failed: (.*)$/s.exec(text)
  if (failed) {
    const cause = failed[1] ?? ''
    if (TIMEOUT_WORDS.test(cause)) {
      return detailOf('timeout', 'request_timeout', 'The graph did not answer in time. Send a narrower query, or ask for a count.')
    }
    if (TRANSPORT_WORDS.test(cause)) return detailOf('graph_unreachable', 'endpoint', cause)
    return detailOf('upstream_failed', '', cause)
  }

  const upstream = /^(?:Network capabilities failed|No address risk read was sent): (.*)$/s.exec(text)
  if (upstream) return detailOf('upstream_failed', '', upstream[1] ?? text)

  return detailOf('upstream_failed', '', text)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * A refusal object the graph server (or a payment refusal) sent, passed
 * through with its own code. A class outside the four becomes `unknown` with
 * the server's word; a missing class of a local code takes that code's class.
 * Keys outside the error object are dropped. A value with no usable code is
 * no refusal: null.
 */
export function errorFromServer(raw: unknown): ErrorDetail | null {
  if (!isRecord(raw) || typeof raw.code !== 'string' || !CODE_PATTERN.test(raw.code)) return null
  const code = raw.code
  const local = (LOCAL_ERROR_CODES as Record<string, ErrorClass | undefined>)[code]
  const read = raw.class === undefined && local !== undefined ? { class: local } : readErrorClass(raw.class)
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
