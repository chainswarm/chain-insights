import { cryptoWaitReady, mnemonicGenerate, mnemonicToMiniSecret, mnemonicValidate } from '@polkadot/util-crypto'
import { toHex, type Hex } from 'viem'
import { english, mnemonicToAccount, privateKeyToAccount } from 'viem/accounts'
import { z } from 'zod'
import { GammaError } from '../gamma/identity.js'
import { nativeWallet } from '../gamma/wallet/vault.js'
import { assertPrivateKeyNotPublic, isPrivateKeyPublic } from './known-keys.js'

const hex = z.string().regex(/^0x[0-9a-fA-F]{64}$/)
const payment = z.strictObject({
  version: z.literal(2),
  paymentKey: hex,
  address: z.string().length(42),
})
const both = payment.extend({
  gamma: z.strictObject({ key: hex, owner: z.string().length(48), payer: z.string().length(48) }),
})

export function paymentWallet(key: string) {
  if (!hex.safeParse(key).success) throw new GammaError('Check the Base private key.')
  const paymentKey = key.toLowerCase() as Hex
  assertPrivateKeyNotPublic(paymentKey)
  try {
    return { version: 2 as const, paymentKey, address: privateKeyToAccount(paymentKey).address }
  } catch {
    throw new GammaError('Check the Base private key.')
  }
}

export async function spendingWallet(paymentKey: string, gammaKey: string) {
  const account = paymentWallet(paymentKey)
  const key = gammaKey.toLowerCase()
  if (account.paymentKey === key) throw new GammaError('Enter two different private keys.')
  const { owner, payer } = await nativeWallet(key)
  return { ...account, gamma: { key, owner: owner.address, payer: payer.address } }
}

export type SpendingWallet = Awaited<ReturnType<typeof spendingWallet>>
export type WalletFile = SpendingWallet | ReturnType<typeof paymentWallet>

/** An older Base backup replaces only the payment key. */
export function walletFromKeys(paymentKey: string, gammaKey: string, previous?: WalletFile) {
  const key = gammaKey || (previous && 'gamma' in previous ? previous.gamma.key : undefined)
  return key ? spendingWallet(paymentKey, key) : paymentWallet(paymentKey)
}

/**
 * A new wallet: 24 words from 256 random bits of the system's secure source (Web Crypto, the
 * one source @polkadot/util-crypto uses in Node), and both keys from them. The words are
 * returned once, to be shown once; they are never written anywhere.
 */
export async function newPhraseWallet(): Promise<{ wallet: SpendingWallet; words: string }> {
  await cryptoWaitReady()
  if (typeof globalThis.crypto?.getRandomValues !== 'function')
    throw new GammaError('This computer offers no secure random source. No wallet was made.')
  // The JavaScript path: the 24 words are the 32 drawn bytes themselves, with their checksum. The
  // WebAssembly path seeds its own generator from them, so no test could see that.
  const words = mnemonicGenerate(24, undefined, true)
  return { wallet: await walletFromPhrase(words), words }
}

/** Every BIP39 length. Talisman and other wallets often make 12 words; cia makes 24. */
export const PHRASE_LENGTHS = [12, 15, 18, 21, 24] as const
/** Fewer different words than this is a pattern, not a draw: no person's wallet. */
const MIN_DISTINCT_WORDS = 8
const englishWords = new Set(english)

const normal = (input: string) => input.trim().toLowerCase().replace(/\s+/gu, ' ')

/** Why these words cannot be a wallet here, or null. Never echoes them. */
function phraseProblem(phrase: string, lengths: readonly number[]): string | null {
  const list = phrase ? phrase.split(' ') : []
  // No length is named: a person with 12 words is not told to look for 24.
  if (!lengths.includes(list.length)) return 'Check the recovery words: a word is missing or one too many. Nothing was changed.'
  if (list.some((word) => !englishWords.has(word)))
    return 'Check the recovery words: one is not on the English list. cia reads English recovery words only. Nothing was changed.'
  if (!mnemonicValidate(phrase)) return 'Check the recovery words: one is misspelled, or two are in the wrong order. Nothing was changed.'
  if (new Set(list).size < MIN_DISTINCT_WORDS) return PUBLIC_WORDS
  return null
}
const PUBLIC_WORDS = 'These recovery words are public. Anything sent to their addresses is taken within seconds. Use your own words.'

