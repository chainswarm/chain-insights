import { hexToU8a, stringToU8a, u8aConcat } from '@polkadot/util'
import { blake2AsU8a, encodeAddress } from '@polkadot/util-crypto'
import type { Account } from 'viem'
import { CURRENT_PUBLISHER, isWalletEndpoint } from '../identity.js'
import { request, type Reply } from '../service.js'
import { readCredit, type CreditRead } from '../session.js'
import {
  brokenRecordText,
  decide,
  doneText,
  FAULT,
  FIRST_JOIN,
  foreignText,
  joinFault,
  CLOSED_UNCHECKED,
  NO_CREDIT_OLD,
  alreadySharedText,
  claimFaultText,
  claimSharedText,
  decideClaim,
  type ClaimView,
  BLOCKED_TEXT,
  BLOCKED_WHY,
  knownDeclinedText,
  NOT_TAKEN_AFTER_YES,
  knownLaterText,
  knownQuestion,
  notDoneNoTerminalText,
  notDonePutBackText,
  UNCHECKED_NO_TERMINAL,
  OTHER_ENDPOINT_UNCHECKED,
  TEST_KEY_UNCHECKED,
  UNCHECKED_WHY,
  type Fault,
  notDoneText,
  REPLACED_QUESTION,
  SAY,
  sameKey,
  uncheckedText,
  unknownQuestion,
  type Decision,
  type JoinEntry,
  type Mode,
  type ServerView,
  type WebKey,
} from './join.js'
import { sendClaim, sendLink } from './link.js'
import { terminalIo, type Io } from './prompt.js'
import type { NativeWallet } from './vault.js'

// The shell of the join: it reads the record and the service, asks, signs and writes. Every
// decision is in join.ts. Nothing here throws: a join that fails never stops the command. No
// part runs while this process holds the wallet lock: a purchase and a status read join after it.

type BaseKey = Pick<Account, 'address' | 'signMessage'>

/** The Base key as a web key: kind `base`, lower-case address. */
export const baseWebKey = (address: string): WebKey => ({ kind: 'base', address: address.toLowerCase() })

/** A test key set with `cia debug on`: nothing is joined or sent for it. */
async function testKeyMode() {
  const { loadConfig } = await import('../../config/index.js')
  const config = await loadConfig()
  return config.graphMcpMode === 'debug' && Boolean(config.graphMcpAuthToken?.trim())
}

/** The Base key of the wallet file. Never a test key, a public key or a key from elsewhere. */
async function walletBaseKey(): Promise<BaseKey | null> {
  if (await testKeyMode()) return null
  const { isWalletConfigured } = await import('../../wallet/index.js')
  if (!(await isWalletConfigured())) return null
  const { paymentAccount } = await import('../../wallet/free-key-link.js')
  return paymentAccount().catch(() => null)
}

/** The account the service books for an EVM wallet: SS58 (42) of blake2b-256("evm:" + its 20 bytes). */
export function evmAccount(address: string) {
  return encodeAddress(blake2AsU8a(u8aConcat(stringToU8a('evm:'), hexToU8a(address.toLowerCase())), 256), 42)
}

/** The service's answer as the decision reads it. Null when it gave none. */
export function viewOf(read: CreditRead): ServerView | null {
  if (read.kind === 'credit')
    // The service names the joined key by its EVM address: a Base key.
    // Other accounts of the owner without a Base wallet joined: alone, as far as the join goes.
    return read.credit.shared?.wallet ? { kind: 'shared', key: baseWebKey(read.credit.shared.wallet) } : { kind: 'alone' }
  return read.code === 'no_payment_yet' ? { kind: 'no_payment_yet' } : null
}

export type JoinContext = Readonly<{
  endpoint: string
  wallet: NativeWallet
  /** The passphrase the command already unlocked; null for a wallet of this release. */
  passphrase: string | null
  io?: Io
  /** False in `wallet backup` and after a purchase: a terminal, but no question. */
  mayAsk?: boolean
  base?: () => Promise<BaseKey | null>
  send?: (request: Request) => Promise<Reply>
  now?: () => number
}>

type Run = Readonly<{
  mode: Mode
  ctx: JoinContext
  io: Io
  base: BaseKey
  key: WebKey
  payer: string
  entry: JoinEntry
  /** What the old key bought itself and keeps, for Done. */
  stays?: string | null
  /** Read the service again: did the new key take the place? */
  reread: () => Promise<ServerView | null>
  /** The command to run again, as typed. */
  command: string
  /** A result line: stdout for the replacing commands, stderr for the others. */
  report: (text: string) => void
}>

