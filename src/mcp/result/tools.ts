/**
 * One `chain-insights.result.v2` schema per investigation tool: the core with
 * `tool` and `family` as literals, the body of the tool's family, and the
 * rules each tool adds.
 *
 *   - `error_detail` is set exactly when `body` is null.
 *   - The four tools that take no network reply `network: null`.
 *   - graph_query holds one result, graph_query_batch its members.
 *   - meta_rules and meta_help give text, meta_session_context its state,
 *     the other meta tools a catalogue.
 *   - aml_address_risk, aml_evm_token_risk and aml_transaction_risk give a risk
 *     word on an address, a token and a transaction.
 *   - aml_exchange_deposit_check gives an exchange role, never a risk word.
 *   - aml_evm_deployer_screen gives no word; its subject is a token or a deployer.
 *   - A judgement subject has no kind only when the reply did not find it.
 *   - trade_bittensor_subnet_activity holds no main rows and its four sections in the
 *     order summary, wallets, trades, sandwiches.
 *   - dex_evm_decode_transaction holds no window and no sums.
 *
 * `checkReply` gives the key paths that failed, never a value of the reply.
 */

import * as z from 'zod'
import { evidenceBody, exposureBody } from './payments.js'
import { isVersionedRisk, riskSchema, type RiskTool, VERSION_THREE } from './risk-v3.js'
import {
  NETWORKLESS_TOOLS,
  NEXT_MAX,
  NEXT_OF_ANY_TOOL,
  RESULT_SCHEMA,
  TOOL_FAMILY,
  coreShape,
  isOfferedTool,
  type InvestigationTool,
  type ToolFamily,
} from './core.js'
import {
  JudgementBodySchema,
  MetaCatalogueBodySchema,
  MetaStateBodySchema,
  MetaTextBodySchema,
  QueryBatchBodySchema,
  QueryResultBodySchema,
  SUBNET_SECTIONS,
  TradeBodySchema,
  type SubjectKind,
} from './bodies.js'

type Issue = { message: string; path: (string | number)[] }
/** A tool's own rule on its body; it may read the core of the reply too. */
type Rule<B> = (body: B, reply: Record<string, unknown>) => Issue[]

const META_BODY = {
  meta_schema: MetaCatalogueBodySchema,
  meta_rules: MetaTextBodySchema,
  meta_help: MetaTextBodySchema,
  meta_network_capabilities: MetaCatalogueBodySchema,
  meta_session_context: MetaStateBodySchema,
  meta_evm_dex_lookup: MetaCatalogueBodySchema,
  meta_exchange_lookup: MetaCatalogueBodySchema,
  meta_evm_token_lookup: MetaCatalogueBodySchema,
} as const

export type JudgementTool = 'aml_address_risk' | 'aml_evm_token_risk' | 'aml_transaction_risk' | 'aml_exchange_deposit_check' | 'aml_evm_deployer_screen'
type JudgementBody = z.infer<typeof JudgementBodySchema>

const JUDGEMENT_RULES: Record<JudgementTool, { subjects: readonly SubjectKind[]; scale: 'risk' | 'exchange_role' | null }> = {
  aml_address_risk: { subjects: ['address'], scale: 'risk' },
  aml_evm_token_risk: { subjects: ['token'], scale: 'risk' },
  aml_transaction_risk: { subjects: ['transaction'], scale: 'risk' },
  aml_exchange_deposit_check: { subjects: ['address'], scale: 'exchange_role' },
  aml_evm_deployer_screen: { subjects: ['token', 'deployer'], scale: null },
}

/** The subjects and the scale of each judgement tool, as the tool rule names them. */
export function judgementRuleTexts(tool: JudgementTool): { subject: string; word: string } {
  const { subjects, scale } = JUDGEMENT_RULES[tool]
  return {
    subject: `${tool} judges a ${subjects.join(' or ')}; a subject with no kind only beside found false`,
    word: scale === null ? `${tool} gives no word` : `${tool} gives a word on the scale ${scale}`,
  }
}

