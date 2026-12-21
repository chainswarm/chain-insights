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
import { history } from './finality.js'
import {
  conversionQuote,
  estimateTransfer,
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

/** Every conversion or standalone spend must pass this checkout gate before reservation. */
export function verifyCheckout(
  approval: Approval,
  current: Review,
  wallet: WalletAddresses,
  now: number,
  anchor: string
): Approval {
  if (anchor !== approval.position.hash || !validateApproval(approval, current, wallet, now)) {
    observe({ kind: 'rejected', digest: approval.digest })
    throw changed()
  }
  return approval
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

  async function funding() {
    const { policy, snap } = await view()
    if (policy.fund)
      throw new GammaError(
        'Funding was already requested. Check cia credits status. Do not send more TAO.'
      )
    const { height, hash, free, deposit, ownerNonce, payerNonce } = snap.state
    if (free !== 0n || deposit !== 0n || ownerNonce !== 0 || payerNonce !== 0)
      throw new GammaError(closed)
    const maximum = PILOT_CAP - policy.prior - policy.transferFee - policy.mintFee
    const quote = await conversionQuote(api, snap, wallet, { shortfall: TRIAL_PAYMENT, maximum })
    const plan = decideFunding(policy, quote.input)
    if (
      plan.kind !== 'fund' ||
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
    const digest = termsDigest(wallet, policy, { ...terms, hash, quote, phoneFee: source.estimate })
    await checkReadiness?.('fund', 'reserve', digest)
    const verified = await claim(policy, { ...terms, terms_digest: digest, call_hash: '' })
    const latest = verified.snap.state
    if (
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

  async function review({ policy, snap }: View, request: RequestAmount): Promise<Review> {
    const s = snap.state
    const evidence = await trace(policy, s)
    if (!policy.fund) throw new GammaError('Run cia wallet topup --asset tao first.')
    if (evidence.fund !== 'final' || evidence.mint === 'unknown' || evidence.spend === 'unknown') {
      throw new GammaError(uncertain)
    }
    if (saved && (await finishOrder(saved, policy, evidence))) saved = null
    const position = { height: s.height, hash: s.hash }
    const maximum = s.free - policy.mintFee
    const conversion =
      !policy.mint && !s.deposit && request.kind !== 'spend'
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
    return result
  }

  async function settled(policy: Policy, phase: Call['phase']) {
    for (const delay of [14_000, 18_000, 20_000]) {
      await wait(delay)
      const snap = await snapshot(api, wallet)
      const result = await trace(policy, snap.state)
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

  async function execute(p: Policy, call: Call, validate: (v: View) => Promise<Approval>) {
    const { phase } = call
    const fresh = await view(p)
    const approval = await validate(fresh)
    const reserveCall: Reservation = {
      phase,
      amount: (call.phase === 'mint' ? call.input : call.amount).toString(),
      fee_rao: (phase === 'mint' ? p.mintFee : 0n).toString(),
      height: fresh.snap.state.height,
      terms_digest: approval.digest,
      call_hash: '',
    }
    const ready = async (step: 'reserve' | 'sign' | 'attach' | 'submit') => {
      await checkReadiness?.(phase, step, approval.digest)
      if (Date.now() >= approval.until) throw changed()
    }
    await ready('reserve')
    const held = await claim(p, reserveCall)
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
    await validate({ policy: p, snap: held.snap })
    const role = phase === 'mint' ? 'owner' : 'payer'
    await ready('sign')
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
    await ready('attach')
    const linked = await claim(held.policy, record)
    saved = savedOrder
    observe({ kind: 'attached', phase, hash: signed.hash })
    await validate({ policy: p, snap: linked.snap })
    await ready('submit')
    await signed.send()
    return { policy: linked.policy, state: await settled(linked.policy, phase) }
  }

  async function buy(request: RequestAmount) {
    const initial = await review(await view(), request)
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
    const recheck = async (v: View) => {
      const current = await review(v, request)
      const anchor = (await api.rpc.chain.getBlockHash(approval.position.height)).toHex()
      return verifyCheckout(approval, current, wallet, Date.now(), anchor)
    }
    const { policy, conversion, spend } = initial
    if (!conversion) return execute(policy, serviceCall, recheck)
    process.stderr.write('Checking the Gamma conversion on Finney…\n')
    const minted = await execute(
      policy,
      { phase: 'mint', input: conversion.input, minimum: conversion.minimum },
      recheck
    )
    if (!spend) return minted
    process.stderr.write('Gamma received. Checking the service payment…\n')
    await awaitDeposit(minted.policy, minted.state, approval.until)
    const verifySpend = async (v: View) => {
      const offer = await review(v, { kind: 'spend', amount: spend })
      if (
        offer.conversion ||
        offer.spend !== spend ||
        offer.deposit !== minted.state.deposit ||
        offer.deposit < conversion.minimum ||
        offer.position.height < minted.state.height ||
        v.policy.mint?.terms_digest !== approval.digest ||
        Date.now() >= approval.until
      )
        throw changed()
      return approval
    }
    return execute(minted.policy, serviceCall, verifySpend)
  }
  return { funding, buy }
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

export function prepareFunding(customer: Customer) {
  return run(customer, (order) => order.funding())
}
export function buyCredit(customer: Customer, request: RequestAmount) {
  return run(customer, (order) => order.buy(request))
}
