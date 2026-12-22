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
/** A planned step: `fee` is the most its network fee may cost, `estimate` today's estimate. */
export type Planned = (Step | (Extract<Step, { kind: 'mint' }> & { readonly priced: bigint })) & {
  readonly fee: bigint
  readonly estimate: bigint
}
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
  | 'credit_waiting'
  | 'credit_unknown'

export type Plan =
  | Readonly<{
      kind: 'ready'
      steps: Steps
      /** Gamma already held that this purchase uses, nano. */
      gamma: bigint
      /** The most TAO the mint takes, rao. */
      tao: bigint
      /** The most all fees cost, rao: 1.25 times the estimate. */
      fee: bigint
      /** Today's fee estimate of all steps, rao. */
      estimate: bigint
      /** Gamma that stays in the deposit after the spend, nano (the mint margin and a whole assign). */
      leftover: bigint
      cents: Cents
    }>
  | Readonly<{ kind: 'short'; have: bigint; need: bigint }>
  | Readonly<{ kind: 'blocked'; reason: Blocked; minutes?: number; waiting?: bigint }>

export type Context = Readonly<{
  owner: string
  now: number
  /** `accepting_payments` of the service's own listing. */
  accepting: boolean
  defaultEndpoint: boolean
  /** An earlier signed call of this wallet has no final answer yet. */
  recordUnknown: boolean
  /** What the service has credited this wallet, as `creditView` reads it. */
  credit: CreditView
  /** The Date of our service's reply, ms: the second opinion on the local clock. */
  serviceTime: number | null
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

/**
 * What the service says it credited this wallet, in nano (1 Gamma = $1.00). `none`: the service
 * answered no_payment_yet. `unknown`: it could not be read. `unread`: not asked, because the chain
 * total is 0 and nothing can wait.
 */
export type CreditView =
  | Readonly<{ kind: 'credited'; credited: bigint }>
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'unknown' }>
  | Readonly<{ kind: 'unread' }>

/**
 * Gamma this wallet paid on chain that the service has not credited yet, nano. Pure, no saved
 * state: GammaSpent of the payment key at our service against the credited amount. `unknown`
 * when the credit could not be read while the chain shows payments.
 */
export function creditWaiting(total: bigint, credit: CreditView): bigint | 'unknown' {
  if (total <= 0n) return 0n
  if (credit.kind === 'credited') return total > credit.credited ? total - credit.credited : 0n
  if (credit.kind === 'none') return total
  return 'unknown'
}

/** Minutes the local clock is off, when the block and our service both say so. Else null. */
export function clockError(view: Pick<ChainView, 'time'>, ctx: Pick<Context, 'now' | 'serviceTime'>) {
  const block = ctx.now - view.time
  if (Math.abs(block) <= CLOCK_MS || ctx.serviceTime === null) return null
  const service = ctx.now - ctx.serviceTime
  if (Math.abs(service) <= CLOCK_MS || Math.sign(service) !== Math.sign(block)) return null
  return Math.max(1, Math.round(Math.abs(service) / 60_000))
}

