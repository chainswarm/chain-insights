import * as z from 'zod'
import type { Payment } from './payment-evidence.js'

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
export function withinWindow(w: ReceiptWindow, payments: Payment[] | undefined) {
  if (!payments) return
  const inside = payments.filter((p) => beforeEnd(w, p.time))
  if (
    inside.some(
      (p) =>
        p.block > w.finalHeight ||
        (p.block === w.finalHeight && p.version !== undefined && p.version !== w.finalHash)
    )
  )
    return
  return inside
}
