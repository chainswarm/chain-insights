import { getAddress } from 'viem'
import { dollars, nano, type ServiceCode } from '../service.js'

// One cia wallet is one credit. The key a customer imports into a browser wallet (the web key)
// and the Bittensor payment key are joined on the service by cia itself. The customer never runs
// a command for it. This file decides; join-shell.ts reads the service and the record, asks,
// signs and writes.

/**
 * The web key: its kind and its address. Today the kind is `base`, the Base key in MetaMask, with
 * a lower-case address. The decision compares kind and address only, so another kind of key can
 * come without a change here.
 */
export type WebKey = Readonly<{ kind: string; address: string }>
export const sameKey = (a: WebKey | null | undefined, b: WebKey | null | undefined) =>
  Boolean(a && b && a.kind === b.kind && a.address === b.address)
const among = (keys: readonly WebKey[], key: WebKey | null) => keys.some((value) => sameKey(value, key))

/** What this device remembers for one payment key. Its own file, never wallet.json. */
export type JoinEntry = Readonly<{
  /** The web key this device joined last. */
  joined: WebKey | null
  /** Web keys replaced on this device. Never joined again by themselves. */
  replaced: readonly WebKey[]
  /** How often a join of this device ended, and when the last end was seen (unix seconds). */
  ended: number
  ended_at: number | null
}>
export const EMPTY_ENTRY: JoinEntry = { joined: null, replaced: [], ended: 0, ended_at: null }

/** An end more than this long after the last one counts as the first again (a ledger restore). */
export const END_WINDOW_SECONDS = 7 * 24 * 3600

/** The service's answer, read in the same command: no ledger row, no join, or a join with a web key. */
export type ServerView = { kind: 'no_payment_yet' } | { kind: 'alone' } | { kind: 'shared'; key: WebKey }

/**
 * `use`: `cia credits buy` (after the purchase), `credits on`, `credits status`, `wallet backup`.
 * `replace`: a command that replaced the web key; its old key is already in `replaced`.
 */
export type Mode = 'use' | 'replace'

/**
 * What a typed yes is asked for: a key replaced on this device before, a key this device never
 * knew, or (in the four commands) a move from a known old key to the key of this wallet.
 */
export type Question = 'replaced' | 'unknown' | 'known'

export type Decision =
  /** No join, no line. `remember`: the service joins this key; keep it in the record. */
  | { kind: 'nothing'; remember: boolean }
  /** Join this key. `from`: the key it takes the place of, reported as Done or Not done. */
  | { kind: 'join'; from: WebKey | null; again: boolean; ask: Question | null }
  /** No join; one line. `twice`: the second end, kept in the record. */
  | { kind: 'stop'; say: 'two_wallets' | 'replaced'; twice: boolean }
  /** `use`: a move from a known old key waits for a terminal where a question may be asked. */
  | { kind: 'later'; from: WebKey }
  /** The service joins a key this device does not know. Nothing changes; one line names it. */
  | { kind: 'foreign'; other: WebKey }
  /** `replace` only: the service joins the new key already. */
  | { kind: 'done'; from: WebKey | null }
  /** `replace` without a terminal: an old join is known or shown, and nothing moves. */
  | { kind: 'not_done'; from: WebKey }
  /** `replace` without a terminal, no old join known: nothing was joined, nothing can be said. */
  | { kind: 'unchecked' }

type Input = Readonly<{
  mode: Mode
  server: ServerView
  entry: JoinEntry
  key: WebKey | null
  /** A real terminal. Without one, nothing is ever joined or moved. */
  terminal: boolean
  /** A typed yes may be asked here. `wallet backup` and the end of a purchase never ask. */
  mayAsk: boolean
  /** Unix seconds. */
  now: number
}>

/**
 * One table for every command. Credit moves from one Base key to another only with a person in a
 * terminal: in a replacing command the customer has just typed it, in the four commands a typed
 * yes names both keys. A first join, with no other key anywhere, needs no question.
 */
