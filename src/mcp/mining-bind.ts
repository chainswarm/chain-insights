// src/mcp/mining-bind.ts
// `cia mining bind <text>` signs a binding text, so another tool can show
// that your recorded sessions are yours: the address recovered from the text
// and the signature is the wallet the sessions' receipts name.
//
// It signs binding texts only. A text that does not start with
// `mining-bind/`, or is longer than 200 characters, is refused, so the
// command cannot be used to sign a login or a payment for another site. It
// prints an address and a signature, never a key.
import type { Address, Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

export const BIND_PREFIX = 'mining-bind/'
export const BIND_MAX_LENGTH = 200

/** The key a binding is signed with: the free-tier key or the payment wallet. */
export type BindWallet = 'free' | 'payment'

export interface Binding {
  text: string
  wallet: Address
  /** Which key signed: the installation's free-tier key or the payment wallet. */
  signed_with: BindWallet
  signature: Hex
}

/** The one place a binding text is accepted. */
export function parseBindText(text: string): string {
  if (!text.startsWith(BIND_PREFIX)) {
    throw new Error(`cia mining bind signs binding texts only: the text must start with ${BIND_PREFIX}`)
  }
  if (text.length > BIND_MAX_LENGTH) {
    throw new Error(`The binding text is longer than ${BIND_MAX_LENGTH} characters.`)
  }
  return text
}

/** Reads `--wallet`. Undefined is no flag. */
export function parseBindWallet(value: string | undefined): BindWallet | undefined {
  if (value === undefined || value === 'free' || value === 'payment') return value
  throw new Error(`Unknown --wallet value: ${value}. Use free or payment.`)
}

/**
 * Signs a binding text (EIP-191, as the wallet proof of every request is
 * signed). With no `--wallet` it signs with the payment wallet when one
 * exists, else with the installation's free-tier key, which is made when it
 * is missing, as on the first run.
 */
export async function signBinding(input: string, wallet?: BindWallet): Promise<Binding> {
  const text = parseBindText(input)
  const { usableWalletPrivateKey } = await import('./client.js')
  const paymentKey = wallet === 'free' ? null : await usableWalletPrivateKey()
  if (paymentKey) {
    const account = privateKeyToAccount(paymentKey)
    return { text, wallet: account.address, signed_with: 'payment', signature: await account.signMessage({ message: text }) }
  }
  if (wallet === 'payment') {
    throw new Error('No payment wallet on this machine. Create one with cia wallet create, or sign with --wallet free.')
  }
  const { ensureFreeKey } = await import('../wallet/free-key.js')
  const { account } = await ensureFreeKey()
  return { text, wallet: account.address, signed_with: 'free', signature: await account.signMessage({ message: text }) }
}

export function formatBinding(binding: Binding): string {
  return [
    `wallet: ${binding.wallet}`,
    `signed with: ${binding.signed_with === 'payment' ? 'the payment wallet' : 'the free-tier key'}`,
    `signature: ${binding.signature}`,
  ].join('\n')
}
