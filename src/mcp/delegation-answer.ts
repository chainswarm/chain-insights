/**
 * The delegate a 7702 account runs now, what that delegate lets anyone do,
 * and how to undo it: the `delegation` part of aml_address_risk.
 *
 * The reads, all keyed on one address:
 *
 *   chain        USE chain Address, live from the node: `delegated_to`, the
 *                delegate the account's code points at now (code 0xef0100
 *                plus the delegate). None, or the zero address, means the
 *                account runs no delegate;
 *   authorizations
 *                USE topology, the account's signed authorizations
 *                (account -> :EvmAuthorizationRequest), only the eligible and
 *                recovered ones, newest first: the newest block whose request
 *                names the delegate it runs;
 *   delegate     USE facts Contract read of the delegate: its capability words.
 *
 * The account's own delegation facts come from its card (kind `delegation`,
 * question behaviour). A fact is never a risk word: the part sets nothing.
 *
 * Pure: queries and the answer from rows. No read, no clock.
 */

import { assertReadAddress } from './address-read.js'
import { splitCardEntry } from './risk-word.js'
import { addressOrNull, numberOrNull, strings, textOrNull } from './row-values.js'

export const ZERO_DELEGATE = '0x0000000000000000000000000000000000000000'

/** The undo of every delegation, in plain words. */
export const DELEGATION_UNDO = 'a signed delegation to the zero address removes it'

/** The account's delegation facts the card may carry (kind delegation). */
export const DELEGATION_SIGNER_FACTS = ['REPLAYABLE_AUTHORIZATION', 'REDELEGATION_STORAGE_CLASH'] as const

/** What each signer fact means, in plain words. A fact, never a scam. */
export const SIGNER_FACT_PLAIN: Record<(typeof DELEGATION_SIGNER_FACTS)[number], string> = {
  REPLAYABLE_AUTHORIZATION: 'it signed a delegation that works on every chain',
  REDELEGATION_STORAGE_CLASH:
    'it moved between two delegates that keep their state in the same place',
}

/** The capability words of a delegate the classifier writes, and what each lets anyone do. */
export const DELEGATE_CAPABILITY_PLAIN = {
  unguarded_call: 'any caller can make this contract call any address with its value',
  open_initializer: 'whoever calls its setup first owns the account that delegates to it',
  unbound_signature: 'a signature it accepts can be reused for another call',
  plain_storage: 'its state sits where another delegate also writes',
  trusts_plain_caller: 'it trusts that its caller is a plain key, which a 7702 account is not',
} as const

/** The most authorizations read, newest first. */
export const AUTHORIZATIONS_READ_LIMIT = 25
/** An authorization counts only when its envelope was eligible and its signer recovered. */
export const ELIGIBLE_ENVELOPE = 'eligible_envelope'
export const RECOVERED = 'recovered'

export interface DelegationAnswer {
  delegate: string
  /** The newest block of an eligible, recovered authorization naming this delegate, or null when none is read. */
  since_block: number | null
  /** The delegate's capability words from the Contract read; [] when it is not classified. */
  delegate_capabilities: string[]
  /** False when the Contract read gave no row: not classified yet, never safe. */
  delegate_classified: boolean
  /** The account's own delegation facts. */
  signer_facts: string[]
  undo: typeof DELEGATION_UNDO
}

/** The chain read of one address: the delegate its code points at now. */
export function chainDelegationQuery(address: string): string {
  assertReadAddress(address)
  return `USE chain MATCH (a:Address {address: "${address}"}) RETURN a.delegated_to AS delegated_to, a.is_contract AS is_contract`
}

/** The account's eligible, recovered authorizations, newest first: each request's delegate and block. */
export function authorizationsQuery(address: string): string {
  assertReadAddress(address)
  return (
    `USE topology MATCH (a:Address {address: "${address}"})-[s:SIGNED_AUTHORIZATION]->(r:EvmAuthorizationRequest) ` +
    `WHERE r.eligibility = "${ELIGIBLE_ENVELOPE}" AND r.recovery_status = "${RECOVERED}" ` +
    'RETURN r.delegate AS delegate, r.block_height AS block_height, r.eligibility AS eligibility, r.recovery_status AS recovery_status ' +
    `ORDER BY r.block_height DESC LIMIT ${AUTHORIZATIONS_READ_LIMIT}`
  )
}

/** The Contract read of the delegate: its capability words. */
export function delegateContractQuery(delegate: string): string {
  assertReadAddress(delegate)
  return `USE facts MATCH (c:Contract {address: "${delegate}"}) RETURN c.capabilities AS capabilities, c.observed AS observed`
}

/** The delegate of a chain read row, or null: none, not an address, or the zero address. */
export function delegateOf(row: Record<string, unknown> | undefined): string | null {
  const delegate = addressOrNull(row?.delegated_to)
  return delegate === null || delegate === ZERO_DELEGATE ? null : delegate
}

/**
 * The block since which the account runs `delegate`: the newest block of an
 * eligible, recovered authorization whose delegate is it. A row that carries
 * another eligibility or recovery status is left out, even if the read let it
 * through. Null when no such row is read.
 */
export function sinceBlockOf(rows: ReadonlyArray<Record<string, unknown>>, delegate: string): number | null {
  let since: number | null = null
  for (const row of rows) {
    const eligibility = textOrNull(row.eligibility)
    const recovery = textOrNull(row.recovery_status)
    if (eligibility !== null && eligibility !== ELIGIBLE_ENVELOPE) continue
    if (recovery !== null && recovery !== RECOVERED) continue
    if (addressOrNull(row.delegate) !== delegate) continue
    const height = numberOrNull(row.block_height)
    if (height !== null && (since === null || height > since)) since = height
  }
  return since
}

/** The account's delegation facts from its card: its behaviour, and any `delegation:<VALUE>` entry. */
export function signerFactsOf(row: Record<string, unknown> | undefined): string[] {
  const known = DELEGATION_SIGNER_FACTS as readonly string[]
  const facts: string[] = []
  const add = (value: string | null) => {
    const upper = value?.trim().toUpperCase() ?? ''
    if (known.includes(upper) && !facts.includes(upper)) facts.push(upper)
  }
  add(textOrNull(row?.behaviour))
  for (const entry of [...strings(row?.evidence), ...strings(row?.judgements)]) {
    const { word, value } = splitCardEntry(entry)
    if (word.toLowerCase() === 'delegation') add(value)
  }
  return facts
}

/** The delegation part from what was read. `contractRow` undefined means the Contract read gave no row. */
export function delegationOf(input: {
  delegate: string
  authorizations: ReadonlyArray<Record<string, unknown>> | null
  contractRow: Record<string, unknown> | undefined
  nodeRow: Record<string, unknown> | undefined
}): DelegationAnswer {
  return {
    delegate: input.delegate,
    since_block: input.authorizations ? sinceBlockOf(input.authorizations, input.delegate) : null,
    delegate_capabilities: strings(input.contractRow?.capabilities),
    delegate_classified: input.contractRow !== undefined,
    signer_facts: signerFactsOf(input.nodeRow),
    undo: DELEGATION_UNDO,
  }
}
