import { randomBytes } from 'node:crypto'
import { cryptoWaitReady, mnemonicToMiniSecret, mnemonicValidate } from '@polkadot/util-crypto'
import { toHex, type Hex } from 'viem'
import { mnemonicToAccount, privateKeyToAccount } from 'viem/accounts'
import { z } from 'zod'
import { GammaError } from '../gamma/identity.js'
import { nativeWallet } from '../gamma/wallet/vault.js'
import { generateWalletPrivateKey } from './create.js'
import { assertPrivateKeyNotPublic } from './known-keys.js'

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
  if (!hex.safeParse(key).success) throw new GammaError('Check the payment private key.')
  const paymentKey = key.toLowerCase() as Hex
  assertPrivateKeyNotPublic(paymentKey)
  try {
    return { version: 2 as const, paymentKey, address: privateKeyToAccount(paymentKey).address }
  } catch {
    throw new GammaError('Check the payment private key.')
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

export function newSpendingWallet() {
  return spendingWallet(generateWalletPrivateKey(), toHex(randomBytes(32)))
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

/** Restore an earlier CIA backup. New setups never generate recovery words. */
export async function recoverFromPhrase(input: string) {
  const phrase = input.trim().replace(/\s+/gu, ' ')
  await cryptoWaitReady()
  if (!/^([a-z]+ ){23}[a-z]+$/.test(phrase) || !mnemonicValidate(phrase))
    throw new GammaError('Check the 24 words of your earlier CIA recovery phrase.')
  try {
    const account = mnemonicToAccount(phrase, { path: "m/44'/60'/0'/0/0" })
    const node = account.getHdKey()
    const seed = mnemonicToMiniSecret(phrase)
    try {
      if (!node.privateKey) throw new Error()
      const restored = await spendingWallet(toHex(node.privateKey), toHex(seed))
      if (restored.address !== account.address) throw new Error()
      return restored
    } finally {
      node.wipePrivateData()
      seed.fill(0)
    }
  } catch {
    throw new GammaError('Could not restore this recovery phrase. No accounts were changed.')
  }
}
