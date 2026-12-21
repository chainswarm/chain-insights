import { z } from 'zod'
import { isSs58Key } from '../../mcp/network-address.js'
import { CURRENT_PUBLISHER, GammaError } from '../identity.js'
import { FINAL_SPEND_WARNING } from '../warning.js'
import { hex32, type Reservation } from './device.js'
import type { WalletAddresses } from './vault.js'

// Every new signature must expire inside the bounded history scanned by credit status.
export const PAYMENT_ERA = 32
export const KEEP_ALIVE = 500n
export const ONE = 1_000_000_000n
export const MINIMUM_MINT = ONE / 10n
export const PILOT_CAP = 30_000_000n
export const TRIAL_PAYMENT = ONE
const digits = z.string().regex(/^(0|[1-9]\d{0,9})$/)
const address = z
  .string()
  .length(48)
  .refine((v) => isSs58Key(v, 42))
const record = z.strictObject({
  phase: z.enum(['fund', 'mint', 'spend']),
  terms_digest: hex32,
  amount: digits,
  fee_rao: digits,
  height: z.int().positive(),
  call_hash: z.union([z.literal(''), hex32]),
})
const policySchema = z.strictObject({
  ledger_id: z.uuidv4(),
  source: address,
  owner: address,
  prior_rao: digits,
  transfer_fee_rao: digits,
  mint_fee_rao: digits,
  orders: z.array(record).max(3),
})

export type Policy = Readonly<{
  ledger: string
  source: string
  owner: string
  prior: bigint
  transferFee: bigint
  mintFee: bigint
  fund?: Reservation
  mint?: Reservation
  spend?: Reservation
}>
export type Position = Readonly<{ height: number; hash: string }>
export type RequestAmount =
  | { kind: 'mint'; input: bigint }
  | { kind: 'spend'; amount: bigint }
  | { kind: 'credit'; amount: bigint }
export type Conversion = Readonly<{ input: bigint; minimum: bigint; output: bigint; fee: bigint }>
type Confirmation = 'none' | 'unknown' | 'failed' | 'final'
export type Evidence = Readonly<Record<Reservation['phase'], Confirmation>>
export type PurchaseInput = Readonly<{
  request: RequestAmount
  policy: Policy
  position: Position
  deposit: bigint
  spent: bigint
  free: bigint
  conversion: Conversion | null
  spendFee: bigint
  evidence: Evidence
}>
export type Review = Readonly<{
  kind: 'review'
  position: Position
  policy: Policy
  deposit: bigint
  conversion: Conversion | null
  spend: bigint
  change: bigint
}>
const refused = (reason: string) => ({ kind: 'refused', reason }) as const
type Decision = Review | ReturnType<typeof refused> | { kind: 'pending' }
const invalidPolicy = () =>
  new GammaError('Cannot verify the payment history or spending limit. Do not send funds.')

export function parsePolicy(data: unknown, wallet: WalletAddresses): Policy {
  const result = policySchema.safeParse(data)
  if (!result.success) throw invalidPolicy()
  const p = result.data
  const prior = BigInt(p.prior_rao)
  const transferFee = BigInt(p.transfer_fee_rao)
  const mintFee = BigInt(p.mint_fee_rao)
  if (
    p.owner !== wallet.owner ||
    new Set([p.owner, p.source, wallet.payer, CURRENT_PUBLISHER]).size !== 4 ||
    !transferFee ||
    !mintFee ||
    prior + transferFee + mintFee >= PILOT_CAP
  )
    throw invalidPolicy()
  const direct = p.orders.length === 1 && p.orders[0].phase === 'spend'
  const [fund, mint, spend] = direct ? [undefined, undefined, p.orders[0]] : p.orders
  if (
    fund &&
    (fund.phase !== 'fund' ||
      fund.call_hash !== '' ||
      BigInt(fund.fee_rao) !== transferFee ||
      BigInt(fund.amount) <= mintFee ||
      prior + transferFee + BigInt(fund.amount) > PILOT_CAP)
  )
    throw invalidPolicy()
  if (
    mint &&
    (!fund ||
      mint.phase !== 'mint' ||
      mint.height < fund.height ||
      BigInt(mint.fee_rao) !== mintFee ||
      BigInt(mint.amount) === 0n ||
      BigInt(mint.amount) + mintFee > BigInt(fund.amount))
  )
    throw invalidPolicy()
  if (
    spend &&
    ((!direct && (!mint?.call_hash || spend.height < mint.height)) ||
      spend.phase !== 'spend' ||
      BigInt(spend.amount) !== TRIAL_PAYMENT ||
      spend.fee_rao !== '0')
  )
    throw invalidPolicy()
  return {
    ledger: p.ledger_id,
    owner: p.owner,
    source: p.source,
    prior,
    transferFee,
    mintFee,
    fund,
    mint,
    spend,
  }
}

