import { setTimeout as wait } from 'node:timers/promises'
import type { ApiPromise } from '@polkadot/api'
import { GammaError, isWalletEndpoint, WALLET_ORIGIN } from '../identity.js'
import { nano, serviceListing, type Credit } from '../service.js'
import { awaitCredit, readCredit } from '../session.js'
import { probeTokenStore } from '../storage.js'
import { RECONNECTING } from '../quiet.js'
import { fee, quoteMint, seen, sign, snapshot, withFinney, type Link, type Snapshot } from './chain.js'
import { clearRecord, readRecord, withWalletLock, writeRecord } from './files.js'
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
  type Context,
  type CreditView,
  type Fees,
  type OrderRecord,
  type Outcome,
  type Phase,
  type Plan,
  type Step,
} from './plan.js'
import { confirmPayment, requireTerminal } from './prompt.js'
import { withSigner, type NativeWallet, type WalletAddresses } from './vault.js'

// The shell of a purchase. plan() decides; this reads, asks once, signs, records and sends.

type Customer = { endpoint: string; wallet: NativeWallet; passphrase: string | null }

/** From the record on, every error says this: the call may have reached the chain. */
export const LOST_TEXT =
  'cia lost the connection after it sent this step. Do not pay again. Check it with `cia credits status`.'

/** A connection that may be replaced by a new one to the same node while a step is awaited. */
type Live = { api: ApiPromise; link: Link }

function addresses(wallet: NativeWallet): WalletAddresses {
  return { owner: wallet.owner.address, payer: wallet.payer.address }
}

/** Resolve an earlier signed call of this wallet. Inside its era an unknown one blocks a new payment. */
export async function resolveRecord(api: ApiPromise, wallet: WalletAddresses) {
  const record = await readRecord(wallet.owner)
  if (!record) return null
  const outcome = settle(record, await seen(api, record, wallet))
  if (outcome !== 'unknown') await clearRecord(wallet.owner, record)
  return { record, outcome, text: earlierText(record, outcome) }
}

