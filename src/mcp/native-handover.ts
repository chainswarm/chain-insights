import { beforeEnd } from './receipt-window.js'
import { outsideRoute } from './ccip-receipts.js'
import { toEventSelector } from 'viem'
import { evmAccount } from '../lib/evm-account.js'
import { only } from './bridge-coverage.js'
import { discoverDeposit } from './bridge-reader.js'
import { checkSource, pointReceipt, type Checked } from './evm-payments.js'
import { type Payment, checkedBlock } from './payment-evidence.js'
import { type EvidenceReader, read } from './payment-graph.js'
import { paymentSource } from './payment-source.js'
import { hash } from './result/crossing.js'
import type { PaymentRow } from './result/payments.js'
import { handoverSchema, type Handover } from './result/handover.js'

import { gateway, router } from './protocol-contacts.js'
const wrappedGas = '0x5f3b70e0c089a1e3020b1990823bc241a7bf3522'
const summary = '0x2c79433a66358a87a4a7c6816d9a1f3854fb1ac23e13e6e68ef9fa2117b37df6'
const charged = '0x5c2413a5091aa1f94cf382686130d80c3fe3279f03a0b28319c792c71ff1b40a'
const deposit = toEventSelector('Deposit(address,uint256)')
const transfer = toEventSelector('Transfer(address,address,uint256)')
const scale = 1000000000n
const word = (address: string) => '0x' + '0'.repeat(24) + address.slice(2)
type Bridge = NonNullable<Awaited<ReturnType<typeof discoverDeposit>>>

// The token debit, dispatch and router confirmation are separate events.
// A shared recipient, repeated amount or the order of the logs alone is
// insufficient to identify the principal or the refund.
export function routerAmounts(c: Checked, refund: bigint, bridge: Bridge) {
  return routerLegs(c, bridge, refund)
}

// An undirected transaction offers the actual token legs. Keep the gross
// call selectable by its exact coordinate but do not count it a second time.
export function grossRouterCall(c: Checked, bridge: Bridge, choices: Payment[]) {
  const { transaction: t, receipt: r } = c.source
  const gross = only(choices.filter((p) => p.kind === 'native' && p.key[2] === 0 && p.key[3] === 1))
  if (
    !gross ||
    gross.key[0] !== c.network ||
    gross.key[1] !== c.tx ||
    gross.version !== c.version ||
    gross.raw !== String(t.value) ||
    gross.from !== t.from ||
    gross.to !== t.to ||
    r.status !== '0x1' ||
    !choices.includes(bridge.selected) ||
    choices.filter((p) => p.kind === 'erc20').length < 2 ||
    !routerLegs(c, bridge)
  )
    return
  return gross
}