export function decide(input: Input): Decision {
  const { mode, server, entry, key, terminal, mayAsk, now } = input
  if (key === null) return { kind: 'nothing', remember: false }
  if (mode === 'use' && !terminal) return { kind: 'nothing', remember: false }
  const putBack = among(entry.replaced, key)
  const known = (other: WebKey) => among(entry.replaced, other) || sameKey(entry.joined, other)
  // The old key in play: the one the service shows, or the one the record joined last.
  const shown = server.kind === 'shared' && !sameKey(server.key, key) ? server.key : null
  const owed = server.kind !== 'shared' && entry.joined && !sameKey(entry.joined, key) ? entry.joined : null
  if (server.kind === 'shared' && sameKey(server.key, key))
    return mode === 'replace' ? { kind: 'done', from: null } : { kind: 'nothing', remember: !sameKey(entry.joined, key) }
  if (mode === 'replace') {
    if (!terminal) return shown ? { kind: 'not_done', from: shown } : owed ? { kind: 'not_done', from: owed } : { kind: 'unchecked' }
    if (shown && !known(shown)) return { kind: 'join', from: shown, again: false, ask: 'unknown' }
    const from = shown ?? owed
    if (putBack) return { kind: 'join', from, again: false, ask: 'replaced' }
    return { kind: 'join', from, again: false, ask: null }
  }
  if (shown && !known(shown)) return { kind: 'foreign', other: shown }
  const from = shown ?? owed
  if (from) return mayAsk ? { kind: 'join', from, again: false, ask: 'known' } : { kind: 'later', from }
  if (putBack) return mayAsk ? { kind: 'join', from: null, again: false, ask: 'replaced' } : { kind: 'stop', say: 'replaced', twice: false }
  if (sameKey(entry.joined, key)) {
    const recent = entry.ended >= 1 && entry.ended_at !== null && now - entry.ended_at <= END_WINDOW_SECONDS
    if (recent) return { kind: 'stop', say: 'two_wallets', twice: entry.ended < 2 }
    return { kind: 'join', from: null, again: true, ask: null }
  }
  return { kind: 'join', from: null, again: false, ask: null }
}

/** A join that did not work, in `use`: why, in one line. Quiet when no payment exists yet or the web is closed. */
export type Fault = 'quiet' | 'closed' | 'already_shared' | 'no_answer' | 'limit_later' | 'limit_tomorrow' | 'clock' | 'refused' | 'changed'

type Refusal = Readonly<{ status: number; code: ServiceCode | null; retryAfter: number | null; address?: string }>

export function joinFault(reply: Refusal | 'lost'): Fault {
  if (reply === 'lost') return 'no_answer'
  if (reply.code === 'no_payment_yet') return 'quiet'
  // Without the other address it is just a refusal.
  if (reply.code === 'already_shared') return reply.address ? 'already_shared' : 'refused'
  // Quiet in the four commands; after a key change it means nothing could be checked.
  if (reply.code === 'closed') return 'closed'
  // A service of an earlier release has no such route.
  if (reply.status === 404 && reply.code === null) return 'quiet'
  // The service sends the same short wait for "this minute" and for "5 today": only a long one is tomorrow.
  if (reply.code === 'rate_limited' || reply.status === 429)
    return reply.retryAfter !== null && reply.retryAfter > 3600 ? 'limit_tomorrow' : 'limit_later'
  if (reply.code === 'sign_in_required' || reply.status === 401) return 'clock'
  if (reply.code === 'unavailable' || reply.status >= 500) return 'no_answer'
  return 'refused'
}

// ---------------------------------------------------------------------------------------------
// The words for the Base key, the one kind of web key today.

const show = (key: WebKey) => getAddress(key.address)

export const FIRST_JOIN =
  'Anyone with your Base key can use the credit you buy with this wallet. If the key leaks, replace it with `cia wallet import - --force`.'
export const JOINED_AGAIN =
  'Your Base key had stopped using the credit of this wallet. cia gave it back once. If another cia wallet uses the same Base key, give each wallet its own.'
/**
 * The second end within 7 days. While the service drains its web side it shows no join for a
 * moment, so a wallet joined again once before can see this line then by mistake.
 */
export const TWO_WALLETS =
  'Another cia wallet uses this Base key, so it no longer uses the credit of this wallet. Give this wallet its own Base key with `cia wallet import - --force`.'
export const REPLACED_NO_TERMINAL =
  'This Base key was replaced on this device, so it does not use your credit. To allow it again, run `cia credits status` in a terminal.'
