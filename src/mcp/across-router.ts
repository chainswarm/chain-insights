import type * as z from 'zod'
import { toEventSelector } from 'viem'
import type { Checked } from './evm-payments.js'
import type { Payment } from './payment-evidence.js'
import type { Deposit } from './across-receipts.js'
import type { payoutSchema, routerOrderSchema } from './result/crossing.js'
import { only } from './bridge-coverage.js'

// Public deployments for the native-to-wrapped route. Event signatures alone
// cannot establish the emitter, an asset mapping or the beneficiary.
export const entryRouter = '0xc3c54deb984e847949cb0400e0bada8103e1f069'
const executor = '0x998d7c178a1f9607b47ea3a8e22426451b3ce707'
const opened = '0x5d48f46b5dc16d228768bab74bb2e371f21c82004e9fadc08ce039cfe89304c5'
const released = '0x3e6cc90e9cc5956a578f74eef6d3b5caabacde74296bbdd5c3eddcada1ef6d59'
const completed = '0xbfaace7f8cacff136c141bc1e2fe47b7b4f342f392b7d21b6090ced86ad1d364'
const withdrawal = toEventSelector('Withdrawal(address,uint256)')
const transfer = toEventSelector('Transfer(address,address,uint256)')
export const adapters = {
  ethereum: {
    adapter: '0x9e64d18073cd8ec20e2680124d0551ba1629fa20',
    token: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
  },
  robinhood: {
    adapter: '0x1d11a483de2e9edb33a88b17714b3d80f09dbc64',
    token: '0x0bd7d308f8e1639fab988df18a8011f41eacad73',
  },
}
const word = (s: string) => BigInt(s).toString(16).padStart(64, '0')
const zero = '0x' + word('0')
export type RouterOrder = z.infer<typeof routerOrderSchema>
export type Payout = z.infer<typeof payoutSchema>

export function uniqueCall(c: Checked, from: string, to: string, raw: string) {
  return only(
    c.source.transaction.native_calls?.filter(
      (v) => v.from_address === from && v.to_address === to && v.raw_amount === raw
    ) ?? []
  )
}

// A host may need only confirmation of an earlier native payout. Its
// parent order proves the route. This check proves the local call only.
export function confirmsPayout(c: Checked, p: Payment) {
  if (c.network === 'bittensor_evm') return false
  const { adapter, token } = adapters[c.network]
  return (
    p.key[0] === c.network &&
    p.key[1] === c.tx &&
    p.key[3] === 2 &&
    p.kind === 'internal' &&
    !p.incomplete &&
    !p.ambiguous &&
    p.block === c.block &&
    p.version === c.version &&
    p.position === c.position &&
    p.time === c.time &&
    p.from === adapter &&
    p.to !== adapter &&
    p.to !== token &&
    p.asset.contract === 'native' &&
    p.asset.decimals === 18 &&
    !p.asset.rawUnits &&
    c.source.receipt.status === '0x1' &&
    uniqueCall(c, adapter, p.to, p.raw)?.call_index === p.key[2]
  )
}

function action(c: Checked, id: string) {
  const log = only(
    c.source.receipt.logs.filter(
      (l) => l.address === executor && l.topics[0] === completed && l.topics[1] === id
    )
  )
  if (
    log &&
    log.topics.length === 3 &&
    log.data.length === 66 &&
    /^0x0{24}[a-f0-9]{40}$/.test(log.data)
  )
    return log
}

export function readEntry(c: Checked, p: Payment) {
  const t = c.source.transaction
  if (
    c.network === 'bittensor_evm' ||
    c.network !== p.key[0] ||
    c.tx !== p.key[1] ||
    c.version !== p.version ||
    c.block !== p.block ||
    c.time !== p.time ||
    c.source.receipt.status !== '0x1' ||
    p.to !== entryRouter ||
    p.asset.contract !== 'native' ||
    p.asset.decimals !== 18 ||
    p.incomplete ||
    p.ambiguous ||
    !(
      (p.kind === 'native' &&
        p.key[2] === 0 &&
        p.key[3] === 1 &&
        t.from === p.from &&
        t.to === p.to &&
        t.value.toString() === p.raw) ||
      (p.kind === 'internal' &&
        p.key[3] === 2 &&
        uniqueCall(c, p.from, p.to, p.raw)?.call_index === p.key[2])
    )
  )
    return
  const log = only(
    c.source.receipt.logs.filter((l) => l.address === entryRouter && l.topics[0] === opened)
  )
  if (log && log.topics.length === 2 && log.topics[1] !== zero && log.data === zero + word(p.raw)) {
    return { id: log.topics[1], index: log.logIndex, network: c.network, selected: p }
  }
}
export type Entry = NonNullable<ReturnType<typeof readEntry>>