function routerLegs(c: Checked, bridge: Bridge, nativeRefund?: bigint) {
  const { selected, sent } = bridge
  const {
    transaction: t,
    receipt: { logs },
  } = c.source
  const { debit, dispatch, ccip } = sent
  if (
    !ccip ||
    c.network !== 'bittensor_evm' ||
    t.to !== router ||
    debit.sender !== router ||
    debit.blockHash !== c.version ||
    debit.transaction !== c.tx ||
    debit.decimals !== 18 ||
    selected.key[1] !== c.tx ||
    selected.raw !== debit.raw ||
    selected.version !== c.version ||
    selected.key[2] >= debit.dispatchLog ||
    selected.key[3] !== 0 ||
    dispatch.message.protocol !== 'CCIP' ||
    dispatch.message.destination !== 'robinhood'
  )
    return
  const token = word(debit.contract)
  const end = only(logs.filter((l) => l.address === router && l.topics[0] === summary))
  const fees = logs.filter((l) => l.address === router && l.topics[0] === charged)
  const fee = only(fees)
  const gas = only(logs.filter((l) => l.address === wrappedGas && l.topics[0] === deposit))
  if (
    !end ||
    fees.length > 1 ||
    !gas ||
    end.logIndex <= debit.dispatchLog ||
    end.topics.length !== 4 ||
    end.topics[1] !== token ||
    end.topics[2] !== word(t.from) ||
    end.topics[3] !== word(dispatch.recipient) ||
    end.data.length !== 194 ||
    BigInt('0x' + end.data.slice(2, 66)).toString() !== ccip.destination_selector ||
    BigInt('0x' + end.data.slice(66, 130)).toString() !== debit.raw ||
    '0x' + end.data.slice(130) !== dispatch.message.id ||
    (fee &&
      (fee.topics.length !== 3 ||
        fee.topics[1] !== token ||
        !/^0x0{24}(?!0{40}$)/.test(fee.topics[2]) ||
        fee.logIndex >= debit.dispatchLog ||
        !hash.safeParse(fee.data).success)) ||
    gas.logIndex >= debit.dispatchLog ||
    gas.topics.length !== 2 ||
    !hash.safeParse(gas.data).success
  )
    return
  const charge =
    fee &&
    only(
      logs.filter(
        (l) =>
          l.address === debit.contract &&
          l.topics.length === 3 &&
          l.topics[0] === transfer &&
          l.topics[1] === word(router) &&
          l.topics[2] === fee.topics[2] &&
          l.data === fee.data &&
          l.logIndex < fee.logIndex
      )
    )
  const execution = only(
    logs.filter(
      (l) =>
        l.address === wrappedGas &&
        l.topics.length === 3 &&
        l.topics[0] === transfer &&
        l.topics[1] === gas.topics[1] &&
        l.topics[2] === word(ccip.on_ramp) &&
        l.data === gas.data &&
        l.logIndex > gas.logIndex &&
        l.logIndex < debit.dispatchLog
    )
  )
  if ((fee && !charge) || !execution || charge?.logIndex === selected.key[2]) return
  // Every token outflow from the router must be explained. Without
  // a separate charge, only the proven principal can leave the router.
  const paid = only(
    logs.filter(
      (l) =>
        l.address === debit.contract &&
        l.topics[0] === transfer &&
        l.topics[1] === word(router) &&
        l.logIndex !== charge?.logIndex
    )
  )
  if (
    !paid ||
    paid.logIndex !== selected.key[2] ||
    paid.topics.length !== 3 ||
    paid.topics[2] !== word(debit.receiver) ||
    !hash.safeParse(paid.data).success ||
    BigInt(paid.data) !== BigInt(debit.raw)
  )
    return
  const principal = BigInt(debit.raw),
    cost = fee ? BigInt(fee.data) : 0n,
    gasCost = BigInt(gas.data)
  const returned = t.value - principal - cost - gasCost
  const refund = nativeRefund ?? returned / scale
  if (
    principal <= 0n ||
    (fee && cost <= 0n) ||
    gasCost <= 0n ||
    refund <= 0n ||
    principal % scale ||
    cost % scale ||
    returned / scale !== refund
  )
    return
  const remainder = t.value / scale - principal / scale - cost / scale - gasCost / scale - refund
  if (remainder < 0n || remainder > 1n) return
  return {
    message_id: dispatch.message.id,
    router_event: end.logIndex,
    dispatch_event: debit.dispatchLog,
    principal_event: selected.key[2],
    principal_contract: debit.contract,
    principal_rao: String(principal / scale),
    charge_event: charge?.logIndex ?? null,
    charge_rao: String(cost / scale),
    execution_event: execution.logIndex,
    execution_rao: String(gasCost / scale),
    rounding_rao: String(remainder),
    recipient: dispatch.recipient,
  }
}

