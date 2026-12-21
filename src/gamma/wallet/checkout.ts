import { setTimeout as wait } from 'node:timers/promises'
import type { ApiPromise } from '@polkadot/api'
import { CURRENT_PUBLISHER, GammaError } from '../identity.js'
import {
  addresses,
  closed,
  connect,
  readAccount,
  samePolicy,
  uncertain,
  verifyOffer,
} from './account.js'
import { approve, termsDigest, validateApproval, type Approval } from './approval.js'
import { reserve, type Reservation } from './device.js'
import { observe } from './events.js'
import { finishOrder, recordOrder, withOrderLock, type OrderRecord } from './files.js'
import { history, historyEnd } from './finality.js'
import {
  conversionQuote,
  estimateTransfer,
  gammaTransferPreview,
  fee,
  signCall,
  snapshot,
  withFinney,
  type Call,
  type Snapshot,
} from './finney.js'
import { confirmPurchase, requireTerminal } from './prompt.js'
import {
  decide,
  decideFunding,
  formatReview,
  gammaInstructions,
  KEEP_ALIVE,
  PILOT_CAP,
  permitsTransfer,
  TRIAL_PAYMENT,
  type Policy,
  type RequestAmount,
  type Review,
} from './purchase.js'
import { verifyRecovery, withSigner, type NativeWallet, type WalletAddresses } from './vault.js'

// A trial observer can stop an operation if its environment changed. It cannot
// supply a quote or approve a purchase. All user confirmations remain mandatory.
export type CheckReadiness = (
  phase: 'fund' | Call['phase'],
  step: 'reserve' | 'display' | 'sign' | 'attach' | 'submit',
  digest: string
) => Promise<void>
type Customer = {
  endpoint: string
  data: NativeWallet
  passphrase: string | null
  checkReadiness?: CheckReadiness
}
type View = { policy: Policy; snap: Snapshot }
const changed = () =>
  new GammaError('The quote or payment state changed. Check cia credits status before continuing.')
const serviceCall: Call = { phase: 'spend', amount: TRIAL_PAYMENT }

type PaymentReservation = Reservation & { phase: Call['phase'] }
type ReservationReview = Readonly<{
  approval: Approval
  wallet: WalletAddresses
  current: Review
  anchor: string
  // Only for the second leg of a single, approved conversion and purchase.
  converted?: { original: Review; height: number; deposit: bigint }
}>

function checkedCall(order: ReservationReview): Call {
  const { approval, current, wallet, anchor, converted } = order
  const quoted = converted?.original ?? current
  if (
    (!current.policy.fund &&
      (current.conversion ||
        current.policy.mint ||
        current.policy.spend ||
        current.deposit < TRIAL_PAYMENT)) ||
    current.historyStart !== quoted.historyStart ||
    anchor !== approval.position.hash ||
    !validateApproval(approval, { ...quoted, position: current.position }, wallet, Date.now()) ||
    (converted &&
      (!quoted.conversion ||
        current.conversion ||
        current.spend !== quoted.spend ||
        current.deposit !== converted.deposit ||
        current.deposit < quoted.conversion.minimum ||
        current.position.height < converted.height ||
        !samePolicy(current.policy, { ...quoted.policy, mint: current.policy.mint }) ||
        current.policy.mint?.terms_digest !== approval.digest))
  ) {
    observe({ kind: 'rejected', digest: approval.digest })
    throw changed()
  }
  historyEnd(
    current.historyStart ?? current.policy.fund?.height ?? approval.position.height,
    current.position.height,
    'purchase'
  )
  const conversion = current.conversion
  if (conversion) return { phase: 'mint', input: conversion.input, minimum: conversion.minimum }
  if (current.spend !== TRIAL_PAYMENT) throw changed()
  return serviceCall
}

/** The only entry to a payment reservation. Construct the exact call from the
 * rechecked offer. No write can be requested before all terms match. */
