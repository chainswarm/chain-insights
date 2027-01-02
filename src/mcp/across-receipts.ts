import { keccak256, toEventSelector } from 'viem'
import { chainIds, only, type Span } from './bridge-coverage.js'
import type { Checked } from './evm-payments.js'
import { poolRelease } from './across-native.js'
import type { Payment } from './payment-evidence.js'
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
const wrap = toEventSelector('Deposit(address,uint256)')
const instruction = '0x89ae4bc75915265a3f10e926c3894a29534f1d6362ee8959cb0e5be00f3527fd'
export const acrossVersion = 'spokepool-bytes32-events'
type Log = Checked['source']['receipt']['logs'][number]
export type Deposit = {
  across?: {
    depositor: string
    messageHash: string
    action?: string
    deadline: string
    exclusivity: string
    exclusiveRelayer: string
  }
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
  // The graph may have projected only one of several logs. Never let a
  // single pool debit attest two dispatches or two fills of one message.
  const log = only(
    c.source.receipt.logs.filter(
      (l) =>
        l.address === span.emitter &&
        l.topics[0] === signature &&
        (signature === deposit || l.topics[2] === id)
    )
  )
  if (
    c.source.receipt.status !== '0x1' ||
    !log ||
    log.logIndex !== index ||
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

const zeroWord = '0x' + '0'.repeat(64)

// A routed deposit may name the order owner while a different contract
// wraps and pays the pool. Attribute only the token debit visible in this
// receipt. The order and its beneficiary require their own evidence.
function fundedBy(c: Checked, pool: Log, token: string, raw: bigint) {
  const transfers = c.source.receipt.logs.filter(
    (l) =>
      l.logIndex < pool.logIndex &&
      l.address === token &&
      l.topics.length === 3 &&
      l.topics[0] === transfer &&
      l.data.length === 66 &&
      BigInt(l.data) === raw
  )
  const paid = only(transfers.filter((l) => address(l.topics[2]) === pool.address))
  if (!paid) return
  const payer = address(paid.topics[1])
  if (!payer || payer === pool.address) return
  const wrapped = only([
    ...transfers.filter((l) => l.topics[1] === zeroWord && address(l.topics[2]) === payer),
    ...c.source.receipt.logs.filter(
      (l) =>
        c.network === 'ethereum' &&
        l.address === token &&
        l.topics.length === 2 &&
        l.topics[0] === wrap &&
        address(l.topics[1]) === payer &&
        l.data.length === 66 &&
        BigInt(l.data) === raw &&
        l.logIndex < pool.logIndex
    ),
  ])
  if (wrapped && wrapped.logIndex < paid.logIndex) return payer
}

function payloadHash(log: Log, w: string[]) {
  // This version supports empty instructions and the fixed two-word
  // instruction envelope. Never discard arbitrary trailing bytes.
  if (log.data.length !== 2 + w.length * 64 || w.length < 11 || BigInt(w[9]) !== 320n) return
  if (w.length === 11 && w[10] === zeroWord) return zeroWord
  if (w.length === 13 && BigInt(w[10]) === 64n) {
    return keccak256((w[11] + w[12].slice(2)) as `0x${string}`)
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
  const messageHash = payloadHash(log, w)
  if (!messageHash) return
  const depositor = address(log.topics[3]),
    recipient = address(w[7])
  const input = address(w[0]),
    outputContract = address(w[1])
  const gross = BigInt(w[2]),
    net = BigInt(w[3])
  const pair = only(
    span.assets.filter((a) => a.input.contract === input && a.output.contract === outputContract)
  )
  if (
    !depositor ||
    !recipient ||
    !input ||
    !outputContract ||
    !pair ||
    !net ||
    net > gross ||
    pair.input.decimals !== pair.output.decimals
  )
    return
  const sender = messageHash === zeroWord ? depositor : fundedBy(c, log, input, gross)
  if (!sender) return
  return {
    across: {
      depositor,
      messageHash,
      deadline: w[5],
      exclusivity: w[6],
      exclusiveRelayer: w[8],
      ...(w.length === 13 && w[11] === instruction && w[12] !== zeroWord && { action: w[12] }),
    },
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
  sent: Deposit,
  payments?: Payment[]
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
    !sent.across ||
    w[5] !== sent.across.deadline ||
    w[6] !== sent.across.exclusivity ||
    w[7] !== sent.across.exclusiveRelayer ||
    address(w[8]) !== sent.across.depositor ||
    address(w[9]) !== recipient ||
    address(w[11]) !== recipient ||
    w[10] !== sent.across.messageHash ||
    (w[12] !== zeroWord && w[12] !== w[10]) ||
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
  if (!paid) {
    const release = payments && poolRelease(c, log, sent, payments)
    if (!release) return
    return {
      message,
      receipt,
      status: 'success',
      credit: {
        recipient,
        contract: 'native',
        raw: net.toString(),
        event: release.payout_call,
        edge: 2,
        release,
      },
    }
  }
  if (
    c.source.transaction.native_calls?.some(
      (call) =>
        call.from_address === log.address &&
        call.to_address === recipient &&
        call.raw_amount === net.toString()
    )
  )
    return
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
