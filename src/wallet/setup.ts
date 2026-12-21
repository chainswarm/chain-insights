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
import { newSpendingWallet, recoverFromPhrase, spendingWallet } from './recovery.js'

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

async function restore(legacy: boolean) {
  if (legacy) return recoverFromPhrase(await askPhrase())
  const { payment, gamma } = await askKeys()
  return spendingWallet(payment, gamma)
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
    const next = restoring ? await restore(intent === 'legacy') : await newSpendingWallet()
    if (restoring) {
      process.stderr.write(
        'Keys are stored unencrypted in ~/.chain-insights/wallet.json.\nKeep only what you are willing to spend.\n'
      )
      if (!(await confirmRestore(next.address, next.gamma.owner)))
        throw new GammaError('Cancelled. No wallet was restored.')
    } else {
      await showPrivateKeys(next.paymentKey, next.gamma.key)
    }
    await publishWallet(next, state)
    return state.payment
  })
  console.log(restoring ? 'Spending wallet restored.' : 'Spending wallet created.')
  if (replaced) console.log('Previous wallet saved next to ~/.chain-insights/wallet.json.')
  console.log('Keep only what you are willing to spend. Your local wallet is unencrypted.')
  await linkAfterWalletSaved()
  console.log('Next: cia wallet balance')
}