export async function reserveCheckout<T>(
  order: ReservationReview,
  commit: (record: PaymentReservation) => Promise<T>
) {
  const call = checkedCall(order)
  const { current, approval } = order
  const record: PaymentReservation = {
    phase: call.phase,
    amount: (call.phase === 'mint' ? call.input : call.amount).toString(),
    fee_rao: (call.phase === 'mint' ? current.policy.mintFee : 0n).toString(),
    height: current.position.height,
    terms_digest: approval.digest,
    call_hash: '',
  }
  return { call, record, held: await commit(record) }
}

function checkout(api: ApiPromise, customer: Customer, saved: OrderRecord | null) {
  const { data, endpoint, passphrase, checkReadiness } = customer
  const wallet = addresses(data)
  const trace = history(api, wallet)
  async function view(expected?: Policy): Promise<View> {
    const { policy, report } = await readAccount(endpoint, wallet, saved)
    if (expected && !samePolicy(expected, policy)) throw changed()
    const snap = await snapshot(api, wallet)
    await verifyOffer(api, snap.state, report)
    return { policy, snap }
  }

  async function claim(p: Policy, record: Reservation) {
    await withSigner(data, passphrase, 'payer', (key) => reserve(key, record))
    return view({ ...p, [record.phase]: record })
  }

  async function funding({ policy, snap }: View) {
    const { height, hash, free, deposit, ownerNonce, payerNonce } = snap.state
    if (
      saved ||
      policy.mint ||
      policy.spend ||
      snap.state.unallocated ||
      snap.state.spent ||
      free ||
      deposit ||
      ownerNonce ||
      payerNonce
    )
      throw new GammaError('Check your existing funds with cia wallet balance before adding TAO.')
    const maximum = policy.fund
      ? BigInt(policy.fund.amount) - policy.mintFee
      : PILOT_CAP - policy.prior - policy.transferFee - policy.mintFee
    const quote = await conversionQuote(api, snap, wallet, { shortfall: TRIAL_PAYMENT, maximum })
    const plan = decideFunding(policy, quote.input)
    if (
      plan.kind === 'refused' ||
      quote.fee === 0n ||
      quote.fee + KEEP_ALIVE > policy.mintFee ||
      (await fee(api, snap, wallet, serviceCall)) !== 0n
    )
      throw new GammaError(closed)
    const source = await estimateTransfer(api, snap, policy.source, wallet.owner, plan.amount)
    if (!permitsTransfer(policy, plan.amount, source)) throw new GammaError(closed)
    const terms = {
      phase: 'fund' as const,
      height,
      amount: plan.amount.toString(),
      fee_rao: policy.transferFee.toString(),
    }
    const digest =
      plan.kind === 'reopen'
        ? plan.digest
        : termsDigest(wallet, policy, { ...terms, hash, quote, phoneFee: source.estimate })
    let verified: View
    if (plan.kind === 'reopen') {
      // Read back the original reservation. Never sign or POST another request.
      verified = await view(policy)
    } else {
      await checkReadiness?.('fund', 'reserve', digest)
      verified = await claim(policy, { ...terms, terms_digest: digest, call_hash: '' })
    }
    const latest = verified.snap.state
    if (
      latest.unallocated ||
      latest.spent ||
      latest.free !== 0n ||
      latest.deposit !== 0n ||
      latest.ownerNonce ||
      latest.payerNonce ||
      latest.height < height ||
      latest.height - height > 3 ||
      (await api.rpc.chain.getBlockHash(height)).toHex() !== hash
    )
      throw changed()
    const check = await conversionQuote(api, verified.snap, wallet, {
      shortfall: TRIAL_PAYMENT,
      maximum: quote.input,
    })
    if (check.input > quote.input || check.fee !== quote.fee || check.output < TRIAL_PAYMENT)
      throw changed()
    const repeated = await estimateTransfer(
      api,
      verified.snap,
      policy.source,
      wallet.owner,
      plan.amount
    )
    if (!permitsTransfer(policy, plan.amount, repeated) || repeated.estimate !== source.estimate)
      throw changed()
    await checkReadiness?.('fund', 'display', digest)
    return {
      wallet,
      policy,
      quote,
      amount: plan.amount,
      block: height,
      phoneFee: source.estimate,
      digest,
    }
  }

  async function review({ policy, snap }: View, request: RequestAmount) {
    const s = snap.state
    const { evidence, start } = await trace(policy, s)
    if (
      (policy.fund && evidence.fund !== 'final') ||
      evidence.mint === 'unknown' ||
      evidence.spend === 'unknown'
    ) {
      throw new GammaError(uncertain)
    }
    if (saved && (await finishOrder(saved, policy, evidence))) saved = null
    const position = { height: s.height, hash: s.hash }
    const maximum = s.free - policy.mintFee
    const conversion =
      policy.fund && !policy.mint && !s.deposit && request.kind !== 'spend'
        ? await conversionQuote(
            api,
            snap,
            wallet,
            request.kind === 'mint'
              ? { input: request.input }
              : { shortfall: request.amount, maximum }
          )
        : null
    const spendFee = await fee(api, snap, wallet, serviceCall)
    const result = decide({
      request,
      policy,
      position,
      deposit: s.deposit,
      spent: s.spent,
      free: s.free,
      conversion,
      spendFee,
      evidence,
    })
    if (result.kind === 'refused') throw new GammaError(result.reason)
    if (result.kind === 'pending') throw new GammaError(uncertain)
    if (s.payerNonce !== 0 || (result.conversion && s.ownerNonce !== 0)) throw changed()
    return { ...result, historyStart: start }
  }

  async function settled(policy: Policy, phase: Call['phase']) {
    for (const delay of [14_000, 18_000, 20_000]) {
      await wait(delay)
      const snap = await snapshot(api, wallet)
      const { evidence: result } = await trace(policy, snap.state, 'status')
      if (result[phase] === 'final') {
        if (!saved || saved.phase !== phase || !(await finishOrder(saved, policy, result)))
          throw new GammaError(uncertain)
        saved = null
        return snap.state
      }
      if (result[phase] !== 'unknown') break
    }
    throw new GammaError(uncertain)
  }

  // Finney may finalize the conversion just before the service sees that block.
  // Wait only on reads. Never repeat a reservation or payment to resolve reader lag.
  async function awaitDeposit(policy: Policy, state: Snapshot['state'], until: number) {
    for (const delay of [0, 3_000, 6_000]) {
      if (Date.now() + delay >= until) break
      if (delay) await wait(delay)
      const current = await readAccount(endpoint, wallet, saved)
      if (!samePolicy(policy, current.policy)) throw changed()
      const report = current.report
      if (report.finalized_height >= state.height) {
        const snap = await snapshot(api, wallet)
        await verifyOffer(api, snap.state, report)
        if (snap.state.deposit !== state.deposit) throw changed()
        return
      }
    }
    throw new GammaError(
      'Gamma was deposited. The service has not confirmed the deposit yet. Check cia credits status before buying credit.'
    )
  }

  async function execute(
    p: Policy,
    request: RequestAmount,
    approval: Approval,
    converted?: ReservationReview['converted']
  ) {
    const recheck = async (v: View): Promise<ReservationReview> => {
      const current = await review(v, request)
      const anchor = (await api.rpc.chain.getBlockHash(approval.position.height)).toHex()
      return { approval, current, wallet, anchor, converted }
    }
    const ready = async (phase: Call['phase'], step: 'reserve' | 'sign' | 'attach' | 'submit') => {
      await checkReadiness?.(phase, step, approval.digest)
      if (Date.now() >= approval.until) throw changed()
    }
    const fresh = await view(p)
    const {
      call,
      record: reserveCall,
      held,
    } = await reserveCheckout(await recheck(fresh), async (record) => {
      await ready(record.phase, 'reserve')
      return claim(p, record)
    })
    const { phase } = call
    observe({
      kind: 'reserved',
      phase,
      digest: approval.digest,
      amount: BigInt(reserveCall.amount),
      fee: BigInt(reserveCall.fee_rao),
      height: reserveCall.height,
      anchor: fresh.snap.state.hash,
    })
    // The new reservation is ours. Revalidate its exact pre-reservation state before signing.
    checkedCall(await recheck({ policy: p, snap: held.snap }))
    const role = phase === 'mint' ? 'owner' : 'payer'
    await ready(phase, 'sign')
    const signed = await withSigner(data, passphrase, role, (signer) => {
      if (Date.now() >= approval.until) throw changed()
      return Promise.resolve(signCall(api, held.snap, wallet, call, signer))
    })
    const record = { ...reserveCall, call_hash: signed.hash }
    const savedOrder = {
      phase,
      height: record.height,
      terms_digest: record.terms_digest,
      call_hash: signed.hash,
    }
    await recordOrder(savedOrder)
    observe({ kind: 'saved', phase, hash: signed.hash })
    await ready(phase, 'attach')
    const linked = await claim(held.policy, record)
    saved = savedOrder
    observe({ kind: 'attached', phase, hash: signed.hash })
    checkedCall(await recheck({ policy: p, snap: linked.snap }))
    await ready(phase, 'submit')
    await signed.send()
    return { policy: linked.policy, state: await settled(linked.policy, phase) }
  }

  async function buy(request: RequestAmount) {
    const current = await view()
    if (request.kind === 'credit' && !current.snap.state.free && !current.snap.state.deposit) {
      return { funding: await funding(current) }
    }
    const initial = await review(current, request)
    const approval = approve(initial, wallet, Date.now())
    process.stderr.write(formatReview(initial, approval.until) + '\n\n')
    observe({
      kind: 'review',
      digest: approval.digest,
      until: approval.until,
      height: initial.position.height,
      anchor: initial.position.hash,
      fee: initial.conversion?.fee ?? 0n,
      input: initial.conversion?.input ?? 0n,
      minimum: initial.conversion?.minimum ?? 0n,
      output: initial.conversion?.output ?? 0n,
      deposit: initial.deposit,
      spend: initial.spend,
      change: initial.change,
    })
    if (!(await confirmPurchase())) {
      observe({ kind: 'cancelled', digest: approval.digest })
      throw new GammaError('Cancelled. Nothing was submitted.')
    }
    observe({ kind: 'approved', digest: approval.digest })
    const { policy, conversion, spend } = initial
    if (conversion) process.stderr.write('Checking the Gamma conversion on Finney…\n')
    const first = await execute(policy, request, approval)
    if (!conversion || !spend) return first
    process.stderr.write('Gamma received. Checking the service payment…\n')
    await awaitDeposit(first.policy, first.state, approval.until)
    return execute(first.policy, { kind: 'spend', amount: spend }, approval, {
      original: initial,
      height: first.state.height,
      deposit: first.state.deposit,
    })
  }
  async function gammaFunding() {
    const { policy, snap } = await view()
    if ((await fee(api, snap, wallet, serviceCall)) !== 0n) throw new GammaError(closed)
    const preview = await gammaTransferPreview(api, snap, wallet, policy.source)
    const command = gammaInstructions(wallet, policy, snap.state, preview.fee)
    return { command, call: preview.call, deposit: snap.state.deposit }
  }
  return { gammaFunding, buy }
}

async function run<T>(
  customer: Customer,
  action: (order: ReturnType<typeof checkout>) => Promise<T>
) {
  requireTerminal()
  const wallet = await verifyRecovery(customer.data, customer.passphrase)
  return withOrderLock((saved) =>
    withFinney(async (api) => {
      if (!(await snapshot(api, wallet)).state.eligible || wallet.owner === CURRENT_PUBLISHER)
        throw new GammaError(closed)
      await connect(customer.endpoint, customer.data, customer.passphrase)
      return action(checkout(api, customer, saved))
    })
  )
}

export function buyCredit(customer: Customer, request: RequestAmount) {
  return run(customer, (order) => order.buy(request))
}

export function prepareGammaFunding(customer: Customer) {
  return run(customer, (order) => order.gammaFunding())
}
