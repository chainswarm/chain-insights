/**
 * The address a network takes, checked once at the edge of a tool.
 *
 * A network of the EVM family takes 0x plus 40 hex characters, any case, and
 * the value inside is lowercase. A network of the SS58 family (Bittensor)
 * takes an account key: base58 text that decodes to its network prefix, a
 * 32-byte account and a two-byte checksum of blake2b-512 over "SS58PRE" and
 * those bytes. Base58 is case-sensitive, so a key is kept exactly as written.
 *
 * The shape of each network comes from one table, NETWORK_ADDRESS_RULES. A
 * network the table does not name takes the EVM rule.
 */

import { createHash } from 'node:crypto'

/** The address rule of one network. */
export type AddressRule =
  | { readonly family: 'evm' }
  | { readonly family: 'ss58'; readonly prefix: number; readonly label: string }

const EVM_RULE: AddressRule = { family: 'evm' }

/** The networks whose addresses are not EVM addresses, by name. */
export const NETWORK_ADDRESS_RULES: Readonly<Record<string, AddressRule>> = {
  bittensor: { family: 'ss58', prefix: 42, label: 'Bittensor' },
}

/** The rule of a network; a network the table does not name takes the EVM rule. */
export function addressRuleOf(network: string): AddressRule {
  return NETWORK_ADDRESS_RULES[network] ?? EVM_RULE
}

declare const NETWORK_ADDRESS: unique symbol
/** An address checked against its network's rule: lowercase 0x, or an SS58 key as written. */
export type NetworkAddress = string & { readonly [NETWORK_ADDRESS]: true }

const EVM_INPUT = /^0x[0-9a-fA-F]{40}$/
const EVM_READ = /^0x[0-9a-f]{40}$/
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const BASE58_TEXT = /^[1-9A-HJ-NP-Za-km-z]+$/
const SS58_PREFIX_BYTES = new TextEncoder().encode('SS58PRE')
/** An account key: one prefix byte (prefix below 64), 32 account bytes, 2 checksum bytes. */
const ACCOUNT_BYTES = 32
const CHECKSUM_BYTES = 2
const SS58_KEY_LENGTH = 48

/** The bytes of a base58 text, or null when a character is outside the alphabet. */
export function base58Decode(text: string): Uint8Array | null {
  if (!BASE58_TEXT.test(text)) return null
  let value = 0n
  for (const char of text) value = value * 58n + BigInt(BASE58_ALPHABET.indexOf(char))
  const bytes: number[] = []
  while (value > 0n) {
    bytes.unshift(Number(value & 0xffn))
    value >>= 8n
  }
  let zeros = 0
  while (zeros < text.length && text[zeros] === '1') zeros += 1
  return Uint8Array.from([...new Array<number>(zeros).fill(0), ...bytes])
}

/** The network prefix of an SS58 account key whose checksum holds, or null. */
export function ss58PrefixOf(text: string): number | null {
  if (text.length !== SS58_KEY_LENGTH) return null
  const bytes = base58Decode(text)
  // A one-byte prefix (0 to 63) is the only form an account key of 48 characters takes.
  if (bytes === null || bytes.length !== 1 + ACCOUNT_BYTES + CHECKSUM_BYTES) return null
  const prefix = bytes[0]!
  if (prefix > 63) return null
  const body = bytes.subarray(0, 1 + ACCOUNT_BYTES)
  const hash = createHash('blake2b512').update(SS58_PREFIX_BYTES).update(body).digest()
  const sum = bytes.subarray(1 + ACCOUNT_BYTES)
  return hash[0] === sum[0] && hash[1] === sum[1] ? prefix : null
}

/** True for an SS58 account key whose checksum holds, of the given prefix when one is named. */
export function isSs58Key(text: string, prefix?: number): boolean {
  const found = ss58PrefixOf(text)
  return found !== null && (prefix === undefined || found === prefix)
}

