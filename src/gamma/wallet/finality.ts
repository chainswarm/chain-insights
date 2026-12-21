import type { ApiPromise } from '@polkadot/api'
import type { EventRecord } from '@polkadot/types/interfaces'
import { CURRENT_PUBLISHER, FINNEY, GammaError } from '../identity.js'
import type { Reservation } from './device.js'
import { beforeFunding, type State } from './finney.js'
import { PAYMENT_ERA, MINIMUM_MINT, type Evidence, type Policy } from './purchase.js'
import type { WalletAddresses } from './vault.js'

export type ObservedCall = {
  phase: Reservation['phase']
  height: number
  success: boolean
  hash: string
  signer: string
  recipient: string
  amount: bigint
  fee: bigint
  output: bigint
}

type Balances = Pick<State, 'height' | 'deposit' | 'spent' | 'free'>
const conflicting = () =>
  new GammaError('Cannot reconcile the finalized payments. Do not send funds again.')

/** Every confirmed step needs both the observed call and the resulting balances. */
export function reconcile(
  p: Policy,
  w: WalletAddresses,
  state: Balances,
  calls: ObservedCall[]
): Evidence {
  function check(
    phase: Reservation['phase'],
    sender: string,
    to: string,
    max: bigint
  ): Evidence['fund'] {
    const saved = p[phase]
    const events = calls.filter((c) => c.phase === phase)
    if (!saved) return events.length ? 'failed' : 'none'
    if (!events.length) return 'unknown'
    const [item] = events
    if (
      events.length !== 1 ||
      item.height <= saved.height ||
      item.height > state.height ||
      item.signer !== sender ||
      item.recipient !== to ||
      !item.success ||
      item.fee < 0n ||
      item.fee > max ||
      (phase !== 'spend' && item.fee === 0n) ||
      (phase !== 'fund' && saved.call_hash !== item.hash) ||
      (phase === 'mint' && item.output < MINIMUM_MINT) ||
      BigInt(saved.amount) !== item.amount
    )
      return 'failed'
    return 'final'
  }
  let fund = check('fund', p.source, w.owner, p.transferFee)
  let mint = check('mint', w.owner, w.payer, p.mintFee)
  let spend = check('spend', w.payer, CURRENT_PUBLISHER, 0n)
  const incoming = calls.find((c) => c.phase === 'fund')
  const buy = calls.find((c) => c.phase === 'mint')
  const paid = calls.find((c) => c.phase === 'spend')
  if (fund === 'final' && incoming && !buy && state.free !== incoming.amount) fund = 'failed'
  if (
    mint === 'final' &&
    (!incoming ||
      fund !== 'final' ||
      !buy ||
      incoming.height > p.mint!.height ||
      state.free !== incoming.amount - buy.amount - buy.fee ||
      (!paid && (state.deposit !== buy.output || state.spent !== 0n)))
  )
    mint = 'failed'
  if (
    spend === 'final' &&
    (!paid ||
      state.spent !== paid.amount ||
      (p.fund
        ? !buy ||
          mint !== 'final' ||
          buy.height > p.spend!.height ||
          state.deposit !== buy.output - paid.amount
        : fund !== 'none' || mint !== 'none'))
  )
    spend = 'failed'
  return { fund, mint, spend }
}

function results(events: EventRecord[], signer: string) {
  const match = (section: string, name: string) =>
    events.filter((e) => e.event.section === section && e.event.method === name)
  const success = match('system', 'ExtrinsicSuccess')
  const fees = match('transactionPayment', 'TransactionFeePaid')
  const info: unknown = success[0]?.event.data[0]?.toJSON()
  const free =
    typeof info === 'object' && info !== null && 'paysFee' in info && info.paysFee === 'No'
  const charged = fees[0]?.event.data
  const fee =
    charged &&
    fees.length === 1 &&
    charged[0].toString() === signer &&
    charged[2].toString() === '0'
      ? BigInt(charged[1].toString())
      : !fees.length && free
        ? 0n
        : -1n
  return { fee, success: success.length === 1 && !match('system', 'ExtrinsicFailed').length }
}

function eventRecords(value: unknown): value is EventRecord[] {
  return (
    Array.isArray(value) &&
    value.every((item) => item && typeof item === 'object' && 'phase' in item && 'event' in item)
  )
}

