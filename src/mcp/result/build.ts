/**
 * The parts every reply builder shares: what a dedicated tool found (its
 * outcome), the core of its reply, the page of a tool that keeps nothing, the
 * error reply, and the check that turns a reply which fails its own schema
 * into `output_invalid`.
 *
 *   tool handler ──outcome──▶ decide<Family>Reply ──▶ checkReply ──▶ reply
 *                                    │ a failure          │ fails
 *                                    ▼                    ▼
 *                              error reply          output_invalid
 *
 * A builder places every key of the tool's own answer: in the core, in the
 * body, in `detail`, or dropped by name. A key it does not name still lands in
 * `detail` (nothing a tool found is lost), and the builder lists it in
 * `unnamed`, so a test sees a key no builder knows yet.
 *
 * Everything here is pure: no clock, no network, no log.
 */

import {
  NETWORKLESS_TOOLS,
  RESULT_SCHEMA,
  TOOL_FAMILY,
  UNTRUSTED_TEXT_RULE,
  isChainSourcedTool,
  type ErrorDetail,
  type InvestigationTool,
} from './core.js'
import { errorFromServer, outputInvalid, readToolText } from './errors.js'
import { replyStructured, replyText } from './raw-outcome.js'
import { checkReply } from './tools.js'

export type Json = Record<string, unknown>

/** The tools whose reply is built from a tool's own answer: every investigation tool but the two graph reads. */
export type DedicatedTool = Exclude<InvestigationTool, 'graph_query' | 'graph_query_batch'>

/** The tools that answer with plain text: their text block stays text. */
export const TEXT_TOOLS = ['meta_rules', 'meta_help'] as const satisfies readonly DedicatedTool[]

/** What a dedicated tool found, before its reply is built. */
export type ToolOutcome =
  /** The tool's own answer, as one object. */
  | { readonly kind: 'answer'; readonly structured: Json; readonly throughBlock?: number }
  /** The text of a tool that answers with text (meta_rules, meta_help). */
  | { readonly kind: 'text'; readonly text: string }
  /** A failure in words: the cause is read from the text, wrappers and all. */
  | { readonly kind: 'failed'; readonly text: string }
  /** A refusal that already has its error object (a server refusal, a payment). */
  | { readonly kind: 'refused'; readonly detail: ErrorDetail }

/** The tool answered: its own answer object. */
export function answered(structured: object): ToolOutcome {
  return { kind: 'answer', structured: structured as Json }
}

/** The tool failed, in words: the cause is read from the text. */
export function failedWith(text: string): ToolOutcome {
  return { kind: 'failed', text }
}

/** The tool answered with text. */
export function textAnswer(text: string): ToolOutcome {
  return { kind: 'text', text }
}

/** The tool refused with an error object it already has. */
export function refusedWith(detail: ErrorDetail): ToolOutcome {
  return { kind: 'refused', detail }
}

