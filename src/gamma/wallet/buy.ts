import { setTimeout as sleep } from 'node:timers/promises'
import type { ApiPromise } from '@polkadot/api'
import { GammaError, isWalletEndpoint, WALLET_ORIGIN } from '../identity.js'
import { nano, serviceListing, type Credit } from '../service.js'
import { awaitCredit, readCredit } from '../session.js'
import { joinAfterRead } from './join-shell.js'
import { probeTokenStore } from '../storage.js'
import { RECONNECTING } from '../quiet.js'
import * as chain from './chain.js'
import { clearRecord, readRecord, withWalletLock, writeRecord, type Recorded } from './files.js'
import {
  BLOCKED_TEXT,
  blockedText,
  creditWaiting,
  earlierPaymentWent,
  earlierText,
  ERA,
  fitApproval,
  plan,
  reviewText,
  settle,
  shortfall,
  shortText,
  withinApproval,
  type Cents,
  type ChainView,
  type Context,
  type CreditView,
  type Fees,
  type OrderRecord,
  type Outcome,
  type Phase,
  type Plan,
  type Quote,
  type Seen,
  type Step,
} from './plan.js'
import { Approved, terminalIo, type Io } from './prompt.js'
import { withSigner, type NativeWallet, type WalletAddresses } from './vault.js'

// The shell of a purchase. plan() decides; this reads, asks once, signs, records and sends.
// Bittensor, the service and the terminal are ports, so the money rules run in memory in tests.

type Customer = { endpoint: string; wallet: NativeWallet; passphrase: string | null }

/** From the record on, every error says this: the call may have reached the chain. */
export const LOST_TEXT =
  'The connection to Bittensor was lost after this step was sent. Do not pay again. Check it with `cia credits status`.'

/** One finalized block as the chain port read it. `handle` belongs to the port. */
export type Block = Readonly<{ view: ChainView; handle: unknown }>
/** A signed call. It goes out only with the proof that its record is on disk. */
export type Signed = Readonly<{ hash: string; nonce: number; send(recorded: Recorded): Promise<boolean> }>

/** Bittensor, through one connection to one node. */
export interface ChainPort {
  snapshot(): Promise<Block>
  quoteMint(block: Block, target: bigint): Promise<Quote>
  fee(block: Block, step: Step): Promise<bigint>
  sign(block: Block, step: Step): Promise<Signed>
  seen(record: OrderRecord): Promise<Seen>
  /** A new connection to the same node. */
  reconnect(): Promise<void>
}

/** Our service: its listing, this wallet's credit, the sign-in store. */
export interface ServicePort {
  listing(): Promise<{ accepting: boolean; time: number | null }>
  credit(select: boolean): Promise<{ view: CreditView; credit: Credit | null }>
  awaitCredit(): Promise<void>
  probeStore(): Promise<string | null>
  /** The join of the two keys, after the purchase and outside its lock. The credit read again, or null. */
  join?(): Promise<Credit | null>
}

export type Deps = Readonly<{
  open<T>(run: (chain: ChainPort) => Promise<T>): Promise<T>
  service: ServicePort
  io: Io
  wait(ms: number): Promise<void>
}>

function addresses(wallet: NativeWallet): WalletAddresses {
  return { owner: wallet.owner.address, payer: wallet.payer.address }
}

function chainPort(api: ApiPromise, link: chain.Link, customer: Customer): ChainPort {
  const wallet = addresses(customer.wallet)
  let live = api
  const snap = (block: Block) => block.handle as chain.Snapshot
  return {
    async snapshot() {
      const read = await chain.snapshot(live, wallet)
      return { view: read.view, handle: read }
    },
    quoteMint: (block, target) => chain.quoteMint(snap(block), target),
    fee: (block, step) => (block.view.runtime ? chain.fee(live, snap(block), wallet, step) : Promise.resolve(0n)),
    sign(block, step) {
      const role = step.kind === 'spend' ? 'payer' : 'owner'
      return withSigner(customer.wallet, customer.passphrase, role, (signer) =>
        chain.sign(live, snap(block), wallet, step, signer)
      )
    },
    seen: (record) => chain.seen(live, record, wallet),
    async reconnect() {
      live = await link.reconnect()
    },
  }
}

/** The service's credit of this wallet as the plan reads it. A failed read is `unknown`, never none. */
export async function creditOf(customer: Customer, select: boolean): Promise<{ view: CreditView; credit: Credit | null }> {
  const read = await readCredit(customer.endpoint, customer.wallet, customer.passphrase, select).catch(() => null)
  if (read?.kind === 'credit') return { view: { kind: 'credited', credited: nano(read.credit.credited_usd) }, credit: read.credit }
  if (read?.kind === 'refused' && read.code === 'no_payment_yet') return { view: { kind: 'none' }, credit: null }
  return { view: { kind: 'unknown' }, credit: null }
}