/** The address shape a network takes, in plain words, for a tool description or a refusal. */
export function addressShapeText(network: string): string {
  const rule = addressRuleOf(network)
  return rule.family === 'evm'
    ? '0x plus 40 hex characters'
    : `the full ${rule.label} account key, 48 characters starting with 5, as written (the case counts)`
}

/** The parsed address, or why it is not one, in the words of the network's rule. */
export function parseNetworkAddress(
  network: string,
  raw: unknown
): { ok: true; address: NetworkAddress } | { ok: false; reason: string } {
  const text = typeof raw === 'string' ? raw.trim() : ''
  const rule = addressRuleOf(network)
  if (rule.family === 'evm') {
    if (EVM_INPUT.test(text)) return { ok: true, address: text.toLowerCase() as NetworkAddress }
    if (text !== '' && isSs58Key(text)) {
      return {
        ok: false,
        reason: `address is required: 0x plus 40 hex characters. ${text} is a Bittensor account key: pass it with network=bittensor.`,
      }
    }
    return { ok: false, reason: 'address is required: 0x plus 40 hex characters.' }
  }
  if (isSs58Key(text, rule.prefix)) return { ok: true, address: text as NetworkAddress }
  const takes = `network ${network} takes ${addressShapeText(network)}`
  if (EVM_INPUT.test(text)) {
    return { ok: false, reason: `address is required: ${takes}. ${text} is a 0x address: pass the account key it belongs to.` }
  }
  if (text !== '' && isSs58Key(text)) {
    return { ok: false, reason: `address is required: ${takes}. ${text} is the key of another network prefix.` }
  }
  if (text.length === SS58_KEY_LENGTH && BASE58_TEXT.test(text)) {
    return {
      ok: false,
      reason: `address is required: ${takes}. ${text} fails its checksum: a character is wrong or its case was changed.`,
    }
  }
  return { ok: false, reason: `address is required: ${takes}.` }
}

/**
 * The one check every graph read applies to an address it writes into a
 * query: a lowercase 0x address, or an SS58 account key whose checksum holds.
 * Both hold only letters and digits, so neither can break out of the quotes.
 */
export function isReadAddress(address: string): boolean {
  return EVM_READ.test(address) || isSs58Key(address)
}

/** True for a lowercase 0x address: the only form that runs EVM code (a delegate, a contract). */
export function isEvmReadAddress(address: string): boolean {
  return EVM_READ.test(address)
}

/** A full address of an answer row: a 0x address in lowercase, an SS58 key as written; null for anything else. */
export function rowAddressOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (EVM_INPUT.test(text)) return text.toLowerCase()
  return isSs58Key(text) ? text : null
}

/** The rule of writing an address in full, in the words of a network's answer. */
export function addressInFullText(network: string): string {
  const rule = addressRuleOf(network)
  return rule.family === 'evm'
    ? 'all 42 characters'
    : `all 48 characters of the ${rule.label} account key, with its case as written`
}

const otherFamilies = (): Array<[string, Extract<AddressRule, { family: 'ss58' }>]> =>
  Object.entries(NETWORK_ADDRESS_RULES).filter(
    (entry): entry is [string, Extract<AddressRule, { family: 'ss58' }>] => entry[1].family === 'ss58'
  )

/**
 * The address input of a tool description, every network of the table named:
 * "0x plus 40 hex characters, any case; on network bittensor, the full
 * Bittensor account key, ...". A tool description is the one text every host
 * reads, so it says which shape each network takes.
 */
export function addressInputDescription(): string {
  const others = otherFamilies().map(([network]) => `on network ${network}, ${addressShapeText(network)}`)
  return ['0x plus 40 hex characters, any case', ...others].join('; ')
}

/** The full-address rule of a tool description: 42 characters, and the length of each other network's key. */
export function addressInFullDescription(): string {
  const others = otherFamilies().map(([network]) => `on network ${network}, ${addressInFullText(network)}`)
  return others.length === 0 ? 'all 42 characters' : `all 42 characters (${others.join('; ')})`
}
