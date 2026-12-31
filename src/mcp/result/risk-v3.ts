import * as z from 'zod'
import { paymentNetworkNames } from '../../investigation/payments/networks.js'
import { RISK_LEVELS, RISK_WORDS } from '../risk-word.js'
import { coreShape } from './core.js'

export const VERSION_THREE = 'chain-insights.result.v3'
export const RISK_V3_READING =
  'Use result_version 3 to separate personal risk, Exposure and direct counterparties. Report the peak before the current score, each with its day and model. A null score means no reading. When Exposure is updating, omit old paths. Ready with no paths means no qualifying path. A path alone proves neither participation nor victim status. Never call a possible victim confirmed. Give the direct counts and limits separately. Neither paths nor partners change personal risk.'
export const versionOption = z
  .union([z.literal(2), z.literal(3)])
  .optional()
  .describe(
    'Default 2. Choose 3 for personal risk, traced Exposure and direct counterparties separately.'
  )
export const network = z.enum(paymentNetworkNames)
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
  set_by_side: z.enum(['bittensor', 'bittensor_evm']),
  receipts: z.array(digest).length(2),
})
export const exposurePath = z.strictObject({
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
    paths: z.array(exposurePath),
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
const money = z.number().nonnegative().nullable()
export const exchangeEnd = payment.omit({ tx_count: true }).extend({
  tokens_worth_usd: money,
  exchange: text.nullable(),
  exchange_role: text.nullable(),
})
const partner = payment.extend({ risk_word: word, set_by: source, reasons: z.array(reason) })
export const movement = z.strictObject({
  relationship: z.enum([
    'TRANSFER',
    'SWAP',
    'LIQUIDITY_ADD',
    'LIQUIDITY_REMOVE',
    'BRIDGE_CROSSING',
  ]),
  from_address: text.nullable(),
  to_address: text.nullable(),
  kind: text.nullable(),
  asset: text.nullable(),
  asset_symbol: text.nullable(),
  amount: text.nullable(),
  usd: money,
  price_missing: z.boolean(),
  mint_or_burn: z.enum(['mint', 'burn']).nullable(),
  read_by: z.enum(['hash', 'me']),
  bought_asset: text.nullable(),
  bought_usd: money,
  direction: text.nullable(),
})
const provider = z.strictObject({
  address: text,
  tokens_worth_usd: money,
  events: count.nullable(),
  first_seen_height: count.nullable(),
  last_seen_height: count.nullable(),
})
const flows = z.strictObject({ added_usd: money, removed_usd: money })
export const pool = z.strictObject({
  pool: text,
  exchange: text.nullable(),
  is_manager: z.boolean(),
  detail: z.boolean(),
  providers: count.nullable(),
  token_side: flows.nullable(),
  liquidity: flows.extend({ net_usd: z.number().nullable() }).nullable(),
  adders: z.array(provider).max(5),
  removers: z.array(provider).max(5),
})
const assessment = {
  exchange_ends: z.array(exchangeEnd),
  senders_read: z.boolean(),
  snapshot_id: digest,
  evidence_revision: digest,
  risk,
  exposure,
  counterparties: z.strictObject({
    checked: count,
    flagged: count,
    left_out: count,
    partners: z.array(partner),
    limits: z.array(text),
  }),
  kind,
  registry_name: text.nullable(),
  delegate: text.nullable(),
  authorizations: z.array(text),
}
const assessed = party.extend(assessment)
const providerAnswer = assessed.extend(provider.shape)
const touches = z.array(
  z.strictObject({
    address: text,
    network,
    roles: z.array(text),
    step: z.union([z.literal(0), z.literal(1)]),
    via: text.nullable(),
    reason,
  })
)
export const SURROUNDINGS_NODE_LIMIT = 60
export const surroundings = z.strictObject({
  nodes: z
    .array(
      z.strictObject({
        network,
        address: text,
        role: text,
        kind,
        name: text.nullable(),
        risk_word: word,
        model_level: model.nullable(),
      })
    )
    .max(SURROUNDINGS_NODE_LIMIT),
  links: z.array(
    z.strictObject({
      network,
      from_address: text,
      to_address: text,
      link: text,
      tokens_worth_usd: money,
      first_seen_utc: text.nullable(),
      last_seen_utc: text.nullable(),
    })
  ),
  truncated: z.boolean(),
})
const shared = {
  surroundings: surroundings.optional(),
  word: z.strictObject({ scale: z.literal('risk'), value: word, set_by: source }),
  raised_by: text.nullable(),
  parties: z.array(assessed),
}
const subject = (type: string) => z.strictObject({ kind: z.literal(type), id: text })
const bodies = {
  aml_address_risk: z.strictObject({ subject: subject('address'), ...shared, ...assessment }),
  aml_transaction_risk: z.union([
    z.strictObject({
      subject: subject('transaction'),
      me: text.nullable(),
      parties: z.array(z.never()).max(0),
      reads: z.strictObject({ batches: z.literal(1), queries: z.literal(1) }),
      surroundings: surroundings.optional(),
    }),
    z.strictObject({
      subject: subject('transaction'),
      ...shared,
      parties: z.array(
        assessed.extend({
          check: z.enum(['full', 'screen']),
          roles: z.array(text),
          dust: z.boolean(),
          usd_in: money,
          usd_out: money,
          full_check_reason: z
            .enum(['sender', 'counterparty_of_me', 'risk', 'top_by_usd'])
            .nullable(),
        })
      ),
      direction: z.enum(['sent', 'received', 'both', 'not_a_party']).nullable(),
      reads: z.strictObject({ batches: count, queries: count }),
      movements: z.array(movement),
      movements_truncated: z.boolean(),
      me: text.nullable(),
      touches: z.strictObject({
        malicious: touches,
        sanctioned: touches,
        mixer: touches,
        pattern: touches,
      }),
      source_of_funds: z.array(
        z.strictObject({
          network,
          address: text,
          roles: z.array(text),
          senders_read: z.boolean(),
          exchanges: z.array(exchangeEnd),
          risky_senders: z.array(partner),
        })
      ),
      block_height: count,
      side_checked: party.shape.side,
    }),
  ]),
  aml_evm_token_risk: z.strictObject({
    subject: subject('token'),
    ...shared,
    ...assessment,
    asked_as: z.enum(['token', 'pool']),
    founder: assessed.nullable(),
    factory: assessed.nullable(),
    deployer: assessed.nullable(),
    gas_wallets: z.array(assessed).max(3),
    pool_tokens: z.array(assessed),
    pools_found: count,
    pools_truncated: z.boolean(),
    parties_truncated: z.boolean(),
    pools: z.array(
      pool.extend({
        pools_inside: z.null().optional(),
        answer: assessed.nullable(),
        risk: risk.nullable(),
        adders: z.array(providerAnswer),
        removers: z.array(providerAnswer),
      })
    ),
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
    .refine(
      (v) =>
        (v.error_detail === null) === (v.body !== null) &&
        (v.found === (v.body === null ? null : 'word' in v.body) ||
          (v.found === false &&
            tool === 'aml_address_risk' &&
            v.body !== null &&
            'risk' in v.body &&
            v.body.kind === 'unknown' &&
            v.body.risk.word === 'unscored' &&
            v.body.risk.set_by === 'none' &&
            v.body.risk.peak === null &&
            v.body.risk.current === null &&
            v.body.risk.confirmation === null &&
            v.body.risk.body === null &&
            v.body.risk.reasons.length === 0 &&
            v.body.word.value === 'unscored' &&
            v.body.word.set_by === 'none' &&
            v.body.counterparties.checked === 0 &&
            v.body.counterparties.partners.length === 0 &&
            v.body.parties.length === 0))
    )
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
          {
            properties: {
              found: { type: 'null' },
              body: { type: 'null' },
              error_detail: { type: 'object' },
            },
          },
          {
            properties: {
              tool: { const: 'aml_address_risk' },
              found: { const: false },
              body: {
                type: 'object',
                properties: {
                  kind: { const: 'unknown' },
                  word: { properties: { value: { const: 'unscored' }, set_by: { const: 'none' } } },
                  risk: {
                    properties: {
                      word: { const: 'unscored' },
                      set_by: { const: 'none' },
                      peak: { type: 'null' },
                      current: { type: 'null' },
                      confirmation: { type: 'null' },
                      body: { type: 'null' },
                      reasons: { maxItems: 0 },
                    },
                  },
                  counterparties: {
                    properties: { checked: { const: 0 }, partners: { maxItems: 0 } },
                  },
                  parties: { maxItems: 0 },
                },
              },
              error_detail: { type: 'null' },
            },
          },
          {
            properties: {
              tool: { const: 'aml_transaction_risk' },
              found: { const: false },
              body: { type: 'object', not: { required: ['word'] } },
              error_detail: { type: 'null' },
            },
          },
          {
            properties: {
              found: { const: true },
              body: { type: 'object', required: ['word'] },
              error_detail: { type: 'null' },
            },
          },
        ],
      },
      null,
      2
    ) + '\n'
  )
}
