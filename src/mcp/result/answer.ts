/**
 * The answer format, `answer.v1`: an answer that reports findings holds the
 * same bounded parts, in this order.
 *
 *   Summary       1 or 2 lines: the subject in full and what was found
 *   Verdict       only after aml_address_risk, aml_evm_token_risk or
 *                 aml_transaction_risk: the tool's word and who set it
 *   Evidence      at most CIA_ANSWER_EVIDENCE_MAX items (10 by default), one
 *                 fact each, with its standing and a pointer to its row
 *   Limits        each part not read, each truncated page
 *   Next actions  0 to 3, each naming a tool
 *
 * A pointer names where a fact stands: the kept result (`cia://result/<id>`)
 * and the row number counted from 1, or the call (the tool and its
 * arguments) and the row number in that reply. It never copies a row and
 * never holds a hash a model would have to compute.
 *
 * One scope, in this file, for every place that states the rule: the hint,
 * the skills, the plugin's Stop hook and the eval graders.
 *
 *   - It covers the offered investigation tools that are not meta tools
 *     (CHECKED_TOOLS). A meta tool's answer has no parts.
 *   - The full form is for an answer that reports findings: the turn's last
 *     checked reply was a good reply that found something (reportsFindings).
 *     After an error, a refusal or nothing found, or for a question back to
 *     the user, one or two plain sentences are right: what happened and the
 *     next step. No padding.
 *   - A Verdict stands only when a risk tool gave a word (verdictOf).
 *   - The Evidence bound is CIA_ANSWER_EVIDENCE_MAX: 10 by default, and a
 *     deployment may lower it, never raise it.
 *
 * The hook and the graders are not TypeScript: they read the same scope from
 * plugin/hooks/answer-scope.json, which scripts/write-schemas.mjs writes from
 * answerScopeText() below (a test holds the file equal to it).
 */

import * as z from 'zod'
import { VERSION_THREE } from './risk-v3.js'
import {
  OFFERED_INVESTIGATION_TOOLS,
  OFFERED_TOOL_ENUM,
  TOOL_FAMILY,
  isInvestigationTool,
  type InvestigationTool,
} from './core.js'

export const ANSWER_SCHEMA = 'chain-insights.answer.v1' as const
export const ANSWER_SCHEMA_FILE = 'schemas/answer.v1.json'

/** The four parts, in order; the Verdict stands between Summary and Evidence after a risk tool. */
export const ANSWER_PARTS = ['Summary', 'Evidence', 'Limits', 'Next actions'] as const

/** Every part an answer may hold, in order: the four, and the Verdict second after a risk tool. */
export const ANSWER_SCOPE_PARTS = ['Summary', 'Verdict', 'Evidence', 'Limits', 'Next actions'] as const

/** The tools whose answer has a Verdict: the tool's own word, never one the model chose. */
export const RISK_TOOLS = ['aml_address_risk', 'aml_evm_token_risk', 'aml_transaction_risk'] as const satisfies readonly InvestigationTool[]

/** The offered investigation tools that are not meta tools: an answer after one of them is checked. */
export const CHECKED_TOOLS = OFFERED_INVESTIGATION_TOOLS.filter((tool) => TOOL_FAMILY[tool] !== 'meta')


/** The setting of the Evidence bound: 10 by default; a deployment may lower it, never raise it. */
export const EVIDENCE_MAX_ENV = 'CIA_ANSWER_EVIDENCE_MAX'
export const EVIDENCE_MAX_DEFAULT = 10
export const EVIDENCE_MAX_MIN = 1
export const NEXT_ACTIONS_MAX = 3

/** The word a part holds when it has nothing: Evidence, Limits or Next actions. */
export const NONE_WORD = 'None'

export const STANDINGS = ['proven', 'reported', 'predicted', 'unknown'] as const

const RESULT_ID = /^cia:\/\/result\/[A-Za-z0-9_-]{16}$/

