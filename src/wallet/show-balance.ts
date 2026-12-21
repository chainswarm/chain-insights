import { loadConfig } from '../config/index.js'
import { GammaError, isWalletEndpoint } from '../gamma/identity.js'
import { readCredit, type CreditRead } from '../gamma/session.js'
import { readWallet } from '../gamma/wallet/files.js'
import type { NativeWallet, WalletAddresses } from '../gamma/wallet/vault.js'
import { formatWallet, walletSummary } from './balance.js'
import { retryAllowanceSetup } from './free-key-link.js'
import { isWalletConfigured } from './index.js'
import { getWalletBalanceResult } from './tools.js'

async function readBittensor(wallet: WalletAddresses) {
  const { snapshot, withFinney } = await import('../gamma/wallet/chain.js')
  const { gamma, tao } = await import('../gamma/wallet/plan.js')
  const { view } = await withFinney((api) => snapshot(api, wallet))
  const deposit = view.slot?.owner === wallet.owner ? view.slot.balance : 0n
  return {
    wallet_address: wallet.owner,
    tao: tao(view.tao).replace(/ TAO$/, ''),
    gamma: gamma(view.loose + deposit).replace(/ Gamma$/, ''),
    finalized_height: view.height,
  }
}

async function credit(native: NativeWallet): Promise<CreditRead | null> {
  const { graphMcpEndpoint: endpoint } = await loadConfig()
  if (!isWalletEndpoint(endpoint)) return null
  const { unlockLocal } = await import('../gamma/wallet/keychain.js')
  return readCredit(endpoint, native, await unlockLocal(native))
}

// A balance read never changes the payment method, never pays and never asks a question.
export async function showWalletBalance(options: { asset?: 'usdc' | 'tao'; json?: boolean }) {
  const { asset, json } = options
  const includeBase = asset !== 'tao' && (await isWalletConfigured())
  if (includeBase) await retryAllowanceSetup()
  const native = asset === 'usdc' ? null : await readWallet().catch(() => null)
  const wallet = native ? { owner: native.owner.address, payer: native.payer.address } : undefined
  if (!includeBase && !wallet)
    throw new GammaError('Wallet not configured. Run `cia wallet create` or `cia wallet restore`.')
  const [base, funds, report] = await Promise.all([
    includeBase ? getWalletBalanceResult().catch(() => null) : undefined,
    wallet ? readBittensor(wallet).catch(() => null) : undefined,
    native ? credit(native).catch(() => null) : undefined,
  ])
  const b = base?.facts.wallet
  const view = walletSummary(
    b
      ? { address: b.address, usdc: b.token_balance, gas_eth: b.gas_balance }
      : base === null
        ? null
        : undefined,
    funds,
    report
  )
  console.log(json ? JSON.stringify(view, null, 2) : formatWallet(view))
}