function link(run: Run) {
  return import('./device.js').then(async ({ signedPost }) => {
    const { withSigner } = await import('./vault.js')
    return sendLink({
      base: run.base,
      payer: run.payer,
      signPayer: (path, bytes) =>
        withSigner(run.ctx.wallet, run.ctx.passphrase, 'payer', async (signer) => signedPost(signer, path, bytes, CURRENT_PUBLISHER)),
      send: run.ctx.send ?? ((signed) => request(signed)),
    })
  })
}

const now = (ctx: JoinContext) => ctx.now?.() ?? Math.floor(Date.now() / 1000)

/**
 * The result line of a replacing command when no old join is known and the join was refused.
 * "No credit was used" only when the service said so: no payment yet, or no such route.
 */
function replaceFault(fault: Fault, command: string) {
  if (fault === 'quiet') return NO_CREDIT_OLD
  if (fault === 'closed') return CLOSED_UNCHECKED
  return uncheckedText(null, command, UNCHECKED_WHY[fault === 'already_shared' ? 'refused' : fault])
}

/** Carry out one decision. True when a join was made, so the caller reads the credit again. */
async function carry(run: Run, decision: Decision): Promise<boolean> {
  const { mode, io, key, payer, report, command } = run
  const files = await import('./files.js')
  // A line for every result in `replace`; in `use` only what is worth saying.
  const failed = (from: WebKey | null, fault: Fault) => {
    if (mode === 'replace') report(from ? notDoneText(from, command) : replaceFault(fault, command))
    else if (fault !== 'quiet' && fault !== 'closed') report(from ? notDoneText(from, command) : FAULT[fault === 'already_shared' ? 'refused' : fault])
    return false
  }
  switch (decision.kind) {
    case 'nothing':
      if (decision.remember) await files.updateJoin(payer, (e) => ({ ...e, joined: key }))
      return false
    case 'later':
      report(knownLaterText(decision.from))
      return false
    case 'unchecked':
      report(UNCHECKED_NO_TERMINAL)
      return false
    case 'stop':
      report(SAY[decision.say])
      if (decision.twice) await files.updateJoin(payer, (e) => ({ ...e, ended: 2, ended_at: now(run.ctx) }))
      return false
    case 'foreign':
      report(foreignText(decision.other))
      return false
    case 'done':
      report(doneText(decision.from, key, null))
      return false
    case 'not_done':
      report(notDoneNoTerminalText(decision.from))
      return false
  }
  const { from, again, ask } = decision
  if (ask) {
    const question = ask === 'replaced' ? REPLACED_QUESTION : ask === 'unknown' ? unknownQuestion(from!) : knownQuestion(from!, key)
    if ((await io.ask(question)).trim().toLowerCase() !== 'yes') {
      if (mode === 'replace') report(from ? notDoneText(from, command) : notDonePutBackText(command))
      else if (from) report(knownDeclinedText(from))
      return false
    }
  }
  // The wallet file and the record must still be as they were when this was decided.
  if (!(await files.joinUnchanged(payer, key.address, run.entry))) return failed(from, 'changed')
  let fault: Fault
  try {
    const outcome = await link(run)
    fault = outcome.ok ? 'quiet' : joinFault(outcome)
    // Shared with another Bittensor wallet on the web page: one line names it, in every command.
    if (!outcome.ok && fault === 'already_shared') {
      report(alreadySharedText(outcome.address!))
      return false
    }
    // A person said yes: a quiet refusal still gets its one line.
    if (!outcome.ok && mode === 'use' && ask && (fault === 'quiet' || fault === 'closed')) {
      report(from ? knownDeclinedText(from) : NOT_TAKEN_AFTER_YES)
      return false
    }
    if (!outcome.ok) return failed(from, fault)
  } catch {
    return failed(from, 'no_answer')
  }
  const written = await files.updateJoin(payer, (e) => ({
    joined: key,
    // Out of `replaced` only after a yes to the question for exactly that: a key put back.
    replaced: ask === 'replaced' ? e.replaced.filter((value) => !sameKey(value, key)) : e.replaced,
    ended: again ? 1 : sameKey(e.joined, key) ? e.ended : 0,
    ended_at: again ? now(run.ctx) : sameKey(e.joined, key) ? e.ended_at : null,
  }))
  if (from) {
    // Done only when the record is written and the service names the new key.
    const after = written ? await run.reread().catch(() => null) : null
    if (after?.kind !== 'shared' || !sameKey(after.key, key)) {
      failed(from, 'no_answer')
      return true
    }
    report(doneText(from, key, run.stays ?? null))
    return true
  }
  if (mode === 'replace') report(NO_CREDIT_OLD)
  report(again ? SAY.again : FIRST_JOIN)
  return true
}

