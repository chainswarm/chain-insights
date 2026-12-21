import { GammaError } from '../gamma/identity.js'
import {
  paymentFile,
  preparePrivateSettings,
  publishWallet,
  readWallet,
  withOrderLock,
  withWalletChange,
} from '../gamma/wallet/files.js'
import {
  askKeys,
  askPhrase,
  askReplacement,
  confirmRestore,
  requireTerminal,
  showPrivateKeys,
} from '../gamma/wallet/prompt.js'
import { linkAfterWalletSaved } from './free-key-link.js'
import { assertStoredWalletReplaceable, decryptKey, storedWalletKeyIsPublic } from './index.js'
import { newSpendingWallet, recoverFromPhrase, walletFromKeys } from './recovery.js'

type Intent = 'create' | 'replace' | 'restore' | 'legacy'

export function decideSetup(payment: boolean, native: boolean, answer?: string) {
  if (!payment && !native) return 'create'
  if (answer === undefined) return 'ask'
  return answer === 'REPLACE' ? 'replace' : 'keep'
}

export async function showBackup() {
  requireTerminal()
  await preparePrivateSettings()
  return withOrderLock(async () => {
    const file = await paymentFile()
    const legacy =
      'For an earlier Gamma wallet, keep its original backup or use cia wallet backup --asset tao --out <file>.'
    if (!file) {
      if (await readWallet()) throw new GammaError(legacy)
      throw new GammaError('No wallet found. Run cia wallet create.')
    }
    const gamma = file.kind === 'local' && 'gamma' in file.data ? file.data.gamma.key : undefined
    const payment = file.kind === 'local' ? file.data.paymentKey : await decryptKey()
    await showPrivateKeys(payment, gamma, true, file.kind === 'legacy')
    if (!gamma && (await readWallet())) console.log(legacy)
  })
}

async function restoreKeys() {
  const { payment, gamma } = await askKeys()
  const current = gamma ? null : await paymentFile()
  const wallet = await walletFromKeys(
    payment,
    gamma,
    current?.kind === 'local' ? current.data : undefined
  )
  return { wallet, paymentOnly: gamma === '' }
}

export async function setupWallet(intent: Intent) {
  if (intent === 'create' && !process.stdin.isTTY && (await storedWalletKeyIsPublic()))
    throw new GammaError(
      'This wallet key is public. Run cia wallet create --replace in an interactive terminal.'
    )
  requireTerminal()
  const restoring = intent === 'restore' || intent === 'legacy'
  const replaced = await withWalletChange(async (state) => {
    if (intent === 'replace') {
      try {
        await assertStoredWalletReplaceable()
      } catch {
        throw new GammaError(
          'Use cia wallet create. The --replace option only replaces a publicly known key.'
        )
      }
    }
    const plan = decideSetup(state.payment, state.native)
    if (plan === 'ask') {
      if (decideSetup(state.payment, state.native, await askReplacement()) !== 'replace')
        throw new GammaError('Cancelled. Your current wallet is unchanged.')
    }
    if (restoring) {
      const { wallet, paymentOnly } =
        intent === 'legacy'
          ? { wallet: await recoverFromPhrase(await askPhrase()), paymentOnly: false }
          : await restoreKeys()
      process.stderr.write(
        'Keys are stored unencrypted in ~/.chain-insights/wallet.json.\nKeep only what you are willing to spend.\n'
      )
      if (
        !(await confirmRestore(
          wallet.address,
          'gamma' in wallet ? wallet.gamma.owner : undefined,
          paymentOnly
        ))
      )
        throw new GammaError('Cancelled. No wallet was restored.')
      await publishWallet(wallet, state)
    } else {
      const next = await newSpendingWallet()
      await showPrivateKeys(next.paymentKey, next.gamma.key)
      await publishWallet(next, state)
    }
    return state.payment
  })
  console.log(restoring ? 'Spending wallet restored.' : 'Spending wallet created.')
  if (replaced) console.log('Previous wallet saved next to ~/.chain-insights/wallet.json.')
  console.log('Keep only what you are willing to spend. Your local wallet is unencrypted.')
  await linkAfterWalletSaved()
  console.log('Next: cia wallet balance')
}
