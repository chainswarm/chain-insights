import { createHash, randomBytes } from 'node:crypto'
import { Keyring } from '@polkadot/keyring'
import type { KeyringPair } from '@polkadot/keyring/types'
import { PAIRSSR25519 } from '@polkadot/keyring/testing'
import { cryptoWaitReady, decodeAddress, sr25519Verify } from '@polkadot/util-crypto'
import { z } from 'zod'
import { isSs58Key } from '../../mcp/network-address.js'
import { FINNEY, GammaError } from '../identity.js'

const encryptedKey = z.strictObject({
  address: z
    .string()
    .length(48)
    .refine((value) => isSs58Key(value, 42)),
  encoding: z.strictObject({
    content: z.tuple([z.literal('pkcs8'), z.literal('sr25519')]),
    type: z.tuple([z.literal('scrypt'), z.literal('xsalsa20-poly1305')]),
    version: z.literal('3'),
  }),
  encoded: z.base64().length(268),
  meta: z.strictObject({}),
})
const proof = z.string().regex(/^[0-9a-f]{128}$/)
const envelope = z.strictObject({
  version: z.literal(1),
  genesis: z.literal(FINNEY.network_genesis),
  owner: encryptedKey,
  payer: encryptedKey,
  ownerProof: proof,
  payerProof: proof,
})
export type WalletEnvelope = z.infer<typeof envelope>
export type WalletAddresses = Readonly<{ owner: string; payer: string }>
type Role = keyof WalletAddresses
export type Signer = Pick<KeyringPair, 'address' | 'publicKey' | 'addressRaw' | 'sign' | 'type'>

function keyring() {
  return new Keyring({ type: 'sr25519', ss58Format: 42 })
}

export function requirePassphrase(passphrase: string) {
  if (passphrase.trim().length < 12)
    throw new GammaError(
      'Use a passphrase of at least 12 characters. Spaces at the ends do not count.'
    )
  if (/\p{Cc}/u.test(passphrase) || Buffer.byteLength(passphrase) > 1024)
    throw new GammaError('Use one line of text, up to 1,024 bytes, with no control characters.')
}

function generate() {
  const seed = randomBytes(32)
  try {
    return keyring().addFromSeed(seed)
  } finally {
    seed.fill(0)
  }
}

// A valid encrypted key alone says nothing about which role it was meant to play.
// Sign the same ordered manifest with both keys, including their encrypted exports.
function manifest(wallet: Pick<WalletEnvelope, 'genesis' | 'version' | Role>) {
  const fields: (string | number)[] = ['cia-bittensor-wallet', wallet.version, wallet.genesis]
  for (const role of ['owner', 'payer'] as const) {
    const key = wallet[role]
    fields.push(role, key.address, createHash('sha256').update(key.encoded).digest('hex'))
  }
  return Buffer.from(JSON.stringify(fields))
}

function protect(owner: KeyringPair, payer: KeyringPair, passphrase: string): WalletEnvelope {
  try {
    const base = {
      version: 1,
      genesis: FINNEY.network_genesis,
      owner: encryptedKey.parse(owner.toJson(passphrase)),
      payer: encryptedKey.parse(payer.toJson(passphrase)),
    } as const
    const bytes = manifest(base)
    return {
      ...base,
      ownerProof: Buffer.from(owner.sign(bytes)).toString('hex'),
      payerProof: Buffer.from(payer.sign(bytes)).toString('hex'),
    }
  } catch {
    throw new GammaError('Could not protect this wallet. No funding address was created.')
  }
}

export async function createWallet(passphrase: string, phrase?: string): Promise<WalletEnvelope> {
  requirePassphrase(passphrase)
  await cryptoWaitReady()
  const owner = phrase === undefined ? generate() : keyring().addFromMnemonic(phrase)
  let payer: KeyringPair | undefined
  try {
    payer = phrase === undefined ? generate() : keyring().addFromUri(phrase + '//cia//gamma//0')
    return protect(owner, payer, passphrase)
  } finally {
    owner.lock()
    payer?.lock()
  }
}

/** An imported password is only for opening the original backup. Never store it on a device. */
export async function rewrapWallet(data: unknown, previous: string, next: string) {
  requirePassphrase(next)
  const original = await inspectWallet(data)
  await verifyRecovery(original, previous)
  const owner = keyring().addFromJson(original.owner)
  const payer = keyring().addFromJson(original.payer)
  try {
    owner.unlock(previous)
    payer.unlock(previous)
    const result = protect(owner, payer, next)
    if (
      result.owner.address !== original.owner.address ||
      result.payer.address !== original.payer.address
    )
      throw new GammaError('Unexpected recovery address.')
    return result
  } catch {
    throw new GammaError('Could not protect the restored wallet. Keep the original backup.')
  } finally {
    owner.lock()
    payer.lock()
  }
}

export async function inspectWallet(data: unknown): Promise<WalletEnvelope> {
  await cryptoWaitReady()
  try {
    const wallet = envelope.parse(data)
    if (wallet.owner.address !== wallet.payer.address) {
      const bytes = manifest(wallet)
      const valid = (role: Role) => {
        const key = decodeAddress(wallet[role].address, false, 42)
        const signature = Buffer.from(wallet[`${role}Proof`], 'hex')
        const publicKey = '0x' + Buffer.from(key).toString('hex')
        return (
          !PAIRSSR25519.some((pair) => pair.p === publicKey) && sr25519Verify(bytes, signature, key)
        )
      }
      if (valid('owner') && valid('payer')) return wallet
    }
  } catch {
    // Never echo a parser message with data from the wallet.
  }
  throw new GammaError('Invalid native wallet backup. Check the original file.')
}

export async function withSigner<T>(
  data: unknown,
  passphrase: string,
  role: Role,
  use: (signer: Signer) => Promise<T>
): Promise<T> {
  requirePassphrase(passphrase)
  const wallet = await inspectWallet(data)
  let pair: KeyringPair | undefined
  try {
    try {
      pair = keyring().addFromJson(wallet[role])
      pair.unlock(passphrase)
      const bytes = manifest(wallet)
      const key = decodeAddress(wallet[role].address, false, 42)
      if (pair.address !== wallet[role].address || !sr25519Verify(bytes, pair.sign(bytes), key)) {
        throw new GammaError('Unexpected key.')
      }
    } catch {
      throw new GammaError('Could not unlock the wallet. Check the passphrase and backup.')
    }
    const { address, publicKey, addressRaw, type } = pair
    return await use({ address, publicKey, addressRaw, type, sign: pair.sign.bind(pair) })
  } finally {
    pair?.lock()
  }
}

export async function verifyRecovery(data: unknown, passphrase: string): Promise<WalletAddresses> {
  const wallet = await inspectWallet(data)
  const owner = await withSigner(wallet, passphrase, 'owner', async (pair) => pair.address)
  const payer = await withSigner(wallet, passphrase, 'payer', async (pair) => pair.address)
  return { owner, payer }
}
