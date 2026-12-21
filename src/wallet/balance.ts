import type { balanceReport } from '../gamma/balance.js'
import { GammaError } from '../gamma/identity.js'

type Base = Readonly<{ address: string; usdc: string; gas_eth?: string }>
type Native = Readonly<{
  wallet_address: string
  tao: string
  unallocated_gamma?: string
  deposit_gamma: string
  finalized_height: number
}>
type Report = ReturnType<typeof balanceReport>

// Only this address can receive the customer's TAO. The signer is internal.
export function topupInfo(receivingAddress: string) {
  return { network: 'finney', asset: 'tao', wallet_address: receivingAddress }
}

// Undefined means the customer has no such account or did not select it.
// Null means the read failed. Neither ever means a zero balance.
export function walletSummary(
  base: Base | null | undefined,
  native: Native | null | undefined,
  service: Report | null | undefined,
  payer?: string
) {
  if (service?.local && (!payer || service.hotkey !== payer))
    throw new GammaError('This session belongs to a different wallet. Run cia logout.')
  if (service && !service.local && payer)
    throw new GammaError('An external account is selected. Run cia logout before changing wallets.')
  const credit = service
    ? {
        status: service.queries_enabled ? 'active' : 'paused',
        remaining_usd: service.remaining_usd,
        held_usd: service.held_usd,
        used_usd: service.used_usd,
        credited_usd: service.credited_usd,
        pending_gamma: service.pending_gamma,
        finalized_height: service.finalized_height,
        withdrawable: false,
      }
    : service === null
      ? { status: 'unavailable' }
      : payer
        ? { status: 'signed-out' }
        : undefined
  return { base, bittensor: native, credit }
}

export function formatWallet(view: ReturnType<typeof walletSummary>) {
  const { base, bittensor, credit } = view
  const lines = ['Chain Insights  ·  Wallet balance']
  if (base) {
    lines.push(
      '',
      'Base',
      '  Wallet      ' + base.address,
      '  Balance     ' + (base.usdc === 'unknown' ? 'Unavailable' : base.usdc + ' USDC')
    )
    if (base.gas_eth !== undefined)
      lines.push(
        '  Gas         ' + (base.gas_eth === 'unknown' ? 'Unavailable' : base.gas_eth + ' ETH')
      )
  } else if (base === null) lines.push('', 'Base        Unavailable')
  if (bittensor) {
    lines.push(
      '',
      'Bittensor',
      '  Wallet      ' + bittensor.wallet_address,
      '  Balance     ' + bittensor.tao + ' TAO',
      '  Deposit     ' + bittensor.deposit_gamma + ' Gamma',
      ...(bittensor.unallocated_gamma !== undefined
        ? ['  Unallocated ' + bittensor.unallocated_gamma + ' Gamma (cannot spend)']
        : [])
    )
  } else if (bittensor === null) lines.push('', 'Bittensor   Unavailable')
  if (credit?.remaining_usd !== undefined) {
    lines.push(
      '',
      'Prepaid query credit',
      '  Available   $' + credit.remaining_usd,
      '  Held        $' + credit.held_usd,
      '  Used        $' + credit.used_usd,
      '  Credited    $' + credit.credited_usd,
      '  Pending     ' +
        (credit.pending_gamma === null ? 'Unavailable' : credit.pending_gamma + ' Gamma')
    )
    if (credit.status === 'paused') lines.push('  Queries are paused.')
  } else if (credit?.status === 'unavailable') {
    lines.push('', 'Prepaid query credit  ·  Unavailable')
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
