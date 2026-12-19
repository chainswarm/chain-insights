/**
 * The answer format, `answer.v1`: every investigation answer holds the same
 * bounded parts, in this order.
 *
 *   Summary       1 or 2 lines: the subject in full and what was found
 *   Verdict       only after aml_address_risk, aml_token_risk or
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
 * The same parts reach every host: the skills say them, the plugin's Stop
 * hook checks them, `meta_rules` returns them, and every reply's `hint` names
 * them unless `CIA_ANSWER_HINT=off` (a host with its own answer form).
 */

import * as z from 'zod'
import { INVESTIGATION_TOOLS, TOOL_FAMILY, type InvestigationTool } from './core.js'

export const ANSWER_SCHEMA = 'chain-insights.answer.v1' as const
export const ANSWER_SCHEMA_FILE = 'schemas/answer.v1.json'

/** The four parts, in order; the Verdict stands between Summary and Evidence after a risk tool. */
export const ANSWER_PARTS = ['Summary', 'Evidence', 'Limits', 'Next actions'] as const

/** The tools whose answer has a Verdict: the tool's own word, never one the model chose. */
export const RISK_TOOLS = ['aml_address_risk', 'aml_token_risk', 'aml_transaction_risk'] as const satisfies readonly InvestigationTool[]

/** The investigation tools that are not meta tools: an answer after one of them is checked. */
export const CHECKED_TOOLS = INVESTIGATION_TOOLS.filter((tool) => TOOL_FAMILY[tool] !== 'meta')

export const EVIDENCE_MAX_DEFAULT = 10
export const NEXT_ACTIONS_MAX = 3

/** The words a Summary never opens with: they are a verdict, and a verdict is the tool's. */
export const VERDICT_WORDS = ['critical', 'high', 'medium', 'low', 'safe', 'clean', 'scam'] as const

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
    tool: z.enum(INVESTIGATION_TOOLS),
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
    tool: z.enum(INVESTIGATION_TOOLS),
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
    evidence: z.array(EvidenceSchema).max(EVIDENCE_MAX_DEFAULT),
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
      'Summary, Verdict (only after aml_address_risk, aml_token_risk or aml_transaction_risk), Evidence (at most 10 items, each a fact with its standing and a pointer to its row), Limits and Next actions (at most 3). A pointer names a kept result and a row number, or a call and a row number: never a copied row, never a hash.',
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

/** The one sentence every reply's hint carries with CIA_ANSWER_HINT=on: the parts and the bound. */
export function answerFormatSentence(tool: string, evidenceMax: number): string {
  const verdict = isRiskTool(tool) ? 'Verdict (the tool\'s word and who set it), ' : ''
  return (
    `Answer in parts, each a heading, in this order: Summary (1 or 2 lines, never opening with a verdict word), ${verdict}` +
    `Evidence (at most ${evidenceMax} items, each a fact with its standing and a pointer: page.resource and the row number, or this call and the row number; never a copied row), ` +
    `Limits (each part not read, each cut page), Next actions (0 to ${NEXT_ACTIONS_MAX}, each naming a tool).`
  )
}

export interface AnswerFormatSettings {
  readonly answer_hint: 'on' | 'off'
  readonly evidence_max: number
}

type Json = Record<string, unknown>

function isJson(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * A tool's result with the answer format sentence in its reply's hint, when
 * the reply is result.v2 of an investigation tool and CIA_ANSWER_HINT is on.
 * A text block that is the reply's JSON is written again with the new hint;
 * a text block of words (the rules, the help, the schema) stays as it is.
 */
export function withAnswerFormat<T>(result: T, tool: string, settings: AnswerFormatSettings): T {
  if (settings.answer_hint === 'off' || !isJson(result)) return result
  const reply = result.structuredContent
  if (!isJson(reply) || reply.schema !== 'chain-insights.result.v2' || !(INVESTIGATION_TOOLS as readonly string[]).includes(tool)) return result
  const sentence = answerFormatSentence(tool, settings.evidence_max)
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
