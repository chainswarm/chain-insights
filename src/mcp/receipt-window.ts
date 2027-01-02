import * as z from 'zod'
import type { Payment } from './payment-evidence.js'
import type { EvidenceReader } from './payment-graph.js'
import type { PaymentNetwork } from '../investigation/payments/networks.js'

// A case host can request observations within its verified ledger window.
// Neither a caller-supplied graph query nor a payment amount can set this.
const coord = z.int().nonnegative()
export const receiptWindow = z.strictObject({
  start: coord,
  endExclusive: coord,
  finalHeight: coord,
  finalHash: z.string().regex(/^0x[0-9a-f]{64}$/),
})
export type ReceiptWindow = z.infer<typeof receiptWindow>
export const observationSchema = receiptWindow.extend({
  allocation: z.literal('unknown'),
  opening_balances: z.literal('unknown'),
  staking: z.literal('unknown'),
  fees: z.literal('unknown'),
})
export function scopeOf(w: ReceiptWindow) {
  return {
    ...w,
    allocation: 'unknown',
    opening_balances: 'unknown',
    staking: 'unknown',
    fees: 'unknown',
  } as const
}
export function beforeEnd(w: ReceiptWindow, time: number) {
  return w.start <= time && time < w.endExclusive
}

// In a dated wallet investigation the host can authorize extra time to
// verify delivery or a sweep. A same-day EVM debit does not start a search
// for unrelated wallet activity on the next day. Preserve the final pin.
export function activityReader(reader: EvidenceReader, network: PaymentNetwork, time: number) {
  const w = reader.receiptWindow
  if (!w || !reader.activityDay || (network !== 'ethereum' && network !== 'robinhood'))
    return reader
  const start = Date.parse(reader.activityDay)
  const end = start + 86_400_000
  if (!Number.isFinite(start) || time < start || time >= end || !beforeEnd(w, time)) return reader
  const startAt = Math.max(start, w.start)
  const endExclusive = Math.min(end, w.endExclusive)
  if (startAt === w.start && endExclusive === w.endExclusive) return reader
  return { ...reader, receiptWindow: { ...w, start: startAt, endExclusive } }
}
export function withinWindow(w: ReceiptWindow, payments: Payment[] | undefined) {
  if (!payments) return
  const inside = payments.filter((p) => beforeEnd(w, p.time))
  if (
    inside.some(
      (p) => p.block > w.finalHeight || (p.block === w.finalHeight && p.version !== w.finalHash)
    )
  )
    return
  return inside
}