export function realDeps(customer: Customer): Deps {
  return {
    open: (run) => chain.withFinney((api, link) => run(chainPort(api, link, customer))),
    service: {
      listing: () => serviceListing(WALLET_ORIGIN).catch(() => ({ accepting: false, time: null })),
      credit: (select) => creditOf(customer, select),
      // After the purchase, outside its lock, once: the Base key gets this credit. No question here.
      async join() {
        const ctx = { endpoint: customer.endpoint, wallet: customer.wallet, passphrase: customer.passphrase, mayAsk: false }
        const read = await readCredit(customer.endpoint, customer.wallet, customer.passphrase)
        if (!(await joinAfterRead(ctx, read))) return null
        const again = await readCredit(customer.endpoint, customer.wallet, customer.passphrase)
        return again.kind === 'credit' ? again.credit : null
      },
      awaitCredit: () => awaitCredit(customer.wallet.payer.address),
      probeStore: probeTokenStore,
    },
    io: terminalIo,
    wait: (ms) => sleep(ms).then(() => undefined),
  }
}

/** Resolve an earlier signed call of this wallet. Inside its era an unknown one blocks a new payment. */
export async function resolveRecord(port: Pick<ChainPort, 'seen'>, owner: string) {
  const record = await readRecord(owner)
  if (!record) return null
  const outcome = settle(record, await port.seen(record))
  if (outcome !== 'unknown') await clearRecord(owner, record)
  return { record, outcome, text: earlierText(record, outcome) }
}

async function draft(port: ChainPort, block: Block, cents: Cents, ctx: Context) {
  const need = shortfall(block.view, cents)
  const quote = need.mint > 0n && block.view.runtime && block.view.price > 0n ? await port.quoteMint(block, need.mint) : null
  const [assign, mint, spend] = await Promise.all([
    need.assign > 0n ? port.fee(block, { kind: 'assign', amount: need.assign }) : 0n,
    quote ? port.fee(block, { kind: 'mint', input: quote.input, minimum: quote.minimum }) : 0n,
    port.fee(block, { kind: 'spend', amount: cents * 10_000_000n }),
  ])
  const fees: Fees = { assign, mint, spend }
  return plan({ view: block.view, ctx, cents, quote, fees })
}

function refusal(result: Plan): string {
  if (result.kind === 'blocked') return blockedText(result)
  if (result.kind === 'short') return shortText(result.have, result.need)
  return 'Cannot plan this purchase. Nothing was sent.'
}

/**
 * Wait for the call's final answer. A dropped connection is replaced by a new one to the same node.
 * The bound is the era plus a margin: after it the record can no longer land, and status settles it.
 */
async function settled(port: ChainPort, deps: Deps, owner: string, record: OrderRecord): Promise<Outcome> {
  // Counted in polls of 6 s, so the bound holds whatever the clock does.
  const limit = Math.ceil(((record.era + 10) * 12_000 + 60_000) / 6_000)
  // One line of ours per drop; the library's own lines stay off the terminal.
  let lost = false
  for (let poll = 0; ; poll++) {
    try {
      const outcome = settle(record, await port.seen(record))
      lost = false
      if (outcome !== 'unknown') {
        await clearRecord(owner, record)
        return outcome
      }
    } catch {
      if (poll > limit) throw new GammaError(LOST_TEXT)
      if (!lost) deps.io.say(RECONNECTING)
      lost = true
      await port.reconnect().catch(() => undefined)
    }
    if (poll > limit) throw new GammaError(LOST_TEXT)
    await deps.wait(6_000)
  }
}

/** One approved step: sign, record, send, wait. Signs nothing without the customer's yes. */
async function execute(port: ChainPort, deps: Deps, owner: string, block: Block, step: Step, approved: Approved) {
  if (!approved.given) throw new GammaError('Cancelled. Nothing was sent.')
  const signed = await port.sign(block, step)
  const record: OrderRecord = {
    phase: step.kind,
    hash: signed.hash,
    nonce: signed.nonce,
    amount: (step.kind === 'mint' ? step.input : step.amount).toString(),
    height: block.view.height,
    era: ERA,
    totalBefore: block.view.total.toString(),
  }
  // The record is on disk before the call can reach the network: send takes its proof.
  const recorded = await writeRecord(owner, record)
  let outcome: Outcome
  try {
    if (!(await signed.send(recorded)))
      deps.io.say('Bittensor did not confirm that it took this step. Waiting for the answer; nothing new is sent.')
    deps.io.say(
      { assign: 'Getting your Gamma ready to pay', mint: 'Buying Gamma with TAO', spend: 'Paying Chain Insights' }[step.kind] +
        '. Waiting for Bittensor to finalize it…'
    )
    outcome = await settled(port, deps, owner, record)
  } catch {
    // From the record on, no error may read as "nothing happened": the call may be on its way.
    throw new GammaError(LOST_TEXT)
  }
  if (outcome === 'final' || outcome === 'paid') return
  throw new GammaError(earlierText(record, outcome).replace('Your earlier ', 'This '))
}

