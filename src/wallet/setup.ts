import { lstat } from 'node:fs/promises'
import { GammaError } from '../gamma/identity.js'
import {
  activate,
  preparePrivateSettings,
  readWallet,
  withOrderLock,
} from '../gamma/wallet/files.js'
import { deviceId, deviceSecret, store, unlockLocal } from '../gamma/wallet/keychain.js'
import { askPhrase, confirmPhrase, requireTerminal } from '../gamma/wallet/prompt.js'
import { linkAfterWalletSaved } from './free-key-link.js'
import {
  assertStoredWalletReplaceable,
  decryptKey,
  isWalletConfigured,
  setWalletPrivateKey,
  storedWalletKeyIsPublic,
  walletAddressFromPrivateKey,
  walletPath,
} from './index.js'
import { createPhrase, recoverFromPhrase } from './recovery.js'

type Intent = 'create' | 'replace' | 'restore'
type Account = 'missing' | 'same' | 'different'
type Setup =
  { kind: 'blocked'; message: string } | { kind: 'activate'; keep: 'evm' | 'bittensor' | 'none' }

export function decideSetup(intent: Intent, evm: Account, native: Account): Setup {
  if (intent === 'restore' && (evm === 'different' || native === 'different'))
    return { kind: 'blocked', message: 'A different wallet is present. No account was replaced.' }
  if (intent !== 'replace' && evm !== 'missing' && native !== 'missing')
    return {
      kind: 'blocked',
      message:
        'Your CIA wallet is already set up. Run cia wallet address or cia wallet address --asset tao.',
    }
  return {
    kind: 'activate',
    keep:
      evm !== 'missing' && intent !== 'replace'
        ? 'evm'
        : native !== 'missing'
          ? 'bittensor'
          : 'none',
  }
}

async function currentEvm() {
  if (!(await isWalletConfigured())) return null
  const file = await lstat(walletPath())
  if (
    !file.isFile() ||
    file.nlink !== 1 ||
    file.size > 16384 ||
    (typeof process.getuid === 'function' && file.uid !== process.getuid())
  )
    throw new GammaError('Check your wallet file. No account was changed.')
  return walletAddressFromPrivateKey(await decryptKey())
}

export async function setupWallet(intent: Intent) {
  if (intent === 'replace') await assertStoredWalletReplaceable()
  else if (await storedWalletKeyIsPublic())
    throw new GammaError('This wallet key is public. Run cia wallet create --replace.')
  requireTerminal()
  await preparePrivateSettings()
  const result = await withOrderLock(async (pending) => {
    if (pending) throw new GammaError('Check cia credits status before changing a wallet.')
    const evm = await currentEvm()
    const native = await readWallet()
    if (evm && native && intent !== 'replace')
      throw new GammaError(
        'Your CIA wallet is already set up. Run cia wallet address or cia wallet address --asset tao.'
      )
    if (native) await unlockLocal(native)
    const phrase = intent === 'restore' ? await askPhrase() : createPhrase()
    const next = await recoverFromPhrase(phrase)
    const address = walletAddressFromPrivateKey(next.evm)
    const plan = decideSetup(
      intent,
      !evm ? 'missing' : evm === address ? 'same' : 'different',
      !native
        ? 'missing'
        : native.owner.address === next.wallet.owner.address &&
            native.payer.address === next.wallet.payer.address
          ? 'same'
          : 'different'
    )
    if (plan.kind === 'blocked') throw new GammaError(plan.message)
    const id = deviceId(next.wallet)
    if ((await deviceSecret(id)) !== null)
      throw new GammaError('Cannot reserve a new wallet. Try again.')
    if (intent !== 'restore') await confirmPhrase(phrase, plan.keep)
    if (
      (await currentEvm()) !== evm ||
      (await readWallet())?.owner.address !== native?.owner.address
    )
      throw new GammaError('Wallet changed during setup. No account was replaced.')
    await store(next.wallet, next.code)
    // An interrupted install can be finished by restoring the same phrase.
    if (plan.keep !== 'evm') {
      if (intent === 'replace') await assertStoredWalletReplaceable()
      await setWalletPrivateKey(next.evm, {
        force: intent === 'replace',
        device: { id, secret: next.code },
      })
      if ((await currentEvm()) !== address)
        throw new GammaError('Check the EVM address. Keep the recovery phrase.')
    }
    if (!native) await activate(next.wallet, next.code)
    return {
      evm: plan.keep === 'evm' ? evm : address,
      tao: (native ?? next.wallet).owner.address,
      link: plan.keep !== 'evm',
      kept: plan.keep,
    }
  })
  console.log(
    [
      intent === 'restore' ? 'Wallet restored.' : 'Wallet created.',
      '',
      'EVM          ' + result.evm,
      'Bittensor    ' + result.tao,
      '',
    ].join('\n')
  )
  if (intent !== 'restore' && result.kept !== 'none')
    console.log(
      'Your existing ' +
        (result.kept === 'evm' ? 'EVM' : 'Bittensor') +
        ' account still uses its original backup.'
    )
  if (result.link) await linkAfterWalletSaved()
  console.log('Base USDC    cia wallet topup')
  console.log('TAO          cia wallet topup --asset tao')
}