function positive(value: string, decimals: number) {
  if (!/^(0|[1-9]\d{0,8})(\.\d{1,9})?$/.test(value))
    throw new GammaError('Use a positive decimal amount.')
  const [whole, fraction = ''] = value.split('.')
  if (fraction.length > decimals) throw new GammaError('Too many decimal places.')
  const n = BigInt(whole + fraction.padEnd(9, '0'))
  if (!n) throw new GammaError('The amount must be greater than zero.')
  return n
}

export function parseOrder(options: {
  tao?: string
  gamma?: string
  usd?: string
  payWith?: string
}): RequestAmount {
  const { tao, gamma, usd, payWith } = options
  if (tao !== undefined && gamma === undefined && usd === undefined && payWith === undefined) {
    return { kind: 'mint', input: positive(tao, 9) }
  }
  if (gamma !== undefined && tao === undefined && usd === undefined && payWith === undefined) {
    return { kind: 'spend', amount: positive(gamma, 9) }
  }
  if (usd !== undefined && tao === undefined && gamma === undefined && payWith === 'tao') {
    return { kind: 'credit', amount: positive(usd, 2) }
  }
  throw new GammaError('Use --gamma <amount> or --usd <amount> --pay-with tao.')
}

export function decimal(value: bigint) {
  return (
    (value / ONE).toString() +
    ('.' + (value % ONE).toString().padStart(9, '0')).replace(/0+$/, '').replace(/\.$/, '')
  )
}
export function decideFunding(policy: Policy, input: bigint) {
  if (policy.fund || policy.spend) return { kind: 'reserved' } as const
  const amount = input + policy.mintFee
  if (input <= 0n || policy.prior + amount + policy.transferFee > PILOT_CAP)
    return refused('The transfer would exceed the pilot limit including fees.')
  return { kind: 'fund', amount } as const
}

export type TransferEstimate = {
  balance: bigint
  estimate: bigint
  nonce: number
  pendingNonce: number
}

/** The first pilot transfer must fit the customer's balance and the entire reserved budget. */
export function permitsTransfer(policy: Policy, amount: bigint, source: TransferEstimate) {
  return (
    !policy.fund &&
    !policy.spend &&
    source.nonce === 0 &&
    source.pendingNonce === 0 &&
    source.estimate > 0n &&
    source.estimate <= policy.transferFee &&
    amount > policy.mintFee &&
    amount + policy.transferFee + policy.prior <= PILOT_CAP &&
    amount + policy.transferFee + KEEP_ALIVE <= source.balance
  )
}

// A finalized conversion may satisfy the requested spend after a restart. A
// missing response never makes the original operation safe to send again.
export function decide(input: PurchaseInput): Decision {
  const { request, policy, position, evidence, conversion, deposit, spent, free, spendFee } = input
  if (Object.values(evidence).includes('unknown')) return { kind: 'pending' }
  if (Object.values(evidence).includes('failed'))
    return refused('A previous payment needs review. Do not repeat it.')
  if (spent !== 0n || policy.spend || evidence.spend !== 'none')
    return refused('This pilot payment has already been used.')
  if (deposit > 0n && deposit < TRIAL_PAYMENT)
    return refused('Partial deposit. This purchase needs 1 deposited Gamma. Do not mix with TAO.')
  if (!policy.fund) {
    if (request.kind !== 'spend')
      return refused(
        deposit
          ? 'Use cia credits buy --gamma 1 for your deposit.'
          : 'Run cia wallet topup --asset tao first.'
      )
    if (!deposit) return refused('No deposited Gamma. Check cia wallet topup --asset gamma.')
    if (
      policy.mint ||
      evidence.fund !== 'none' ||
      evidence.mint !== 'none' ||
      conversion ||
      spendFee !== 0n ||
      request.amount !== TRIAL_PAYMENT ||
      deposit < TRIAL_PAYMENT
    )
      return refused('Cannot verify the direct Gamma payment.')
    return {
      kind: 'review',
      position,
      policy,
      deposit,
      conversion: null,
      spend: TRIAL_PAYMENT,
      change: deposit - TRIAL_PAYMENT,
    }
  }
  if (
    evidence.fund !== 'final' ||
    deposit < 0n ||
    free < 0n ||
    free > BigInt(policy.fund.amount) ||
    spendFee !== 0n
  )
    return refused('Cannot verify funding and fees.')
  const spend = request.kind === 'mint' ? 0n : request.amount
  if (request.kind !== 'mint' && spend !== TRIAL_PAYMENT)
    return refused('This trial allows one $1.00 credit purchase.')
  if (request.kind === 'spend' && deposit < spend)
    return refused('Insufficient deposited Gamma. No TAO was converted.')
  const needsMint = request.kind === 'mint' || deposit < spend
  if (needsMint) {
    if (deposit !== 0n || policy.mint || evidence.mint !== 'none' || !conversion) {
      return refused('Cannot start another conversion. Check cia credits status.')
    }
    const { input: cost, output, minimum, fee } = conversion
    if (request.kind === 'mint' && minimum < TRIAL_PAYMENT)
      return refused('This trial allows one conversion. It must cover at least 1 Gamma.')
    if (
      cost <= 0n ||
      fee <= 0n ||
      fee + KEEP_ALIVE > policy.mintFee ||
      free !== BigInt(policy.fund.amount) ||
      cost + policy.mintFee > free ||
      minimum < MINIMUM_MINT ||
      output < minimum ||
      (request.kind === 'mint' ? cost !== request.input : minimum !== spend - deposit)
    ) {
      return refused('The conversion no longer meets the approved amount or fee limit.')
    }
  } else if (conversion || !policy.mint?.call_hash || evidence.mint !== 'final') {
    return refused('Cannot match the deposit to the confirmed purchase.')
  }
  return {
    kind: 'review',
    position,
    policy,
    deposit,
    conversion,
    spend,
    change: deposit + (conversion?.output ?? 0n) - spend,
  }
}

