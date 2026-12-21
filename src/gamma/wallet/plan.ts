import { GammaError } from '../identity.js'
import { screen } from '../../lib/screen.js'

// Amounts are whole units of the chain: rao for TAO, nano for Gamma. 1 Gamma buys $1.00.
export const NANO = 1_000_000_000n
/** The least Gamma the chain moves or mints in one call. */
export const MIN_GAMMA = NANO / 10n
/** TAO the chain keeps on an account (its existential deposit, read live: 500 rao). */
export const KEEP_ALIVE = 500n
/** The most all network fees of one purchase may cost: 0.01 TAO. */
export const FEE_LIMIT = 10_000_000n
/** The TAO for a mint may cost at most 110 % of the Gamma it gives, at the chain's TAO price. */
export const PRICE_LIMIT_PERCENT = 110n
/** Blocks a signed call stays valid. A record is cleared only after this window. */
export const ERA = 32
/** A finalized block older than this is too old to plan a payment on. */
export const STALE_MS = 180_000
/**
 * The service takes sign-ins 5 minutes either side of its clock. A computer clock further off than
 * this from the finalized block could pay and then not sign in, so a purchase stops first.
 */
export const CLOCK_MS = 240_000
const MIN_CENTS = 100n
const MAX_CENTS = 10_000n

export type Cents = bigint & { readonly __unit: 'cents' }

/** `cia credits buy --usd`: 1 to 100 dollars with at most 2 decimals. */
export function parseUsd(text: string): Cents {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text)
  if (!match) throw new GammaError('Choose an amount from $1.00 to $100.00, such as --usd 5.')
  const cents = BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'))
  if (cents < MIN_CENTS || cents > MAX_CENTS)
    throw new GammaError('Choose an amount from $1.00 to $100.00, such as --usd 5.')
  return cents as Cents
}

export function gammaFor(cents: Cents) {
  return cents * (NANO / 100n)
}

/** The deposit at the wallet's payment key. Its owner is the coldkey that funded it. */
export type Slot = Readonly<{ owner: string; balance: bigint; capped: boolean }>

/** One finalized block of Bittensor, as cia reads it for this wallet. */
export type ChainView = Readonly<{
  height: number
  hash: string
  /** Block time, milliseconds. */
  time: number
  /** TAO the owner key can spend, rao. */
  tao: bigint
  /** Gamma of the owner key that sits in no deposit, nano. */
  loose: bigint
  slot: Slot | null
  /** GammaSpent of the payment key at our service, nano. */
  total: bigint
  /** A next nonce of the owner or payment key is ahead of the finalized one. */
  unfinalized: boolean
  /** Subnet, Gamma switches and our service listing are as this release expects. */
  open: boolean
  /** Call indexes, argument names, lengths, signed extensions and transaction version match. */
  runtime: boolean
  /** Gamma nano that 1 TAO buys at the chain's TAO/USD price. */
  price: bigint
}>

/**
 * A mint quote. `priced`: the least TAO whose simulated mint gives `output`. `input`: what is sent,
 * `priced` plus MINT_MARGIN, so a price move between blocks does not fail the mint. Gamma above
 * the minimum stays in the customer's deposit.
 */
export type Quote = Readonly<{ priced: bigint; input: bigint; output: bigint; minimum: bigint }>
/** Percent added to the mint's TAO. */
export const MINT_MARGIN_PERCENT = 1n
/** Fees shown and approved: 1.25 times today's estimate. */
export function feeLimit(estimate: bigint) {
  return (estimate * 5n + 3n) / 4n
}
export type Fees = Readonly<{ assign: bigint; mint: bigint; spend: bigint }>
export type Step =
  | { kind: 'assign'; amount: bigint }
  | { kind: 'mint'; input: bigint; minimum: bigint }
  | { kind: 'spend'; amount: bigint }
/** A planned step with the most its network fee may cost. */
export type Planned = Step & { readonly fee: bigint }
export type Steps = readonly [Planned, ...Planned[]]

