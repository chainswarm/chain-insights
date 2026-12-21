import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { writeFile, mkdir, lstat } from 'node:fs/promises'
import type { Address, Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { assertPrivateKeyNotPublic, isPrivateKeyPublic } from './known-keys.js'

// Path derived at call time so tests can override HOME.
export function walletPath(): string {
  return path.join(os.homedir(), '.chain-insights', 'wallet.json')
}

// Backward compatibility for encrypted wallets created by previous releases.
function deriveKey(salt: Buffer, secret?: string): Buffer {
  return crypto.scryptSync(secret ?? `${os.hostname()}:${os.userInfo().username}`, salt, 32)
}

type DeviceProtection = { id: string; secret: string }

interface WalletData {
  device?: string
  salt: string
  iv: string
  tag: string
  data: string
}

export function normalizeWalletPrivateKey(value: string): Hex {
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error('Stored wallet private key is not a valid 0x-prefixed EVM private key')
  }
  return value as Hex
}

export function walletAddressFromPrivateKey(privateKey: string): Address {
  return privateKeyToAccount(normalizeWalletPrivateKey(privateKey)).address
}

/**
 * Encrypts a private key and writes it to ~/.chain-insights/wallet.json.
 * Uses AES-256-GCM and a fresh per-wallet salt.
 * File is written with 0o600 permissions (owner read/write only).
 *
 * @param privateKey - The EVM private key to encrypt (0x-prefixed)
 */
export async function encryptKey(
  privateKey: string,
  device?: DeviceProtection,
  replace = false
): Promise<void> {
  const normalizedPrivateKey = normalizeWalletPrivateKey(privateKey)
  const salt = crypto.randomBytes(16)
  const key = deriveKey(salt, device?.secret)
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)

  const encrypted = Buffer.concat([cipher.update(normalizedPrivateKey, 'utf8'), cipher.final()])

  // getAuthTag() MUST be called after final()
  const tag = cipher.getAuthTag()

  const walletData: WalletData = {
    ...(device ? { device: device.id } : {}),
    salt: salt.toString('hex'),
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    data: encrypted.toString('hex'),
  }

  const p = walletPath()
  await mkdir(path.dirname(p), { recursive: true })
  await writeFile(p, JSON.stringify(walletData, null, 2) + '\n', {
    mode: 0o600,
    flag: device && !replace ? 'wx' : 'w',
    flush: true,
  })
}

export interface SetWalletPrivateKeyOptions {
  /** A caller offering replacement must confirm with the current wallet under lock. */
  force?: boolean
  confirm?: () => Promise<void>
}

/**
 * Best-effort address of the currently stored wallet, for overwrite messaging.
 * Returns null when the wallet can't be decrypted (e.g. hostname/username
 * changed) — the overwrite is still refused, just without naming the address.
 */
async function existingWalletAddress(): Promise<Address | null> {
  try {
    return walletAddressFromPrivateKey(await decryptKey())
  } catch {
    return null
  }
}

/** An explicit single-key import changes only the payment key. */
export async function setWalletPrivateKey(
  privateKey: string,
  options: SetWalletPrivateKeyOptions = {}
): Promise<Address> {
  const normalized = normalizeWalletPrivateKey(privateKey)
  assertPrivateKeyNotPublic(normalized)
  const { paymentFile, publishWallet, withWalletChange } = await import('../gamma/wallet/files.js')
  const { paymentWallet, spendingWallet } = await import('./recovery.js')
  const { GammaError } = await import('../gamma/identity.js')
  const next = paymentWallet(normalized)
  return withWalletChange(async (state) => {
    const current = await paymentFile()
    if (current) {
      if (!options.force) {
        const address = await existingWalletAddress()
        const which = address ? ' (' + address + ')' : ''
        throw new GammaError(
          'A payment wallet already exists' +
            which +
            '. Back up your private keys before replacing it. Run cia wallet import --help.'
        )
      }
      await options.confirm?.()
    }
    const value =
      current?.kind === 'local' && 'gamma' in current.data
        ? await spendingWallet(normalized, current.data.gamma.key)
        : next
    await publishWallet(value, state)
    return value.address
  })
}

/**
 * True when the stored wallet's key is public (src/wallet/known-keys.ts),
 * false when it is not, null when no wallet exists or it cannot be read.
 */
export async function storedWalletKeyIsPublic(): Promise<boolean | null> {
  if (!(await isWalletConfigured())) return null
  try {
    return isPrivateKeyPublic(normalizeWalletPrivateKey(await decryptKey()))
  } catch {
    return null
  }
}

/**
 * Refuses unless a wallet exists and its key is public: `--replace` never
 * replaces a private key.
 */
export async function assertStoredWalletReplaceable(): Promise<void> {
  const stored = await storedWalletKeyIsPublic()
  if (stored === true) return
  throw new Error(
    stored === null
      ? '`--replace` replaces a wallet whose key is public, and no readable wallet exists. Run `cia wallet create`.'
      : "`--replace` works only for a wallet whose key is public. This wallet's key is private; keep it, or use `cia wallet import <key> --force`."
  )
}

/**
 * Replaces a wallet whose key is public with `privateKey`. The old file is
 * backed up next to wallet.json first.
 */
export async function replacePublicWallet(privateKey: string): Promise<Address> {
  await assertStoredWalletReplaceable()
  return setWalletPrivateKey(privateKey, { force: true })
}

/** Reads a local key, including older password-manager and machine-bound formats. */
export async function decryptKey(): Promise<string> {
  const { paymentFile } = await import('../gamma/wallet/files.js')
  const file = await paymentFile()
  if (!file)
    throw new Error(
      'Wallet not configured. Run `cia wallet create` to generate one, or `cia wallet import <private-key>` to use an existing key. Then run `cia wallet ready`.'
    )
  if (file.kind === 'local') return file.data.paymentKey
  const stored = file.data
  try {
    const salt = Buffer.from(stored.salt, 'hex')
    let secret: string | undefined
    if (stored.device !== undefined) {
      const { deviceSecret } = await import('../gamma/wallet/keychain.js')
      const value = await deviceSecret(stored.device)
      if (!value) throw new Error('Locked')
      secret = value
    }
    const key = deriveKey(salt, secret)
    const iv = Buffer.from(stored.iv, 'hex')
    const tag = Buffer.from(stored.tag, 'hex')
    const encrypted = Buffer.from(stored.data, 'hex')

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
    // setAuthTag() MUST be called before update()
    decipher.setAuthTag(tag)

    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()])

    return decrypted.toString('utf8')
  } catch {
    if (stored.device !== undefined)
      throw new Error(
        'Wallet decryption failed. Unlock your system password manager. Keep your recovery phrase private.'
      )
    throw new Error(
      'Wallet decryption failed. If you changed your hostname or username, re-import it with `cia wallet import <private-key>`.'
    )
  }
}

/**
 * Returns true if wallet.json exists, false if absent.
 * Does not validate the wallet contents.
 */
export async function isWalletConfigured(): Promise<boolean> {
  try {
    await lstat(walletPath())
    return true
  } catch (err: unknown) {
    const nodeErr = err as NodeJS.ErrnoException
    if (nodeErr.code === 'ENOENT') return false
    throw err
  }
}