function judgementRule(tool: JudgementTool): Rule<JudgementBody> {
  const { subjects, scale } = JUDGEMENT_RULES[tool]
  const texts = judgementRuleTexts(tool)
  return (body, reply) => {
    const issues: Issue[] = []
    const kind = body.subject.kind
    if (kind === null ? reply.found !== false : !subjects.includes(kind)) {
      issues.push({ message: texts.subject, path: ['body', 'subject', 'kind'] })
    }
    if (scale === null && body.word !== null) issues.push({ message: texts.word, path: ['body', 'word'] })
    if (scale !== null && body.word !== null && body.word.scale !== scale) {
      issues.push({ message: texts.word, path: ['body', 'word', 'scale'] })
    }
    return issues
  }
}

type TradeBody = z.infer<typeof TradeBodySchema>

const SUBNET_TEXTS = {
  rows: 'the subnet read holds its rows in sections',
  sections: `sections are ${SUBNET_SECTIONS.join(', ')}, in this order`,
} as const

const subnetRule: Rule<TradeBody> = (body) => {
  const issues: Issue[] = []
  if (body.rows.length > 0) issues.push({ message: SUBNET_TEXTS.rows, path: ['body', 'rows'] })
  const names = body.sections.map((section) => section.name)
  if (names.join(',') !== SUBNET_SECTIONS.join(',')) issues.push({ message: SUBNET_TEXTS.sections, path: ['body', 'sections'] })
  return issues
}

const DECODE_TEXTS = { window: 'one transaction has no window', sums: 'one transaction has no sums' } as const

const decodeRule: Rule<TradeBody> = (body) => {
  const issues: Issue[] = []
  if (body.window !== null) issues.push({ message: DECODE_TEXTS.window, path: ['body', 'window'] })
  if (Object.keys(body.sums).length > 0) issues.push({ message: DECODE_TEXTS.sums, path: ['body', 'sums'] })
  return issues
}

const BODY_OR_ERROR = 'error_detail is set exactly when body is null'
const takesNoNetwork = (tool: InvestigationTool): string => `${tool} takes no network`

function isJudgementTool(tool: InvestigationTool): tool is JudgementTool {
  return Object.hasOwn(JUDGEMENT_RULES, tool)
}

/** A fragment of JSON Schema (draft 2020-12): the native form of a rule. */
export type JsonSchemaPart = Readonly<Record<string, unknown>>

/** A rule a tool's reply holds beyond its JSON shape: its message, and its form in JSON Schema. */
export interface ToolRule {
  readonly text: string
  /** Each part must hold (`allOf`); together they state the rule as zod checks it. */
  readonly native: readonly JsonSchemaPart[]
}

/**
 * JSON Schema's if/then/else. Its `then` keyword makes the object look like a
 * promise to a linter; it is schema data, never awaited, so it is written here
 * once.
 */
export function ifThen(condition: JsonSchemaPart, then: JsonSchemaPart, otherwise?: JsonSchemaPart): JsonSchemaPart {
  // oxlint-disable-next-line unicorn/no-thenable -- `then` is a JSON Schema keyword in plain data
  return { if: condition, then, ...(otherwise === undefined ? {} : { else: otherwise }) }
}

/** When the body is an object (a success), the body must also match `body`. */
function whenBody(body: JsonSchemaPart): JsonSchemaPart {
  return ifThen({ properties: { body: { type: 'object' } } }, { properties: { body } })
}

function judgementRules(tool: JudgementTool): ToolRule[] {
  const { subjects, scale } = JUDGEMENT_RULES[tool]
  const texts = judgementRuleTexts(tool)
  return [
    {
      text: texts.subject,
      native: [
        whenBody({ properties: { subject: { properties: { kind: { enum: [...subjects, null] } } } } }),
        ifThen(
          { properties: { body: { type: 'object', properties: { subject: { properties: { kind: { type: 'null' } } } } } } },
          { properties: { found: { const: false } } }
        ),
      ],
    },
    {
      text: texts.word,
      native: [
        whenBody({
          properties: { word: scale === null ? { type: 'null' } : { anyOf: [{ type: 'null' }, { properties: { scale: { const: scale } } }] } },
        }),
      ],
    },
  ]
}

/**
 * The rules a tool's reply holds beyond its JSON shape, each by the message it
 * gives when broken and by its form in JSON Schema. The published schema file
 * states each in its native form, so a plain JSON Schema checker enforces it:
 * a rule widened, narrowed or dropped changes the file.
 */
