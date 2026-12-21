import { loadConfig } from '../config/index.js'
import { formatBalance, gammaBalance, publicBalance } from '../gamma/balance.js'
import { GammaError } from '../gamma/identity.js'
import { readSelection } from '../gamma/storage.js'
import { readWallet } from '../gamma/wallet/files.js'
import type { WalletAddresses } from '../gamma/wallet/vault.js'
import { formatWallet, walletSummary } from './balance.js'
import { isWalletConfigured } from './index.js'
import { formatWalletBalanceResult, getWalletBalanceResult } from './tools.js'

async function readBittensor(wallet: WalletAddresses) {
  const { snapshot, withFinney } = await import('../gamma/wallet/finney.js')
  const { decimal } = await import('../gamma/wallet/purchase.js')
  const s = await withFinney(async (api) => (await snapshot(api, wallet)).state)
  return {
    wallet_address: wallet.owner,
    tao: decimal(s.free),
    deposit_gamma: decimal(s.deposit),
    finalized_height: s.height,
  }
}

async function readCredit() {
  if (!(await readSelection())) return undefined
  return gammaBalance((await loadConfig()).graphMcpEndpoint)
}

// Reads are independent. Never authorize a new session or reserve a payment here.
export async function showWalletBalance(options: { asset?: 'usdc' | 'tao'; json?: boolean }) {
  const { asset, json } = options
  const includeBase = asset !== 'tao' && (await isWalletConfigured())
  const native = asset === 'usdc' ? null : await readWallet()
  const wallet = native ? { owner: native.owner.address, payer: native.payer.address } : undefined
  const [base, funds, report] = await Promise.all([
    includeBase ? getWalletBalanceResult().catch(() => null) : undefined,
    wallet ? readBittensor(wallet).catch(() => null) : undefined,
    asset !== 'usdc' ? readCredit().catch(() => null) : undefined,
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