export type Blocked =
  | 'service_closed'
  | 'payment_pending'
  | 'price_too_high'
  | 'fee_too_high'
  | 'slot_taken'
  | 'deposit_capped'
  | 'network_changed'
  | 'stale_block'
  | 'clock_wrong'
  | 'endpoint_custom'

export type Plan =
  | Readonly<{
      kind: 'ready'
      steps: Steps
      /** Gamma already held that this purchase uses, nano. */
      gamma: bigint
      /** The most TAO the mint takes, rao. */
      tao: bigint
      /** The most all fees cost, rao. */
      fee: bigint
      cents: Cents
    }>
  | Readonly<{ kind: 'short'; have: bigint; need: bigint }>
  | Readonly<{ kind: 'blocked'; reason: Blocked; minutes?: number }>

export type Context = Readonly<{
  owner: string
  now: number
  /** `accepting_payments` of the service's own listing. */
  accepting: boolean
  defaultEndpoint: boolean
  /** An earlier signed call of this wallet has no final answer yet. */
  recordUnknown: boolean
}>

/** What the deposit and the loose Gamma cover, and what a mint must add. Pure. */
export function shortfall(view: ChainView, cents: Cents) {
  const need = gammaFor(cents)
  const deposit = view.slot?.balance ?? 0n
  if (deposit >= need) return { assign: 0n, mint: 0n }
  const short = need - deposit
  let assign = 0n
  if (view.loose > 0n) {
    assign = short > MIN_GAMMA ? short : MIN_GAMMA
    // Gamma cia assigns cannot move back. Never leave less than the chain's least amount behind.
    if (assign > view.loose || view.loose - assign < MIN_GAMMA) assign = view.loose
  }
  const rest = short > assign ? short - assign : 0n
  return { assign, mint: rest === 0n ? 0n : rest > MIN_GAMMA ? rest : MIN_GAMMA }
}

function blocked(view: ChainView, ctx: Context): Blocked | null {
  if (!ctx.defaultEndpoint) return 'endpoint_custom'
  if (!view.runtime) return 'network_changed'
  // The clock comes first: a wrong clock must not read as old Bittensor data.
  if (Math.abs(ctx.now - view.time) > CLOCK_MS) return 'clock_wrong'
  // A block up to 4 minutes "ahead" is a clock a little slow, which the service accepts.
  if (ctx.now - view.time > STALE_MS) return 'stale_block'
  if (!ctx.accepting || !view.open) return 'service_closed'
  if (view.unfinalized || ctx.recordUnknown) return 'payment_pending'
  if (view.slot && view.slot.owner !== ctx.owner) return 'slot_taken'
  if (view.slot?.capped) return 'deposit_capped'
  return null
}

/**
 * The whole purchase from one finalized block. Pure: the shell reads the chain, quotes the mint
 * for `shortfall().mint` and estimates the fees, then calls this. Nothing is signed from here.
 */
export function plan(input: {
  view: ChainView
  ctx: Context
  cents: Cents
  quote: Quote | null
  fees: Fees
}): Plan {
  const { view, ctx, cents, quote } = input
  const fees = { assign: feeLimit(input.fees.assign), mint: feeLimit(input.fees.mint), spend: input.fees.spend }
  const reason = blocked(view, ctx)
  if (reason === 'clock_wrong')
    return { kind: 'blocked', reason, minutes: Math.max(1, Math.round(Math.abs(ctx.now - view.time) / 60_000)) }
  if (reason) return { kind: 'blocked', reason }
  const need = gammaFor(cents)
  const { assign, mint } = shortfall(view, cents)
  if (mint > 0n && (!quote || quote.minimum !== mint || quote.output < mint || quote.priced <= 0n || quote.input < quote.priced))
    throw new GammaError('Cannot price the Gamma for this purchase. Nothing was sent.')
  const steps: Planned[] = []
  if (assign > 0n) steps.push({ kind: 'assign', amount: assign, fee: fees.assign })
  if (mint > 0n && quote) {
    // The chain values the mint's TAO at TaoUsdPrice. Refuse a pool far worse than that price.
    if (quote.priced * view.price * 100n > quote.output * NANO * PRICE_LIMIT_PERCENT)
      return { kind: 'blocked', reason: 'price_too_high' }
    steps.push({ kind: 'mint', input: quote.input, minimum: quote.minimum, fee: fees.mint })
  }
  steps.push({ kind: 'spend', amount: need, fee: fees.spend })
  // The payment key holds no TAO: a spend that costs a fee cannot be paid.
  const fee = (assign > 0n ? fees.assign : 0n) + (mint > 0n ? fees.mint : 0n)
  if (fees.spend !== 0n || fee > FEE_LIMIT) return { kind: 'blocked', reason: 'fee_too_high' }
  const tao = mint > 0n && quote ? quote.input : 0n
  const cost = tao + fee + (fee > 0n ? KEEP_ALIVE : 0n)
  if (cost > view.tao) return { kind: 'short', have: view.tao, need: cost }
  const held = (view.slot?.balance ?? 0n) + assign
  return {
    kind: 'ready',
    steps: steps as [Planned, ...Planned[]],
    gamma: held < need ? held : need,
    tao,
    fee,
    cents,
  }
}