export function toolRules(tool: InvestigationTool): ToolRule[] {
  const rules: ToolRule[] = [
    {
      text: BODY_OR_ERROR,
      native: [
        ifThen(
          { properties: { body: { type: 'null' } } },
          { properties: { error_detail: { type: 'object' } } },
          { properties: { error_detail: { type: 'null' } } }
        ),
      ],
    },
  ]
  if ((NETWORKLESS_TOOLS as readonly InvestigationTool[]).includes(tool)) {
    rules.push({ text: takesNoNetwork(tool), native: [{ properties: { network: { type: 'null' } } }] })
  }
  if (isJudgementTool(tool)) rules.push(...judgementRules(tool))
  if (tool === 'trade_bittensor_subnet_activity') {
    rules.push(
      { text: SUBNET_TEXTS.rows, native: [whenBody({ properties: { rows: { maxItems: 0 } } })] },
      {
        text: SUBNET_TEXTS.sections,
        native: [
          whenBody({
            properties: {
              sections: {
                prefixItems: SUBNET_SECTIONS.map((name) => ({ properties: { name: { const: name } } })),
                minItems: SUBNET_SECTIONS.length,
                maxItems: SUBNET_SECTIONS.length,
              },
            },
          }),
        ],
      }
    )
  }
  if (tool === 'dex_evm_decode_transaction') {
    rules.push(
      { text: DECODE_TEXTS.window, native: [whenBody({ properties: { window: { type: 'null' } } })] },
      { text: DECODE_TEXTS.sums, native: [whenBody({ properties: { sums: { maxProperties: 0 } } })] }
    )
  }
  return rules
}

/** The messages of a tool's rules. */
export function toolRuleTexts(tool: InvestigationTool): string[] {
  return toolRules(tool).map((rule) => rule.text)
}

const noRule = (): Issue[] => []

/**
 * The schema of one tool's reply: the core with `tool` and `family` fixed,
 * `body` of the given schema or null, and the tool's own rules on the body.
 */
export function resultSchema<T extends InvestigationTool, B extends z.ZodType>(
  tool: T,
  body: B,
  rule: Rule<z.infer<B>> = noRule
) {
  const family: ToolFamily = TOOL_FAMILY[tool]
  const networkless = (NETWORKLESS_TOOLS as readonly InvestigationTool[]).includes(tool)
  // An offered tool's reply sends the user to offered tools only (coreShape);
  // a tool not offered yet keeps every tool, its own name included.
  const next = isOfferedTool(tool) ? coreShape.next : z.array(NEXT_OF_ANY_TOOL).max(NEXT_MAX)
  return z
    .object({
      ...coreShape,
      next,
      tool: z.literal(tool),
      family: z.literal(family),
      body: body.nullable(),
    })
    .strict()
    .superRefine((parsed, ctx) => {
      // The body's type is generic here: read the reply as a plain record.
      const reply: Record<string, unknown> = parsed
      if ((reply.error_detail === null) !== (reply.body !== null)) {
        ctx.addIssue({ code: 'custom', message: BODY_OR_ERROR, path: ['error_detail'] })
      }
      if (networkless && reply.network !== null) {
        ctx.addIssue({ code: 'custom', message: takesNoNetwork(tool), path: ['network'] })
      }
      if (reply.body !== null) {
        for (const issue of rule(reply.body as z.infer<B>, reply)) ctx.addIssue({ code: 'custom', ...issue })
      }
    })
}

