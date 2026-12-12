/**
 * How an account proves it owns its address: its auth kind.
 *
 * The address card of the graph names it in three properties: `auth_kind`
 * (the strongest kind of the account), `auth_scheme` (the signature scheme or
 * owner type behind it, such as `secp256k1`, `eip7702`, `p256` or
 * `ml-dsa-65`) and `auth_all` (the account's other kinds, when it has more
 * than one). A card holds them only where the chain holds the fact.
 *
 * A kind is a fact, never a risk: it is read once here, at the edge, and it
 * never reaches the risk word.
 */

import { strings, textOrNull } from './row-values.js'

/** Every auth kind the tools know, strongest first: the order the card picks its `auth_kind` by. */
export const AUTH_KINDS = [
  'recovered',
  'pq_ml_dsa',
  'pq_slh_dsa',
  'pq_h160',
  'rotating',
  'smart_account',
  'delegated',
  'classical',
] as const

export type AuthKind = (typeof AUTH_KINDS)[number]

/**
 * The auth kinds each network serves, by network name. A network that is not
 * named here gets no list, and the capabilities answer says nothing about it.
 */
export const AUTH_KINDS_BY_NETWORK: Readonly<Record<string, readonly AuthKind[]>> = {
  robinhood: ['classical', 'delegated', 'smart_account'],
  bittensor_evm: ['classical', 'delegated', 'smart_account', 'pq_h160', 'recovered'],
  bittensor: ['classical', 'pq_ml_dsa', 'pq_slh_dsa', 'rotating', 'recovered'],
}

/** The auth part of an address answer. Absent from the answer when the card names no kind. */
export interface AccountAuth {
  auth_kind: AuthKind
  /** The scheme behind the kind, as the card names it; absent when the card names none. */
  auth_scheme?: string
  /** The account's other kinds, strongest first; absent when it has none. */
  auth_all?: AuthKind[]
}

/** The rule every host reads, in the description of aml_address_risk. */
export const AUTH_KIND_RULE =
  'auth_kind, when present, is how the account proves it owns its address, a fact the chain holds: ' +
  'classical (one ordinary signing key), delegated (it runs an EIP-7702 delegate), smart_account (a contract account its owners sign for, with a key or a passkey), ' +
  'pq_ml_dsa or pq_slh_dsa (a post-quantum key), rotating (a hashed key commitment that rolls to a new key), ' +
  'pq_h160 (an EVM address bound to a post-quantum key) or recovered (the chain recorded a recovery of the account to a post-quantum key); ' +
  'auth_scheme names the scheme behind it, and auth_all, when present, lists the account\'s other kinds. ' +
  'A kind is a fact, never a risk: a post-quantum, delegated or smart account is not by itself a risk, and the kind never changes risk.word. ' +
  'No auth_kind means the card names none: say nothing about it.'

/** A scheme as the card may write it: letters, digits, `_`, `.` and `-`, at most 64 characters. */
const AUTH_SCHEME = /^[A-Za-z0-9_.-]{1,64}$/

/** The auth kind a card value names, or null when it names no kind the tools know. */
export function authKindOf(value: unknown): AuthKind | null {
  const text = textOrNull(value)?.toLowerCase() ?? null
  return text !== null && (AUTH_KINDS as readonly string[]).includes(text)
    ? (text as AuthKind)
    : null
}

/** The auth kinds each network serves, or undefined for a network the tools name no kinds for. */
export function authKindsOf(network: string): AuthKind[] | undefined {
  const kinds = AUTH_KINDS_BY_NETWORK[network]
  return kinds ? [...kinds] : undefined
}

/**
 * The auth part of a node row, read from `auth_kind`, `auth_scheme` and
 * `auth_all`, or null when the row names no kind the tools know. A scheme of
 * another shape is left out; `auth_all` keeps the known kinds other than
 * `auth_kind`, once each, strongest first.
 */
/**
 * A plain key is the absence of an auth label: the graph writes no row for it, so an
 * `Account` with no auth kind and no contract label answers `classical`.
 */
function isPlainAccount(row: Record<string, unknown> | undefined): boolean {
  const labels = strings(row?.node_labels)
  return labels.includes('Account') && !labels.includes('Contract')
}

export function accountAuthOf(row: Record<string, unknown> | undefined): AccountAuth | null {
  const kind = authKindOf(row?.auth_kind)
  if (kind === null) return isPlainAccount(row) ? { auth_kind: 'classical' } : null
  const scheme = textOrNull(row?.auth_scheme)
  const others = new Set(
    strings(row?.auth_all)
      .map(authKindOf)
      .filter((other): other is AuthKind => other !== null && other !== kind)
  )
  const all = AUTH_KINDS.filter((known) => others.has(known))
  return {
    auth_kind: kind,
    ...(scheme !== null && AUTH_SCHEME.test(scheme) ? { auth_scheme: scheme } : {}),
    ...(all.length > 0 ? { auth_all: all } : {}),
  }
}

/** The columns of the auth part of the node `v`. */
export function authColumns(v: string): string {
  return `${v}.auth_kind AS auth_kind, ${v}.auth_scheme AS auth_scheme, ${v}.auth_all AS auth_all`
}
