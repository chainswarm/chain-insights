import { setTimeout as wait } from 'node:timers/promises'
import type { ApiPromise } from '@polkadot/api'
import { GammaError, isWalletEndpoint, WALLET_ORIGIN } from '../identity.js'
import { acceptingPayments, hasCredit, type Credit } from '../service.js'
import { awaitCredit, readCredit } from '../session.js'
import { fee, quoteMint, seen, sign, signerAddress, snapshot, withFinney, type Snapshot } from './chain.js'
import { clearRecord, readRecord, withWalletLock, writeRecord } from './files.js'
import {
  BLOCKED_TEXT,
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
const notFinal =
  'The payment was sent but is not final yet. Do not pay again. Check it with `cia credits status` in a few minutes.'

function addresses(wallet: NativeWallet): WalletAddresses {
  return { owner: wallet.owner.address, payer: wallet.payer.address }
}

/** Resolve an earlier signed call of this wallet. Only a final or cleared one lets a new purchase start. */
export async function resolveRecord(api: ApiPromise, wallet: WalletAddresses) {
  const record = await readRecord(wallet.owner)
  if (!record) return { record: null, outcome: null }
  const who = record.phase === 'spend' ? wallet.payer : wallet.owner
  const outcome = settle(record, await seen(api, record, who))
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
  if (result.kind === 'blocked') throw new GammaError(BLOCKED_TEXT[result.reason])
  if (result.kind === 'short') throw new GammaError(shortText(result.have, result.need))
  throw new GammaError('Cannot plan this purchase. Nothing was sent.')
}

/** Wait for the call's final answer, inside its era. The bound is the era itself. */
async function settled(api: ApiPromise, owner: string, record: OrderRecord, who: string) {
  for (;;) {
    const outcome = settle(record, await seen(api, record, who))
    if (outcome !== 'unknown') {
      await clearRecord(owner, record)
      return outcome
    }
    const head = await api.rpc.chain.getHeader(await api.rpc.chain.getFinalizedHead())
    if (head.number.toNumber() > record.height + record.era + 10) throw new GammaError(notFinal)
    await wait(6_000)
  }
}

async function execute(api: ApiPromise, customer: Customer, snap: Snapshot, step: Step) {
  const wallet = addresses(customer.wallet)
  const who = signerAddress(step, wallet)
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
  const outcome = await settled(api, wallet.owner, record, who)
  if (outcome === 'failed')
    throw new GammaError(
      'Bittensor refused this step. Only its network fee was used. Nothing more was sent. Check your wallet with `cia credits status`.'
    )
  if (outcome === 'cleared')
    throw new GammaError('Bittensor did not take this step. Nothing was paid. Run `cia credits buy` again.')
}

async function creditAfterSpend(customer: Customer): Promise<Credit | null> {
  const until = Date.now() + 90_000
  for (;;) {
    const read = await readCredit(customer.endpoint, customer.wallet, customer.passphrase, true).catch(() => null)
    if (read?.kind === 'credit' && hasCredit(read.credit)) return read.credit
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
        if (step.kind === 'spend') break
        if (step.kind === 'mint') used.tao += step.input
        used.fee += step.fee
      }
      process.stderr.write('Payment finalized. Waiting for the credit…\n')
      const credit = await creditAfterSpend(customer)
      if (!credit) {
        await awaitCredit(wallet.payer)
        return null
      }
      return credit
    })
  )
}