async function observations(api: ApiPromise, p: Policy, w: WalletAddresses, height: number) {
  const hash = await api.rpc.chain.getBlockHash(height)
  const [view, { block }] = await Promise.all([api.at(hash), api.rpc.chain.getBlock(hash)])
  if (block.header.hash.toHex() !== hash.toHex() || block.header.number.toNumber() !== height)
    throw conflicting()
  const records = await view.query.system.events()
  if (!eventRecords(records)) throw conflicting()
  const groups = new Map<number, EventRecord[]>()
  for (const record of records) {
    if (!record.phase.isApplyExtrinsic) continue
    const index = record.phase.asApplyExtrinsic.toNumber()
    const own = groups.get(index) ?? []
    own.push(record)
    groups.set(index, own)
  }
  const calls: ObservedCall[] = []
  for (const [index, tx] of block.extrinsics.entries()) {
    if (!tx.isSigned) continue
    const events = groups.get(index) ?? []
    const transactionHash = tx.hash.toHex().slice(2)
    const phase =
      transactionHash === p.mint?.call_hash
        ? 'mint'
        : transactionHash === p.spend?.call_hash
          ? 'spend'
          : null
    const transfers = events.filter(
      ({ event: e }) =>
        e.section === 'balances' && e.method === 'Transfer' && e.data[1].toString() === w.owner
    )
    if (!phase && !transfers.length) continue
    const signer = tx.signer.toString()
    const { success, fee } = results(events, signer)
    const common = { height, hash: transactionHash, signer, fee }
    for (const { event: e } of transfers) {
      calls.push({
        ...common,
        phase: 'fund',
        recipient: e.data[1].toString(),
        amount: BigInt(e.data[2].toString()),
        output: 0n,
        success: success && e.data[0].toString() === signer,
      })
    }
    if (!phase) continue
    const mint = phase === 'mint'
    const matches = events.filter(
      ({ event: e }) =>
        e.section === 'subtensorModule' && e.method === (mint ? 'GammaMinted' : 'GammaSpent')
    )
    const data = matches[0]?.event.data
    const args = tx.method.args
    const exact =
      tx.method.section === 'subtensorModule' &&
      tx.method.method === (mint ? 'mintGamma' : 'spendGamma') &&
      tx.tip.toString() === '0' &&
      args[1].toString() === String(FINNEY.netuid) &&
      matches.length === 1 &&
      data[0].toString() === String(FINNEY.netuid) &&
      data[1].toString() === signer &&
      data[2].toString() === args[0].toString() &&
      data[mint ? 4 : 3].toString() === args[2].toString() &&
      (!mint ||
        (data[3].toJSON() === null &&
          args[4].toJSON() === null &&
          BigInt(data[7].toString()) >= BigInt(args[3].toString())))
    calls.push({
      ...common,
      phase,
      recipient: data?.[2]?.toString() ?? '',
      amount: exact ? BigInt(args[2].toString()) : 0n,
      output: exact && mint ? BigInt(data[7].toString()) : 0n,
      success: success && exact,
    })
  }
  return { height, hash: hash.toHex(), parent: block.header.parentHash.toHex(), calls }
}

export const MAX_HISTORY = 150

/** A new reservation can reuse the scanned prefix only if its anchor is not behind it. */
export function canExtend(previous: Policy, height: number, next: Policy): boolean {
  if (
    !previous.fund ||
    !next.fund ||
    previous.ledger !== next.ledger ||
    previous.owner !== next.owner ||
    previous.source !== next.source ||
    previous.fund.terms_digest !== next.fund.terms_digest ||
    previous.fund.height !== next.fund.height
  )
    return false
  for (const phase of ['mint', 'spend'] as const) {
    const before = previous[phase]?.call_hash
    const order = next[phase]
    if (before && before !== order?.call_hash) return false
    if (!before && order?.call_hash && order.height < height) return false
  }
  return true
}

/** Stop new reservations and signatures a full transaction lifetime before tracking ends.
 * Settlement and status keep scanning the original window through the last possible inclusion. */
export function historyEnd(start: number, finalized: number, purpose: 'status' | 'purchase') {
  if (
    start > finalized ||
    (purpose === 'purchase' && finalized - start > MAX_HISTORY - PAYMENT_ERA)
  )
    throw new GammaError('This order needs a longer history check. Do not send another payment.')
  return Math.min(finalized, start + MAX_HISTORY)
}

// Search only the recent payment window. Never move a reservation or infer
// payment from balances. The actual transfer still needs its signed event and fee.
export async function fundingStart(
  reserved: number,
  through: number,
  emptyAt: (height: number) => Promise<boolean>
) {
  let low = Math.max(reserved, through - MAX_HISTORY)
  if (low > reserved && !(await emptyAt(low))) return reserved
  let high = through
  while (high - low > 1) {
    const mid = low + Math.floor((high - low) / 2)
    if (await emptyAt(mid)) low = mid
    else high = mid
  }
  return low
}

/** Scan only the approved half-hour. Retain the verified prefix during one command. */
export function history(api: ApiPromise, wallet: WalletAddresses) {
  let previous: { height: number; hash: string; policy: Policy } | undefined
  let calls: ObservedCall[] = []
  let anchor: number | undefined
  return async (p: Policy, state: State, purpose: 'status' | 'purchase' = 'purchase') => {
    const reserved = (p.fund ?? p.spend)?.height
    if (!reserved) return { evidence: reconcile(p, wallet, state, []), start: undefined }
    if (
      previous &&
      (previous.height > state.height || !canExtend(previous.policy, previous.height, p))
    ) {
      previous = undefined
      calls = []
      anchor = undefined
    }
    const through = Math.min(state.height, p.mint?.height ?? state.height)
    if (anchor === undefined) {
      anchor =
        p.fund && through - reserved > 12
          ? await fundingStart(reserved, through, (h) =>
              beforeFunding(api, h, p.source, wallet.owner)
            )
          : reserved
    }
    const start = anchor
    const end = historyEnd(start, state.height, purpose)
    const endHash =
      end === state.height ? state.hash : (await api.rpc.chain.getBlockHash(end)).toHex()
    if (!previous)
      previous = {
        height: start,
        hash: (await api.rpc.chain.getBlockHash(start)).toHex(),
        policy: p,
      }
    while (previous.height < end) {
      const first: number = previous.height + 1
      const blocks: Awaited<ReturnType<typeof observations>>[] = await Promise.all(
        Array.from({ length: Math.min(4, end - previous.height) }, (_, n) =>
          observations(api, p, wallet, first + n)
        )
      )
      for (const block of blocks) {
        if (block.parent !== previous.hash) throw conflicting()
        calls.push(...block.calls)
        previous = { height: block.height, hash: block.hash, policy: p }
      }
    }
    if (previous.hash !== endHash) throw conflicting()
    return { evidence: reconcile(p, wallet, state, calls), start }
  }
}
