import { screen } from '../lib/screen.js'
import { dollars, nano, screenCredit, usableUsd } from '../gamma/service.js'
import { amount, creditWaiting, parseExact, usdOfNano, type CreditView } from '../gamma/wallet/plan.js'
import type { CreditRead } from '../gamma/session.js'

type Base = Readonly<{ wallet_address: string; usdc: string; gas_eth?: string }>
type Credit = Readonly<{
  status: 'active' | 'paused'
  remaining_usd: string
  held_usd: string
  used_usd: string
  credited_usd: string
  pending_gamma: string | null
  withdrawable: false
  selected: boolean
  /** What queries can use: the sum over every account of this owner. The screen shows it. */
  usable_usd: string
  /** The rows of the text screen, sums over all accounts. A symbol key: JSON never prints it. */
  [SCREEN]: ReturnType<typeof screenCredit>
}>
const SCREEN = Symbol('screen')
type Native = Readonly<{
  wallet_address: string
  /** Exact decimals, as read. */
  tao: string
  gamma: string
  finalized_height: number
  /** GammaSpent of the payment key, nano: what the service must credit. Not printed in JSON. */
  total?: bigint
}>

// Undefined means the customer has no such account. Null means the read failed. Neither ever
// means a zero balance.
export function walletSummary(
  base: Base | null | undefined,
  native: Native | null | undefined,
  service: CreditRead | null | undefined
) {
  const credit: Credit | { status: 'none' | 'unavailable' } | undefined =
    service === undefined
      ? undefined
      : service === null
        ? { status: 'unavailable' as const }
        : service.kind === 'credit'
          ? {
              status: service.credit.queries_enabled ? ('active' as const) : ('paused' as const),
              remaining_usd: service.credit.remaining_usd,
              held_usd: service.credit.held_usd,
              used_usd: service.credit.used_usd,
              credited_usd: service.credit.credited_usd,
              pending_gamma: service.credit.pending_gamma,
              withdrawable: false as const,
              selected: service.prepaid,
              usable_usd: usableUsd(service.credit),
              [SCREEN]: screenCredit(service.credit),
            }
          : { status: service.code === 'no_payment_yet' ? ('none' as const) : ('unavailable' as const) }
  // A payment that waits for its credit is shown, as in `cia credits status`.
  const view: CreditView =
    service?.kind === 'credit'
      ? { kind: 'credited', credited: nano(service.credit.credited_usd) }
      : service?.kind === 'refused' && service.code === 'no_payment_yet'
        ? { kind: 'none' }
        : { kind: 'unknown' }
  const waiting = native?.total !== undefined && service !== undefined ? creditWaiting(native.total, view) : 0n
  const bittensor = native ? { wallet_address: native.wallet_address, tao: native.tao, gamma: native.gamma, finalized_height: native.finalized_height } : native
  return {
    base,
    bittensor,
    credit: credit && typeof waiting === 'bigint' && waiting > 0n ? { ...credit, waiting_usd: usdOfNano(waiting).slice(1) } : credit,
  }
}

/** `sent`: the block of a payment this device sent and has not cleared; `unknown` when its record cannot be read. */
export function formatWallet(view: ReturnType<typeof walletSummary>, sent: number | 'unknown' | null) {
  const { base, bittensor, credit } = view
  const lines = [screen.title('Wallet balance')]
  if (base) {
    lines.push(
      '',
      'Base',
      screen.row('Wallet', base.wallet_address),
      screen.row('USDC', base.usdc === 'unknown' ? 'Unavailable' : base.usdc + ' USDC')
    )
    if (base.gas_eth !== undefined)
      lines.push(screen.row('Gas', base.gas_eth === 'unknown' ? 'Unavailable' : base.gas_eth + ' ETH'))
  } else if (base === null) lines.push('', 'Base', screen.row('USDC', 'Unavailable'))
  if (bittensor) {
    lines.push(
      '',
      'Bittensor',
      screen.row('Wallet', bittensor.wallet_address),
      screen.row('TAO', amount(parseExact(bittensor.tao)) + ' TAO'),
      screen.row('Gamma', amount(parseExact(bittensor.gamma)) + ' Gamma')
    )
  } else if (bittensor === null) lines.push('', 'Bittensor', screen.row('TAO', 'Unavailable'))
  if (credit && 'remaining_usd' in credit) {
    lines.push(
      '',
      'Prepaid query credit',
      screen.row('Available', dollars(credit[SCREEN].remaining_usd)),
      screen.row('Used', dollars(credit[SCREEN].used_usd)),
      screen.row('Held', dollars(credit[SCREEN].held_usd)),
      screen.row('Credited', dollars(credit[SCREEN].credited_usd))
    )
    if ('waiting_usd' in credit && credit.waiting_usd)
      lines.push(screen.row('Waiting', '$' + credit.waiting_usd + ' paid, not credited yet. This usually takes under a minute.'))
    if (credit.pending_gamma !== null && credit.pending_gamma !== '0.00')
      lines.push(screen.row('Pending', credit.pending_gamma + ' Gamma'))
    if (credit.status === 'paused') lines.push('Prepaid queries are paused for this wallet.')
    else if (!credit.selected && nano(credit.usable_usd) > 0n)
      lines.push('This device does not use it now. Run `cia credits on`.')
  } else if (credit?.status === 'none') {
    lines.push('', 'Prepaid query credit', screen.row('Available', '$0.00' + ('waiting_usd' in credit && credit.waiting_usd ? '' : ', no payment yet')))
    if ('waiting_usd' in credit && credit.waiting_usd)
      lines.push(screen.row('Waiting', '$' + credit.waiting_usd + ' paid, not credited yet. This usually takes under a minute.'))
  } else if (credit?.status === 'unavailable') {
    lines.push('', 'Prepaid query credit', 'Unavailable now. Check it with `cia credits status`.')
  }
  // A payment on its way is never bought twice: `cia credits status` tells what became of it.
  if (typeof sent === 'number') lines.push(screen.row('Payment', 'sent at block ' + sent + '. Do not pay again before you check it.'))
  if (sent !== null) lines.push('', 'Next: cia credits status')
  // TAO or Gamma and no credit left: the one next step.
  const waits = credit && 'waiting_usd' in credit && credit.waiting_usd
  // Credit of the Base key that is left is never a reason to buy.
  const empty = credit?.status === 'none' || (credit?.status === 'active' && nano(credit.usable_usd) === 0n)
  if (sent === null && bittensor && !waits && empty && (parseExact(bittensor.tao) > 0n || parseExact(bittensor.gamma) > 0n))
    lines.push('', 'Next: cia credits buy --usd 1')
  return lines.join('\n')
}
