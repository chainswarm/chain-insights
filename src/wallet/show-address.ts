import { screen } from '../lib/screen.js'

/** `cia wallet address`: both addresses, or with `--asset` one bare address for a script. */
export async function showWalletAddress(asset?: 'usdc' | 'tao') {
  const { readWallet, requireWallet } = await import('../gamma/wallet/files.js')
  if (asset === 'tao') {
    console.log((await requireWallet()).owner.address)
    return
  }
  const { getWalletAccount } = await import('./tools.js')
  const { isWalletConfigured } = await import('./index.js')
  if (asset === 'usdc') {
    console.log((await getWalletAccount()).address)
    return
  }
  const bittensor = (await readWallet().catch(() => null))?.owner.address
  // An earlier Bittensor file can exist without a Base wallet. No wallet at all is the one known error.
  const base = !bittensor || (await isWalletConfigured()) ? (await getWalletAccount()).address : undefined
  console.log(
    [
      screen.title('Wallet addresses'),
      '',
      screen.row('Base', base ?? 'none'),
      screen.row('Bittensor', bittensor ? screen.coldkey(bittensor) : 'none. Add it with `cia wallet create`.'),
    ].join('\n')
  )
}
