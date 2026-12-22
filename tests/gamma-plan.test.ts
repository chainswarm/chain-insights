import { expect, it } from 'vitest'
import {
  BLOCKED_TEXT,
  blockedText,
  creditWaiting,
  earlierPaymentWent,
  earlierText,
  ERA,
  fitApproval,
  NANO,
  parseUsd,
  plan,
  reviewText,
  settle,
  shortText,
  withinApproval,
  type ChainView,
  type Context,
  type OrderRecord,
} from '../src/gamma/wallet/plan.js'

const owner = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY'
const view: ChainView = {
  height: 100,
  hash: '0x' + 'ab'.repeat(32),
  time: 1_000_000,
  tao: NANO,
  loose: 0n,
  slot: null,
  total: 0n,
  unfinalized: false,
  open: true,
  runtime: true,
  price: 160n * NANO,
}
const ctx: Context = { owner, now: 1_000_000, accepting: true, defaultEndpoint: true, recordUnknown: false, serviceTime: 1_000_000, credit: { kind: 'unread' } }
const fees = { assign: 100_000n, mint: 200_000n, spend: 0n }
const five = parseUsd('5')
const quote = (target: bigint) => q((target * 101n) / 160n / 100n + 1n, target)
// A quote without the 1 % mint margin, so the numbers below stay exact.
const q = (input: bigint, output: bigint) => ({ priced: input, input, output, minimum: output })