async function draft(api: ApiPromise, snap: Snapshot, wallet: WalletAddresses, cents: Cents, ctx: Context) {
  const need = shortfall(snap.view, cents)
  const quote = need.mint > 0n && snap.view.runtime && snap.view.price > 0n ? await quoteMint(snap, need.mint) : null
  const probe = (step: Step) => (snap.view.runtime ? fee(api, snap, wallet, step) : Promise.resolve(0n))
  const [assign, mint, spend] = await Promise.all([
    need.assign > 0n ? probe({ kind: 'assign', amount: need.assign }) : 0n,
    quote ? probe({ kind: 'mint', input: quote.input, minimum: quote.minimum }) : 0n,
    probe({ kind: 'spend', amount: cents * 10_000_000n }),
  ])
  const fees: Fees = { assign, mint, spend }
  return plan({ view: snap.view, ctx, cents, quote, fees })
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
async function settled(live: Live, wallet: WalletAddresses, record: OrderRecord): Promise<Outcome> {
  const deadline = Date.now() + (record.era + 10) * 12_000 + 60_000
  // One line of ours per drop; the library's own lines stay off the terminal.
  let lost = false
  for (;;) {
    try {
      const outcome = settle(record, await seen(live.api, record, wallet))
      lost = false
      if (outcome !== 'unknown') {
        await clearRecord(wallet.owner, record)
        return outcome
      }
    } catch {
      if (Date.now() > deadline) throw new GammaError(LOST_TEXT)
      if (!lost) process.stderr.write(RECONNECTING + '\n')
      lost = true
      live.api = await live.link.reconnect().catch(() => live.api)
    }
    if (Date.now() > deadline) throw new GammaError(LOST_TEXT)
    await wait(6_000)
  }
}

async function execute(live: Live, customer: Customer, snap: Snapshot, step: Step) {
  const wallet = addresses(customer.wallet)
  const role = step.kind === 'spend' ? 'payer' : 'owner'
  const signed = await withSigner(customer.wallet, customer.passphrase, role, (signer) =>
    sign(live.api, snap, wallet, step, signer)
  )
  const record: OrderRecord = {
    phase: step.kind,
    hash: signed.hash,
    nonce: signed.nonce,
    amount: (step.kind === 'mint' ? step.input : step.amount).toString(),
    height: snap.view.height,
    era: ERA,
    totalBefore: snap.view.total.toString(),
  }
  // The record is on disk before the call can reach the network.
  await writeRecord(wallet.owner, record)
  let outcome: Outcome
  try {
    if (!(await signed.send()))
      process.stderr.write('The node did not confirm that it took this step. cia waits for the answer and sends nothing new.\n')
    process.stderr.write(
      { assign: 'Moving your Gamma into the deposit', mint: 'Buying Gamma with TAO', spend: 'Paying Chain Insights' }[step.kind] +
        '. Waiting for Bittensor to finalize it…\n'
    )
    outcome = await settled(live, wallet, record)
  } catch {
    // From the record on, no error may read as "nothing happened": the call may be on its way.
    throw new GammaError(LOST_TEXT)
  }
  if (outcome === 'final' || outcome === 'paid') return
  throw new GammaError(earlierText(record, outcome).replace('Your earlier ', 'This '))
}

/** The service's credit of this wallet as the plan reads it. A failed read is `unknown`, never none. */
async function creditView(customer: Customer, select = false): Promise<{ view: CreditView; credit: Credit | null }> {
  const read = await readCredit(customer.endpoint, customer.wallet, customer.passphrase, select).catch(() => null)
  if (read?.kind === 'credit') return { view: { kind: 'credited', credited: nano(read.credit.credited_usd) }, credit: read.credit }
  if (read?.kind === 'refused' && read.code === 'no_payment_yet') return { view: { kind: 'none' }, credit: null }
  return { view: { kind: 'unknown' }, credit: null }
}

/** `expected`: GammaSpent of this wallet after the spend, nano. Done when nothing waits for credit. */
async function creditAfterSpend(customer: Customer, expected: bigint): Promise<Credit | null> {
  const until = Date.now() + 90_000
  for (;;) {
    const read = await creditView(customer, true)
    if (read.credit && creditWaiting(expected, read.view) === 0n) return read.credit
    if (Date.now() + 10_000 > until) return null
    await wait(10_000)
  }
}

const DONE: Readonly<Record<Phase, string>> = {
  assign: 'moved Gamma into your deposit',
  mint: 'bought Gamma with TAO',
  spend: 'paid Chain Insights',
}

/** After a step went through, no text may say "Nothing was sent": say what was done. */
function midPurchase(done: readonly Phase[], reason: string) {
  const rest = reason.replace(/\s*Nothing (more )?was sent\.\s*/g, ' ').trim()
  return (
    'This purchase stopped after it ' +
    done.map((phase) => DONE[phase]).join(' and ') +
    '. That Gamma stays in your deposit for your next purchase. No payment to Chain Insights was made. ' +
    rest
  )
}

export type BuyResult =
  | { kind: 'credit'; credit: Credit }
  | { kind: 'waiting' }
  | { kind: 'earlier'; text: string }

/** `cia credits buy --usd`. One typed yes covers the most TAO shown. */
export async function buyCredit(customer: Customer, cents: Cents): Promise<BuyResult> {
  const wallet = addresses(customer.wallet)
  if (!isWalletEndpoint(customer.endpoint)) throw new GammaError(BLOCKED_TEXT.endpoint_custom)
  return withWalletLock(() =>
    withFinney(async (api, link) => {
      const live: Live = { api, link }
      const earlier = await resolveRecord(live.api, wallet)
      // An earlier spend that just went through ends this command: a second purchase needs a new one.
      if (earlier && earlierPaymentWent(earlier.record, earlier.outcome)) return { kind: 'earlier', text: earlier.text }
      if (earlier) process.stderr.write(earlier.text + '\n')
      const context = async (): Promise<Context> => {
        const listing = await serviceListing(WALLET_ORIGIN).catch(() => ({ accepting: false, time: null }))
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
      let snap = await snapshot(live.api, wallet)
      // Only a wallet that has paid before can have a payment waiting for its credit.
      const credited: CreditView = snap.view.total > 0n ? (await creditView(customer)).view : { kind: 'unread' }
      const first = await draft(live.api, snap, wallet, cents, await context())
      if (first.kind !== 'ready') throw new GammaError(refusal(first))
      // The sign-in after the payment must be keepable on this device, or nobody may pay.
      const store = await probeTokenStore()
      if (store) throw new GammaError('Nothing was sent: cia cannot keep a sign-in on this device, because ' + store + '.')
      // Planning only reads. The review and the one yes need the customer at a terminal.
      requireTerminal()
      process.stderr.write(reviewText(first, wallet.owner, snap.view.price) + '\n')
      if (!(await confirmPayment())) throw new GammaError('Cancelled. Nothing was sent.')
      const approved = { tao: first.tao, fee: first.fee, cents }
      const used = { tao: 0n, fee: 0n }
      const done: Phase[] = []
      let expected = 0n
      try {
        for (;;) {
          snap = await snapshot(live.api, wallet)
          const next = fitApproval(await draft(live.api, snap, wallet, cents, await context()), approved.tao - used.tao)
          if (!withinApproval(approved, used, next)) {
            if (next.kind === 'blocked' || next.kind === 'short') throw new GammaError(refusal(next))
            throw new GammaError(
              'The price changed after your approval. Nothing more was sent. Run `cia credits buy` again to see the new amount.'
            )
          }
          const [step] = next.steps
          await execute(live, customer, snap, step)
          if (step.kind === 'spend') {
            expected = snap.view.total + step.amount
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
      process.stderr.write('Payment finalized. Waiting for the credit…\n')
      const credit = await creditAfterSpend(customer, expected)
      if (!credit) {
        await awaitCredit(wallet.payer)
        return { kind: 'waiting' }
      }
      return { kind: 'credit', credit }
    })
  )
}
