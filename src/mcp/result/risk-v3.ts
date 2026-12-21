import * as z from 'zod'
import { RISK_LEVELS, RISK_WORDS } from '../risk-word.js'
import { coreShape } from './core.js'

export const VERSION_THREE = 'chain-insights.result.v3'
export const RISK_V3_READING = 'Use result_version 3 to separate personal risk, Exposure and direct counterparties. Report the peak before the current score, each with its day and model. A null score means no reading. When Exposure is updating, omit old paths. Ready with no paths means no qualifying path. A path alone proves neither participation nor victim status. Never call a possible victim confirmed. Give the direct counts and limits separately. Neither paths nor partners change personal risk.'
export const versionOption = z
  .union([z.literal(2), z.literal(3)])
  .optional()
  .describe(
    'Default 2. Choose 3 for personal risk, traced Exposure and direct counterparties separately.'
  )
export const network = z.enum(['robinhood', 'bittensor', 'bittensor_evm'])
export const digest = z.string().regex(/^[a-f0-9]{64}$/)
export const hash = z.string().regex(/^0x[a-f0-9]{64}$/)
export const count = z.int().nonnegative()
export const text = z.string().min(1)
const number = z.number().min(0).max(1)
const level = z.enum(['low', 'medium', 'high', 'critical'])
const model = z.enum(['low', 'medium', 'high'])
const word = z.enum(RISK_WORDS)
const source = z.enum(['rules', 'model', 'both', 'mark', 'none'])
const score = z.strictObject({
  score: number,
  level: model,
  day: z.iso.date(),
  model_id: text,
  window_id: text,
  policy_id: text,
  receipt: digest,
})
const confirmation = z.strictObject({
  act_day: z.iso.date(),
  floor: level,
  policy_id: text,
  receipt: digest,
})
const twin = z.strictObject({
  twin_address: text,
  level,
  score: number.nullable(),
  confirmed: z.boolean(),
  set_by_side: text,
  receipts: z.array(digest).nonempty(),
})
const connection = z.strictObject({
  scam_kind: text,
  band: text,
  score: number,
  steps: count,
  trail_id: text,
  path_address: text,
  way: text,
  link_payments: count,
  link_two_way: z.boolean(),
  possible_victim: z.boolean(),
})
const exposure = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('updating') }),
  z.strictObject({
    state: z.literal('ready'),
    evidence_revision: digest,
    profile: digest,
    paths: z.array(connection),
  }),
])
const inputScore = score.extend({ level: text.toLowerCase().pipe(model) })
export const wallet = z.strictObject({
  labels: z.array(text),
  steps: z.array(text),
  marks: z.array(text),
  current: inputScore.nullable(),
  peak: inputScore.nullable(),
  confirmation: confirmation.extend({ floor: text.toLowerCase().pipe(level) }).nullable(),
  body: twin.extend({ level: text.toLowerCase().pipe(level) }).nullable(),
  fold_id: digest,
  exposure,
})
const reason = z.strictObject({
  word: text,
  value: z.string().optional(),
  question: text,
  standing: text.optional(),
  level: z.enum(RISK_LEVELS),
  plain: text,
  malicious_kind: text.optional(),
  trail: z
    .strictObject({
      uncertain_points: count,
      path_certainty: number,
      shown_level: level,
      plain: text,
    })
    .optional(),
})
const risk = z.strictObject({
  word,
  set_by: source,
  rules_word: level.nullable(),
  model_word: model.nullable(),
  peak: score.nullable(),
  current: score.nullable(),
  reasons: z.array(reason),
  confirmation: confirmation.nullable(),
  body: twin
    .extend({ raised_by: z.literal('twin').optional(), reason: text.optional() })
    .nullable(),
})
export const payment = z.strictObject({
  address: text,
  direction: z.enum(['received_from_subject', 'sent_to_subject']),
  tokens_worth_usd: z.number().min(1),
  tx_count: count.nullable(),
  first_seen_utc: text.nullable(),
  last_seen_utc: text.nullable(),
})
export const party = z.strictObject({
  network,
  address: text,
  role: text,
  side: z.enum(['input', 'output', 'both']),
  usd: z.number().nonnegative().nullable(),
})
export const kind = z.enum(['account', 'contract', 'token', 'pool', 'unknown'])
const assessment = {
  snapshot_id: digest,
  evidence_revision: digest,
  risk,
  exposure,
  counterparties: z.strictObject({
    checked: count,
    flagged: count,
    left_out: count,
    partners: z.array(
      payment.extend({ risk_word: word, set_by: source, reasons: z.array(reason) })
    ),
    limits: z.array(text),
  }),
  kind,
  registry_name: text.nullable(),
  delegate: text.nullable(),
  authorizations: z.array(text),
}
const shared = {
  word: z.strictObject({ scale: z.literal('risk'), value: word, set_by: source }),
  raised_by: text.nullable(),
  parties: z.array(party.extend(assessment)),
}
const subject = (type: string) => z.strictObject({ kind: z.literal(type), id: text })
const bodies = {
  aml_address_risk: z.strictObject({ subject: subject('address'), ...shared, ...assessment }),
  aml_transaction_risk: z.strictObject({
    subject: subject('transaction'),
    ...shared,
    block_height: count,
    side_checked: party.shape.side,
  }),
  aml_evm_token_risk: z.strictObject({
    subject: subject('token'),
    ...shared,
    ...assessment,
    holders_through_block: count,
  }),
}
export type RiskTool = keyof typeof bodies
export function isVersionedRisk(tool: string): tool is RiskTool {
  return Object.hasOwn(bodies, tool)
}
export function riskSchema<T extends RiskTool>(tool: T) {
  return z
    .strictObject({
      ...coreShape,
      schema: z.literal(VERSION_THREE),
      tool: z.literal(tool),
      family: z.literal('judgement'),
      body: bodies[tool].nullable(),
    })
    .refine((v) => (v.error_detail === null) === (v.body !== null))
}
export function riskSchemaText() {
  const schema = z.toJSONSchema(
    z.union([
      riskSchema('aml_address_risk'),
      riskSchema('aml_transaction_risk'),
      riskSchema('aml_evm_token_risk'),
    ]),
    { reused: 'ref' }
  )
  return (
    JSON.stringify(
      {
        ...schema,
        $id: VERSION_THREE,
        oneOf: [
          { properties: { body: { type: 'null' }, error_detail: { type: 'object' } } },
          { properties: { body: { type: 'object' }, error_detail: { type: 'null' } } },
        ],
      },
      null,
      2
    ) + '\n'
  )
}
