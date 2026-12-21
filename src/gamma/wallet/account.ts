import type { ApiPromise } from '@polkadot/api'
import { STAGING_GRAPH_MCP_ENDPOINT } from '../../config/mcp-endpoint.js'
import { billionths, gammaBalance } from '../balance.js'
import { readJson } from '../http.js'
import { CURRENT_PUBLISHER, GammaError } from '../identity.js'
import { loginGamma, readGammaAccess } from '../session.js'
import { checkDeviceService } from './device.js'
import type { OrderRecord } from './files.js'
import type { State } from './finney.js'
import { parsePolicy, type Policy } from './purchase.js'
import type { WalletAddresses, NativeWallet } from './vault.js'

export const closed = 'Gamma purchases are unavailable. Do not send funds.'
export const uncertain =
  'Payment not confirmed. Run cia credits status. Do not send another payment.'

export function addresses(data: NativeWallet): WalletAddresses {
  return { owner: data.owner.address, payer: data.payer.address }
}

export function checkEndpoint(endpoint: string) {
  const origin = new URL(STAGING_GRAPH_MCP_ENDPOINT).origin
  if (![origin, origin + '/', origin + '/mcp', origin + '/mcp/'].includes(endpoint))
    throw new GammaError(closed)
  return origin
}

async function current(endpoint: string, wallet: WalletAddresses) {
  checkEndpoint(endpoint)
  const access = await readGammaAccess(endpoint)
  if (access.kind === 'blocked') throw new GammaError(access.message)
  if (access.kind !== 'active') throw new GammaError('Run cia login --gamma to check your credit.')
  if (
    access.session.hotkey !== wallet.payer ||
    access.session.publisher !== CURRENT_PUBLISHER ||
    access.session.method !== 'wallet-v1'
  ) {
    throw new GammaError('A different payment account is selected. Check cia wallet balance.')
  }
  return access
}

/** Device access alone can read order history. It cannot reserve an order. */
export async function connect(endpoint: string, data: NativeWallet, passphrase: string | null) {
  const origin = checkEndpoint(endpoint)
  const wallet = addresses(data)
  const access = await readGammaAccess(endpoint)
  if (access.kind !== 'active') {
    // Fail before changing the payment selection on an unsupported service.
    checkDeviceService(endpoint, await readJson(origin + '/gamma/config'), wallet.payer)
    await loginGamma(endpoint, undefined, () => undefined, { data, passphrase })
  }
  await current(endpoint, wallet)
}

export async function readAccount(
  endpoint: string,
  wallet: WalletAddresses,
  saved: OrderRecord | null
) {
  const access = await current(endpoint, wallet)
  const [policy, report] = await Promise.all([
    readJson(access.session.origin + '/gamma/purchase', {}, access.fetch).then((json) =>
      parsePolicy(json, wallet)
    ),
    gammaBalance(endpoint),
  ])
  if (report.hotkey !== wallet.payer || report.publisher !== CURRENT_PUBLISHER)
    throw new GammaError(closed)
  if (saved) {
    const order = policy[saved.phase]
    if (
      !order ||
      order.terms_digest !== saved.terms_digest ||
      order.call_hash !== saved.call_hash ||
      order.height !== saved.height
    )
      throw new GammaError(uncertain)
  }
  return { policy, report }
}

export function samePolicy(expected: Policy, actual: Policy) {
  if (
    actual.ledger !== expected.ledger ||
    actual.source !== expected.source ||
    actual.owner !== expected.owner ||
    actual.prior !== expected.prior ||
    actual.mintFee !== expected.mintFee ||
    actual.transferFee !== expected.transferFee
  )
    return false
  return (['fund', 'mint', 'spend'] as const).every((phase) => {
    const a = actual[phase],
      e = expected[phase]
    if (!a || !e) return a === e
    return (
      a.phase === e.phase &&
      a.terms_digest === e.terms_digest &&
      a.height === e.height &&
      a.amount === e.amount &&
      a.fee_rao === e.fee_rao &&
      a.call_hash === e.call_hash
    )
  })
}

export async function verifyOffer(
  api: ApiPromise,
  state: State,
  report: Awaited<ReturnType<typeof gammaBalance>>
) {
  if (
    !state.eligible ||
    !report.payment ||
    report.deposit_gamma === null ||
    billionths(report.deposit_gamma) !== state.deposit ||
    billionths(report.credited_usd) !== 0n ||
    state.spent !== 0n ||
    report.finalized_height > state.height ||
    state.height - report.finalized_height > 5 ||
    (await api.rpc.chain.getBlockHash(report.finalized_height)).toHex() !== report.finalized_hash
  ) {
    throw new GammaError(closed)
  }
}