function blocked(view: ChainView, ctx: Context): Blocked | null {
  if (!ctx.defaultEndpoint) return 'endpoint_custom'
  if (!view.runtime) return 'network_changed'
  // The clock comes first: a wrong clock must not read as old Bittensor data. Only when the block
  // and our service both disagree with it is it the clock; a lagging node alone is old data.
  if (clockError(view, ctx) !== null) return 'clock_wrong'
  if (Math.abs(ctx.now - view.time) > CLOCK_MS || ctx.now - view.time > STALE_MS) return 'stale_block'
  if (!ctx.accepting || !view.open) return 'service_closed'
  if (view.unfinalized || ctx.recordUnknown) return 'payment_pending'
  // A payment that waits for its credit, or a credit that cannot be read: nobody pays again by
  // mistake, and nobody pays into a service whose reader is stuck.
  const waiting = creditWaiting(view.total, ctx.credit)
  if (waiting === 'unknown') return 'credit_unknown'
  if (waiting > 0n) return 'credit_waiting'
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
  const raw = input.fees
  const fees = { assign: feeLimit(raw.assign), mint: feeLimit(raw.mint), spend: raw.spend }
  const reason = blocked(view, ctx)
  if (reason === 'clock_wrong') return { kind: 'blocked', reason, minutes: clockError(view, ctx) ?? 1 }
  if (reason === 'credit_waiting') {
    const waiting = creditWaiting(view.total, ctx.credit)
    return { kind: 'blocked', reason, waiting: waiting === 'unknown' ? 0n : waiting }
  }
  if (reason) return { kind: 'blocked', reason }
  const need = gammaFor(cents)
  const { assign, mint } = shortfall(view, cents)
  if (mint > 0n && (!quote || quote.minimum !== mint || quote.output < mint || quote.priced <= 0n || quote.input < quote.priced))
    throw new GammaError('Cannot price the Gamma for this purchase. Nothing was sent.')
  const steps: Planned[] = []
  if (assign > 0n) steps.push({ kind: 'assign', amount: assign, fee: fees.assign, estimate: raw.assign })
  if (mint > 0n && quote) {
    // The chain values the mint's TAO at TaoUsdPrice. Refuse a pool far worse than that price.
    if (quote.priced * view.price * 100n > quote.output * NANO * PRICE_LIMIT_PERCENT)
      return { kind: 'blocked', reason: 'price_too_high' }
    steps.push({ kind: 'mint', input: quote.input, minimum: quote.minimum, priced: quote.priced, fee: fees.mint, estimate: raw.mint })
  }
  steps.push({ kind: 'spend', amount: need, fee: fees.spend, estimate: raw.spend })
  // The payment key holds no TAO: a spend that costs a fee cannot be paid.
  const fee = (assign > 0n ? fees.assign : 0n) + (mint > 0n ? fees.mint : 0n)
  if (fees.spend !== 0n || fee > FEE_LIMIT) return { kind: 'blocked', reason: 'fee_too_high' }
  const tao = mint > 0n && quote ? quote.input : 0n
  const cost = tao + fee + (fee > 0n ? KEEP_ALIVE : 0n)
  if (cost > view.tao) return { kind: 'short', have: view.tao, need: cost }
  const held = (view.slot?.balance ?? 0n) + assign
  // The mint's output grows with its margin: about output × input / priced.
  const minted = mint > 0n && quote ? (quote.output * quote.input) / quote.priced : 0n
  const leftover = held + minted > need ? held + minted - need : 0n
  return {
    kind: 'ready',
    steps: steps as [Planned, ...Planned[]],
    gamma: held < need ? held : need,
    tao,
    fee,
    estimate: (assign > 0n ? raw.assign : 0n) + (mint > 0n ? raw.mint : 0n),
    leftover,
    cents,
  }
}

/**
 * The yes covers the most TAO shown. A later block may quote a little more: the mint then sends
 * the approved TAO with the same minimum, and a worse price fails on chain with only the fee lost.
 */
export function fitApproval(next: Plan, budget: bigint): Plan {
  if (next.kind !== 'ready' || next.tao <= budget) return next
  const mint = next.steps.find((step) => step.kind === 'mint')
  // Only when the new price itself fits the budget; else the mint would be doomed: price changed.
  if (!mint || !('priced' in mint) || mint.priced > budget) return next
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
    // The raw new estimate against the approved limit: the 1.25 margin is not applied twice.
    used.fee + next.estimate <= approved.fee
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
  return seen.total >= BigInt(record.totalBefore) + BigInt(record.amount) ? 'paid' : 'not_paid'
}

/** What an earlier record came to. Total over every outcome: nothing is cleared silently. */
export function earlierText(record: OrderRecord, outcome: Outcome): string {
  const amount = BigInt(record.amount)
  const step =
    record.phase === 'spend'
      ? 'payment of ' + usd(amount / (NANO / 100n))
      : record.phase === 'mint'
        ? 'purchase of Gamma for ' + tao(amount, 'up')
        : 'step to get ' + gamma(amount) + ' ready to pay'
  switch (outcome) {
    case 'final':
    case 'paid':
      return 'Your earlier ' + step + ' went through.'
    case 'not_paid':
      return 'Your earlier ' + step + ' did not go through. Nothing was paid.'
    case 'failed':
      return 'Your earlier ' + step + ' was refused by Bittensor. Only its network fee was used.'
    case 'cleared':
      return 'Your earlier ' + step + ' has ended. Any Gamma it bought or moved stays in your wallet.'
    case 'unknown':
      return 'Your earlier ' + step + ' is not final yet. Do not pay again. Check it with `cia credits status` in a few minutes.'
  }
}