/** `expected`: GammaSpent of this wallet after the spend, nano. Done when nothing waits for credit. */
async function creditAfterSpend(deps: Deps, expected: bigint): Promise<Credit | null> {
  const until = Date.now() + 90_000
  for (;;) {
    const read = await deps.service.credit(true)
    if (read.credit && creditWaiting(expected, read.view) === 0n) return read.credit
    if (Date.now() + 10_000 > until) return null
    await deps.wait(10_000)
  }
}

const DONE: Readonly<Record<Phase, string>> = {
  assign: 'got your Gamma ready to pay',
  mint: 'bought Gamma with TAO',
  spend: 'paid Chain Insights',
}

/** After a step went through, no text may say "Nothing was sent": say what was done. */
function midPurchase(done: readonly Phase[], reason: string) {
  const rest = reason.replace(/\s*Nothing (more )?was sent\.\s*/g, ' ').trim()
  return (
    'This purchase stopped after it ' +
    done.map((phase) => DONE[phase]).join(' and ') +
    '. That Gamma stays in your wallet for your next purchase. No payment to Chain Insights was made. ' +
    rest
  )
}

export type BuyResult =
  | { kind: 'credit'; credit: Credit }
  | { kind: 'waiting' }
  | { kind: 'earlier'; text: string }

/** `cia credits buy --usd`. One typed yes covers the most TAO shown. */
export async function buyCredit(customer: Customer, cents: Cents, deps: Deps = realDeps(customer)): Promise<BuyResult> {
  const wallet = addresses(customer.wallet)
  if (!isWalletEndpoint(customer.endpoint)) throw new GammaError(BLOCKED_TEXT.endpoint_custom)
  const result = await purchaseLocked(customer, cents, deps, wallet)
  // Once the credit has arrived and the lock is free. Never before the review, never in the polls.
  if (result.kind !== 'credit' || !deps.service.join) return result
  const joined = await deps.service.join().catch(() => null)
  return joined ? { kind: 'credit', credit: joined } : result
}

function purchaseLocked(customer: Customer, cents: Cents, deps: Deps, wallet: WalletAddresses): Promise<BuyResult> {
  return withWalletLock(() =>
    deps.open(async (port) => {
      const earlier = await resolveRecord(port, wallet.owner)
      // An earlier spend that just went through ends this command: a second purchase needs a new one.
      if (earlier && earlierPaymentWent(earlier.record, earlier.outcome)) return { kind: 'earlier', text: earlier.text }
      if (earlier) deps.io.say(earlier.text)
      let block = await port.snapshot()
      // Only a wallet that has paid before can have a payment waiting for its credit.
      const credited: CreditView = block.view.total > 0n ? (await deps.service.credit(false)).view : { kind: 'unread' }
      const context = async (): Promise<Context> => {
        const listing = await deps.service.listing()
        return {
          owner: wallet.owner,
          now: Date.now(),
          accepting: listing.accepting,
          serviceTime: listing.time,
          defaultEndpoint: true,
          recordUnknown: earlier?.outcome === 'unknown',
          credit: credited,
        }
      }
      const first = await draft(port, block, cents, await context())
      if (first.kind !== 'ready') throw new GammaError(refusal(first))
      // The sign-in after the payment must be keepable on this device, or nobody may pay.
      const store = await deps.service.probeStore()
      if (store) throw new GammaError('Nothing was sent: the sign-in cannot be kept on this device, because ' + store + '.')
      // Planning only reads. The review and the one yes need the customer at a terminal.
      const approved = await Approved.confirm(reviewText(first, wallet.owner, block.view.price), first, deps.io)
      if (!approved) throw new GammaError('Cancelled. Nothing was sent.')
      const used = { tao: 0n, fee: 0n }
      const done: Phase[] = []
      let expected = 0n
      try {
        for (;;) {
          block = await port.snapshot()
          const next = fitApproval(await draft(port, block, cents, await context()), approved.tao - used.tao)
          if (!withinApproval(approved, used, next)) {
            if (next.kind === 'blocked' || next.kind === 'short') throw new GammaError(refusal(next))
            throw new GammaError(
              'The price changed after your approval. Nothing more was sent. Run `cia credits buy` again to see the new amount.'
            )
          }
          const [step] = next.steps
          await execute(port, deps, wallet.owner, block, step, approved)
          if (step.kind === 'spend') {
            expected = block.view.total + step.amount
            break
          }
          done.push(step.kind)
          if (step.kind === 'mint') used.tao += step.input
          used.fee += step.estimate
        }
      } catch (error) {
        if (error instanceof GammaError && error.message !== LOST_TEXT && done.length > 0)
          throw new GammaError(midPurchase(done, error.message))
        throw error
      }
      deps.io.say('Payment finalized. Waiting for the credit…')
      const credit = await creditAfterSpend(deps, expected)
      if (!credit) {
        await deps.service.awaitCredit()
        return { kind: 'waiting' }
      }
      return { kind: 'credit', credit }
    })
  )
}