export function matchNativeCall(
  selected: Payment,
  payments: Payment[],
  c: Checked,
  nativeHash: string,
  bridge?: Bridge
) {
  const t = c.source.transaction
  if (
    !hash.safeParse(nativeHash).success ||
    c.network !== 'bittensor_evm' ||
    c.source.receipt.status !== '0x1' ||
    c.tx !== selected.evmTxHash ||
    c.block !== selected.block ||
    c.time !== selected.time ||
    !t.to ||
    ![gateway, router].includes(t.to) ||
    selected.key[0] !== 'bittensor' ||
    selected.asset.contract !== 'native' ||
    selected.asset.decimals !== 9 ||
    t.value / scale !== BigInt(selected.raw) ||
    evmAccount(t.from) !== selected.from ||
    evmAccount(t.to) !== selected.to
  )
    return
  const same = payments.filter(
    (p) =>
      p.key[0] === 'bittensor' &&
      p.key[1] === selected.key[1] &&
      p.time === selected.time &&
      p.evmTxHash === c.tx &&
      p.block === c.block &&
      p.asset.contract === 'native' &&
      p.asset.decimals === 9
  )
  if (only(same.filter((p) => p.from === selected.from && p.to === selected.to)) !== selected)
    return
  const common = {
    native_block_hash: nativeHash,
    evm_block_hash: c.version,
    evm_tx_hash: c.tx,
    evm_sender: t.from,
    evm_target: t.to,
    evm_value_raw: String(t.value),
    debit: selected.proof,
    gross_rao: selected.raw,
  }
  if (t.to === gateway) {
    const payout = only(same.filter((p) => p.from === selected.to))
    if (
      !payout ||
      payout.key[2] <= selected.key[2] ||
      payout.to === selected.from ||
      payout.to === selected.to ||
      payout.raw !== selected.raw ||
      t.value % scale !== 0n
    )
      return
    return {
      other: payout,
      handover: handoverSchema.parse({ ...common, kind: 'gateway', payout: payout.proof }),
    }
  }
  const refund = only(same.filter((p) => p.from === selected.to && p.to === selected.from))
  if (!refund || refund.key[2] <= selected.key[2] || BigInt(refund.raw) >= BigInt(selected.raw))
    return
  const dispatch = bridge && routerAmounts(c, BigInt(refund.raw), bridge)
  return {
    other: refund,
    handover: handoverSchema.parse({
      ...common,
      kind: 'router',
      refund: refund.proof,
      refund_rao: refund.raw,
      net_rao: String(BigInt(selected.raw) - BigInt(refund.raw)),
      ...(dispatch && { dispatch }),
    }),
  }
}

export function handoverTarget(debit: Payment) {
  return !!debit.evmTxHash && [gateway, router].some((address) => evmAccount(address) === debit.to)
}