/**
 * The join of `cia credits buy`, `credits on`, `credits status` and `wallet backup`, after the
 * credit was read and outside every wallet lock. True when a join was made: read again.
 * Only in a real terminal; piped or run by an agent it does nothing and says nothing. Its lines go
 * to stderr, so `--json` stays clean.
 */
export async function joinAfterRead(ctx: JoinContext, read: CreditRead): Promise<boolean> {
  const io = ctx.io ?? terminalIo
  if (!io.terminal()) return false
  // The Base key's join first, then the claim of the wallet's own 5… address, at most once each.
  const joined = await baseJoin(ctx, read, io)
  // With no payment yet, the claim follows also after a join: the first command after a restore then
  // shows the credit of both addresses. A service without the claim answers 404, and nothing is said.
  const claimed = await claimAfterRead(ctx, read, io)
  return joined || claimed
}

/** The claim view of a read. A refusal with no payment yet asks for the claim as a second try. */
function claimView(read: CreditRead): ClaimView {
  if (read.kind === 'credit') return { kind: 'credit', claimed: read.credit.claimed }
  return read.code === 'no_payment_yet' ? { kind: 'no_payment_yet' } : { kind: 'other' }
}

/** Send the claim when the service does not show it yet. True when it was accepted. Never throws. */
async function claimAfterRead(ctx: JoinContext, read: CreditRead, io: Io): Promise<boolean> {
  const owner = ctx.wallet.owner.address
  try {
    if (decideClaim({ view: claimView(read), owner, terminal: io.terminal(), testKey: await testKeyMode() }) !== 'send') return false
    const { signedPost } = await import('./device.js')
    const { withSigner } = await import('./vault.js')
    const outcome = await sendClaim({
      owner,
      payer: ctx.wallet.payer.address,
      signOwner: (text) =>
        withSigner(ctx.wallet, ctx.passphrase, 'owner', async (signer) => '0x' + Buffer.from(signer.sign(Buffer.from(text, 'utf8'))).toString('hex')),
      signPayer: (path, bytes) =>
        withSigner(ctx.wallet, ctx.passphrase, 'payer', async (signer) => signedPost(signer, path, bytes, CURRENT_PUBLISHER)),
      send: ctx.send ?? ((signed) => request(signed)),
      now: ctx.now,
    })
    if (outcome.ok) return true
    const fault = joinFault(outcome)
    if (fault === 'already_shared') io.say(claimSharedText(outcome.address!))
    else if (fault !== 'quiet' && fault !== 'closed') io.say(claimFaultText(owner, UNCHECKED_WHY[fault]))
    return false
  } catch {
    io.say(claimFaultText(owner, UNCHECKED_WHY.no_answer))
    return false
  }
}

async function baseJoin(ctx: JoinContext, read: CreditRead, io: Io): Promise<boolean> {
  try {
    const server = viewOf(read)
    if (!server) return false
    const base = await (ctx.base ?? walletBaseKey)()
    if (!base) return false
    const files = await import('./files.js')
    const payer = ctx.wallet.payer.address
    const { entry, broken, blocked } = await files.readJoin(payer)
    if (broken) io.say(brokenRecordText(broken))
    // A record that cannot be read now, or comes from a newer cia, is left alone: no join.
    if (blocked) {
      io.say(BLOCKED_TEXT[blocked])
      return false
    }
    const key = baseWebKey(base.address)
    const decision = decide({ mode: 'use', server, entry, key, terminal: true, mayAsk: ctx.mayAsk ?? true, now: now(ctx) })
    return await carry(
      {
        mode: 'use',
        ctx,
        io,
        base,
        key,
        payer,
        entry,
        reread: async () => viewOf(await readCredit(ctx.endpoint, ctx.wallet, ctx.passphrase)),
        command: 'cia credits status',
        report: (text) => io.say(text),
      },
      decision
    )
  } catch {
    io.say(FAULT.no_answer)
    return false
  }
}

/** readCredit, then the join, then readCredit once more when a join was made. */
export async function readCreditAndJoin(ctx: JoinContext, select = false): Promise<CreditRead> {
  const first = await readCredit(ctx.endpoint, ctx.wallet, ctx.passphrase, select)
  if (!(await joinAfterRead(ctx, first))) return first
  return readCredit(ctx.endpoint, ctx.wallet, ctx.passphrase, select).catch(() => first)
}

/** `wallet backup` waits at most this long for the join. */
export const BACKUP_WAIT_MS = 3_000

