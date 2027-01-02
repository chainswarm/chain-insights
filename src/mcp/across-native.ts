import type { z } from 'zod'
import { toEventSelector } from 'viem'
import { adapters, uniqueCall } from './across-router.js'
import type { Deposit } from './across-receipts.js'
import type { Checked } from './evm-payments.js'
import type { Payment } from './payment-evidence.js'
import type { nativeInput } from './result/crossing.js'
import { only } from './bridge-coverage.js'

const deposit = toEventSelector('Deposit(address,uint256)')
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
