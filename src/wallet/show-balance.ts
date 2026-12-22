import { loadConfig } from '../config/index.js'
import { GammaError, isWalletEndpoint } from '../gamma/identity.js'
import { readCredit, type CreditRead } from '../gamma/session.js'
import { readRecord, readWallet } from '../gamma/wallet/files.js'
import type { NativeWallet, WalletAddresses } from '../gamma/wallet/vault.js'
import { formatWallet, walletSummary } from './balance.js'
import { retryAllowanceSetup } from './free-key-link.js'
import { isWalletConfigured } from './index.js'
import { getWalletBalanceResult } from './tools.js'

async function readBittensor(wallet: WalletAddresses) {
  const { readFunds, withFinney } = await import('../gamma/wallet/chain.js')
  const { exactAmount } = await import('../gamma/wallet/plan.js')
  const funds = await withFinney((api) => readFunds(api, wallet))
  return {
    wallet_address: wallet.owner,
    tao: exactAmount(funds.tao),
    gamma: exactAmount(funds.loose + funds.deposit),
    finalized_height: funds.height,
    total: funds.total,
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
  if (!includeBase && !wallet) {
    // A wallet file without a Bittensor key gets the one text for that, as everywhere.
    const { requireWallet } = await import('../gamma/wallet/files.js')
    await requireWallet()
  }
  const [base, funds, report] = await Promise.all([
    includeBase ? getWalletBalanceResult().catch(() => null) : undefined,
    wallet ? readBittensor(wallet).catch(() => null) : undefined,
    native ? credit(native).catch(() => null) : undefined,
  ])
  const b = base?.facts.wallet
  const view = walletSummary(
    b
      ? { wallet_address: b.address, usdc: b.token_balance, gas_eth: b.gas_balance }
      : base === null
        ? null
        : undefined,
    funds,
    report
  )
  const sent = wallet
    ? await readRecord(wallet.owner).then((record) => record && record.height, () => 'unknown' as const)
    : null
  console.log(json ? JSON.stringify(view, null, 2) : formatWallet(view, sent))
}
