import { screen } from '../lib/screen.js'
import { dollars, nano } from '../gamma/service.js'
import type { CreditRead } from '../gamma/session.js'

type Base = Readonly<{ address: string; usdc: string; gas_eth?: string }>
type Credit = Readonly<{
  status: 'active' | 'paused'
  remaining_usd: string
  held_usd: string
  used_usd: string
  credited_usd: string
  pending_gamma: string | null
  withdrawable: false
  selected: boolean
}>
type Native = Readonly<{
  wallet_address: string
  tao: string
  gamma: string
  finalized_height: number
}>

// Only this address can receive the customer's TAO. The signer is internal.
export function topupInfo(receivingAddress: string) {
  return { network: 'finney', asset: 'tao', wallet_address: receivingAddress }
}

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
            }
          : { status: service.code === 'no_payment_yet' ? ('none' as const) : ('unavailable' as const) }
  return { base, bittensor: native, credit }
}

export function formatWallet(view: ReturnType<typeof walletSummary>) {
  const { base, bittensor, credit } = view
  const lines = [screen.title('Wallet balance')]
  if (base) {
    lines.push(
      '',
      'Base',
      screen.row('Wallet', base.address),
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
      screen.row('TAO', bittensor.tao + ' TAO'),
      screen.row('Gamma', bittensor.gamma + ' Gamma')
    )
  } else if (bittensor === null) lines.push('', 'Bittensor', screen.row('TAO', 'Unavailable'))
  if (credit && 'remaining_usd' in credit) {
    lines.push(
      '',
      'Prepaid query credit',
      screen.row('Available', dollars(credit.remaining_usd)),
      screen.row('Held', dollars(credit.held_usd)),
      screen.row('Used', dollars(credit.used_usd)),
      screen.row('Credited', dollars(credit.credited_usd))
    )
    if (credit.pending_gamma !== null && credit.pending_gamma !== '0.00')
      lines.push(screen.row('Pending', credit.pending_gamma + ' Gamma'))
    if (credit.status === 'paused') lines.push('Prepaid queries are paused for this wallet.')
    else if (!credit.selected && nano(credit.remaining_usd) > 0n)
      lines.push('This device does not use it now. Run `cia credits use`.')
  } else if (credit?.status === 'none') {
    lines.push('', 'Prepaid query credit', screen.row('Available', '$0.00, no payment yet'))
  } else if (credit?.status === 'unavailable') {
    lines.push('', 'Prepaid query credit', 'Unavailable now. Check it with `cia credits status`.')
  }
  return lines.join('\n')
}

export function gammaTopupInfo(wallet: { owner: string; payer: string }) {
  return {
    network: 'finney',
    netuid: 134,
    asset: 'gamma',
    verified: false,
    warning:
      'Do not send funds. Run cia wallet topup --asset gamma interactively to verify the deposit and fee.',
    destination_coldkey: wallet.owner,
    destination_hotkey: wallet.payer,
  }
}
