import { toHex } from 'viem'
import { randomBytes } from 'node:crypto'
import { GammaError } from '../gamma/identity.js'
import {
  paymentFile,
  preparePrivateSettings,
  publishWallet,
  readWallet,
  withWalletChange,
  withWalletLock,
} from '../gamma/wallet/files.js'
import {
  askKeys,
  askPhrase,
  confirmAddresses,
  confirmReplacement,
  requireTerminal,
  showPrivateKeys,
} from '../gamma/wallet/prompt.js'
import { screen } from '../lib/screen.js'
import { linkAfterWalletSaved } from './free-key-link.js'
import { assertStoredWalletReplaceable, decryptKey, storedWalletKeyIsPublic } from './index.js'
import { newSpendingWallet, recoverFromPhrase, spendingWallet, walletFromKeys, type WalletFile } from './recovery.js'

type Intent = 'create' | 'replace' | 'restore' | 'legacy'

/** `add`: a Base-only wallet gets a Bittensor key; its Base key and address stay. */
export function decideSetup(payment: boolean, bittensor: boolean, intent: Intent) {
  const native = bittensor
  if (intent === 'restore' || intent === 'legacy') return payment || native ? 'replace' : 'new'
  if (!payment && !native) return 'new'
  if (intent === 'create' && payment && !native) return 'add'
  return 'replace'
}

export async function showBackup() {
  requireTerminal()
  await preparePrivateSettings()
  return withWalletLock(async () => {
    const file = await paymentFile()
    const legacy =
      'For an earlier Bittensor wallet, keep its original backup or run `cia wallet backup --asset tao --out <file>`.'
    if (!file) {
      if (await readWallet()) throw new GammaError(legacy)
      throw new GammaError('Wallet not configured. Run `cia wallet create` or `cia wallet restore`.')
    }
    const bittensor = file.kind === 'local' && 'gamma' in file.data ? file.data.gamma.key : undefined
    const base = file.kind === 'local' ? file.data.paymentKey : await decryptKey()
    await showPrivateKeys({ base, bittensor }, file.kind === 'legacy' ? 'legacy' : 'existing')
    if (!bittensor && (await readWallet())) console.log(legacy)
  })
}

function addresses(wallet: WalletFile) {
  return [
    screen.row('Base', wallet.address),
    ...('gamma' in wallet ? [screen.row('Bittensor', screen.coldkey(wallet.gamma.owner))] : []),
  ]
}

async function restored(intent: 'restore' | 'legacy'): Promise<WalletFile> {
  if (intent === 'legacy') return recoverFromPhrase(await askPhrase())
  const { payment, gamma } = await askKeys()
  const current = gamma ? null : await paymentFile()
  return walletFromKeys(payment, gamma, current?.kind === 'local' ? current.data : undefined)
}

export async function setupWallet(intent: Intent) {
  if (intent === 'create' && !process.stdin.isTTY && (await storedWalletKeyIsPublic()))
    throw new GammaError('This wallet key is public. Run `cia wallet create --replace` in an interactive terminal.')
  requireTerminal()
  const restoring = intent === 'restore' || intent === 'legacy'
  // Adding the missing Bittensor key keeps the Base key; every other setup can change both.
  const peek = await paymentFile().catch(() => null)
  const adds = intent === 'create' && peek !== null && !(await readWallet().catch(() => null))
  const result = await withWalletChange(adds ? 'kept' : 'changed', async (state) => {
    if (intent === 'replace') {
      try {
        await assertStoredWalletReplaceable()
      } catch {
        throw new GammaError('Use `cia wallet create`. The --replace option only replaces a publicly known key.')
      }
    }
    // The wallet has a Bittensor key when it can be read: in wallet.json or in an earlier file.
    const bittensor = (await readWallet().catch(() => null)) !== null
    const action = decideSetup(state.payment, bittensor, intent)
    if (restoring) {
      const wallet = await restored(intent)
      const next = { base: wallet.address, bittensor: 'gamma' in wallet ? wallet.gamma.owner : undefined }
      if (action === 'replace') await confirmReplacement(next)
      else await confirmAddresses(next.base, next.bittensor)
      await publishWallet(wallet, state)
      return { wallet, action, kind: 'restored' as const }
    }
    if (action === 'add') {
      const current = await paymentFile()
      if (!current) throw new GammaError('Wallet changed during setup. Nothing was replaced.')
      const key = current.kind === 'local' ? current.data.paymentKey : await decryptKey()
      const wallet = await spendingWallet(key, toHex(randomBytes(32)))
      await showPrivateKeys({ bittensor: wallet.gamma.key }, 'fresh')
      await publishWallet(wallet, state)
      return { wallet, action, kind: 'added' as const }
    }
    if (action === 'replace') await confirmReplacement()
    const wallet = await newSpendingWallet()
    await showPrivateKeys({ base: wallet.paymentKey, bittensor: wallet.gamma.key }, 'fresh')
    await publishWallet(wallet, state)
    return { wallet, action, kind: 'created' as const }
  })
  const { wallet, action, kind } = result
  console.log(
    [
      { restored: 'Wallet restored', added: 'Bittensor key added', created: 'Wallet created' }[kind],
      ...addresses(wallet),
      'Keys are stored unencrypted in ~/.chain-insights/wallet.json. Keep only what you are willing to spend.',
      ...(action === 'replace' || action === 'add' ? ['The previous file is saved next to wallet.json.'] : []),
    ].join('\n')
  )
  await linkAfterWalletSaved()
  console.log(
    { restored: 'Next: cia wallet balance', added: 'Next: cia wallet topup --asset tao', created: 'Next: cia wallet topup --asset usdc' }[kind]
  )
}
