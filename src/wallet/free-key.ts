import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import type { Address, Hex, PrivateKeyAccount } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { generateWalletPrivateKey } from './create.js'
import { walletPath } from './index.js'

// The free-tier key of this installation.
//
// It is an identity for the free allowance and nothing else: it signs each
// request, so the allowance is counted for this installation. It never holds
// money, it is never shown, and it is never a deposit address. No backup is
// asked: when the file is lost a new key is made, and the allowance of a new
// key starts small again.
//
// The key never leaves this module as text. Callers get an account that can
// sign, or the address.

/** `~/.chain-insights/free-key`, beside the wallet file. Derived at call time. */
export function freeKeyPath(): string {
  return path.join(path.dirname(walletPath()), 'free-key')
}

/** The path as a user reads it. */
export const FREE_KEY_DISPLAY_PATH = '~/.chain-insights/free-key'

export const FREE_KEY_SETUP_TEXT =
  'Free tier: this installation has its own free-tier key. It holds no money and needs no backup.'

export const FREE_KEY_NOT_A_WALLET_TEXT =
  `The free-tier key (${FREE_KEY_DISPLAY_PATH}) is not a wallet and is never topped up. ` +
  'Create a payment wallet with `cia wallet create`.'

export interface FreeKey {
  account: PrivateKeyAccount
  /** True when this call made the key file. */
  created: boolean
}

function isKey(value: string): value is Hex {
  return /^0x[0-9a-fA-F]{64}$/.test(value)
}

async function readFreeKey(): Promise<PrivateKeyAccount | null> {
  let text: string
  try {
    text = (await readFile(freeKeyPath(), 'utf8')).trim()
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error(`Cannot read the free-tier key. Check permissions on ${FREE_KEY_DISPLAY_PATH}.`)
  }
  if (isKey(text)) {
    try {
      return privateKeyToAccount(text)
    } catch {
      // Do not expose key material in a signing library error.
    }
  }
  throw new Error(`Invalid free-tier key. Move ${FREE_KEY_DISPLAY_PATH} aside and retry setup.`)
}

/**
 * The free-tier key, made only when the file is missing.
 * The file is written with mode 0600, then linked without replacing a concurrent first run.
 */
export async function ensureFreeKey(): Promise<FreeKey> {
  const existing = await readFreeKey()
  if (existing) return { account: existing, created: false }
  const file = freeKeyPath()
  try {
    await mkdir(path.dirname(file), { recursive: true })
    const key = generateWalletPrivateKey()
    const temporary = `${file}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, `${key}\n`, { flag: 'wx', mode: 0o600 })
      await link(temporary, file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const winner = await readFreeKey()
      if (!winner) throw error
      return { account: winner, created: false }
    } finally {
      await unlink(temporary).catch(() => undefined)
    }
    return { account: privateKeyToAccount(key), created: true }
  } catch {
    throw new Error(`Cannot create the free-tier key. Check permissions on ${FREE_KEY_DISPLAY_PATH} and its folder.`)
  }
}

/** The address of the free-tier key, or null when no key file exists. Makes nothing. */
export async function freeKeyAddress(): Promise<Address | null> {
  return (await readFreeKey())?.address ?? null
}

/** The rule of every top-up: the free-tier key is never funded. */
export function assertNotFreeTierKey(address: string, freeTierKeyAddress: string | null): void {
  if (freeTierKeyAddress && address.toLowerCase() === freeTierKeyAddress.toLowerCase()) {
    throw new Error(FREE_KEY_NOT_A_WALLET_TEXT)
  }
}

/** Refuses an address that is this installation's free-tier key. */
export async function assertNotThisFreeTierKey(address: string): Promise<void> {
  assertNotFreeTierKey(address, await freeKeyAddress())
}

/**
 * The key step of `cia setup`: makes the key when it is missing and prints one
 * line. It never prints the key or its address, and stops setup on failure.
 */
export async function announceFreeKeyForSetup(
  print: (line: string) => void = (line) => console.log(line)
): Promise<void> {
  await ensureFreeKey()
  print(FREE_KEY_SETUP_TEXT)
}
