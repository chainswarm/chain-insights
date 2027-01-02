import type { z } from 'zod'
import type { PaymentRow } from './result/payments.js'
import {
  decodeAbiParameters,
  encodeAbiParameters,
  parseAbiParameters,
  toEventSelector,
  type Hex,
} from 'viem'
import { only } from './bridge-coverage.js'
import { type Checked, payment } from './evm-payments.js'
import type { Payment } from './payment-evidence.js'
import { saleSchema, settlement } from './result/settlement.js'

const zero = '0x' + '0'.repeat(40)
const ether = '0x' + 'e'.repeat(40)
const tradeTopic = toEventSelector('Trade(address,address,address,uint256,uint256,uint256,bytes)')
const transfer = toEventSelector('Transfer(address,address,uint256)')
const fields = parseAbiParameters('address,address,uint256,uint256,uint256,bytes')
const word = (address: string) => '0x' + '0'.repeat(24) + address.slice(2)
type Log = Checked['source']['receipt']['logs'][number]

function terms(log: Log) {
  try {
    const values = decodeAbiParameters(fields, log.data as Hex)
    if (encodeAbiParameters(fields, values) !== log.data.toLowerCase()) return
    const [sell, buy, sold, bought, fee, uid] = values
    if (!/^0x[0-9a-f]{112}$/.test(uid) || sold <= 0n || bought <= 0n) return
    return {
      sell: sell.toLowerCase(),
      buy: buy.toLowerCase(),
      sold: String(sold),
      bought: String(bought),
      uid,
      fee,
      event: log.logIndex,
      owner: '0x' + uid.slice(66, 106),
      validTo: Number('0x' + uid.slice(-8)),
    }
  } catch {
    return
  }
}

function sellerTrade(c: Checked, seller: string) {
  const { transaction, receipt } = c.source
  const trades = []
  const seen = new Set<string>()
  for (const log of receipt.logs) {
    if (log.address !== settlement || log.topics[0] !== tradeTopic) continue
    const trade = terms(log)
    if (
      !trade ||
      log.topics.length !== 2 ||
      log.topics[1] !== word(trade.owner) ||
      trade.owner === zero ||
      trade.validTo * 1000 < c.time ||
      trade.sell === trade.buy ||
      seen.has(trade.uid)
    )
      return
    seen.add(trade.uid)
    trades.push(trade)
  }
  const trade = only(trades.filter((t) => t.owner === seller))
  if (!trade || trade.fee !== 0n) return
  const order = transaction.sell_order
  if (order) {
    if (
      transaction.to !== settlement ||
      trades.length !== 1 ||
      trade.sell !== order.sell_token ||
      trade.buy !== order.buy_token ||
      trade.sold !== order.sell_raw ||
      trade.validTo !== order.valid_to ||
      BigInt(trade.bought) < BigInt(order.minimum_raw)
    )
      return
    return {
      trade,
      receiver: order.receiver === zero ? seller : order.receiver,
      calls: order.payments,
    }
  }

  // Without order terms only a unique native payout to the seller is attributable.
  if (
    !transaction.to ||
    (transaction.to === settlement && trades.length === 1) ||
    trade.buy !== ether ||
    trades.some((other) => other !== trade && other.buy === ether && other.bought === trade.bought)
  )
    return
  return { trade, receiver: seller, calls: transaction.native_calls }
}

function tokenLog(logs: Log[], token: string, from: string, to: string, raw: string) {
  const match = only(
    logs.filter(
      (l) =>
        l.address === token &&
        l.topics[0] === transfer &&
        l.topics[1] === word(from) &&
        l.topics[2] === word(to)
    )
  )
  if (
    !match ||
    match.topics.length !== 3 ||
    !/^0x[0-9a-fA-F]{64}$/.test(match.data) ||
    String(BigInt(match.data)) !== raw
  )
    return
  return match.logIndex
}

