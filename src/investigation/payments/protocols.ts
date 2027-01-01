import type { CrossingSend } from './crossings.js'
import { paymentNetworks, type EvmNetwork } from './networks.js'
import type { LedgerNetwork, TracePayment } from './types.js'

// Readers authenticate each protocol event, including its contract, assets
// and order. Registering a network alone cannot add a bridge route.
type BridgeRoute = {
  from: EvmNetwork
  to: EvmNetwork | 'base'
  protocol: string
}
const bridges: BridgeRoute[] = [
  { from: 'ethereum', to: 'robinhood', protocol: 'across' },
  { from: 'robinhood', to: 'ethereum', protocol: 'across' },
  { from: 'bittensor_evm', to: 'base', protocol: 'ccip' },
  { from: 'bittensor_evm', to: 'robinhood', protocol: 'ccip' },
  ...(['robinhood', 'bittensor_evm'] as const).flatMap((network) =>
    (['ccip', 'bridge'] as const).flatMap((protocol) => [
      { from: 'ethereum' as const, to: network, protocol },
      { from: network, to: 'ethereum' as const, protocol },
    ])
  ),
]
const native = (network: LedgerNetwork) => network !== 'base' && paymentNetworks[network]?.native

export function verifiedRoute(send: CrossingSend, input: TracePayment, refundRaw: bigint) {
  const { asset: a } = input
  const b = send.outputAsset
  if (a.rawUnits || b.rawUnits) return false
  const origin = a.network
  const destination = b.network
  const { protocol, kind } = send
  if (!Number.isInteger(b.decimals) || b.decimals < 0 || b.decimals > 255) return false
  if (kind === 'bridge') {
    if (!bridges.some((r) => r.from === origin && r.to === destination && r.protocol === protocol))
      return false
    // A quoted conversion authenticates its net amount in destination units.
    if (!send.amountBasis) return true
  } else if (kind === 'handover') {
    const from = native(origin),
      to = native(destination)
    if (
      protocol !== 'handover' ||
      !from ||
      !to ||
      !(
        (origin === 'bittensor' && destination === 'bittensor_evm') ||
        (origin === 'bittensor_evm' && destination === 'bittensor')
      ) ||
      a.contract !== 'native' ||
      b.contract !== 'native' ||
      a.decimals !== from.decimals ||
      b.decimals !== to.decimals
    )
      return false
  } else {
    if (
      origin === 'base' ||
      paymentNetworks[origin]?.family !== 'evm' ||
      origin !== destination ||
      a.contract === b.contract
    )
      return false
    if (kind === 'swap') return protocol === 'swap' && !send.amountBasis
    if ((kind !== 'wrap' && kind !== 'unwrap') || (protocol !== 'wrap' && protocol !== kind))
      return false
    const wrapping = a.contract === 'native'
    const [coin, token] = wrapping ? [a, b] : [b, a]
    // The original native reader names the verified token on its wrap
    // event. Other readers must supply their configured contract explicitly.
    const legacy = wrapping && origin === 'bittensor_evm' && kind === 'wrap' && input.key[3] === 0
    if (
      (kind === 'wrap') !== wrapping ||
      coin.contract !== 'native' ||
      coin.decimals !== paymentNetworks[origin].native.decimals ||
      (send.wrappedContract === undefined ? !legacy : token.contract !== send.wrappedContract) ||
      token.contract === 'native'
    )
      return false
  }
  return (
    (BigInt(input.raw) - refundRaw) * 10n ** BigInt(b.decimals) ===
    (BigInt(send.deliveredRaw) + BigInt(send.feeRaw)) * 10n ** BigInt(a.decimals)
  )
}
