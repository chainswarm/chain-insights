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
 *   - aml_address_risk, aml_token_risk and aml_transaction_risk give a risk
 *     word on an address, a token and a transaction.
 *   - aml_exchange_deposit_check gives an exchange role, never a risk word.
 *   - aml_deployer_screen gives no word; its subject is a token or a deployer.
 *   - A judgement subject has no kind only when the reply did not find it.
 *   - trade_subnet_activity holds no main rows and its four sections in the
 *     order summary, wallets, trades, sandwiches.
 *   - dex_decode_transaction holds no window and no sums.
 *
 * `checkReply` gives the key paths that failed, never a value of the reply.
 */

import * as z from 'zod'
import {
  NETWORKLESS_TOOLS,
  RESULT_SCHEMA,
  TOOL_FAMILY,
  coreShape,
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
  meta_dex_lookup: MetaCatalogueBodySchema,
  meta_exchange_lookup: MetaCatalogueBodySchema,
  meta_token_lookup: MetaCatalogueBodySchema,
} as const

type JudgementTool = 'aml_address_risk' | 'aml_token_risk' | 'aml_transaction_risk' | 'aml_exchange_deposit_check' | 'aml_deployer_screen'
type JudgementBody = z.infer<typeof JudgementBodySchema>

const JUDGEMENT_RULES: Record<JudgementTool, { subjects: readonly SubjectKind[]; scale: 'risk' | 'exchange_role' | null }> = {
  aml_address_risk: { subjects: ['address'], scale: 'risk' },
  aml_token_risk: { subjects: ['token'], scale: 'risk' },
  aml_transaction_risk: { subjects: ['transaction'], scale: 'risk' },
  aml_exchange_deposit_check: { subjects: ['address'], scale: 'exchange_role' },
  aml_deployer_screen: { subjects: ['token', 'deployer'], scale: null },
}

function judgementRule(tool: JudgementTool): Rule<JudgementBody> {
  const { subjects, scale } = JUDGEMENT_RULES[tool]
  return (body, reply) => {
    const issues: Issue[] = []
    const kind = body.subject.kind
    if (kind === null ? reply.found !== false : !subjects.includes(kind)) {
      issues.push({
        message: `${tool} judges a ${subjects.join(' or ')}; a subject with no kind only beside found false`,
        path: ['body', 'subject', 'kind'],
      })
    }
    if (scale === null && body.word !== null) {
      issues.push({ message: `${tool} gives no word`, path: ['body', 'word'] })
    }
    if (scale !== null && body.word !== null && body.word.scale !== scale) {
      issues.push({ message: `${tool} gives a word on the scale ${scale}`, path: ['body', 'word', 'scale'] })
    }
    return issues
  }
}

type TradeBody = z.infer<typeof TradeBodySchema>

const subnetRule: Rule<TradeBody> = (body) => {
  const issues: Issue[] = []
  if (body.rows.length > 0) issues.push({ message: 'the subnet read holds its rows in sections', path: ['body', 'rows'] })
  const names = body.sections.map((section) => section.name)
  if (names.join(',') !== SUBNET_SECTIONS.join(',')) {
    issues.push({ message: `sections are ${SUBNET_SECTIONS.join(', ')}, in this order`, path: ['body', 'sections'] })
  }
  return issues
}

const decodeRule: Rule<TradeBody> = (body) => {
  const issues: Issue[] = []
  if (body.window !== null) issues.push({ message: 'one transaction has no window', path: ['body', 'window'] })
  if (Object.keys(body.sums).length > 0) issues.push({ message: 'one transaction has no sums', path: ['body', 'sums'] })
  return issues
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
  return z
    .object({
      ...coreShape,
      tool: z.literal(tool),
      family: z.literal(family),
      body: body.nullable(),
    })
    .strict()
    .superRefine((parsed, ctx) => {
      // The body's type is generic here: read the reply as a plain record.
      const reply: Record<string, unknown> = parsed
      if ((reply.error_detail === null) !== (reply.body !== null)) {
        ctx.addIssue({ code: 'custom', message: 'error_detail is set exactly when body is null', path: ['error_detail'] })
      }
      if (networkless && reply.network !== null) {
        ctx.addIssue({ code: 'custom', message: `${tool} takes no network`, path: ['network'] })
      }
      if (reply.body !== null) {
        for (const issue of rule(reply.body as z.infer<B>, reply)) ctx.addIssue({ code: 'custom', ...issue })
      }
    })
}

export const TOOL_RESULT_SCHEMAS = {
  graph_query: resultSchema('graph_query', QueryResultBodySchema),
  graph_query_batch: resultSchema('graph_query_batch', QueryBatchBodySchema),
  meta_schema: resultSchema('meta_schema', META_BODY.meta_schema),
  meta_rules: resultSchema('meta_rules', META_BODY.meta_rules),
  meta_help: resultSchema('meta_help', META_BODY.meta_help),
  meta_network_capabilities: resultSchema('meta_network_capabilities', META_BODY.meta_network_capabilities),
  meta_session_context: resultSchema('meta_session_context', META_BODY.meta_session_context),
  meta_dex_lookup: resultSchema('meta_dex_lookup', META_BODY.meta_dex_lookup),
  meta_exchange_lookup: resultSchema('meta_exchange_lookup', META_BODY.meta_exchange_lookup),
  meta_token_lookup: resultSchema('meta_token_lookup', META_BODY.meta_token_lookup),
  aml_address_risk: resultSchema('aml_address_risk', JudgementBodySchema, judgementRule('aml_address_risk')),
  aml_token_risk: resultSchema('aml_token_risk', JudgementBodySchema, judgementRule('aml_token_risk')),
  aml_transaction_risk: resultSchema('aml_transaction_risk', JudgementBodySchema, judgementRule('aml_transaction_risk')),
  aml_exchange_deposit_check: resultSchema(
    'aml_exchange_deposit_check',
    JudgementBodySchema,
    judgementRule('aml_exchange_deposit_check')
  ),
  aml_deployer_screen: resultSchema('aml_deployer_screen', JudgementBodySchema, judgementRule('aml_deployer_screen')),
  trade_volume_origin: resultSchema('trade_volume_origin', TradeBodySchema),
  trade_smart_flow: resultSchema('trade_smart_flow', TradeBodySchema),
  trade_token_smart_money: resultSchema('trade_token_smart_money', TradeBodySchema),
  trade_wallet_record: resultSchema('trade_wallet_record', TradeBodySchema),
  trade_subnet_activity: resultSchema('trade_subnet_activity', TradeBodySchema, subnetRule),
  aml_top_counterparties: resultSchema('aml_top_counterparties', TradeBodySchema),
  aml_bridge_top_wallets: resultSchema('aml_bridge_top_wallets', TradeBodySchema),
  dex_decode_transaction: resultSchema('dex_decode_transaction', TradeBodySchema, decodeRule),
} as const satisfies Record<InvestigationTool, z.ZodType>

export type ResultV2<T extends InvestigationTool = InvestigationTool> = z.infer<(typeof TOOL_RESULT_SCHEMAS)[T]>

export { RESULT_SCHEMA }

export type ReplyCheck = { readonly ok: true } | { readonly ok: false; readonly paths: string[] }

/**
 * Checks a reply against its tool's schema. On failure: the key paths that
 * failed, sorted, each once. A stray key is named by its own path
 * (`body.pool_list`). No value of the reply is ever in the answer.
 */
export function checkReply(tool: InvestigationTool, reply: unknown): ReplyCheck {
  const parsed = TOOL_RESULT_SCHEMAS[tool].safeParse(reply)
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