export function hasRelease(c: Checked, id: string) {
  return c.source.receipt.logs.some(
    (l) => l.address === entryRouter && l.topics[0] === released && l.topics[1] === id
  )
}

export function bindOrder(
  entry: Entry,
  c: Checked,
  event: number,
  sent: Deposit,
  debit: Payment
): RouterOrder | undefined {
  const p = entry.selected
  const { adapter, token } = adapters[entry.network]
  const { source, message } = sent.dispatch
  const log = only(
    c.source.receipt.logs.filter(
      (l) => l.address === entryRouter && l.topics[0] === released && l.topics[1] === entry.id
    )
  )
  const done = action(c, entry.id)
  const paid = uniqueCall(c, entryRouter, adapter, p.raw)
  const wrap = uniqueCall(c, adapter, token, p.raw)
  if (
    !log ||
    !done ||
    !paid ||
    !wrap ||
    c.source.receipt.status !== '0x1' ||
    c.network !== entry.network ||
    c.tx === p.key[1] ||
    c.block < p.block ||
    c.time < p.time ||
    (c.block === p.block &&
      (c.version !== p.version || p.position === undefined || c.position <= p.position)) ||
    log.topics.length !== 2 ||
    log.data !== zero + word(p.raw) + word(adapter) ||
    paid.call_index !== event ||
    paid.call_index >= wrap.call_index ||
    !sent.across?.action ||
    sent.across.depositor !== p.from ||
    message.protocol !== 'ACROSS' ||
    source.transaction !== c.tx ||
    source.blockHash !== c.version ||
    source.network !== entry.network ||
    source.block !== c.block ||
    !(log.logIndex < debit.key[2] && debit.key[2] < source.log && source.log < done.logIndex) ||
    debit.key[0] !== entry.network ||
    debit.key[1] !== c.tx ||
    debit.key[3] !== 0 ||
    debit.version !== c.version ||
    debit.kind !== 'erc20' ||
    debit.asset.contract !== token ||
    debit.asset.decimals !== 18 ||
    debit.raw !== p.raw ||
    debit.from !== adapter ||
    debit.to !== sent.debit.receiver ||
    sent.debit.raw !== p.raw ||
    sent.debit.sender !== adapter
  )
    return
  return {
    entry_proof: p.proof,
    order_id: entry.id,
    order_log: entry.index,
    release_log: log.logIndex,
    release_call: paid.call_index,
    wrap_call: wrap.call_index,
    execution_log: done.logIndex,
    action_id: sent.across.action,
    deposit_id: message.id,
    deposit: {
      network: c.network,
      tx_id: c.tx,
      block_height: c.block,
      block_hash: c.version,
      block_timestamp: c.time,
      log_index: source.log,
    },
    debit_event: debit.key[2],
    adapter,
    pool: debit.to,
    asset_contract: token,
    raw_amount: p.raw,
  }
}

// The fill proves a token credit. A native payout requires a separate
// unwrap, an authenticated action and two distinct value-moving calls.
export function readPayout(c: Checked, index: number, sent: Deposit): Payout | undefined {
  if (
    c.network === 'bittensor_evm' ||
    c.network !== sent.dispatch.message.destination ||
    !sent.across?.action ||
    c.source.receipt.status !== '0x1' ||
    sent.outputDecimals !== 18
  )
    return
  const { token, adapter } = adapters[c.network]
  const { recipient, outputContract, grossRaw, feeRaw } = sent.dispatch
  if (recipient !== adapter || token !== outputContract) return
  const raw = (BigInt(grossRaw) - BigInt(feeRaw)).toString()
  const done = action(c, sent.across.action)
  const unwrap = only(
    c.source.receipt.logs.filter(
      (l) =>
        l.address === token &&
        l.logIndex > index &&
        l.topics[1] === '0x' + word(adapter) &&
        l.data === '0x' + word(raw) &&
        (c.network === 'ethereum'
          ? l.topics.length === 2 && l.topics[0] === withdrawal
          : l.topics.length === 3 && l.topics[0] === transfer && l.topics[2] === zero)
    )
  )
  const release = uniqueCall(c, token, adapter, raw)
  const payout = uniqueCall(c, adapter, sent.across.depositor, raw)
  if (
    !done ||
    !unwrap ||
    unwrap.logIndex >= done.logIndex ||
    !release ||
    !payout ||
    release.call_index >= payout.call_index ||
    sent.across.depositor === adapter ||
    sent.across.depositor === token
  )
    return
  return {
    action_id: sent.across.action,
    action_log: done.logIndex,
    release_log: unwrap.logIndex,
    release_call: release.call_index,
    payout_call: payout.call_index,
    recipient: sent.across.depositor,
    raw_amount: raw,
  }
}