/**
 * The two addresses of some words, as Talisman, SubWallet and MetaMask read them: Base at
 * m/44'/60'/0'/0/0, Bittensor as sr25519 from the words with an empty path. Addresses only, no
 * key leaves; it checks no list, so a test can pin public vectors with it.
 */
export async function phraseAddresses(input: string): Promise<{ base: string; bittensor: string }> {
  const wallet = await derive(normal(input))
  return { base: wallet.address, bittensor: wallet.gamma.owner }
}

async function derive(phrase: string): Promise<SpendingWallet> {
  await cryptoWaitReady()
  const account = mnemonicToAccount(phrase, { path: "m/44'/60'/0'/0/0" })
  const node = account.getHdKey()
  const seed = mnemonicToMiniSecret(phrase)
  try {
    if (!node.privateKey) throw new Error()
    const base = toHex(node.privateKey)
    // The public-key check runs in `walletFromPhrase`, by the Base address of the words.
    const key = base.toLowerCase()
    const { owner, payer } = await nativeWallet(toHex(seed))
    const restored = { version: 2 as const, paymentKey: key as `0x${string}`, address: account.address, gamma: { key: toHex(seed), owner: owner.address, payer: payer.address } }
    if (privateKeyToAccount(restored.paymentKey).address !== account.address) throw new Error()
    return restored
  } finally {
    node.wipePrivateData()
    seed.fill(0)
  }
}

/**
 * Both keys from recovery words. `lengths`: the word counts taken here. Public words, words of
 * another language and patterns are refused in plain words.
 */
export async function walletFromPhrase(input: string, lengths: readonly number[] = PHRASE_LENGTHS): Promise<SpendingWallet> {
  const phrase = normal(input)
  await cryptoWaitReady()
  const problem = phraseProblem(phrase, lengths)
  if (problem) throw new GammaError(problem)
  // Public words are known by their Base address, before the Bittensor key is made.
  let isPublic = false
  try {
    const node = mnemonicToAccount(phrase, { path: "m/44'/60'/0'/0/0" }).getHdKey()
    try {
      isPublic = !node.privateKey || isPrivateKeyPublic(toHex(node.privateKey))
    } finally {
      node.wipePrivateData()
    }
  } catch {
    isPublic = true
  }
  if (isPublic) throw new GammaError(PUBLIC_WORDS)
  try {
    const wallet = await derive(phrase)
    return await spendingWallet(wallet.paymentKey, wallet.gamma.key)
  } catch {
    // Errors of the libraries can hold the words or a key: never pass them on.
    throw new GammaError('Could not restore these recovery words. Nothing was changed.')
  }
}

const invalid = () => new GammaError('Cannot verify your local wallet. Check the original backup.')

export async function readSpendingWallet(value: unknown): Promise<SpendingWallet> {
  try {
    const record = both.parse(value)
    const result = await spendingWallet(record.paymentKey, record.gamma.key)
    if (
      result.address === record.address &&
      result.gamma.owner === record.gamma.owner &&
      result.gamma.payer === record.gamma.payer
    )
      return result
  } catch {
    /* Input and parser errors can contain private keys. */
  }
  throw invalid()
}

export async function readLocalWallet(value: unknown): Promise<WalletFile> {
  if (typeof value === 'object' && value !== null && 'gamma' in value)
    return readSpendingWallet(value)
  try {
    const record = payment.parse(value)
    const result = paymentWallet(record.paymentKey)
    if (result.address === record.address) return result
  } catch {
    /* Do not echo the file. */
  }
  throw invalid()
}

/** Restore an earlier CIA backup (`--legacy-phrase`): the same two paths as a wallet of today. */
export function recoverFromPhrase(input: string) {
  return walletFromPhrase(input, [24])
}