export function formatReview(review: Review, until?: number) {
  const { conversion, spend, change, deposit, policy, position } = review
  return [
    'Chain Insights · Finney subnet 134',
    'Publisher            ' + CURRENT_PUBLISHER,
    'Wallet               ' + policy.owner,
    'Finalized block      ' + position.height,
    ...(until ? ['Review expires       ' + new Date(until).toLocaleTimeString()] : []),
    ...(policy.fund
      ? [
          'Pilot maximum        ' +
            decimal(policy.prior + policy.transferFee + BigInt(policy.fund.amount)) +
            ' of ' +
            decimal(PILOT_CAP) +
            ' TAO',
          'Prior commitments    ' + decimal(policy.prior) + ' TAO',
          'Phone fee limit      ' + decimal(policy.transferFee) + ' TAO',
        ]
      : ['Funding              Existing Gamma deposit']),
    '',
    'Deposited Gamma      ' + decimal(deposit),
    ...(conversion
      ? [
          'Buy Gamma            ' + decimal(conversion.input) + ' TAO',
          'Estimated output     ' + decimal(conversion.output) + ' Gamma',
          'Minimum output       ' + decimal(conversion.minimum) + ' Gamma',
          'Estimated fee        ' + decimal(conversion.fee) + ' TAO',
          'Fee reserve          ' + decimal(policy.mintFee) + ' TAO',
          'Estimated total      ' + decimal(conversion.input + conversion.fee) + ' TAO',
        ]
      : ['TAO to convert       None']),
    ...(spend ? ['Price                $1.00 per Gamma', 'Service spend fee    0 TAO'] : []),
    'Pay Chain Insights   ' + decimal(spend) + ' Gamma',
    'Query credit         ' + (spend ? '$1.00' : '$0.00'),
    'Expected change      ' + decimal(change) + ' Gamma',
    '',
    ...(conversion ? ['Converting TAO to Gamma is final.'] : []),
    spend ? FINAL_SPEND_WARNING : 'Your Gamma stays in your deposit. This adds no query credit.',
  ].join('\n')
}

export function gammaInstructions(
  wallet: WalletAddresses,
  policy: Policy,
  state: { deposit: bigint; unallocated: bigint; payerNonce: number },
  estimate: bigint
) {
  if (policy.spend || policy.fund || state.payerNonce)
    throw new GammaError('An order already exists. Run cia credits status. Do not send funds.')
  if (state.deposit >= TRIAL_PAYMENT)
    throw new GammaError('Already deposited. Run cia credits buy --gamma 1. Do not send more.')
  if (state.deposit || state.unallocated)
    throw new GammaError(
      'Partial deposit or unallocated Gamma. Check cia wallet balance. Do not transfer again.'
    )
  if (estimate < 0n || estimate > policy.transferFee || estimate + policy.prior > PILOT_CAP)
    throw new GammaError('Cannot confirm a transfer within the fee limit. Do not transfer.')
  return [
    'Finney subnet 134 · 1 Gamma',
    'Destination coldkey  ' + wallet.owner,
    'Destination hotkey   ' + wallet.payer,
    'Transfer estimate    ' + decimal(estimate) + ' TAO',
    'Transfer fee limit   ' + decimal(policy.transferFee) + ' TAO',
    'Service spend fee    0 TAO',
    '',
    'Check both addresses. Omitting the hotkey leaves Gamma unallocated and may cost TAO to allocate.',
    'Use your external wallet. Stop if the fee is unknown or exceeds the limit. Sign once.',
    '',
    'btcli gamma transfer --netuid 134 --dest-coldkey ' +
      wallet.owner +
      ' --destination-hotkey ' +
      wallet.payer +
      ' --amount-gamma 1 --network finney',
    '',
    'A transfer buys no credit. Check cia wallet balance for 1 deposited Gamma.',
    'Then run cia credits buy --gamma 1 to review the $1.00 purchase.',
  ].join('\n')
}