/** A pointer to a row of a kept result: the resource, the row number from 1, the head it read. */
export const KeptPointerSchema = z
  .object({
    resource: z.string().regex(RESULT_ID),
    row: z.number().int().min(1),
    through_block: z.number().int().min(0).nullable(),
  })
  .strict()

/** A pointer to a row of a reply that is not kept: the call and the row number in that reply. */
export const CallPointerSchema = z
  .object({
    tool: OFFERED_TOOL_ENUM,
    arguments: z.record(z.string(), z.unknown()),
    row: z.number().int().min(1).nullable(),
  })
  .strict()

export const EvidenceSchema = z
  .object({
    fact: z.string().min(1),
    standing: z.enum(STANDINGS),
    pointer: z.union([KeptPointerSchema, CallPointerSchema]),
  })
  .strict()

export const NextActionSchema = z
  .object({
    tool: OFFERED_TOOL_ENUM,
    arguments: z.record(z.string(), z.unknown()),
    why: z.string().min(1),
  })
  .strict()

export const VerdictSchema = z
  .object({
    tool: z.enum(RISK_TOOLS),
    word: z.string().min(1),
    set_by: z.string().min(1),
  })
  .strict()

/** One answer as data: the four parts, the Verdict after a risk tool, the Evidence bounded. */
export const AnswerSchema = z
  .object({
    schema: z.literal(ANSWER_SCHEMA),
    format_version: z.literal(1),
    summary: z.string().min(1),
    verdict: VerdictSchema.nullable(),
    evidence: z
      .array(EvidenceSchema)
      .max(EVIDENCE_MAX_DEFAULT)
      .describe(
        `At most ${EVIDENCE_MAX_DEFAULT} items by default. A deployment may lower the bound with ${EVIDENCE_MAX_ENV} (${EVIDENCE_MAX_MIN} to ${EVIDENCE_MAX_DEFAULT}); it never raises it.`
      ),
    /** The facts past the bound: how many, and where they stand. Never a cursor to page through. */
    more_evidence: z
      .object({ count: z.number().int().min(1), pointer: z.union([KeptPointerSchema, CallPointerSchema]) })
      .strict()
      .nullable(),
    limits: z.array(z.string().min(1)),
    next_actions: z.array(NextActionSchema).max(NEXT_ACTIONS_MAX),
  })
  .strict()
export type Answer = z.infer<typeof AnswerSchema>

/** The published file of the answer format: JSON Schema 2020-12, stable text. */
export function answerJsonSchemaText(): string {
  const generated = z.toJSONSchema(AnswerSchema, { target: 'draft-2020-12', unrepresentable: 'throw' }) as Record<string, unknown>
  const { $schema: _schema, ...definition } = generated
  const document = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: ANSWER_SCHEMA,
    title: 'An answer of a Chain Insights investigation',
    description:
      `An answer that reports findings: Summary, Verdict (only when aml_address_risk, aml_evm_token_risk or aml_transaction_risk gave a word), Evidence (at most ${EVIDENCE_MAX_DEFAULT} items by default, each a fact with its standing and a pointer to its row; a deployment may lower the bound with ${EVIDENCE_MAX_ENV}), Limits and Next actions (at most ${NEXT_ACTIONS_MAX}). A pointer names a kept result and a row number, or a call and a row number: never a copied row, never a hash. After an error or nothing found, the answer is one or two plain sentences and has no parts.`,
    ...definition,
  }
  return `${JSON.stringify(sorted(document), null, 2)}\n`
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (typeof value !== 'object' || value === null) return value
  const record = value as Record<string, unknown>
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, sorted(record[key])])
  )
}

function isRiskTool(tool: string): boolean {
  return (RISK_TOOLS as readonly string[]).includes(tool)
}

export function isCheckedTool(tool: string): boolean {
  return (CHECKED_TOOLS as readonly string[]).includes(tool)
}

type Json = Record<string, unknown>