export const SAY: Readonly<Record<'first' | 'again' | 'two_wallets' | 'replaced', string>> = {
  first: FIRST_JOIN,
  again: JOINED_AGAIN,
  two_wallets: TWO_WALLETS,
  replaced: REPLACED_NO_TERMINAL,
}

export const REPLACED_QUESTION =
  'This Base key was replaced on this device before. Let it use your credit again? Type yes to continue: '
const MADE_IT = 'Only say yes if you made the new key yourself.'
export const unknownQuestion = (other: WebKey) =>
  'Your credit is used with Base key ' + show(other) + ', which is not in this wallet. Let the key of this wallet take its place? ' + MADE_IT + ' Type yes to continue: '
export const knownQuestion = (from: WebKey, to: WebKey) =>
  'Your credit is still used with the old Base key ' + show(from) + '. Move it to the key of this wallet, ' + show(to) + '? ' + MADE_IT + ' Type yes to continue: '
export const knownDeclinedText = (from: WebKey) => 'Nothing was moved. The old Base key ' + show(from) + ' can still use your credit.'
/** After a typed yes the service took nothing (closed, or no payment yet): never silence then. */
export const NOT_TAKEN_AFTER_YES = 'Nothing was moved: Chain Insights did not take it now. Run `cia credits status` later.'
export const knownLaterText = (from: WebKey) =>
  'Your credit is still used with the old Base key ' + show(from) + '. Run `cia credits status` in a terminal to move it to the key of this wallet.'
export const foreignText = (other: WebKey) =>
  'Your credit is used with Base key ' + show(other) + ', which is not in this wallet. If you do not know that key, run `cia wallet import - --force` with a new Base key from your browser wallet, one you made yourself.'

const STATUS_AGAIN = 'Run `cia credits status` '
export const FAULT: Readonly<Record<Exclude<Fault, 'quiet' | 'closed' | 'already_shared'>, string>> = {
  no_answer: 'Your Base key does not use this credit yet: Chain Insights did not answer. ' + STATUS_AGAIN + 'later.',
  limit_later: 'Your Base key does not use this credit yet: Chain Insights is limiting requests now. ' + STATUS_AGAIN + 'later.',
  limit_tomorrow: 'Your Base key does not use this credit yet: Chain Insights is limiting requests for today. ' + STATUS_AGAIN + 'tomorrow.',
  clock: 'Your Base key does not use this credit yet: Chain Insights did not accept the signatures. Check the clock of this computer, then ' + STATUS_AGAIN.toLowerCase() + 'again.',
  refused: 'Your Base key does not use this credit yet: Chain Insights refused it. ' + STATUS_AGAIN + 'later.',
  changed: 'Your wallet changed during this command, so cia shared nothing. ' + STATUS_AGAIN + 'again.',
}

/** `stays`: what the old key bought itself and keeps; null when it was not read. */
export function doneText(from: WebKey | null, to: WebKey, stays: string | null) {
  return [
    'Done: the new Base key ' + show(to) + ' uses your credit.' + (from ? ' The old key ' + show(from) + ' no longer does.' : ''),
    'An investigation that is already running with the old key can still finish.',
    stays === null
      ? 'Credit the old key bought itself stays with it.'
      : nano(stays) > 0n
        ? dollars(stays) + ' that the old key bought itself stays with it.'
        : 'Nothing stays with the old key.',
  ].join('\n')
}

/** `command`: the command to run again, as the customer typed it. */
export const notDoneText = (from: WebKey, command: string) =>
  'Not done: the old Base key ' + show(from) + ' can still use your credit. Run `' + command + '` again.'
export const notDoneNoTerminalText = (from: WebKey) =>
  'Not done: the old Base key ' + show(from) + ' can still use your credit. Run `cia credits status` in a terminal.'
export const UNCHECKED_NO_TERMINAL =
  'Not checked: this command did not run in a terminal, so cia moved nothing. If the old Base key used your credit, it still can. Run `cia credits status` in a terminal.'
