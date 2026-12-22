import { screen } from '../lib/screen.js'
import { BASE_CHAIN_ID, USDC_ADDRESS } from './tools.js'
import { CIA_SYMBOL, CIA_TOKEN_ADDRESS, ROBINHOOD_CHAIN_ID, ROBINHOOD_NETWORK_DISPLAY } from './robinhood.js'
import type { TopupRail } from './mcp-proxy/topup-server.js'

/** The assets a top-up shows an address for: `cia wallet topup --asset` and `cia subscription topup` ($CIA). */
export type TopupAsset = 'usdc' | 'cia' | 'tao' | 'gamma'

export { NO_BITTENSOR_ADDRESS } from '../gamma/wallet/files.js'

const RAIL: Record<TopupAsset, TopupRail> = {
  usdc: 'base-usdc',
  cia: 'robinhood-cia',
  tao: 'bittensor-tao',
  gamma: 'bittensor-gamma',
}

/** What `--json` prints: the facts of the address, and nothing is started. */
export interface TopupFacts {
  wallet_address: string
  network: 'Base' | typeof ROBINHOOD_NETWORK_DISPLAY | 'Bittensor'
  token: 'USDC' | typeof CIA_SYMBOL | 'TAO' | 'Gamma'
  asset: TopupAsset
  chain_id?: number
  token_contract?: string
  gas_token?: 'ETH'
  /** Gamma lives on one subnet. */
  netuid?: 134
}

/** After Ctrl+C every top-up prints the one next step of its rail. */
export const TOPUP_NEXT: Readonly<Record<TopupAsset, string>> = {
  usdc: 'Next: cia wallet balance',
  cia: 'Next: cia subscription buy --days <n>',
  tao: 'Next: cia credits buy --usd <amount>',
  gamma: 'Next: cia credits buy --usd <amount>',
}

export function topupFacts(asset: TopupAsset, address: string): TopupFacts {
  switch (asset) {
    case 'usdc':
      return {
        wallet_address: address,
        network: 'Base',
        token: 'USDC',
        asset,
        chain_id: BASE_CHAIN_ID,
        token_contract: USDC_ADDRESS,
        gas_token: 'ETH',
      }
    case 'cia':
      return {
        wallet_address: address,
        network: ROBINHOOD_NETWORK_DISPLAY,
        token: CIA_SYMBOL,
        asset,
        chain_id: ROBINHOOD_CHAIN_ID,
        token_contract: CIA_TOKEN_ADDRESS,
        gas_token: 'ETH',
      }
    case 'tao':
      return { wallet_address: address, network: 'Bittensor', token: 'TAO', asset }
    case 'gamma':
      return { wallet_address: address, network: 'Bittensor', token: 'Gamma', asset, netuid: 134 }
  }
}

/** The terminal text of every top-up: title, QR, URL, wallet, network, token. */
export function topupText(facts: TopupFacts, url: string, qr: string): string {
  // The same lines in the same order for every rail. Gamma lives on one subnet, and a transfer
  // that names a hotkey lands outside this wallet's reach: its Token row says so.
  return [
    'Chain Insights  ·  ' + facts.token + ' on ' + facts.network,
    '',
    qr,
    'Top-up URL: ' + url,
    'Wallet:     ' + (facts.network === 'Bittensor' ? screen.coldkey(facts.wallet_address) : facts.wallet_address),
    'Network:    ' + facts.network,
    'Token:      ' + (facts.token === 'Gamma' ? 'Gamma, subnet 134 (no hotkey)' : facts.token),
    'Press Ctrl+C to stop the top-up server.',
  ].join('\n')
}

/** The address to show. TAO and Gamma share the Bittensor owner key. */
async function topupWallet(asset: TopupAsset): Promise<{ address: string; payer?: string }> {
  if (asset === 'tao' || asset === 'gamma') {
    // The current wallet file or an older Bittensor file: public addresses only, no passphrase.
    // One text for a missing wallet and one for a wallet without a Bittensor key, as everywhere.
    const { requireWallet } = await import('../gamma/wallet/files.js')
    const wallet = await requireWallet()
    return { address: wallet.owner.address, payer: wallet.payer.address }
  }
  const { assertWalletKeyNotPublic, getWalletAccount } = await import('./tools.js')
  const account = await getWalletAccount()
  assertWalletKeyNotPublic(account)
  // The free-tier key is an identity, never a wallet: it is refused by name.
  const { assertNotThisFreeTierKey } = await import('./free-key.js')
  await assertNotThisFreeTierKey(account.address)
  return { address: account.address }
}

/**
 * Every top-up, all four rails: the address of the local wallet, one page on
 * one localhost port until Ctrl+C. It reads no session, purchase or payment
 * history and changes no payment setting. `--json` prints the facts and exits.
 */
export async function runTopup(
  asset: TopupAsset,
  opts: { open?: boolean; json?: boolean } = {}
): Promise<void> {
  const { address, payer } = await topupWallet(asset)
  const facts = topupFacts(asset, address)
  if (opts.json) {
    console.log(JSON.stringify(facts, null, 2))
    return
  }
  const { startTopupServer } = await import('./mcp-proxy/topup-server.js')
  const { qrTerminalText } = await import('./mcp-proxy/qr.js')
  const url = await startTopupServer(address, RAIL[asset], { payer })
  console.log(topupText(facts, url, qrTerminalText(address, { invert: true })))
  // Ctrl+C ends the page; the last line names the next step of this rail.
  process.once('SIGINT', () => {
    console.log('\n' + TOPUP_NEXT[asset])
    process.exit(0)
  })
  if (opts.open === false) return
  const open = (await import('open')).default
  await open(url).catch(() => console.error('Open the top-up URL above.'))
}
