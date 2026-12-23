import { toHex } from 'viem'
import { randomBytes } from 'node:crypto'
import { GammaError, isWalletEndpoint } from '../gamma/identity.js'
import {
  paymentFile,
  preparePrivateSettings,
  publishWallet,
  readWallet,
  withWalletChange,
  withWalletLock,
} from '../gamma/wallet/files.js'
import {
  askRestore,
  askPhrase,
  confirmAddresses,
  confirmReplacement,
  requireTerminal,
  NOT_SAVED,
  requireOwnTerminal,
  showPrivateKeys,
  showWords,
  terminalIo,
  type Io,
} from '../gamma/wallet/prompt.js'
import { screen } from '../lib/screen.js'
import { withDeadline } from '../gamma/service.js'
import { FAULT, FIRST_JOIN } from '../gamma/wallet/join.js'
import { BACKUP_WAIT_MS, moveJoin, readCreditAndJoin, within } from '../gamma/wallet/join-shell.js'
import { linkAfterWalletSaved } from './free-key-link.js'
import { assertStoredWalletReplaceable, decryptKey, storedWalletKeyIsPublic, walletAddressFromPrivateKey } from './index.js'
import { newPhraseWallet, recoverFromPhrase, spendingWallet, walletFromKeys, walletFromPhrase, type WalletFile } from './recovery.js'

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
  requireOwnTerminal()
  await preparePrivateSettings()
  const shown = await withWalletLock(async () => {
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
    return Boolean(base)
  })
  if (!shown) return
  // The Base key goes into a browser wallet: it gets the credit of this wallet now, waiting at most
  // 3 seconds. The command works without internet.
  const said: string[] = []
  const io = { ...terminalIo, say: (text: string) => void said.push(text) }
  // Every request of it ends after 3 seconds; the backup itself works without internet.
  const result = await within(withDeadline(BACKUP_WAIT_MS, () => backupJoin(io)), BACKUP_WAIT_MS + 500)
  for (const text of said) if (text !== FIRST_JOIN) console.error(text)
  if (result === 'late') console.error(FAULT.no_answer)
  // Only a wallet whose credit the Base key can use: a Bittensor key, and our service.
  if (result !== false) console.log(FIRST_JOIN)
}

/** Sign in, read the credit and join the two keys, with no question. False when the wallet has no such credit. Never throws. */
async function backupJoin(io: Io): Promise<boolean> {
  const wallet = await readWallet().catch(() => null)
  if (!wallet) return false
  const { loadConfig } = await import('../config/index.js')
  const { graphMcpEndpoint: endpoint } = await loadConfig()
  if (!isWalletEndpoint(endpoint)) return false
  try {
    const { unlockLocal } = await import('../gamma/wallet/keychain.js')
    await readCreditAndJoin({ endpoint, wallet, passphrase: await unlockLocal(wallet), io, mayAsk: false })
  } catch {
    // A backup never fails for the join.
  }
  return true
}

async function currentBaseAddress(): Promise<string | null> {
  try {
    const file = await paymentFile()
    if (!file) return null
    return file.kind === 'local' ? file.data.address : walletAddressFromPrivateKey(await decryptKey())
  } catch {
    return null
  }
}

function addresses(wallet: WalletFile) {
  return [
    screen.row('Base', wallet.address),
    ...('gamma' in wallet ? [screen.row('Bittensor', wallet.gamma.owner)] : []),
  ]
}

async function restored(intent: 'restore' | 'legacy'): Promise<{ wallet: WalletFile; byWords: boolean }> {
  if (intent === 'legacy') return { wallet: await recoverFromPhrase(await askPhrase()), byWords: true }
  const answer = await askRestore()
  if (answer.kind === 'words') return { wallet: await walletFromPhrase(answer.words), byWords: true }
  const current = answer.gamma ? null : await paymentFile()
  return { wallet: await walletFromKeys(answer.payment, answer.gamma, current?.kind === 'local' ? current.data : undefined), byWords: false }
}