/** Why nothing could be checked after a key change, in a few words before the rest. */
export const UNCHECKED_WHY: Readonly<Record<Exclude<Fault, 'quiet' | 'closed' | 'already_shared'>, string>> = {
  no_answer: 'Chain Insights did not answer.',
  limit_later: 'Chain Insights is limiting requests now.',
  limit_tomorrow: 'Chain Insights is limiting requests for today.',
  clock: 'Chain Insights did not accept the signatures. Check the clock of this computer.',
  refused: 'Chain Insights refused it.',
  changed: 'Your wallet changed during this command.',
}
/** The record cannot be used: it is left where it is, and nothing is joined in this command. */
export type Blocked = 'unreadable' | 'newer'
export const BLOCKED_TEXT: Readonly<Record<Blocked, string>> = {
  unreadable: 'The record of which Base key uses your credit could not be read, so cia changed nothing. Run the command again.',
  newer: 'The record of which Base key uses your credit was written by a newer cia, so cia changed nothing. Run `cia update`.',
}
export const BLOCKED_WHY: Readonly<Record<Blocked, string>> = {
  unreadable: 'The record of which Base key uses your credit could not be read.',
  newer: 'The record of which Base key uses your credit was written by a newer cia. Run `cia update`.',
}
export const uncheckedText = (from: WebKey | null, command: string, why: string = UNCHECKED_WHY.no_answer) =>
  'Not checked: ' + why + ' If the old Base key' + (from ? ' ' + show(from) : '') + ' used your credit, it still can. Run `' + command + '` again.'
export const CLOSED_UNCHECKED =
  'The web app is closed now, so cia could not check whether the old Base key used your credit. Run `cia credits status` when it is open.'
export const OTHER_ENDPOINT_UNCHECKED =
  'Not checked: this device uses another Chain Insights endpoint, so cia could not check whether the old Base key used your credit. Run `cia config reset`, then `cia credits status`.'
export const TEST_KEY_UNCHECKED =
  'Not checked: this device uses a test key, so cia could not check whether the old Base key used your credit. Run `cia debug off`, then `cia credits status`.'
export const notDonePutBackText = (command: string) =>
  'Not done: this Base key was replaced on this device before, so it does not use your credit. Run `' + command + '` in a terminal to allow it.'
/** `already_shared` of the Base key's join: the full other address, a 5… or a 0x… one. */
export const alreadySharedText = (address: string) =>
  'This wallet already shares credit with ' + address + '. End that on the web page first, or replace the Base key with `cia wallet import - --force`.'

// ---------------------------------------------------------------------------------------------
// The claim: this cia key uses the credit of its own wallet's 5… address, so what that address
// bought in the web app counts in cia. Sent where the join is sent, after it; never a question,
// never a line on success: for the customer it is one wallet.

/** What the service said about the claim, as the decision reads it. */
export type ClaimView =
  /** A balance. `claimed`: the 5… address this key uses, null for none, undefined from a server that knows no claim. */
  | { kind: 'credit'; claimed: string | null | undefined }
  /** No ledger row for this key yet: who paid only on the web gets it as a second try. */
  | { kind: 'no_payment_yet' }
  | { kind: 'other' }

export function decideClaim(input: { view: ClaimView; owner: string; terminal: boolean; testKey: boolean }): 'send' | 'nothing' {
  const { view, owner, terminal, testKey } = input
  if (!terminal || testKey) return 'nothing'
  if (view.kind === 'no_payment_yet') return 'send'
  if (view.kind !== 'credit' || view.claimed === undefined || view.claimed === owner) return 'nothing'
  return 'send'
}

/**
 * `already_shared` of the claim. Replacing the Base key does not end it, and a join made by cia
 * is never ended on the web page, so the sentence says only what is sure.
 */
export const claimSharedText = (address: string) =>
  'This wallet already shares credit with ' + address + ', so cia changed nothing.'

/** A claim that did not work for another reason: one line, with the wallet's address. */
export const claimFaultText = (owner: string, why: string) =>
  'The credit of your Bittensor wallet ' + owner + ' does not count in cia yet. ' + why + ' Run `cia credits status` later.'
export const NO_CREDIT_OLD = 'No credit was used with the old key.'
export const brokenRecordText = (name: string) =>
  'The record of which Base key uses your credit could not be read. It is kept as ' + name + ', and a new one starts.'
