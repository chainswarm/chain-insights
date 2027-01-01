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
    if (!/^0x[0-9a-f]{112}$/.test(uid) || sold <= 0n || bought <= 0n || fee !== 0n) return
    return {
      sell: sell.toLowerCase(),
      buy: buy.toLowerCase(),
      sold: String(sold),
      bought: String(bought),
      uid,
      owner: '0x' + uid.slice(66, 106),
      validTo: Number('0x' + uid.slice(-8)),
    }
  } catch {
    return
  }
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
  const { transaction: t, receipt } = c.source
  const order = t.sell_order
  const logs = receipt.logs
  if (
    c.network === 'bittensor_evm' ||
    !order ||
    receipt.status !== '0x1' ||
    t.to !== settlement ||
    debit.to !== settlement ||
    debit.kind !== 'erc20' ||
    debit.key[3] !== 0 ||
    debit.key[0] !== c.network ||
    debit.key[1] !== c.tx ||
    debit.block !== c.block ||
    debit.time !== c.time ||
    debit.version !== c.version ||
    debit.from === zero ||
    debit.asset.network !== c.network ||
    debit.asset.contract !== order.sell_token ||
    debit.raw !== order.sell_raw ||
    order.sell_token === order.buy_token
  )
    return
  const event = only(logs.filter((l) => l.address === settlement && l.topics[0] === tradeTopic))
  if (!event || event.topics.length !== 2 || event.topics[1] !== word(debit.from)) return
  const trade = terms(event)
  if (
    !trade ||
    trade.owner !== debit.from ||
    trade.sell !== order.sell_token ||
    trade.buy !== order.buy_token ||
    trade.sold !== order.sell_raw ||
    trade.validTo !== order.valid_to ||
    trade.validTo * 1000 < c.time ||
    BigInt(trade.bought) < BigInt(order.minimum_raw) ||
    tokenLog(logs, trade.sell, debit.from, settlement, trade.sold) !== debit.key[2]
  )
    return
  const receiver = order.receiver === zero ? trade.owner : order.receiver
  if (receiver === settlement) return
  let credit: Payment | undefined
  if (trade.buy === ether) {
    const paid = only(
      (order.payments ?? []).filter(
        (p) =>
          p.from_address === settlement &&
          p.to_address === receiver &&
          p.raw_amount === trade.bought
      )
    )
    if (!paid || order.payments!.filter((p) => p.call_index === paid.call_index).length !== 1)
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
    trade_event: event.logIndex,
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
// Only an explicit call coordinate and a fully matched sell order recover it.
export function nativeSaleCredit(c: Checked, payments: Payment[], event: number) {
  if (c.source.trace_available || payments.some((p) => p.key[2] === event && p.key[3] === 2)) return
  const sales = payments.flatMap((p) => {
    if (p.to !== settlement || p.kind !== 'erc20') return []
    const matched = matchSale(c, p, payments)
    return matched ? [matched.credit] : []
  })
  const credit = only(sales)
  if (credit?.kind === 'internal' && credit.key[2] === event) return credit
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
