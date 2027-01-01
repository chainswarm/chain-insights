import { toEventSelector } from 'viem'
import { chainIds, only, type Span } from './bridge-coverage.js'
import type { Checked } from './evm-payments.js'
import type { Debit } from '../investigation/payments/principal.js'
import type { Dispatch, Execution } from '../investigation/payments/bridge-delivery.js'
import type { EvmNetwork } from '../investigation/payments/networks.js'

const deposit = toEventSelector(
  'FundsDeposited(bytes32,bytes32,uint256,uint256,uint256,uint256,uint32,uint32,uint32,bytes32,bytes32,bytes32,bytes)'
)
const fill = toEventSelector(
  'FilledRelay(bytes32,bytes32,uint256,uint256,uint256,uint256,uint256,uint32,uint32,bytes32,bytes32,bytes32,bytes32,bytes32,(bytes32,bytes32,uint256,uint8))'
)
const transfer = toEventSelector('Transfer(address,address,uint256)')
export const acrossVersion = 'spokepool-bytes32-events'
type Log = Checked['source']['receipt']['logs'][number]
export type Deposit = {
  ccip?: NonNullable<Span['ccip']> & { sequence: string }
  debit: Debit
  dispatch: Dispatch
  outputDecimals: number
}

function address(word: string) {
  return /^0x0{24}(?!0{40}$)[a-f0-9]{40}$/.test(word) ? '0x' + word.slice(-40) : undefined
}

function words(data: string) {
  return (
    data
      .slice(2)
      .toLowerCase()
      .match(/.{64}/g)
      ?.map((w) => '0x' + w) ?? []
  )
}

function event(c: Checked, index: number, span: Span, signature: string, id: string) {
  const log = c.source.receipt.logs.find((l) => l.logIndex === index)
  if (
    c.source.receipt.status !== '0x1' ||
    !log ||
    log.address !== span.emitter ||
    span.chain_id !== chainIds[c.network] ||
    span.protocol !== 'ACROSS' ||
    span.version !== acrossVersion ||
    c.block < span.first ||
    c.block > span.last ||
    c.block > span.final_height ||
    (c.block === span.final_height && c.version !== span.final_hash) ||
    c.time < span.start ||
    c.time >= span.end_exclusive ||
    log.topics.length !== 4 ||
    log.topics[0] !== signature ||
    log.topics[2] !== id ||
    BigInt(log.topics[1]).toString() !== span.counterpart_chain_id
  )
    return
  return {
    log,
    evidence: {
      network: c.network,
      transaction: c.tx,
      block: c.block,
      blockHash: c.version,
      log: index,
      timestamp: c.time,
      emitterVerified: true,
      final: true,
    },
  }
}

// Only equal-scale, independently mapped tokens are admitted here. The
// recipient and fee come from the original quote, never from the fill.
export function readDeposit(
  c: Checked,
  index: number,
  id: string,
  span: Span,
  destination: EvmNetwork
): Deposit | undefined {
  const verified = event(c, index, span, deposit, id)
  if (
    !verified ||
    span.direction !== 'OUTBOUND' ||
    chainIds[destination] !== span.counterpart_chain_id
  )
    return
  const { log, evidence: source } = verified
  const w = words(log.data)
  if (log.data.length !== 2 + 11 * 64 || BigInt(w[9]) !== 320n || BigInt(w[10]) !== 0n) return
  const sender = address(log.topics[3]),
    recipient = address(w[7])
  const input = address(w[0]),
    outputContract = address(w[1])
  const gross = BigInt(w[2]),
    net = BigInt(w[3])
  const pair = only(
    span.assets.filter((a) => a.input.contract === input && a.output.contract === outputContract)
  )
  if (
    !sender ||
    !recipient ||
    !input ||
    !outputContract ||
    !pair ||
    !net ||
    net > gross ||
    pair.input.decimals !== pair.output.decimals
  )
    return
  return {
    debit: {
      network: c.network,
      transaction: c.tx,
      block: c.block,
      blockHash: c.version,
      sender,
      receiver: log.address,
      contract: input,
      decimals: pair.input.decimals,
      raw: gross.toString(),
      dispatchLog: index,
    },
    outputDecimals: pair.output.decimals,
    dispatch: {
      source,
      recipient,
      outputContract,
      mappingVerified: true,
      grossRaw: gross.toString(),
      feeRaw: (gross - net).toString(),
      message: {
        protocol: 'ACROSS',
        origin: c.network,
        destination,
        namespace: 'ACROSS_DEPOSIT_ID',
        id,
      },
    },
  }
}

function matchesCredit(l: Log, fillLog: Log, amount: bigint, recipient: string, token: string) {
  return (
    l.logIndex < fillLog.logIndex &&
    l.address === token &&
    l.topics.length === 3 &&
    l.topics[0] === transfer &&
    address(l.topics[1]) !== undefined &&
    (address(l.topics[1]) === address(fillLog.topics[3]) ||
      address(l.topics[1]) === fillLog.address) &&
    address(l.topics[1]) !== recipient &&
    address(l.topics[2]) === recipient &&
    l.data.length === 66 &&
    BigInt(l.data) === amount
  )
}

export function readFill(
  c: Checked,
  index: number,
  span: Span,
  sent: Deposit
): Execution | undefined {
  const {
    dispatch: { message, recipient, outputContract, grossRaw, feeRaw },
    debit,
  } = sent
  const verified = event(c, index, span, fill, message.id)
  if (
    !verified ||
    c.network !== message.destination ||
    span.direction !== 'INBOUND' ||
    span.counterpart_chain_id !== chainIds[message.origin] ||
    verified.log.data.length !== 2 + 15 * 64
  )
    return
  const { log, evidence: receipt } = verified
  const w = words(log.data)
  const net = BigInt(grossRaw) - BigInt(feeRaw)
  if (
    address(w[0]) !== debit.contract ||
    address(w[1]) !== outputContract ||
    BigInt(w[2]).toString() !== debit.raw ||
    BigInt(w[3]) !== net ||
    address(w[8]) !== debit.sender ||
    address(w[9]) !== recipient ||
    address(w[11]) !== recipient ||
    BigInt(w[10]) !== 0n ||
    w[10] !== w[12] ||
    BigInt(w[13]) !== net ||
    BigInt(w[14]) > 2n ||
    !only(
      span.assets.filter(
        (a) =>
          a.input.contract === debit.contract &&
          a.input.decimals === debit.decimals &&
          a.output.contract === outputContract &&
          a.output.decimals === sent.outputDecimals
      )
    )
  )
    return
  const paid = only(
    c.source.receipt.logs.filter((l) => matchesCredit(l, log, net, recipient, outputContract))
  )
  if (!paid) return
  return {
    message,
    receipt,
    status: 'success',
    credit: {
      recipient,
      contract: outputContract,
      raw: net.toString(),
      event: paid.logIndex,
      edge: 0,
    },
  }
}
