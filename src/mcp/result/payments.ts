import * as z from 'zod'
import { TradeBodySchema } from './bodies.js'
import { digest, exposurePath } from './risk-v3.js'

export const EXTRINSIC_INPUT = /^(0|[1-9]\d{0,9})-(0|[1-9]\d{0,5})$/
export const selectionToken = /^v1\.[1-9][0-9]{0,4}\.[a-f0-9]{64}$/
const raw = z.string().regex(/^[1-9][0-9]{0,19}$/)
const index = z.int().nonnegative()
const tx = z.string().regex(EXTRINSIC_INPUT)
const address = z.string().regex(/^5[1-9A-HJ-NP-Za-km-z]{47}$/)
const coordinates = { tx_id: tx, event_index: index, edge_index: index }
export const paymentRow = z.strictObject({
  ...coordinates,
  part: z.enum(['selected', 'observed', 'choice']),
  from_address: address,
  to_address: address,
  block_height: index,
  block_timestamp: index,
  asset: z.literal('TAO'),
  raw_amount: raw,
  amount: z.string().regex(/^(0|[1-9][0-9]*)(\.[0-9]{1,9})?$/),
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
    state: z.enum(['unavailable', 'choose', 'continue', 'waiting', 'caught-up', 'ended']),
    mode: z.literal('native-trail').optional(),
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
