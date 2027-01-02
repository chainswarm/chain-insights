import * as z from 'zod'
export const hash = z.string().regex(/^0x[0-9a-f]{64}$/)
export const index = z.int().nonnegative()
export const amount = z.string().regex(/^[1-9][0-9]{0,77}$/)
const network = z.enum(['ethereum', 'robinhood', 'bittensor_evm'])
const endpoint = z.strictObject({
  network,
  tx_id: hash,
  block_height: index,
  block_hash: hash,
  block_timestamp: index,
  log_index: index,
})
const attempt = endpoint.extend({ status: z.enum(['failed', 'success']) })
const address = z.string().regex(/^0x[a-f0-9]{40}$/)
const credit = z.strictObject({
  event_index: index,
  edge_index: index,
  recipient: address,
  asset_contract: z.union([address, z.literal('native')]),
  decimals: index,
  raw_amount: amount,
})
const poolRelease = z.strictObject({
  pool: address,
  wrapped_asset: address,
  funding_log: index,
  release_log: index,
  release_call: z.int().positive(),
  payout_call: z.int().positive(),
})
export const routerOrderSchema = z.strictObject({
  entry_proof: z.string().min(1),
  order_id: hash,
  order_log: index,
  release_log: index,
  release_call: index,
  wrap_call: index,
  execution_log: index,
  action_id: hash,
  deposit_id: hash,
  deposit: endpoint,
  debit_event: index,
  adapter: address,
  pool: address,
  asset_contract: address,
  raw_amount: amount,
})
export const payoutSchema = z.strictObject({
  action_id: hash,
  action_log: index,
  release_log: index,
  release_call: index,
  payout_call: index,
  recipient: address,
  raw_amount: amount,
})
export const nativeInput = z.strictObject({
  payer: address,
  pool: address,
  wrapped_asset: address,
  raw_amount: amount,
  payment_event: index,
  payment_edge: z.union([z.literal(1), z.literal(2)]),
  wrap_call: z.int().positive(),
  wrap_log: index,
})
export const crossingSchema = z.strictObject({
  protocol: z.enum(['ACROSS', 'CCIP']),
  message_namespace: z.string(),
  message_id: hash,
  source: endpoint,
  native_input: nativeInput.optional(),
  destination: network,
  attempts: z.array(attempt),
  end_exclusive: index,
  requested_end_exclusive: index.optional(),
  fee_raw: z.string().regex(/^(0|[1-9][0-9]{0,77})$/),
  result: z.discriminatedUnion('state', [
    z.strictObject({
      state: z.literal('delivered'),
      receipt: endpoint,
      credit,
      native_output: poolRelease.optional(),
      action_id: hash.optional(),
      payout: payoutSchema.optional(),
    }),
    z.strictObject({ state: z.literal('gap') }),
    z.strictObject({
      state: z.literal('open'),
      reason: z.enum(['source', 'coverage', 'receipt', 'conflict', 'credit']),
    }),
  ]),
})

export const issuanceSchema = endpoint.extend({
  asset_contract: address,
  recipient: address,
  raw_amount: amount,
  edge_index: z.literal(0),
  kind: z.literal('issuance'),
})