/** After this, a new purchase needs a new command: the customer sees the earlier payment first. */
export function earlierPaymentWent(record: OrderRecord, outcome: Outcome) {
  return record.phase === 'spend' && (outcome === 'final' || outcome === 'paid')
}

// ---- Text ----

/** Up to 4 decimals. `up` rounds a maximum the customer approves, `down` a balance. */
/**
 * The one formatter of TAO and Gamma amounts (9 decimals on chain): up to 4 decimals, trailing
 * zeros cut. `up` rounds a maximum the customer approves, `down` a balance. A small balance is
 * never shown as 0: it reads `less than 0.0001`.
 */
export function amount(value: bigint, round: 'up' | 'down' = 'down') {
  const step = 100_000n
  const units = round === 'up' ? (value + step - 1n) / step : value / step
  if (round === 'down' && value > 0n && units === 0n) return 'less than 0.0001'
  const text = (units / 10_000n).toString() + '.' + (units % 10_000n).toString().padStart(4, '0')
  return text.replace(/0+$/, '').replace(/\.$/, '')
}

/** The amount of an exact decimal string back in 9-decimal units. */
export function parseExact(text: string) {
  const [whole, fraction = ''] = text.split('.')
  return BigInt(whole + fraction.padEnd(9, '0').slice(0, 9))
}

/** The exact amount for JSON: all 9 decimals, trailing zeros cut, never rounded. */
export function exactAmount(value: bigint) {
  const fraction = (value % NANO).toString().padStart(9, '0').replace(/0+$/, '')
  return (value / NANO).toString() + (fraction ? '.' + fraction : '')
}

export function tao(rao: bigint, round: 'up' | 'down' = 'down') {
  return amount(rao, round) + ' TAO'
}

export function gamma(nano: bigint) {
  return amount(nano) + ' Gamma'
}

/** Dollars of Gamma nano, rounded down to the cent. */
export function usdOfNano(nano: bigint) {
  return usd(nano / (NANO / 100n))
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
  credit_waiting:
    '<amount> is paid and waits for its credit. Nothing was sent now. Check it with `cia credits status`, then buy more.',
  credit_unknown:
    'Your credit cannot be read now, so an earlier payment may still wait for it. Nothing was sent. Try again in a minute with `cia credits buy`.',
  payment_pending:
    'An earlier payment from this wallet is not final yet. Nothing new was sent. Do not pay again. Check it with `cia credits status`.',
  price_too_high:
    'Gamma costs more than 10% above the TAO price now. Nothing was sent. Try again later with `cia credits buy`.',
  fee_too_high:
    'The network fee is above the limit now. Nothing was sent. Try again later with `cia credits buy`.',
  slot_taken:
    'Another account has claimed this wallet’s Gamma payment slot, so this wallet cannot buy credit. Nothing was sent. To pay per query with USDC, run `cia wallet topup --asset usdc`.',
  deposit_capped:
    'The Gamma of this wallet has a daily spend limit, so it cannot pay for credit. Nothing was sent. Remove the limit with another Bittensor wallet tool, then run `cia credits buy` again.',
  network_changed:
    'This version cannot pay on the current Bittensor network. Nothing was sent. Run `cia update`.',
  stale_block: 'Bittensor data is out of date. Nothing was sent. Try again in a minute.',
  clock_wrong:
    'The clock of this computer is wrong by about <n> minutes. Nothing was sent. Set the clock, then run `cia credits buy` again.',
  endpoint_custom:
    'Prepaid credit works only with the default Chain Insights endpoint. Run `cia config reset`.',
}

export function blockedText(plan: Readonly<{ reason: Blocked; minutes?: number; waiting?: bigint }>) {
  return BLOCKED_TEXT[plan.reason]
    .replace('<n>', String(plan.minutes ?? ''))
    .replace('<amount>', usdOfNano(plan.waiting ?? 0n))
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
    screen.row('From', screen.coldkey(from)),
    ...(ready.leftover >= NANO / 100n
      ? ['', 'About ' + usd(ready.leftover / (NANO / 100n)) + ' stays as Gamma in your wallet for your next purchase.']
      : []),
    '',
    'This payment is final. The credit is for Chain Insights queries and cannot be withdrawn.',
  ].join('\n')
}
