import type { z } from 'zod'
import { toEventSelector } from 'viem'
import { adapters, uniqueCall } from './across-router.js'
import type { Deposit } from './across-receipts.js'
import type { Checked } from './evm-payments.js'
import type { Payment } from './payment-evidence.js'
import type { nativeInput } from './result/crossing.js'
import { only } from './bridge-coverage.js'
import type { PoolRelease } from '../investigation/payments/bridge-delivery.js'

const deposit = toEventSelector('Deposit(address,uint256)')
const withdrawal = toEventSelector('Withdrawal(address,uint256)')
const transfer = toEventSelector('Transfer(address,address,uint256)')
const word = (s: string) => '0x' + s.slice(2).padStart(64, '0')
export type NativeInput = z.infer<typeof nativeInput>

// The caller and the pool spend native value in two different calls.
// The wrapper credits the pool. The deposit log is not a token transfer.
export function wrappedInput(
  c: Checked,
  payments: Payment[],
  sent: Deposit
): { selected: Payment; proof: NativeInput } | undefined {
  const { debit, across } = sent
  const { transaction: tx, receipt } = c.source
  if (
    !across ||
    c.network === 'bittensor_evm' ||
    receipt.status !== '0x1' ||
    c.network !== debit.network ||
    c.tx !== debit.transaction ||
    c.version !== debit.blockHash ||
    c.block !== debit.block ||
    debit.decimals !== 18 ||
    debit.contract !== adapters[c.network].token ||
    across.messageHash !== '0x' + '0'.repeat(64) ||
    tx.from !== across.depositor ||
    debit.sender !== tx.from ||
    !tx.value ||
    tx.value.toString() !== debit.raw ||
    tx.from === debit.receiver ||
    (tx.to !== tx.from && tx.to !== debit.receiver) ||
    payments.some(
      (p) =>
        p.ambiguous ||
        p.incomplete ||
        p.key[0] !== c.network ||
        p.key[1] !== c.tx ||
        p.block !== c.block ||
        p.position !== c.position ||
        p.time !== c.time ||
        p.version !== c.version ||
        p.asset.network !== c.network ||
        (p.asset.contract === debit.contract && p.to === debit.receiver)
    )
  )
    return
  const native = payments.filter(
    (p) => p.asset.contract === 'native' && p.asset.decimals === 18 && !p.asset.rawUnits
  )
  const selected = only(native.filter((p) => p.from === tx.from && p.to === debit.receiver))
  const wrap = only(native.filter((p) => p.from === debit.receiver && p.to === debit.contract))
  if (
    !selected ||
    !wrap ||
    selected.raw !== debit.raw ||
    wrap.raw !== debit.raw ||
    wrap.kind !== 'internal' ||
    wrap.key[3] !== 2 ||
    wrap.key[2] <= 0 ||
    uniqueCall(c, wrap.from, wrap.to, wrap.raw)?.call_index !== wrap.key[2]
  )
    return
  const direct = tx.to === debit.receiver
  if (
    direct
      ? selected.kind !== 'native' || selected.key[2] !== 0 || selected.key[3] !== 1
      : selected.kind !== 'internal' ||
        selected.key[3] !== 2 ||
        selected.key[2] <= 0 ||
        selected.key[2] >= wrap.key[2] ||
        uniqueCall(c, selected.from, selected.to, selected.raw)?.call_index !== selected.key[2]
  )
    return
  const event = only(
    receipt.logs.filter((l) => l.address === debit.contract && l.topics[0] === deposit)
  )
  if (
    !event ||
    event.logIndex >= debit.dispatchLog ||
    event.topics.length !== 2 ||
    event.topics[1] !== '0x' + '0'.repeat(24) + debit.receiver.slice(2) ||
    !/^0x[0-9a-fA-F]{64}$/.test(event.data) ||
    BigInt(event.data) !== tx.value
  )
    return
  return {
    selected,
    proof: {
      payer: tx.from,
      pool: debit.receiver,
      wrapped_asset: debit.contract,
      raw_amount: debit.raw,
      payment_event: selected.key[2],
      payment_edge: direct ? 1 : 2,
      wrap_call: wrap.key[2],
      wrap_log: event.logIndex,
    },
  }
}