/** The value of `run`, or 'late' after `ms`. */
export async function within<T>(run: Promise<T>, ms: number): Promise<T | 'late'> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), ms)
    timer.unref()
  })
  try {
    return await Promise.race([run, late])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * After `wallet import --force`, `wallet restore` or `wallet create` replaced the Base key and
 * kept the Bittensor payment key. `previous`: the Base address before the write, null when it
 * could not be read. `command`: to run again, as typed. Prints exactly one result line: Done,
 * Not done, Not checked, or that no credit was used with the old key. Never throws: the key
 * change itself is already done.
 */
export async function moveJoin(input: {
  previous: string | null
  command: string
  io?: Io
  base?: () => Promise<BaseKey | null>
  send?: (request: Request) => Promise<Reply>
  print?: (text: string) => void
  now?: () => number
}): Promise<void> {
  const print = input.print ?? ((text: string) => console.log(text))
  const io = input.io ?? terminalIo
  let previous: WebKey | null = null
  try {
    const files = await import('./files.js')
    const wallet = await files.readWallet().catch(() => null)
    const base = wallet ? await (input.base ?? walletBaseKey)() : null
    // A wallet without a Bittensor key has no prepaid credit: nothing to say.
    if (!wallet) return
    const { loadConfig } = await import('../../config/index.js')
    const config = await loadConfig()
    if (config.graphMcpMode === 'debug' && config.graphMcpAuthToken?.trim()) return print(TEST_KEY_UNCHECKED)
    if (!base) return
    const payer = wallet.payer.address
    const key = baseWebKey(base.address)
    const read = await files.readJoin(payer)
    if (read.broken) print(brokenRecordText(read.broken))
    if (read.blocked) return print(uncheckedText(input.previous ? baseWebKey(input.previous) : null, input.command, BLOCKED_WHY[read.blocked]))
    // An older locked file gives no address: the key this device joined last stands in for it.
    previous = input.previous ? baseWebKey(input.previous) : read.entry.joined && !sameKey(read.entry.joined, key) ? read.entry.joined : null
    // Remembered also without internet: a replaced key never gets the credit again by itself.
    const old = previous
    if (old && !sameKey(old, key) && !read.entry.replaced.some((value) => sameKey(value, old))) {
      const kept = await files.updateJoin(payer, (e) => ({ ...e, replaced: [...e.replaced, old].slice(-32) }))
      if (!kept) return print(notDoneText(old, input.command))
    }
    const { entry } = await files.readJoin(payer)
    // The same Base key again, with no old key known here: nothing can move, nothing is said.
    const changed = previous !== null && !sameKey(previous, key)
    const owed = entry.replaced.some((value) => !sameKey(value, key)) || (entry.joined !== null && !sameKey(entry.joined, key))
    if (!changed && !owed) return
    const endpoint = config.graphMcpEndpoint
    if (!isWalletEndpoint(endpoint)) return print(OTHER_ENDPOINT_UNCHECKED)
    const { unlockLocal } = await import('./keychain.js')
    const ctx: JoinContext = { endpoint, wallet, passphrase: await unlockLocal(wallet), io, send: input.send, now: input.now }
    const credit = await readCredit(endpoint, wallet, ctx.passphrase)
    const server = viewOf(credit)
    if (!server) {
      const fault = credit.kind === 'refused' ? joinFault(credit) : 'no_answer'
      return print(fault === 'closed' ? CLOSED_UNCHECKED : uncheckedText(previous, input.command, fault === 'quiet' ? undefined : UNCHECKED_WHY[fault === 'already_shared' ? 'refused' : fault]))
    }
    const decision = decide({ mode: 'replace', server, entry, key, terminal: io.terminal(), mayAsk: true, now: now(ctx) })
    // What the old key bought itself, as the service shows it before the move.
    // Found by the old key's own address, as the service books it; with several accounts "the one
    // that is not mine" means nothing.
    const oldAccount = decision.kind === 'join' && decision.from ? evmAccount(decision.from.address) : null
    const stays =
      credit.kind === 'credit' && oldAccount ? (credit.credit.shared?.accounts.find((row) => row.hotkey === oldAccount)?.remaining_usd ?? null) : null
    await carry(
      {
        mode: 'replace',
        ctx,
        io,
        base,
        key,
        payer,
        entry,
        stays,
        reread: async () => viewOf(await readCredit(endpoint, wallet, ctx.passphrase)),
        command: input.command,
        report: print,
      },
      decision
    )
  } catch {
    print(uncheckedText(previous, input.command))
  }
}