/**
 * The yes covers the most TAO shown. A later block may quote a little more: the mint then sends
 * the approved TAO with the same minimum, and a worse price fails on chain with only the fee lost.
 */
export function fitApproval(next: Plan, budget: bigint): Plan {
  if (next.kind !== 'ready' || next.tao <= budget) return next
  const steps = next.steps.map((step) => (step.kind === 'mint' ? { ...step, input: budget } : step))
  return { ...next, steps: steps as [Planned, ...Planned[]], tao: budget }
}

/** A step of an approved purchase may go ahead only inside what the customer approved. */
export function withinApproval(
  approved: Readonly<{ tao: bigint; fee: bigint; cents: Cents }>,
  used: Readonly<{ tao: bigint; fee: bigint }>,
  next: Plan
): next is Extract<Plan, { kind: 'ready' }> {
  return (
    next.kind === 'ready' &&
    next.cents === approved.cents &&
    used.tao + next.tao <= approved.tao &&
    used.fee + next.fee <= approved.fee
  )
}

// ---- The local record of one signed call ----

export type Phase = Step['kind']
export type OrderRecord = Readonly<{
  phase: Phase
  /** Hash of the signed call, 0x and 64 hex. */
  hash: string
  /** Nonce of the signing key. */
  nonce: number
  /** Gamma nano for assign and spend, TAO rao for mint. */
  amount: string
  /** Block the call was signed against. It is valid in the ERA blocks after it. */
  height: number
  era: number
  /** GammaSpent of the payment key before the call, nano. */
  totalBefore: string
}>

/**
 * What the chain shows for a record. `included` is looked up only inside the era, while nodes still
 * hold those blocks. `total`: GammaSpent of the payment key now. A failed read is an error.
 */
export type Seen = Readonly<{
  finalized: number
  included: { ok: boolean } | null
  total: bigint
}>

/**
 * `paid` / `not_paid`: a spend whose era is over, told apart by GammaSpent. `cleared`: an assign
 * or mint whose era is over; the next plan reads the real balances.
 */
export type Outcome = 'final' | 'failed' | 'unknown' | 'cleared' | 'paid' | 'not_paid'

/**
 * Pure. Inside its era an unknown result never becomes a second payment by itself. After the era
 * the call can no longer land, so the outcome is never unknown: no record locks a wallet for ever.
 */
export function settle(record: OrderRecord, seen: Seen): Outcome {
  if (seen.finalized < record.height + record.era) {
    if (!seen.included) return 'unknown'
    return seen.included.ok ? 'final' : 'failed'
  }
  if (record.phase !== 'spend') return 'cleared'
  return seen.total > BigInt(record.totalBefore) ? 'paid' : 'not_paid'
}

export const EARLIER_TEXT: Partial<Record<Outcome, string>> = {
  paid: 'Your earlier payment went through.',
  not_paid: 'Your earlier payment did not go through. Nothing was paid.',
  failed: 'Your earlier payment was refused by Bittensor. Only its network fee was used.',
}