function isJson(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The outcome of a reply in the call-result shape (`content`, `structuredContent`,
 * `isError`): a refusal object of the server first, then the error text; a
 * text tool's text; else the answer object.
 */
export function outcomeOfReply(tool: DedicatedTool, reply: unknown): ToolOutcome {
  const structured = replyStructured(reply)
  const text = replyText(reply)
  if (isJson(reply) && reply.isError === true) {
    const detail =
      errorFromServer(structured?.error_detail) ?? (typeof structured?.code === 'string' ? errorFromServer(structured) : null)
    return detail === null ? failedWith(text) : refusedWith(detail)
  }
  if ((TEXT_TOOLS as readonly string[]).includes(tool)) return textAnswer(text)
  return structured === null ? failedWith(`the ${tool} answer held no object: ${text}`) : answered(structured)
}

// ---------------------------------------------------------------------------
// Reading a tool's own answer

/** A tool's own answer cannot be placed: a defect of cia, named by the key path. */
export class BuildRefused extends Error {
  constructor(
    readonly path: string,
    message: string
  ) {
    super(message)
  }
}

/** What a builder knows while it reads one answer. */
export interface BuildContext {
  readonly tool: DedicatedTool
  readonly arguments: Json
  /** The keys of the answer no builder names, as `where.key`. */
  readonly unnamed: string[]
}

/**
 * Records the keys of `raw` that the builder does not name, and returns them
 * as an object, so the builder can keep them in `detail`.
 */
export function unnamedOf(ctx: BuildContext, where: string, raw: Json, named: readonly string[]): Json {
  const rest: Json = {}
  for (const key of Object.keys(raw)) {
    if (named.includes(key)) continue
    ctx.unnamed.push(where === '' ? key : `${where}.${key}`)
    rest[key] = raw[key]
  }
  return rest
}

/**
 * Where a key of a tool's own answer goes: the core, the body, a part not
 * read, `detail`, or nowhere (dropped by name).
 */
export type Placement = 'core' | 'body' | 'not_read' | 'detail' | 'dropped'

/**
 * The placement of every key of a tool's answer type, optional keys too, and
 * of the keys its handler adds (`Extra`). Written with `satisfies`, the
 * type check fails when the answer gains a key no placement names: the
 * builder and the recorded-reply test read this one table.
 */
export type Placements<T, Extra extends string = never> = { readonly [K in keyof Required<T> | Extra]: Placement }

/** The keys a placement table names. */
export function namedKeys(placements: Readonly<Record<string, Placement>>): string[] {
  return Object.keys(placements)
}

/** The keys a placement table sends to `detail`. */
export function detailKeys(placements: Readonly<Record<string, Placement>>): string[] {
  return Object.entries(placements)
    .filter(([, placement]) => placement === 'detail')
    .map(([key]) => key)
}

/**
 * The `detail` of a reply: every key of the answer its table sends to detail,
 * and every key no table names, in the answer's own order. A key in
 * `replaced` keeps its place with the given value (the rest of a risk block).
 */
export function detailIn(raw: Json, places: Readonly<Record<string, Placement>>, replaced: Json = {}): Json {
  const out: Json = {}
  for (const [key, value] of Object.entries(raw)) {
    if (Object.hasOwn(replaced, key)) out[key] = replaced[key]
    else if (!Object.hasOwn(places, key) || places[key] === 'detail') out[key] = value
  }
  return out
}

export function pick(raw: Json, keys: readonly string[]): Json {
  return Object.fromEntries(keys.filter((key) => key in raw).map((key) => [key, raw[key]]))
}

export function records(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter(isJson) : []
}

export function objectOf(value: unknown): Json | null {
  return isJson(value) ? value : null
}

export function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** A UTC day, `YYYY-MM-DD`, from a day or a time text; else null. */
export function dayOf(value: unknown): string | null {
  const day = text(value)?.slice(0, 10) ?? null
  return day !== null && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null
}

/** A found flag the answer must hold. */
export function foundOf(raw: Json): boolean {
  if (typeof raw.found !== 'boolean') throw new BuildRefused('found', 'the answer holds no found flag')
  return raw.found
}

/** A text the answer must hold. */
export function requiredText(raw: Json, key: string): string {
  const value = text(raw[key])
  if (value === null || value === '') throw new BuildRefused(key, `the answer holds no ${key}`)
  return value
}

/** The page of a tool that keeps nothing on this machine: the rows it returned, and how many there are. */
export function pageOf(returned: number, total: number | null, truncated: boolean): Json {
  return {
    returned,
    total,
    truncated,
    cursor: null,
    handle: 'none',
    data_url: null,
    resource: null,
    stored: false,
    raw: null,
    raw_sha256: null,
  }
}

/** The network of the reply: the answer's own, else the call's argument; null for the tools that take none. */
export function networkOf(tool: InvestigationTool, raw: Json | null, args: Json): string | null {
  if ((NETWORKLESS_TOOLS as readonly string[]).includes(tool)) return null
  return text(raw?.network) ?? text(args.network)
}

/** The core values every builder sets; `next`, `hint` and `error_detail` have their plain defaults. */
export interface CoreValues {
  readonly network: string | null
  readonly found: boolean | null
  readonly through_block: number | null
  readonly not_read: Json[]
  readonly next?: Json[]
  readonly page: Json
  readonly hint?: string | null
  readonly body: Json
}

/** The tool's hint, closed by the rule that chain values are data when the tool returns them. */
function hintOf(tool: InvestigationTool, hint: string | null): string | null {
  if (!isChainSourcedTool(tool)) return hint
  if (hint !== null && hint.includes(UNTRUSTED_TEXT_RULE)) return hint
  return hint === null || hint === '' ? UNTRUSTED_TEXT_RULE : `${hint} ${UNTRUSTED_TEXT_RULE}`
}

export function replyOf(tool: InvestigationTool, values: CoreValues): Json {
  return {
    schema: RESULT_SCHEMA,
    tool,
    family: TOOL_FAMILY[tool],
    network: values.network,
    found: values.found,
    through_block: values.through_block,
    not_read: values.not_read,
    next: values.next ?? [],
    page: values.page,
    hint: hintOf(tool, values.hint ?? null),
    error_detail: null,
    body: values.body,
  }
}

/** The tool's own `not_read` entries, read strictly: an entry with no part, code or reason is a defect. */
export function notReadOf(ctx: BuildContext, raw: unknown): Json[] {
  return records(raw).map((entry, index) => {
    unnamedOf(ctx, `not_read[${index}]`, entry, ['part', 'code', 'reason', 'address', 'pool'])
    const { part, code, reason, address, pool } = entry
    if (typeof part !== 'string' || typeof code !== 'string' || typeof reason !== 'string') {
      throw new BuildRefused(`not_read.${index}`, 'a part not read with no part, code or reason')
    }
    const at = text(address) ?? text(pool)
    const behind = blocksBehind(code, reason)
    return { part, code, reason, ...(at === null ? {} : { address: at }), ...(behind === null ? {} : { blocks_behind: behind }) }
  })
}

/**
 * The blocks a refused family was behind, read from the server's own words
 * ("the dex family is 9975422 blocks behind the head"), or null when the
 * refusal is no family_behind or names no number.
 */
export function blocksBehind(code: string, reason: string): number | null {
  if (code !== 'family_behind') return null
  // Digits only, a whole number of at most 12 digits: "12,34", "-5" or a longer run of digits gives none.
  const match = /(?<![\w,.\-])(\d{1,12})(?![\d,.])\s+blocks?\s+behind\b/.exec(reason)
  return match ? Number(match[1]) : null
}

// ---------------------------------------------------------------------------
// Deciding the reply

/** One tool's builder: its own answer (or its text) to a reply, or an error it reads in the answer. */
export type Built = { readonly kind: 'reply'; readonly reply: Json } | { readonly kind: 'error'; readonly detail: ErrorDetail }

export interface ToolBuilder {
  /** The reply of an answer (`structured`) or of a text tool (`text`). */
  readonly build: (input: { readonly structured: Json | null; readonly text: string }, ctx: BuildContext) => Built
  /** The reply when the tool says in words that the subject is not there: a success with `found: false`. */
  readonly notFound?: (ctx: BuildContext) => Json
}

/** The command: build the reply of one call. */
export interface BuildReply<T extends DedicatedTool = DedicatedTool> {
  readonly tool: T
  readonly arguments: unknown
  readonly outcome: ToolOutcome
}

/** What a builder decided. */
export type ReplyDecision =
  | {
      readonly kind: 'replied'
      readonly reply: Json
      readonly isError: boolean
      /** The text block: the JSON of the reply, or the plain text of a text tool. */
      readonly text: string
      /** Keys of the tool's answer no builder names: kept in detail, seen by the tests. */
      readonly unnamed: readonly string[]
    }
  | {
      readonly kind: 'output_invalid'
      readonly reply: Json
      readonly isError: true
      readonly text: string
      /** The key paths that failed, never a value. */
      readonly paths: readonly string[]
    }

/** The error reply of a tool: body null, the error object set. */
export function errorReply(tool: InvestigationTool, args: Json, detail: ErrorDetail): Json {
  return {
    ...replyOf(tool, {
      network: networkOf(tool, null, args),
      found: null,
      through_block: null,
      not_read: [],
      page: pageOf(0, null, false),
      body: {},
    }),
    // An error holds no chain values: no rule, no hint.
    hint: null,
    error_detail: detail,
    body: null,
  }
}

function jsonText(reply: Json): string {
  return JSON.stringify(reply, null, 2)
}

/**
 * Checks a built reply against its tool's schema. A reply that fails becomes
 * the error `output_invalid`, with the failing key paths and never a value.
 */
export function settleReply(
  tool: InvestigationTool,
  args: Json,
  reply: Json,
  unnamed: readonly string[],
  textBlock?: string
): ReplyDecision {
  const check = checkReply(tool, reply)
  if (!check.ok) return invalidDecision(tool, args, check.paths)
  const isError = reply.error_detail !== null
  return { kind: 'replied', reply, isError, text: textBlock ?? jsonText(reply), unnamed }
}

function invalidDecision(tool: InvestigationTool, args: Json, paths: readonly string[]): ReplyDecision {
  const reply = errorReply(tool, args, outputInvalid(tool, paths))
  return { kind: 'output_invalid', reply, isError: true, text: jsonText(reply), paths }
}

/** A cause no rule maps to a code: the tool failed, in its own words. */
function failedDetail(cause: string): ErrorDetail {
  return { code: 'upstream_failed', rule: '', class: 'failed', fix: cause, example: '' }
}

/**
 * Builds the reply of one call with the builders of one tool family. Pure.
 *
 *   refused        the error reply with its object
 *   failed         the cause read from the text; a "not there" text is a
 *                  success with found false when the tool has such a body
 *   text, answer   the tool's builder, then the schema check
 */
export function decideWith(builders: Partial<Record<DedicatedTool, ToolBuilder>>, command: BuildReply): ReplyDecision {
  const { tool, outcome } = command
  const args = isJson(command.arguments) ? command.arguments : {}
  const builder = builders[tool]
  if (builder === undefined) throw new Error(`no reply builder for ${tool}`)
  const ctx: BuildContext = { tool, arguments: args, unnamed: [] }
  if (outcome.kind === 'refused') return settleReply(tool, args, errorReply(tool, args, outcome.detail), [])
  if (outcome.kind === 'failed') {
    const reading = readToolText(outcome.text)
    if (reading.kind === 'error') return settleReply(tool, args, errorReply(tool, args, reading.detail), [])
    if (builder.notFound) return settleReply(tool, args, builder.notFound(ctx), [])
    return settleReply(tool, args, errorReply(tool, args, failedDetail(outcome.text)), [])
  }
  let built: Built
  try {
    built =
      outcome.kind === 'text'
        ? builder.build({ structured: null, text: outcome.text }, ctx)
        : builder.build({ structured: outcome.structured, text: '' }, ctx)
  } catch (error) {
    if (error instanceof BuildRefused) return invalidDecision(tool, args, [error.path])
    throw error
  }
  if (built.kind === 'error') return settleReply(tool, args, errorReply(tool, args, built.detail), [])
  const textBlock = outcome.kind === 'text' ? outcome.text : undefined
  const result = outcome.kind === 'answer' && outcome.throughBlock !== undefined
    ? { ...built.reply, through_block: outcome.throughBlock }
    : built.reply
  return settleReply(tool, args, result, ctx.unnamed, textBlock)
}

export function reply(value: Json): Built {
  return { kind: 'reply', reply: value }
}

export function failure(detail: ErrorDetail): Built {
  return { kind: 'error', detail }
}
