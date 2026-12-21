import { loadConfig } from '../config/index.js'
import { formatBalance, gammaBalance, publicBalance } from '../gamma/balance.js'
import { GammaError } from '../gamma/identity.js'
import { loginGamma, renewsWallet } from '../gamma/session.js'
import { readSelection } from '../gamma/storage.js'
import { readWallet } from '../gamma/wallet/files.js'
import { isTerminal } from '../gamma/wallet/prompt.js'
import type { NativeWallet, WalletAddresses } from '../gamma/wallet/vault.js'
import { formatWallet, walletSummary } from './balance.js'
import { retryAllowanceSetup } from './free-key-link.js'
import { isWalletConfigured } from './index.js'
import { formatWalletBalanceResult, getWalletBalanceResult } from './tools.js'

async function readBittensor(wallet: WalletAddresses) {
  const { snapshot, withFinney } = await import('../gamma/wallet/finney.js')
  const { decimal } = await import('../gamma/wallet/purchase.js')
  const s = await withFinney(async (api) => (await snapshot(api, wallet)).state)
  return {
    wallet_address: wallet.owner,
    tao: decimal(s.free),
    unallocated_gamma: decimal(s.unallocated),
    deposit_gamma: decimal(s.deposit),
    finalized_height: s.height,
  }
}

async function readCredit(native: NativeWallet | null, interactive: boolean) {
  const state = await readSelection()
  if (!state) return undefined
  const { graphMcpEndpoint: endpoint } = await loadConfig()
  if (interactive && native?.version === 2 && state.kind === 'active') {
    const request = {
      endpoint,
      payer: native.payer.address,
      attempt: state.session.attempt,
      now: Math.floor(Date.now() / 1000),
    }
    if (renewsWallet(state, request)) {
      await loginGamma(endpoint, undefined, () => undefined, {
        data: native,
        passphrase: null,
        renew: request.attempt,
      })
    }
  }
  return gammaBalance(endpoint)
}

// A balance read never selects a payment method, reserves funds or retries a query.
export async function showWalletBalance(options: { asset?: 'usdc' | 'tao'; json?: boolean }) {
  const { asset, json } = options
  const includeBase = asset !== 'tao' && (await isWalletConfigured())
  if (includeBase && !json) await retryAllowanceSetup()
  const native = asset === 'usdc' ? null : await readWallet()
  const wallet = native ? { owner: native.owner.address, payer: native.payer.address } : undefined
  const [base, funds, report] = await Promise.all([
    includeBase ? getWalletBalanceResult().catch(() => null) : undefined,
    wallet ? readBittensor(wallet).catch(() => null) : undefined,
    asset !== 'usdc' ? readCredit(native, !json && isTerminal()).catch(() => null) : undefined,
  ])

  if (!includeBase && !wallet && !report) {
    throw new GammaError(
      report === null ? 'Query credit unavailable.' : 'No wallet found. Run cia wallet create.'
    )
  }
  if (!wallet && report && !report.local) {
    // Older browser accounts can have a deposit with no local Bittensor key.
    const external = publicBalance(report)
    console.log(
      json
        ? JSON.stringify({ base: base?.facts.wallet, gamma: external }, null, 2)
        : [base && formatWalletBalanceResult(base), formatBalance(report)]
            .filter(Boolean)
            .join('\n\n')
    )
    return
  }
  if (!wallet && !report && base && !json && report !== null) {
    console.log(formatWalletBalanceResult(base))
    return
  }
  const b = base?.facts.wallet
  const view = walletSummary(
    b
      ? { address: b.address, usdc: b.token_balance, gas_eth: b.gas_balance }
      : base === null
        ? null
        : undefined,
    funds,
    report,
    wallet?.payer
  )
  if (!b && !funds && !report) throw new GammaError('Wallet balance unavailable. Try again later.')
  console.log(json ? JSON.stringify(view, null, 2) : formatWallet(view))
}
