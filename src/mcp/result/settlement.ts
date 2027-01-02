import * as z from 'zod'
import { amount, hash, index } from './crossing.js'

export const settlement = '0x9008d19f58aabd9ed0d60971565aa8510560ab41'
const address = z.string().regex(/^0x[0-9a-f]{40}$/)
export const indexedCall = z.strictObject({
  call_index: z.int().positive(),
  from_address: address,
  to_address: address,
  raw_amount: amount,
})
export const sellOrder = z.strictObject({
  sell_token: address,
  buy_token: address,
  receiver: address,
  sell_raw: amount,
  minimum_raw: amount,
  valid_to: z.int().positive().max(4294967295),
  payments: z.array(indexedCall).max(200).optional(),
})
export const saleSchema = z.strictObject({
  network: z.enum(['ethereum', 'robinhood']),
  tx_id: hash,
  block_hash: hash,
  settlement: z.literal(settlement),
  order_uid: z.string().regex(/^0x[0-9a-f]{112}$/),
  trade_event: index,
  seller: address,
  receiver: address,
  debit: z.string().min(1),
  credit: z.string().min(1),
  sell_contract: address,
  sell_raw: amount,
  buy_contract: z.union([z.literal('native'), address]),
  buy_raw: amount,
  trade_fee_raw: z.literal('0'),
})