export async function nativeHandover(reader: EvidenceReader, payments: Payment[], debit: Payment) {
  const tx = debit.evmTxHash
  if (!tx || !handoverTarget(debit)) return
  const point = (
    await read(reader, [
      {
        id: 'native',
        query:
          'USE chain MATCH (b:Block {block_height: ' +
          debit.block +
          '}) RETURN b.block_height, b.block_date, b.block_timestamp, b.native_block_hash',
      },
    ])
  ).get('native')
  const block = checkedBlock(point, debit.key[1])
  const pin = point?.[0]?.native_block_hash
  if (
    !block ||
    block.time !== debit.time ||
    typeof pin !== 'string' ||
    !hash.safeParse(pin).success ||
    (reader.receiptWindow?.finalHeight === debit.block && reader.receiptWindow.finalHash !== pin)
  )
    return
  const rows = (
    await read(
      reader,
      [
        {
          id: 'receipt',
          query: 'USE chain MATCH (t:Transaction {tx_id: "' + tx + '"}) RETURN ' + pointReceipt,
        },
      ],
      'bittensor_evm'
    )
  ).get('receipt')
  const call = rows?.length === 1 ? checkSource('bittensor_evm', tx, rows[0]) : undefined
  if (!call) return
  const side = reader.embeddedWindow
  if (
    reader.receiptWindow &&
    (!side ||
      !beforeEnd(side, call.time) ||
      call.block > side.finalHeight ||
      (call.block === side.finalHeight && call.version !== side.finalHash))
  )
    return
  const base = matchNativeCall(debit, payments, call, pin)
  if (!base) return
  const embedded = () =>
    paymentSource('bittensor_evm', {
      ...reader,
      receiptWindow: side,
      bridgeOrigin: tx,
    }).transaction(tx)
  if (base.handover.kind === 'gateway') {
    if (!reader.receiptWindow) return base
    const legs = await embedded()
    const gross =
      legs && only(legs.filter((p) => p.kind === 'native' && p.key[2] === 0 && p.key[3] === 1))
    if (
      !gross ||
      gross.version !== call.version ||
      gross.block !== call.block ||
      gross.time !== call.time ||
      gross.from !== call.source.transaction.from ||
      gross.to !== gateway ||
      gross.raw !== String(call.source.transaction.value)
    )
      return
    return base
  }
  const coverage = (await reader.bridgeCoverage?.()) ?? []
  const span = only(
    coverage.filter(
      (s) =>
        s.chain_id === '964' &&
        s.protocol === 'CCIP' &&
        s.direction === 'OUTBOUND' &&
        s.first <= call.block &&
        s.last >= call.block &&
        s.start <= call.time &&
        call.time < s.end_exclusive
    )
  )
  if (!span) return base
  const event = only(
    call.source.receipt.logs.filter((l) => l.address === router && l.topics[0] === summary)
  )
  if (
    event &&
    event.topics.length === 4 &&
    event.topics[2] === word(call.source.transaction.from) &&
    event.data.length === 194
  ) {
    const destination_selector = BigInt('0x' + event.data.slice(2, 66)).toString()
    const message_id = '0x' + event.data.slice(130)
    const dispatch_event = outsideRoute(call, span, router, message_id, destination_selector)
    if (dispatch_event !== undefined && dispatch_event < event.logIndex) {
      return {
        other: base.other,
        handover: handoverSchema.parse({
          ...base.handover,
          outside_route: {
            message_id,
            destination_selector,
            router_event: event.logIndex,
            dispatch_event,
          },
        }),
      }
    }
  }
  const tokens = await embedded()
  const bridge = tokens && (await discoverDeposit(reader, 'bittensor_evm', tokens, coverage))
  return bridge ? matchNativeCall(debit, payments, call, pin, bridge) : base
}

// Both a live response and a sealed case must point to the same payment.
// A refund or an unrelated selector must never seed a destination trace.
export function handoverNext(h: Handover | undefined, rows: PaymentRow[]) {
  if (!h) return []
  const debit = only(rows.filter((r) => r.part === 'selected' && r.proof === h.debit))
  if (
    !debit ||
    debit.network !== 'bittensor' ||
    debit.block_hash !== h.native_block_hash ||
    debit.evm_tx_hash !== h.evm_tx_hash ||
    debit.raw_amount !== h.gross_rao
  )
    return []
  if (h.kind === 'router') {
    if (!h.dispatch || h.outside_route) return []
    return [
      {
        tool: 'aml_money_trail',
        arguments: {
          network: 'bittensor_evm',
          tx_hash: h.evm_tx_hash,
          event_index: h.dispatch.principal_event,
          edge_index: 0,
        },
        why: 'Follow the verified token principal. The refund and fees are separate.',
      },
    ]
  }
  const payout = only(rows.filter((r) => r.part === 'observed' && r.proof === h.payout))
  if (
    !payout ||
    payout.network !== 'bittensor' ||
    payout.tx_id !== debit.tx_id ||
    payout.block_hash !== h.native_block_hash ||
    payout.evm_tx_hash !== h.evm_tx_hash ||
    payout.from_address !== debit.to_address ||
    payout.raw_amount !== debit.raw_amount ||
    payout.event_index <= debit.event_index
  )
    return []
  return [
    {
      tool: 'aml_money_trail',
      arguments: {
        network: 'bittensor',
        tx_hash: payout.tx_id,
        event_index: payout.event_index,
        edge_index: payout.edge_index,
      },
      why: 'Follow the checked gateway payout once. The embedded call represents the same funds.',
    },
  ]
}