export const V2_RESULT_SCHEMAS = {
  graph_query: resultSchema('graph_query', QueryResultBodySchema),
  graph_query_batch: resultSchema('graph_query_batch', QueryBatchBodySchema),
  meta_schema: resultSchema('meta_schema', META_BODY.meta_schema),
  meta_rules: resultSchema('meta_rules', META_BODY.meta_rules),
  meta_help: resultSchema('meta_help', META_BODY.meta_help),
  meta_network_capabilities: resultSchema('meta_network_capabilities', META_BODY.meta_network_capabilities),
  meta_session_context: resultSchema('meta_session_context', META_BODY.meta_session_context),
  meta_evm_dex_lookup: resultSchema('meta_evm_dex_lookup', META_BODY.meta_evm_dex_lookup),
  meta_exchange_lookup: resultSchema('meta_exchange_lookup', META_BODY.meta_exchange_lookup),
  meta_evm_token_lookup: resultSchema('meta_evm_token_lookup', META_BODY.meta_evm_token_lookup),
  aml_address_risk: resultSchema('aml_address_risk', JudgementBodySchema, judgementRule('aml_address_risk')),
  aml_evm_token_risk: resultSchema('aml_evm_token_risk', JudgementBodySchema, judgementRule('aml_evm_token_risk')),
  aml_transaction_risk: resultSchema('aml_transaction_risk', JudgementBodySchema, judgementRule('aml_transaction_risk')),
  aml_exchange_deposit_check: resultSchema(
    'aml_exchange_deposit_check',
    JudgementBodySchema,
    judgementRule('aml_exchange_deposit_check')
  ),
  aml_evm_deployer_screen: resultSchema('aml_evm_deployer_screen', JudgementBodySchema, judgementRule('aml_evm_deployer_screen')),
  trade_evm_volume_origin: resultSchema('trade_evm_volume_origin', TradeBodySchema),
  trade_smart_flow: resultSchema('trade_smart_flow', TradeBodySchema),
  trade_token_smart_money: resultSchema('trade_token_smart_money', TradeBodySchema),
  trade_wallet_record: resultSchema('trade_wallet_record', TradeBodySchema),
  trade_bittensor_subnet_activity: resultSchema('trade_bittensor_subnet_activity', TradeBodySchema, subnetRule),
  trade_bittensor_wallet_trades: resultSchema('trade_bittensor_wallet_trades', TradeBodySchema),
  aml_money_trail: resultSchema('aml_money_trail', evidenceBody),
  aml_exposure: resultSchema('aml_exposure', exposureBody),
  aml_top_counterparties: resultSchema('aml_top_counterparties', TradeBodySchema),
  aml_bridge_top_wallets: resultSchema('aml_bridge_top_wallets', TradeBodySchema),
  dex_evm_decode_transaction: resultSchema('dex_evm_decode_transaction', TradeBodySchema, decodeRule),
} as const satisfies Record<InvestigationTool, z.ZodType>

export type ResultV2<T extends InvestigationTool = InvestigationTool> = z.infer<(typeof V2_RESULT_SCHEMAS)[T]>

export { RESULT_SCHEMA }

export type ReplyCheck = { readonly ok: true } | { readonly ok: false; readonly paths: string[] }

/**
 * Checks a reply against its tool's schema. On failure: the key paths that
 * failed, sorted, each once. A stray key is named by its own path
 * (`body.pool_list`). No value of the reply is ever in the answer.
 */
export function checkReply(tool: InvestigationTool, reply: unknown): ReplyCheck {
  const parsed =
    isVersionedRisk(tool) &&
    typeof reply === 'object' &&
    reply !== null &&
    'schema' in reply &&
    reply.schema === VERSION_THREE
      ? riskSchema(tool).safeParse(reply)
      : V2_RESULT_SCHEMAS[tool].safeParse(reply)
  if (parsed.success) return { ok: true }
  const paths = new Set<string>()
  for (const issue of parsed.error.issues) {
    const base = issue.path.map(String)
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) paths.add([...base, key].join('.'))
    } else {
      paths.add(base.length > 0 ? base.join('.') : '(reply)')
    }
  }
  return { ok: false, paths: [...paths].sort() }
}

// MCP requires an object at the root. Validate each version with its own closed schema.
function riskOutput(tool: RiskTool) {
  const prior = V2_RESULT_SCHEMAS[tool]
  const current = riskSchema(tool)
  return z
    .strictObject({
      ...prior.shape,
      schema: z.enum([RESULT_SCHEMA, VERSION_THREE]),
      body: z.union([prior.shape.body, current.shape.body]),
    })
    .refine((reply) => (reply.schema === VERSION_THREE ? current : prior).safeParse(reply).success)
}
export const TOOL_RESULT_SCHEMAS = {
  ...V2_RESULT_SCHEMAS,
  aml_address_risk: riskOutput('aml_address_risk'),
  aml_evm_token_risk: riskOutput('aml_evm_token_risk'),
  aml_transaction_risk: riskOutput('aml_transaction_risk'),
}