// A trade proves terms. A separately observed payout is necessary to
// continue. A different receiver is valid only when named by the order.
export function matchSale(c: Checked, debit: Payment, payments: Payment[]) {
  const { receipt } = c.source
  const logs = receipt.logs
  if (
    c.network === 'bittensor_evm' ||
    receipt.status !== '0x1' ||
    debit.to !== settlement ||
    debit.kind !== 'erc20' ||
    debit.key[3] !== 0 ||
    debit.key[0] !== c.network ||
    debit.key[1] !== c.tx ||
    debit.block !== c.block ||
    debit.time !== c.time ||
    debit.version !== c.version ||
    debit.from === zero ||
    debit.asset.network !== c.network
  )
    return
  const match = sellerTrade(c, debit.from)
  if (!match) return
  const { trade, receiver, calls } = match
  if (
    debit.asset.contract !== trade.sell ||
    debit.raw !== trade.sold ||
    tokenLog(logs, trade.sell, debit.from, settlement, trade.sold) !== debit.key[2]
  )
    return
  if (receiver === settlement) return
  let credit: Payment | undefined
  if (trade.buy === ether) {
    if (!calls) return
    const paid = only(
      calls.filter(
        (p) =>
          p.from_address === settlement &&
          (!c.source.transaction.sell_order || p.to_address === receiver) &&
          p.raw_amount === trade.bought
      )
    )
    if (
      !paid ||
      paid.to_address !== receiver ||
      calls.filter((p) => p.call_index === paid.call_index).length !== 1
    )
      return
    const exact = payment(
      c,
      'internal',
      paid.call_index,
      settlement,
      receiver,
      BigInt(trade.bought)
    )
    const known = payments.filter((p) => p.kind === 'internal' && p.key[2] === paid.call_index)
    if (
      known.length > 1 ||
      (known.length === 1 &&
        (known[0].proof !== exact.proof ||
          known[0].from !== exact.from ||
          known[0].to !== exact.to ||
          known[0].raw !== exact.raw))
    )
      return
    if (c.source.trace_available && !known.length) return
    credit = known[0] ?? exact
  } else {
    const event = tokenLog(logs, trade.buy, settlement, receiver, trade.bought)
    credit = only(
      payments.filter(
        (p) =>
          p.kind === 'erc20' &&
          p.key[0] === c.network &&
          p.key[1] === c.tx &&
          p.key[2] === event &&
          p.key[3] === 0 &&
          p.block === c.block &&
          p.version === c.version &&
          p.time === c.time &&
          p.from === settlement &&
          p.to === receiver &&
          p.asset.network === c.network &&
          p.asset.contract === trade.buy &&
          p.raw === trade.bought
      )
    )
  }
  if (!credit) return
  const sale = saleSchema.parse({
    network: c.network,
    tx_id: c.tx,
    block_hash: c.version,
    settlement,
    order_uid: trade.uid,
    trade_event: trade.event,
    seller: debit.from,
    receiver,
    debit: debit.proof,
    credit: credit.proof,
    sell_contract: trade.sell,
    sell_raw: trade.sold,
    buy_contract: credit.asset.contract,
    buy_raw: credit.raw,
    trade_fee_raw: '0',
  })
  return { sale, credit }
}

// A native payout can be missing from the compact transaction projection.
// Only an explicit call coordinate and a fully matched trade recover it.
export function nativeSaleCredit(c: Checked, payments: Payment[], event: number) {
  if (c.source.trace_available || payments.some((p) => p.key[2] === event && p.key[3] === 2)) return
  const { sell_order, native_calls } = c.source.transaction
  const calls = sell_order ? sell_order.payments : native_calls
  const call = only(calls?.filter((p) => p.call_index === event) ?? [])
  if (!call || call.from_address !== settlement) return
  const sales = payments.flatMap((p) => {
    if (p.to !== settlement || p.kind !== 'erc20' || (!sell_order && p.from !== call.to_address))
      return []
    const matched = matchSale(c, p, payments)
    return matched?.credit.kind === 'internal' && matched.credit.key[2] === event
      ? [matched.credit]
      : []
  })
  return only(sales)
}

export function saleNext(
  sale: z.infer<typeof saleSchema> | undefined,
  rows: PaymentRow[],
  end?: string
) {
  if (!sale) return []
  const credit = only(rows.filter((r) => r.part === 'observed' && r.proof === sale.credit))
  if (
    !credit ||
    credit.tx_id !== sale.tx_id ||
    credit.network !== sale.network ||
    credit.block_hash !== sale.block_hash ||
    credit.to_address !== sale.receiver ||
    credit.from_address !== sale.settlement ||
    credit.asset_contract !== sale.buy_contract ||
    credit.raw_amount !== sale.buy_raw
  )
    return []
  return [
    {
      tool: 'aml_money_trail',
      arguments: {
        network: sale.network,
        tx_hash: credit.tx_id,
        event_index: credit.event_index,
        edge_index: credit.edge_index,
        ...(end && { bridge_end: end }),
      },
      why: 'Trace the verified proceeds from the recorded receiver. Keep the sale and the payment in their own assets.',
    },
  ]
}
