import { observationSchema } from '../receipt-window.js'
import { handoverSchema } from './handover.js'
import { saleSchema } from './settlement.js'
import { crossingSchema, issuanceSchema, routerOrderSchema } from './crossing.js'
import * as z from 'zod'
import { TradeBodySchema } from './bodies.js'
import { digest, exposurePath, network } from './risk-v3.js'

export const EXTRINSIC_INPUT = /^(0|[1-9]\d{0,9})-(0|[1-9]\d{0,5})$/
export const localCursor = /^v2\.([a-f0-9]{32})\.0$/
export const selectionToken = /^(?:v1\.[1-9][0-9]{0,4}\.[a-f0-9]{64}|v2\.[a-f0-9]{32}\.0)$/
export const savedPage = /^p1\.[1-9][0-9]{0,5}\.[a-f0-9]{64}$/
export const pauseReason = z.enum([
  'payment_required',
  'rate_limit',
  'deadline',
  'unknown_bill',
  'unavailable',
  'budget',
  'allowance',
  'not_recorded',
])
export const memberFailure = z.enum([
  'timeout',
  'busy',
  'rate_limit',
  'payment_required',
  'incomplete',
])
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
const exchangeContact = z.strictObject({
  role: z.enum(['exchange', 'deposit', 'hot_wallet', 'cold_wallet', 'withdrawal']),
  name: z.string().min(1).max(100).optional(),
})
export const serviceRole = z.enum([
  'reputable_validator',
  'reputable_subnet',
  'mixer',
  'bridge',
  'service',
  'shared_activity',
])
const contact = z.strictObject({
  from_address: address,
  to_address: address,
  first_seen_timestamp: index,
  last_seen_timestamp: index,
  tx_count: index.optional(),
  receipts: index,
  other_asset_proofs: z.array(z.string().min(1)).optional(),
  other_asset_facts: z.array(z.string().min(1)).optional(),
  basis: z.enum(['flow', 'transfer', 'sweep']),
  from_exchange: exchangeContact.optional(),
  to_exchange: exchangeContact.optional(),
  from_service: serviceRole.optional(),
  to_service: serviceRole.optional(),
  sweep_count: index.optional(),
  sweep_receipts: z.array(z.string().min(1)).max(2).optional(),
})
export const extraReceipt = paymentRow.omit({
  part: true,
  hops: true,
  after: true,
  share_raw: true,
  sources: true,
  allocation: true,
  exchange: true,
  reason: true,
})
export const relatedEvidence = z.strictObject({
  shared_follow_up: z
    .array(
      z.strictObject({
        wallet: address,
        day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        recipients: index,
        basis: z.literal('largest_native_recipient'),
        outcome: z.enum(['deposit', 'no_deposit', 'no_unique_recipient', 'incomplete']),
        source_attribution: z.literal('unknown'),
      })
    )
    .optional(),
  wallets: index,
  total_links: index,
  total_extra_receipts: index,
  links_without_receipts: index,
  exchange_links: index,
  links: z.array(contact),
  extra_receipts: z.array(extraReceipt),
  inspection_requested: z.boolean(),
  checked_wallets: index,
  unchecked_wallets: index,
  omitted_wallets: index,
  missing_directions: index,
  clipped_directions: index,
  receipt_days_missing: index,
  receipt_days_omitted: index,
  incomplete_sweeps: index,
  conflicts: index,
})
export type RelatedEvidence = z.infer<typeof relatedEvidence>
export type TrailLink = z.infer<typeof contact>
export type Receipt = z.infer<typeof extraReceipt>
export type ExchangeContact = z.infer<typeof exchangeContact>

export const evidenceBody = TradeBodySchema.extend({
  rows: z.array(paymentRow),
  detail: z.strictObject({
    observations: observationSchema.optional(),
    crossing: crossingSchema.optional(),
    router_order: routerOrderSchema.optional(),
    sale: saleSchema.optional(),
    handover: handoverSchema.optional(),
    issuances: z.array(issuanceSchema).optional(),
    incoming_issuances: z.array(issuanceSchema).optional(),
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
    pause_reason: pauseReason.optional(),
    incomplete_reason: memberFailure.optional(),
    checked_reads: index.optional(),
    saved_transactions: index.optional(),
    saved_receipts: index.optional(),
    related: relatedEvidence.optional(),
    inspecting_exchanges: z.boolean().optional(),
    saved_page: z.string().regex(savedPage).nullable().optional(),
    retry_after_seconds: index.optional(),
    resume_at: index.optional(),
    state: z.enum([
      'paused',
      'unavailable',
      'choose',
      'continue',
      'complete',
      'waiting',
      'caught-up',
      'ended',
    ]),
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
