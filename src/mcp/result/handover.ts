import * as z from 'zod'
import { amount, hash, index } from './crossing.js'

const address = z.string().regex(/^0x[0-9a-f]{40}$/)
const rao = z.string().regex(/^(0|[1-9][0-9]{0,19})$/)
const receipt = z.string().min(1)
const call = z.strictObject({
  native_block_hash: hash,
  evm_block_hash: hash,
  evm_tx_hash: hash,
  evm_sender: address,
  evm_target: address,
  evm_value_raw: amount,
  debit: receipt,
  gross_rao: amount,
})
export const handoverSchema = z.discriminatedUnion('kind', [
  call.extend({ kind: z.literal('gateway'), payout: receipt }),
  call.extend({
    kind: z.literal('router'),
    refund: receipt,
    refund_rao: amount,
    net_rao: amount,
    outside_route: z
      .strictObject({
        message_id: hash,
        destination_selector: rao,
        router_event: index,
        dispatch_event: index,
      })
      .optional(),
    dispatch: z
      .strictObject({
        message_id: hash,
        router_event: index,
        dispatch_event: index,
        principal_event: index,
        principal_contract: address,
        principal_rao: amount,
        charge_event: index.nullable(),
        charge_rao: rao,
        execution_event: index,
        execution_rao: rao,
        rounding_rao: rao,
        recipient: address,
      })
      .optional(),
  }),
])
export type Handover = z.infer<typeof handoverSchema>