function isJson(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Where rows are counted when a read names no subject (found null): the
 * reply's own page, or, for a reply whose body holds members (a batch), the
 * page of each member that carries no error. A batch's top page counts its
 * members, never rows. Written into the scope file, so the hook counts by the
 * same rule (plugin/hooks/answer-format.cjs).
 */
export const FINDINGS_RULE = {
  members: ['body', 'members'],
  member_error: 'error_detail',
  rows: ['page', 'returned'],
} as const

function at(value: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>((node, key) => (isJson(node) ? node[key] : undefined), value)
}

function returnsRows(value: unknown): boolean {
  const rows = at(value, FINDINGS_RULE.rows)
  return typeof rows === 'number' && rows > 0
}

/**
 * Whether a reply reports findings, so its answer takes the full form: no
 * error, and found true, or rows returned by a read that names no subject
 * (FINDINGS_RULE: a batch counts the rows of its members that have no error).
 * An error, a refusal and found false are no findings.
 */
export function reportsFindings(reply: unknown): boolean {
  if (!isJson(reply) || (reply.schema !== 'chain-insights.result.v2' && reply.schema !== VERSION_THREE)) return false
  if (reply.error_detail !== null && reply.error_detail !== undefined) return false
  if (reply.found === true) return true
  if (reply.found !== null) return false
  const members = at(reply, FINDINGS_RULE.members)
  if (Array.isArray(members)) {
    return members.some((member) => isJson(member) && (member[FINDINGS_RULE.member_error] ?? null) === null && returnsRows(member))
  }
  return returnsRows(reply)
}

/** The words that are no verdict: a risk tool that gave one of them gave no word. */
const NO_WORDS = ['none', 'unknown', 'unscored']

/** The word a risk tool gave and who set it, or null: the only Verdict an answer may state. */
export function verdictOf(tool: string, reply: unknown): { readonly word: string; readonly set_by: string | null } | null {
  if (!isRiskTool(tool) || !reportsFindings(reply) || !isJson(reply) || !isJson(reply.body)) return null
  const word = reply.body.word
  if (!isJson(word) || typeof word.value !== 'string' || NO_WORDS.includes(word.value)) return null
  return { word: word.value, set_by: typeof word.set_by === 'string' ? word.set_by : null }
}

const GRAPH_TOOLS = ['graph_query', 'graph_query_batch']

/**
 * A pointer: one token in backticks, in one exact form, and nothing else inside
 * the backticks. A graph read's item names the result and its row
 * (`cia://result/<id> row 3`, or `graph_query row 3` when nothing is kept); a
 * dedicated tool's item names the tool and the field it read
 * (`aml_address_risk: body.reasons[0]`), or the tool and a row of its rows.
 * It stands first in an Evidence item, right after the bullet, and nowhere
 * else (POINTER_ITEM_START). The hook's parser and the graders read both from
 * the scope file.
 */
export function pointerPattern(): string {
  const tools = CHECKED_TOOLS.join('|')
  const rows = 'rows? \\d+(?:(?: to |-)\\d+)?'
  const field = '[a-z_][a-z0-9_]*(?:\\.[a-z_][a-z0-9_]*|\\[\\d+\\])*'
  return `\`(?:cia://result/[A-Za-z0-9_-]{16} ${rows}|(?:${tools}) ${rows}|(?:${tools}): ?${field})\``
}

/**
 * A heading line of the answer, run with the flag m. One rule for the hook,
 * this file and both grader scripts, written into the scope file as a
 * template (`{names}` stands for the part names) and built out for every part.
 *
 *   - A Markdown heading at any level, 1 to 6, that holds a part's name, bold
 *     or not, and at most a note after it: `## Evidence`, `##### Limits:`,
 *     `## **Evidence**`, `## Evidence (2 items)`, `## Evidence — 3 facts`,
 *     `## Summary: the address`. A count in brackets is part of the heading;
 *     a note after `:` or a dash is the part's content (`## Limits: None`).
 *   - A part's name in bold, closed right after the name, a note in brackets
 *     or a `.` or `:`: `**Evidence**`, `**Summary.** text`, `**Evidence (2
 *     items).**`. Text after it on the line is the part's content.
 *   - Any letter case: `## Next Actions`, `**EVIDENCE**`.
 *
 * Nothing else opens a part: a bold line such as `**Evidence notes**` inside
 * Limits is text of Limits, and so is `## Evidence notes`. The pattern
 * consumes the heading's own marks, so what follows is content. One capture
 * group: the part's name as written.
 */
export const HEADING_TEMPLATE =
  '^(?:#{1,6}[ \\t]+(?:\\*\\*)?|\\*\\*)({names})' +
  '(?:(?<=^#[^\\n]*)(?:\\*\\*)?[ \\t]*(?:[.:]?[ \\t]*\\([^)\\n]*\\))?[ \\t]*(?:\\*\\*)?' +
  '(?:[ \\t]*[.:]?[ \\t]*(?:\\*\\*)?[ \\t]*$|[ \\t]*:[ \\t]*(?=\\S)|[ \\t]+[—–-][ \\t]+(?=\\S))' +
  '|(?<=^\\*\\*[^\\n]*)[ \\t]*(?:\\([^)\\n]*\\))?[ \\t]*[.:]?[ \\t]*\\*\\*[ \\t]*[.:]?)'

/** A part's name in any letter case, its space any run of blanks. */
function caseless(name: string): string {
  return Array.from(name, (char) => (/[A-Za-z]/.test(char) ? `[${char.toLowerCase()}${char.toUpperCase()}]` : char === ' ' ? '[ \\t]+' : char)).join('')
}

/** The heading pattern of the given parts (every part by default): HEADING_TEMPLATE built out. */
export function headingPattern(parts: readonly string[] = ANSWER_SCOPE_PARTS): string {
  return HEADING_TEMPLATE.replace('{names}', parts.map(caseless).join('|'))
}

/** The start of an Evidence item: its bullet (a dash, a star, a plus or a number), then the pointer. */
export const POINTER_ITEM_START = '^[ \\t]*(?:[-*+]|\\d+[.)])[ \\t]+'

/** The pointer clause of the hint: the form this tool's evidence takes, first in the item. */
function pointerClause(tool: string, version: number): string {
  const judgement = isInvestigationTool(tool) && TOOL_FAMILY[tool] === 'judgement'
  const field = version === 3 ? 'body.word.value' : judgement ? 'body.reasons[0]' : 'body.sums'
  return GRAPH_TOOLS.includes(tool)
    ? `starting with its pointer, one token in backticks right after the bullet: the result and its row, \`cia://result/<id> row 3\` from page.resource, or \`${tool} row 3\` when nothing is kept`
    : `starting with its pointer, one token in backticks right after the bullet: the tool and the field it read, \`${tool}: ${field}\`, or \`${tool} row 3\` for a row of its rows`
}

/** The hint sentence of a reply that reports findings: the parts, the bound, the Verdict only with a word. */
export function answerFormatSentence(
  verdict: { readonly word: string; readonly set_by: string | null } | null,
  evidenceMax: number,
  tool = 'graph_query',
  version = 2
): string {
  if (tool === 'aml_money_trail') {
    return 'Use Summary, Evidence, Limits and Next actions. ' +
      `Group Evidence under at most ${evidenceMax} items with one source pointer per group, such as \`aml_money_trail rows 1-3\` or \`aml_money_trail: body.detail.related.links\`. ` +
      'If the user asks for the full trail, read every saved page locally. Include every checked receipt and directed contact in those groups. ' +
      'Use an ASCII tree when requested. Match receipts by both addresses, direction and time interval. Give full addresses in a key, separate exchange inflows from deposits and identify missing receipts. ' +
      'Never treat related wallets as common owners or count later spending as an additional loss.'
  }
  const verdictPart = verdict === null ? '' : `Verdict (the tool's word "${verdict.word}"${verdict.set_by ? `, set by ${verdict.set_by}` : ''}), `
  return (
    `Answer under exactly these headings, in this order, and no other heading: Summary (1 or 2 lines: the subject in full and what was found), ${verdictPart}` +
    `Evidence (at most ${evidenceMax} items, each a fact with its standing, ${pointerClause(tool, version)}; never a copied row), ` +
    `Limits (each part not read, each cut page; ${NONE_WORD} when all was read), Next actions (0 to ${NEXT_ACTIONS_MAX}, each naming a tool; ${NONE_WORD} when there is none). ` +
    'A field name stands only inside a pointer; say everything else in plain words.'
  )
}

/** The hint sentence of a reply that found nothing: a short answer, no parts. */
export const SHORT_ANSWER_SENTENCE =
  'Nothing was found: answer in one or two plain sentences, what happened and the next step, with no headings.'

export interface AnswerFormatSettings {
  readonly answer_hint: 'on' | 'off'
  readonly evidence_max: number
}

/**
 * A tool's result with the answer format in its reply's hint, when the tool
 * is one of the checked tools (CHECKED_TOOLS), the reply has no error, and
 * CIA_ANSWER_HINT is on. A reply with findings names the parts; a reply that
 * found nothing asks for a short answer. A meta tool and an error reply get
 * neither. A text block that is the reply's JSON is written again with the
 * new hint; a text block of words stays as it is.
 */
export function withAnswerFormat<T>(result: T, tool: string, settings: AnswerFormatSettings): T {
  if (settings.answer_hint === 'off' || !isJson(result) || !isCheckedTool(tool)) return result
  const reply = result.structuredContent
  if (!isJson(reply) || (reply.schema !== 'chain-insights.result.v2' && reply.schema !== VERSION_THREE)) return result
  if (reply.error_detail !== null && reply.error_detail !== undefined) return result
  const sentence = reportsFindings(reply) ? answerFormatSentence(verdictOf(tool, reply), settings.evidence_max, tool, reply.schema === VERSION_THREE ? 3 : 2) : SHORT_ANSWER_SENTENCE
  const current = typeof reply.hint === 'string' ? reply.hint : ''
  if (current.includes(sentence)) return result
  const shaped = { ...reply, hint: current === '' ? sentence : `${current} ${sentence}` }
  const content = Array.isArray(result.content) ? result.content : []
  const before = JSON.stringify(reply, null, 2)
  const rewritten = content.map((block) =>
    isJson(block) && block.type === 'text' && block.text === before ? { ...block, text: JSON.stringify(shaped, null, 2) } : block
  )
  return { ...result, structuredContent: shaped, content: rewritten } as T
}

/** The scope file the hook and the graders read (plugin/hooks/answer-scope.json). */
export const ANSWER_SCOPE_FILE = 'plugin/hooks/answer-scope.json'

export function answerScopeText(): string {
  const scope = {
    schema: 'chain-insights.answer-scope.v1',
    note: 'Written by scripts/write-schemas.mjs from src/mcp/result/answer.ts. The Stop hook and the eval graders read it.',
    checked_tools: [...CHECKED_TOOLS],
    risk_tools: [...RISK_TOOLS],
    parts: [...ANSWER_SCOPE_PARTS],
    evidence_max: { env: EVIDENCE_MAX_ENV, default: EVIDENCE_MAX_DEFAULT, min: EVIDENCE_MAX_MIN, max: EVIDENCE_MAX_DEFAULT },
    next_actions_max: NEXT_ACTIONS_MAX,
    none_word: NONE_WORD,
    pointer: pointerPattern(),
    pointer_item_start: POINTER_ITEM_START,
    heading_template: HEADING_TEMPLATE,
    heading: headingPattern(),
    evidence_heading: headingPattern(['Evidence']),
    no_words: NO_WORDS,
    findings: FINDINGS_RULE,
  }
  return `${JSON.stringify(scope, null, 2)}\n`
}
