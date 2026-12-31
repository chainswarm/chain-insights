import * as z from 'zod'
import { TradeBodySchema } from './bodies.js'
import { digest, exposurePath, network } from './risk-v3.js'

export const EXTRINSIC_INPUT = /^(0|[1-9]\d{0,9})-(0|[1-9]\d{0,5})$/
export const localCursor = /^v2\.([a-f0-9]{32})\.0$/
export const selectionToken = /^(?:v1\.[1-9][0-9]{0,4}\.[a-f0-9]{64}|v2\.[a-f0-9]{32}\.0)$/
export const EVM_TX_INPUT = /^0x[0-9a-fA-F]{64}$/
const raw = z.string().regex(/^[1-9][0-9]{0,77}$/)
const index = z.int().nonnegative()
const tx = z.union([z.string().regex(EXTRINSIC_INPUT), z.string().regex(/^0x[0-9a-f]{64}$/)])
const address = z.string().regex(/^(?:5[1-9A-HJ-NP-Za-km-z]{47}|0x[0-9a-f]{40})$/)
const coordinates = { tx_id: tx, event_index: index, edge_index: index }
export const paymentRow = z.strictObject({
  ...coordinates,
  part: z.enum(['selected', 'observed', 'choice']),
  from_address: address,
  to_address: address,
  block_height: index,
  block_timestamp: index,
  tx_position: index.optional(),
  evm_tx_hash: z.string().regex(EVM_TX_INPUT).optional(),
  block_hash: z
    .string()
    .regex(/^0x[0-9a-f]{64}$/)
    .optional(),
  network: network.optional(),
  movement_kind: z.enum(['native', 'internal', 'erc20']).optional(),
  asset: z.string().min(1).max(128),
  asset_contract: z
    .string()
    .regex(/^(?:native|0x[0-9a-f]{40})$/)
    .optional(),
  decimals: z.int().min(0).max(255).optional(),
  raw_units: z.literal(true).optional(),
  raw_amount: raw,
  amount: z.string().regex(/^(0|[1-9][0-9]*)(\.[0-9]{1,255})?$/),
  share_raw: raw.nullable(),
  sources: z
    .array(z.strictObject({ ...coordinates, share_raw: raw }))
    .min(1)
    .optional(),
  allocation: z.enum(['fifo', 'estimate']).optional(),
  exchange: z.string().min(1).max(100).optional(),
  reason: z.string().min(1).max(64).optional(),
  proof: z.string().min(1),
  after: z.strictObject(coordinates).nullable(),
  hops: index,
})
export type PaymentRow = z.infer<typeof paymentRow>
export const evidenceBody = TradeBodySchema.extend({
  rows: z.array(paymentRow),
  detail: z.strictObject({
    tx_hash: tx.nullable(),
    event_index: index.nullable(),
    edge_index: index.nullable(),
    case_id: z
      .string()
      .regex(/^[a-f0-9]{32}$/)
      .optional(),
    first_page: z.string().regex(localCursor).optional(),
    collected_at: z
      .string()
      .regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
      .optional(),
    billed_units: index.optional(),
    budget_units: index.optional(),
    over_budget_units: index.optional(),
    pause_reason: z
      .enum([
        'payment_required',
        'rate_limit',
        'deadline',
        'unknown_bill',
        'unavailable',
        'budget',
        'allowance',
      ])
      .optional(),
    retry_after_seconds: index.optional(),
    state: z.enum(['paused', 'unavailable', 'choose', 'continue', 'waiting', 'caught-up', 'ended']),
    mode: z.enum(['native-trail', 'evm-trail']).optional(),
    direction: z.literal('forward').optional(),
    sender: address.nullable().optional(),
    recipient: address.nullable().optional(),
    reported_victim: address.nullable().optional(),
    reported_scammer: address.nullable().optional(),
    cluster: z.array(address).optional(),
    candidates: z
      .array(
        z.strictObject({
          ...coordinates,
          from_address: address,
          to_address: address,
          raw_amount: raw,
          block_timestamp: index,
        })
      )
      .optional(),
    day: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable(),
    continuation: z.string().regex(selectionToken).nullable(),
    transactions: index,
    scope: z.string().min(1),
  }),
})
export const exposureBody = TradeBodySchema.extend({
  rows: z.array(exposurePath),
  detail: z.strictObject({
    address,
    state: z.enum(['ready', 'updating', 'unavailable']),
    profile: digest.nullable(),
    evidence_revision: digest.nullable(),
    contacts_checked: index.nullable(),
    contacts_omitted: index.nullable(),
    contacts_flagged: index.nullable(),
    contacts_undated: index.nullable(),
    senders_read: z.boolean().nullable(),
    contact_limits: z.array(z.string()),
  }),
})