// ---- Text ----

/** Up to 4 decimals. `up` rounds a maximum the customer approves, `down` a balance. */
export function tao(rao: bigint, round: 'up' | 'down' = 'down') {
  const step = 100_000n
  const units = round === 'up' ? (rao + step - 1n) / step : rao / step
  const text = (units / 10_000n).toString() + '.' + (units % 10_000n).toString().padStart(4, '0')
  return text.replace(/0+$/, '').replace(/\.$/, '') + ' TAO'
}

export function gamma(nano: bigint) {
  const text = (nano / NANO).toString() + '.' + (nano % NANO).toString().padStart(9, '0')
  return text.replace(/0+$/, '').replace(/\.$/, '') + ' Gamma'
}

export function usd(cents: bigint) {
  return '$' + (cents / 100n).toString() + '.' + (cents % 100n).toString().padStart(2, '0')
}

/** USD cents of TAO at the chain's price: Gamma nano per TAO, and 1 Gamma is $1. */
export function taoInUsd(rao: bigint, price: bigint) {
  return (rao * price + NANO * NANO / 100n - 1n) / (NANO * NANO / 100n)
}

export const BLOCKED_TEXT: Readonly<Record<Blocked, string>> = {
  service_closed:
    'Prepaid credit is not on sale now. Nothing was sent. Check again later with `cia credits status`.',
  payment_pending:
    'An earlier payment from this wallet is not final yet. Nothing new was sent. Do not pay again. Check it with `cia credits status`.',
  price_too_high:
    'Gamma costs more than 10% above the TAO price now. Nothing was sent. Try again later with `cia credits buy`.',
  fee_too_high:
    'The network fee is above the limit now. Nothing was sent. Try again later with `cia credits buy`.',
  slot_taken:
    'Another account opened a Gamma deposit on this wallet’s payment key, so this wallet cannot buy credit. Nothing was sent. To pay per query with USDC, run `cia wallet topup --asset usdc`.',
  deposit_capped:
    'The Gamma deposit of this wallet has a daily spend limit, so cia cannot pay with it. Nothing was sent. Remove the limit with another Bittensor wallet tool, then run `cia credits buy` again.',
  network_changed:
    'This version cannot pay on the current Bittensor network. Nothing was sent. Run `cia update`.',
  stale_block: 'Bittensor data is out of date. Nothing was sent. Try again in a minute.',
  clock_wrong:
    'The clock of this computer is wrong by about <n> minutes. Nothing was sent. Set the clock, then run `cia credits buy` again.',
  endpoint_custom:
    'Prepaid credit works only with the default Chain Insights endpoint. Run `cia config reset`.',
}

export function blockedText(plan: Readonly<{ reason: Blocked; minutes?: number }>) {
  return BLOCKED_TEXT[plan.reason].replace('<n>', String(plan.minutes ?? ''))
}

export function shortText(have: bigint, need: bigint) {
  return (
    'Not enough TAO. You have ' +
    tao(have) +
    ' and need about ' +
    tao(need, 'up') +
    '. Add it with `cia wallet topup --asset tao`.'
  )
}

export function reviewText(ready: Extract<Plan, { kind: 'ready' }>, from: string, price: bigint) {
  const pays: string[] = []
  if (ready.gamma > 0n) pays.push(gamma(ready.gamma))
  if (ready.tao > 0n) pays.push(tao(ready.tao, 'up') + ' at most, about ' + usd(taoInUsd(ready.tao, price)))
  return [
    screen.title('Buy query credit'),
    '',
    screen.row('You get', usd(ready.cents) + ' of query credit'),
    ...pays.map((line, index) => (index ? screen.row('', line) : screen.row('You pay', line))),
    screen.row('Fees', ready.fee > 0n ? tao(ready.fee, 'up') + ' at most' : 'none'),
    screen.row('From', from),
    '',
    'This payment is final. The credit is for Chain Insights queries and cannot be withdrawn.',
  ].join('\n')
}