// For an empty instruction the pool may pay the quoted recipient in
// native Ether. Authenticate the relayer's payment, burn or withdrawal,
// release and final call separately. Call and log numbers are unrelated.
export function poolRelease(
  c: Checked,
  fill: Checked['source']['receipt']['logs'][number],
  sent: Deposit,
  payments: Payment[]
): PoolRelease | undefined {
  const { recipient, outputContract: token, grossRaw, feeRaw, message } = sent.dispatch
  const pool = fill.address
  const relayer = fill.topics[3]
  if (
    c.network === 'bittensor_evm' ||
    c.network !== message.destination ||
    sent.across?.messageHash !== word('0x0') ||
    sent.across.action ||
    c.source.receipt.status !== '0x1' ||
    sent.outputDecimals !== 18 ||
    token !== adapters[c.network].token ||
    !/^0x0{24}(?!0{40}$)[a-f0-9]{40}$/.test(relayer) ||
    new Set([pool, token, recipient, '0x' + relayer.slice(-40)]).size !== 4 ||
    payments.some(
      (p) =>
        p.incomplete ||
        p.ambiguous ||
        p.key[0] !== c.network ||
        p.key[1] !== c.tx ||
        p.time !== c.time ||
        p.block !== c.block ||
        p.version !== c.version ||
        p.position !== c.position ||
        p.asset.network !== c.network
    )
  )
    return
  const raw = (BigInt(grossRaw) - BigInt(feeRaw)).toString()
  const logs = c.source.receipt.logs.filter(
    (l) => l.address === token && l.data === word('0x' + BigInt(raw).toString(16))
  )
  const funding = only(
    logs.filter(
      (l) =>
        l.topics.length === 3 &&
        l.topics[0] === transfer &&
        l.topics[1] === relayer &&
        l.topics[2] === word(pool)
    )
  )
  const release = only(
    logs.filter(
      (l) =>
        l.topics[1] === word(pool) &&
        (c.network === 'ethereum'
          ? l.topics.length === 2 && l.topics[0] === withdrawal
          : l.topics.length === 3 && l.topics[0] === transfer && l.topics[2] === word('0x0'))
    )
  )
  if (
    !funding ||
    !release ||
    funding.logIndex <= fill.logIndex ||
    release.logIndex <= funding.logIndex ||
    logs.some((l) => l.topics[0] === transfer && l.topics[2] === word(recipient))
  )
    return
  const fund = only(
    payments.filter(
      (p) =>
        p.kind === 'erc20' &&
        p.asset.contract === token &&
        p.from === '0x' + relayer.slice(-40) &&
        p.to === pool &&
        p.raw === raw
    )
  )
  const call = (from: string, to: string) => {
    const movement = only(
      payments.filter(
        (p) => p.kind === 'internal' && p.from === from && p.to === to && p.raw === raw
      )
    )
    const source = uniqueCall(c, from, to, raw)
    if (
      source &&
      movement &&
      movement.key[3] === 2 &&
      movement.key[2] === source.call_index &&
      movement.asset.contract === 'native' &&
      movement.asset.decimals === 18 &&
      !movement.asset.rawUnits
    )
      return source.call_index
  }
  const unwrap = call(token, pool)
  const payout = call(pool, recipient)
  if (
    !fund ||
    fund.asset.decimals !== 18 ||
    fund.asset.rawUnits ||
    fund.key[3] !== 0 ||
    fund.key[2] !== funding.logIndex ||
    !unwrap ||
    !payout ||
    unwrap >= payout
  )
    return
  return {
    pool,
    wrapped_asset: token,
    funding_log: funding.logIndex,
    release_log: release.logIndex,
    release_call: unwrap,
    payout_call: payout,
  }
}