/** The saved previous file: its full name and the way back. True for one key, two keys and an older locked file. */
export function previousFileText(path: string) {
  return 'The previous wallet is saved as ' + path + '. Keep that file private: it can hold private keys. To go back, run `cia wallet restore` with the private keys of that wallet.'
}

export async function setupWallet(intent: Intent) {
  if (intent === 'create' && !process.stdin.isTTY && (await storedWalletKeyIsPublic()))
    throw new GammaError('This wallet key is public. Run `cia wallet create --replace` in an interactive terminal.')
  requireOwnTerminal()
  const restoring = intent === 'restore' || intent === 'legacy'
  // Adding the missing Bittensor key keeps the Base key; every other setup can change both.
  const peek = await paymentFile().catch(() => null)
  let previous: string | null = null
  let previousPayer: string | null = null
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
    // The Base address and the payment key this command replaces, held before the write.
    previous = action === 'replace' ? await currentBaseAddress() : null
    previousPayer = action === 'replace' ? ((await readWallet().catch(() => null))?.payer.address ?? null) : null
    // Prepaid credit belongs to the Bittensor key: a new one starts without it.
    const owner = (await readWallet().catch(() => null))?.owner.address ?? null
    if (restoring) {
      const { wallet, byWords } = await restored(intent)
      const next = { base: wallet.address, bittensor: 'gamma' in wallet ? wallet.gamma.owner : undefined }
      if (action === 'replace') await confirmReplacement(next, owner !== null && owner !== next.bittensor, byWords)
      else await confirmAddresses(next.base, next.bittensor, byWords)
      const saved = await publishWallet(wallet, state)
      return { wallet, action, kind: 'restored' as const, saved }
    }
    if (action === 'add') {
      const current = await paymentFile()
      if (!current) throw new GammaError('Wallet changed during setup. Nothing was replaced.')
      const key = current.kind === 'local' ? current.data.paymentKey : await decryptKey()
      const wallet = await spendingWallet(key, toHex(randomBytes(32)))
      await showPrivateKeys({ bittensor: wallet.gamma.key }, 'fresh')
      const saved = await publishWallet(wallet, state)
      return { wallet, action, kind: 'added' as const, saved }
    }
    if (action === 'replace') await confirmReplacement(undefined, owner !== null)
    // A new wallet comes from 24 words, so a browser wallet opens the same two addresses.
    const { wallet, words } = await newPhraseWallet()
    await showWords(words, { base: wallet.address, bittensor: wallet.gamma.owner })
    let saved: string | null
    try {
      saved = await publishWallet(wallet, state)
    } catch (error) {
      // The words were shown, but no wallet holds them: say so, and why.
      throw new GammaError((error instanceof Error ? error.message + ' ' : '') + NOT_SAVED)
    }
    return { wallet, action, kind: 'created' as const, saved }
  })
  const { wallet, action, kind, saved } = result
  console.log(
    [
      { restored: 'Wallet restored', added: 'Bittensor key added', created: 'Wallet created' }[kind],
      ...addresses(wallet),
      'Keys are stored unencrypted in ~/.chain-insights/wallet.json. Keep only what you are willing to spend.',
      ...(saved ? [previousFileText(saved)] : []),
    ].join('\n')
  )
  await linkAfterWalletSaved()
  // The credit of the old Base key moves to the new one in this command, when the payment key
  // stayed. With a new payment key nothing can move. Never fails the command.
  const payer = 'gamma' in wallet ? wallet.gamma.payer : null
  if (action === 'replace' && previousPayer !== null && payer === previousPayer)
    await moveJoin({ previous, command: restoring ? 'cia wallet restore' : intent === 'replace' ? 'cia wallet create --replace' : 'cia wallet create' })
  console.log(
    { restored: 'Next: cia wallet balance', added: 'Next: cia wallet topup --asset tao', created: 'Next: cia wallet topup --asset usdc' }[kind]
  )
}
