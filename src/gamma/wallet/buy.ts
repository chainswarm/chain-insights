import { setTimeout as wait } from 'node:timers/promises'
import type { ApiPromise } from '@polkadot/api'
import { GammaError, isWalletEndpoint, WALLET_ORIGIN } from '../identity.js'
import { acceptingPayments, nano, type Credit } from '../service.js'
import { awaitCredit, readCredit } from '../session.js'
import { fee, quoteMint, seen, sign, snapshot, withFinney, type Snapshot } from './chain.js'
import { clearRecord, readRecord, withWalletLock, writeRecord } from './files.js'
import {
  BLOCKED_TEXT,
  blockedText,
  EARLIER_TEXT,
  ERA,
  fitApproval,
  plan,
  reviewText,
  settle,
  shortfall,
  shortText,
  withinApproval,
  type Cents,
  type Fees,
  type OrderRecord,
  type Plan,
  type Step,
} from './plan.js'
import { confirmPayment, requireTerminal } from './prompt.js'
import { withSigner, type NativeWallet, type WalletAddresses } from './vault.js'

// The shell of a purchase. plan() decides; this reads, asks once, signs, records and sends.

type Customer = { endpoint: string; wallet: NativeWallet; passphrase: string | null }

function addresses(wallet: NativeWallet): WalletAddresses {
  return { owner: wallet.owner.address, payer: wallet.payer.address }
}

/** Resolve an earlier signed call of this wallet. Inside its era an unknown one blocks a new payment. */
export async function resolveRecord(api: ApiPromise, wallet: WalletAddresses) {
  const record = await readRecord(wallet.owner)
  if (!record) return { record: null, outcome: null }
  const outcome = settle(record, await seen(api, record, wallet))
  if (outcome !== 'unknown') await clearRecord(wallet.owner, record)
  return { record, outcome }
}

async function draft(api: ApiPromise, snap: Snapshot, wallet: WalletAddresses, cents: Cents, ctx: Parameters<typeof plan>[0]['ctx']) {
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

function refuse(result: Plan): never {
  if (result.kind === 'blocked') throw new GammaError(blockedText(result))
  if (result.kind === 'short') throw new GammaError(shortText(result.have, result.need))
  throw new GammaError('Cannot plan this purchase. Nothing was sent.')
}

/** Wait for the call's final answer, inside its era. The bound is the era itself. */
async function settled(api: ApiPromise, wallet: WalletAddresses, record: OrderRecord) {
  for (;;) {
    const outcome = settle(record, await seen(api, record, wallet))
    if (outcome !== 'unknown') {
      await clearRecord(wallet.owner, record)
      return outcome
    }
    await wait(6_000)
  }
}

async function execute(api: ApiPromise, customer: Customer, snap: Snapshot, step: Step) {
  const wallet = addresses(customer.wallet)
  const role = step.kind === 'spend' ? 'payer' : 'owner'
  const signed = await withSigner(customer.wallet, customer.passphrase, role, (signer) =>
    sign(api, snap, wallet, step, signer)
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
  if (!(await signed.send()))
    process.stderr.write('The node did not confirm that it took this step. cia waits for the answer and sends nothing new.\n')
  process.stderr.write(
    { assign: 'Moving your Gamma into the deposit', mint: 'Buying Gamma with TAO', spend: 'Paying Chain Insights' }[step.kind] +
      '. Waiting for Bittensor to finalize it…\n'
  )
  const outcome = await settled(api, wallet, record)
  if (outcome === 'final' || outcome === 'paid') return
  if (outcome === 'failed')
    throw new GammaError(
      'Bittensor refused this step. Only its network fee was used. Nothing more was sent. Check your wallet with `cia credits status`.'
    )
  if (outcome === 'not_paid')
    throw new GammaError('The payment did not go through. Nothing was paid. Run `cia credits buy` again.')
  throw new GammaError(
    'This step got no answer in time. Nothing more was sent. Check your funds with `cia credits status`, then run `cia credits buy` again.'
  )
}

/** `expected`: GammaSpent of this wallet after the spend, nano. 1 Gamma credits $1.00. */
async function creditAfterSpend(customer: Customer, expected: bigint): Promise<Credit | null> {
  const until = Date.now() + 90_000
  for (;;) {
    const read = await readCredit(customer.endpoint, customer.wallet, customer.passphrase, true).catch(() => null)
    if (read?.kind === 'credit' && nano(read.credit.credited_usd) >= expected) return read.credit
    if (Date.now() + 10_000 > until) return null
    await wait(10_000)
  }
}

/** `cia credits buy --usd`. One typed yes covers the most TAO shown. */
export async function buyCredit(customer: Customer, cents: Cents) {
  const wallet = addresses(customer.wallet)
  if (!isWalletEndpoint(customer.endpoint)) throw new GammaError(BLOCKED_TEXT.endpoint_custom)
  return withWalletLock(() =>
    withFinney(async (api) => {
      const earlier = await resolveRecord(api, wallet)
      const told = earlier.outcome ? EARLIER_TEXT[earlier.outcome] : undefined
      if (told) process.stderr.write(told + '\n')
      const context = async () => ({
        owner: wallet.owner,
        now: Date.now(),
        accepting: await acceptingPayments(WALLET_ORIGIN).catch(() => false),
        defaultEndpoint: true,
        recordUnknown: earlier.outcome === 'unknown',
      })
      let snap = await snapshot(api, wallet)
      const first = await draft(api, snap, wallet, cents, await context())
      if (first.kind !== 'ready') refuse(first)
      // Planning only reads. The review and the one yes need the customer at a terminal.
      requireTerminal()
      process.stderr.write(reviewText(first, wallet.owner, snap.view.price) + '\n')
      if (!(await confirmPayment())) throw new GammaError('Cancelled. Nothing was sent.')
      const approved = { tao: first.tao, fee: first.fee, cents }
      const used = { tao: 0n, fee: 0n }
      let expected = 0n
      for (;;) {
        snap = await snapshot(api, wallet)
        const next = fitApproval(await draft(api, snap, wallet, cents, await context()), approved.tao - used.tao)
        if (!withinApproval(approved, used, next)) {
          if (next.kind === 'blocked' || next.kind === 'short') refuse(next)
          throw new GammaError(
            'The price changed after your approval. Nothing more was sent. Gamma already moved stays in your deposit. Run `cia credits buy` again to see the new amount.'
          )
        }
        const [step] = next.steps
        await execute(api, customer, snap, step)
        if (step.kind === 'spend') {
          expected = snap.view.total + step.amount
          break
        }
        if (step.kind === 'mint') used.tao += step.input
        used.fee += step.fee
      }
      process.stderr.write('Payment finalized. Waiting for the credit…\n')
      const credit = await creditAfterSpend(customer, expected)
      if (!credit) {
        await awaitCredit(wallet.payer)
        return null
      }
      return credit
    })
  )
}