it('uses the deposit, then the loose Gamma, then mints the rest, and refuses each named case', () => {
  expect(() => parseUsd('0.99')).toThrow('$1.00 to $100.00')
  expect(() => parseUsd('100.01')).toThrow('$1.00 to $100.00')
  expect(() => parseUsd('1.001')).toThrow()
  expect(parseUsd('100')).toBe(10_000n)
  const covered = plan({ view: { ...view, slot: { owner, balance: 6n * NANO, capped: false } }, ctx, cents: five, quote: null, fees })
  expect(covered).toMatchObject({ kind: 'ready', tao: 0n, fee: 0n, steps: [{ kind: 'spend', amount: 5n * NANO }] })
  // Assign the shortfall; assign all when less than 0.1 Gamma would stay behind.
  const loose = (amount: bigint) => plan({ view: { ...view, loose: amount }, ctx, cents: five, quote: null, fees })
  expect(loose(9n * NANO)).toMatchObject({ steps: [{ kind: 'assign', amount: 5n * NANO }, { kind: 'spend' }] })
  expect(loose(5n * NANO + NANO / 20n)).toMatchObject({ steps: [{ kind: 'assign', amount: 5n * NANO + NANO / 20n }, { kind: 'spend' }] })
  // A mint covers the rest, at least 0.1 Gamma.
  const rest = NANO / 20n
  const minted = plan({ view: { ...view, loose: 5n * NANO - rest }, ctx, cents: five, quote: quote(NANO / 10n), fees })
  expect(minted).toMatchObject({ kind: 'ready', steps: [{ kind: 'assign' }, { kind: 'mint', minimum: NANO / 10n }, { kind: 'spend' }] })
  // Not enough TAO: real numbers and the next command.
  const short = plan({ view: { ...view, tao: 7_100_000n }, ctx, cents: five, quote: q(31_200_000n, 5n * NANO), fees })
  // Fees are approved at 1.25 times the estimate.
  expect(short).toEqual({ kind: 'short', have: 7_100_000n, need: 31_200_000n + 250_000n + 500n })
  if (short.kind !== 'short') throw new Error('expected short')
  expect(shortText(short.have, short.need)).toBe(
    'Not enough TAO. You have 0.0071 TAO and need about 0.0315 TAO. Add it with `cia wallet topup --asset tao`.'
  )
  const refused = (partial: Partial<ChainView>, context: Partial<Context> = {}, extra: Partial<typeof fees> = {}) =>
    plan({ view: { ...view, ...partial }, ctx: { ...ctx, ...context }, cents: five, quote: q(31_200_000n, 5n * NANO), fees: { ...fees, ...extra } })
  expect(refused({}, { defaultEndpoint: false })).toEqual({ kind: 'blocked', reason: 'endpoint_custom' })
  expect(refused({ runtime: false })).toEqual({ kind: 'blocked', reason: 'network_changed' })
  // The clock is compared first, and named only when the block and our service both disagree with it.
  const late = { serviceTime: ctx.now - 600_000 }
  expect(refused({ time: ctx.now - 600_000 }, late)).toEqual({ kind: 'blocked', reason: 'clock_wrong', minutes: 10 })
  expect(refused({ time: ctx.now + 600_000 }, { serviceTime: ctx.now + 600_000 })).toEqual({ kind: 'blocked', reason: 'clock_wrong', minutes: 10 })
  // A lagging node alone is old data, not the clock.
  expect(refused({ time: ctx.now - 600_000 })).toEqual({ kind: 'blocked', reason: 'stale_block' })
  expect(refused({ time: ctx.now - 600_000 }, { serviceTime: null })).toEqual({ kind: 'blocked', reason: 'stale_block' })
  expect(blockedText({ reason: 'clock_wrong', minutes: 10 })).toBe(
    'The clock of this computer is wrong by about 10 minutes. Nothing was sent. Set the clock, then run `cia credits buy` again.'
  )
  expect(refused({ time: ctx.now - 200_000 })).toEqual({ kind: 'blocked', reason: 'stale_block' })
  expect(refused({ time: ctx.now + 200_000 }).kind).toBe('ready')
  expect(refused({}, { accepting: false })).toEqual({ kind: 'blocked', reason: 'service_closed' })
  expect(refused({ unfinalized: true })).toEqual({ kind: 'blocked', reason: 'payment_pending' })
  expect(refused({}, { recordUnknown: true })).toEqual({ kind: 'blocked', reason: 'payment_pending' })
  // Paid on chain, not credited yet (killed right after the spend): never offer a second purchase.
  const paid = { total: NANO }
  expect(refused(paid, { credit: { kind: 'none' } })).toEqual({ kind: 'blocked', reason: 'credit_waiting', waiting: NANO })
  expect(refused({ total: 3n * NANO }, { credit: { kind: 'credited', credited: 2n * NANO } })).toEqual({ kind: 'blocked', reason: 'credit_waiting', waiting: NANO })
  expect(blockedText({ reason: 'credit_waiting', waiting: NANO })).toBe(
    '$1.00 is paid and waits for its credit. Nothing was sent now. Check it with `cia credits status`, then buy more.'
  )
  // The credit cannot be read while the chain shows payments: cia cannot know, so it stops too.
  expect(refused(paid, { credit: { kind: 'unknown' } })).toEqual({ kind: 'blocked', reason: 'credit_unknown' })
  // Fully credited, or never paid: no wait.
  expect(refused({ total: 2n * NANO }, { credit: { kind: 'credited', credited: 2n * NANO } }).kind).toBe('ready')
  expect(refused({ total: 0n }, { credit: { kind: 'unread' } }).kind).toBe('ready')
  expect(creditWaiting(5n, { kind: 'credited', credited: 4n })).toBe(1n)
  expect(creditWaiting(0n, { kind: 'unknown' })).toBe(0n)
  expect(refused({ slot: { owner: owner.replace('5G', '5F'), balance: 0n, capped: false } })).toEqual({ kind: 'blocked', reason: 'slot_taken' })
  expect(refused({ slot: { owner, balance: 0n, capped: true } })).toEqual({ kind: 'blocked', reason: 'deposit_capped' })
  expect(refused({}, {}, { spend: 1n })).toEqual({ kind: 'blocked', reason: 'fee_too_high' })
  // 0.04 TAO at 160 USD is 6.40 USD for 5 Gamma: above 110 %.
  expect(plan({ view, ctx, cents: five, quote: q(40_000_000n, 5n * NANO), fees })).toEqual({ kind: 'blocked', reason: 'price_too_high' })
  for (const text of Object.values(BLOCKED_TEXT)) expect(text).toMatch(/`cia [a-z]|Try again/)
})

it('clears a record only on a final answer or an unused nonce after its era, and holds the approved maximum', () => {
  const record: OrderRecord = { phase: 'spend', hash: '0x' + '11'.repeat(32), nonce: 4, amount: '5000000000', height: 100, era: ERA, totalBefore: '7' }
  const inside = 100 + ERA - 1
  expect(settle(record, { finalized: inside, included: { ok: true }, total: 7n })).toBe('final')
  expect(settle(record, { finalized: inside, included: { ok: false }, total: 7n })).toBe('failed')
  expect(settle(record, { finalized: inside, included: null, total: 7n })).toBe('unknown')
  // The next day: the call can no longer land, old blocks are gone, another device moved the nonce.
  const nextDay = 100 + 7_200
  expect(settle(record, { finalized: nextDay, included: null, total: 7n + 5n * NANO })).toBe('paid')
  expect(settle(record, { finalized: nextDay, included: null, total: 7n + 5n * NANO - 1n })).toBe('not_paid')
  expect(settle(record, { finalized: nextDay, included: null, total: 7n })).toBe('not_paid')
  expect(earlierText(record, 'paid')).toBe('Your earlier payment of $5.00 went through.')
  expect(earlierPaymentWent(record, 'paid') && earlierPaymentWent(record, 'final')).toBe(true)
  for (const outcome of ['final', 'failed', 'unknown', 'cleared', 'paid', 'not_paid'] as const)
    for (const phase of ['assign', 'mint', 'spend'] as const)
      expect(earlierText({ ...record, phase }, outcome)).toMatch(/^Your earlier /)
  for (const phase of ['assign', 'mint'] as const)
    expect(settle({ ...record, phase }, { finalized: nextDay, included: null, total: 7n })).toBe('cleared')
  const next = plan({ view, ctx, cents: five, quote: q(31_200_000n, 5n * NANO), fees })
  expect(withinApproval({ tao: 31_200_000n, fee: 250_000n, cents: five }, { tao: 0n, fee: 0n }, next)).toBe(true)
  expect(withinApproval({ tao: 31_199_999n, fee: 250_000n, cents: five }, { tao: 0n, fee: 0n }, next)).toBe(false)
  expect(withinApproval({ tao: 31_200_000n, fee: 250_000n, cents: parseUsd('4') }, { tao: 0n, fee: 0n }, next)).toBe(false)
  // The mint sends its 1 % margin; the 110 % rule reads the quote before it.
  const margin = plan({ view, ctx, cents: five, quote: { priced: 34_000_000n, input: 34_340_000n, output: 5n * NANO, minimum: 5n * NANO }, fees })
  expect(margin).toMatchObject({ kind: 'ready', tao: 34_340_000n })
  // A slightly worse later quote sends the approved TAO with the same minimum, never more.
  const margined = plan({ view, ctx, cents: five, quote: { priced: 30_900_000n, input: 31_209_000n, output: 5n * NANO, minimum: 5n * NANO }, fees })
  const fitted = fitApproval(margined, 31_000_000n)
  expect(fitted).toMatchObject({ tao: 31_000_000n, steps: [{ kind: 'mint', input: 31_000_000n, minimum: 5n * NANO }, { kind: 'spend' }] })
  // The raw new fee estimate is held against the approved limit, not again times 1.25.
  expect(withinApproval({ tao: 31_000_000n, fee: 200_000n, cents: five }, { tao: 0n, fee: 0n }, fitted)).toBe(true)
  expect(withinApproval({ tao: 31_000_000n, fee: 199_999n, cents: five }, { tao: 0n, fee: 0n }, fitted)).toBe(false)
  // A new price that itself exceeds the budget is never capped into a doomed mint.
  expect(fitApproval(margined, 30_000_000n)).toBe(margined)
})

it('shows one review: what you get, the most TAO, the fees and the sender', () => {
  const ready = plan({ view: { ...view, loose: 2n * NANO }, ctx, cents: five, quote: q(18_750_000n, 3n * NANO), fees })
  if (ready.kind !== 'ready') throw new Error('expected ready')
  expect(reviewText(ready, owner, view.price)).toBe(
    [
      'Chain Insights  ·  Buy query credit',
      '',
      'You get:     $5.00 of query credit',
      'You pay:     2 Gamma',
      '             0.0188 TAO at most, about $3.00',
      'Fees:        0.0004 TAO at most',
      'From:        ' + owner + ' (coldkey)',
      '',
      'This payment is final. The credit is for Chain Insights queries and cannot be withdrawn.',
    ].join('\n')
  )
  // With the 1 % mint margin, the extra Gamma stays in the deposit and the review says so.
  const margin = plan({ view: { ...view, loose: 2n * NANO }, ctx, cents: five, quote: { priced: 18_750_000n, input: 18_937_500n, output: 3n * NANO, minimum: 3n * NANO }, fees })
  if (margin.kind !== 'ready') throw new Error('expected ready')
  expect(reviewText(margin, owner, view.price)).toContain(
    'From:        ' + owner + ' (coldkey)\n\nAbout $0.03 stays as Gamma in your wallet for your next purchase.\n\nThis payment is final.'
  )
})
