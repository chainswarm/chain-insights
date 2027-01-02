import {
  decodeAbiParameters,
  encodeAbiParameters,
  parseAbiParameters,
  toEventSelector,
  type Hex,
} from 'viem'
import { chainIds, only, type Span } from './bridge-coverage.js'
import type { Checked } from './evm-payments.js'
import type { Deposit } from './across-receipts.js'
import type { Execution } from '../investigation/payments/bridge-delivery.js'

const sent = toEventSelector(
  'CCIPMessageSent(uint64,address,bytes32,address,uint256,bytes,(address,uint32,uint32,uint256,bytes)[],bytes[])'
)
const executed = toEventSelector('ExecutionStateChanged(uint64,uint64,bytes32,uint8,bytes)')
const locked = toEventSelector('Locked(address,uint256)')
const minted = toEventSelector('Minted(address,address,uint256)')
const transfer = toEventSelector('Transfer(address,address,uint256)')
const zero = '0x' + '0'.repeat(64)
const sendData = parseAbiParameters(
  'address,uint256,bytes,(address,uint32,uint32,uint256,bytes)[],bytes[]'
)
const receiveData = parseAbiParameters('uint8,bytes')
const part = (s: string) =>
  /^0x0{24}(?!0{40}$)[a-f0-9]{40}$/.test(s) ? '0x' + s.slice(-40) : undefined
const uint = (s: string) => (s.length === 66 ? BigInt(s).toString() : undefined)

// Packed MessageV1 uses one-byte lengths for addresses and two-byte
// lengths for blobs. Both the envelope and token have to end exactly.
class Packet {
  private readonly bytes: Buffer
  private offset = 0
  constructor(hex: Hex) {
    this.bytes = Buffer.from(hex.slice(2), 'hex')
  }
  take(n: number): Hex {
    if (n < 0 || this.offset + n > this.bytes.length) throw Error('short message')
    const value = this.bytes.subarray(this.offset, this.offset + n)
    this.offset += n
    return ('0x' + value.toString('hex')) as Hex
  }
  address() {
    const n = Number(this.take(1))
    const value = this.take(n)
    const result = n === 20 ? value : part(value)
    if (!result || /^0x0+$/.test(result)) throw Error('invalid address')
    return result
  }
  blob() {
    return this.take(Number(this.take(2)))
  }
  done() {
    return this.offset === this.bytes.length
  }
}

function decodePacket(data: Hex) {
  const decoded = decodeAbiParameters(sendData, data)
  if (encodeAbiParameters(sendData, decoded) !== data.toLowerCase()) return
  const p = new Packet(decoded[2])
  if (p.take(1) !== '0x01') return
  const from = BigInt(p.take(8)).toString(),
    to = BigInt(p.take(8)).toString()
  const sequence = BigInt(p.take(8)).toString()
  p.take(44)
  const ramp = p.address(),
    remote = p.address(),
    payer = p.address()
  p.address()
  p.blob()
  const token = new Packet(p.blob())
  p.blob()
  if (!p.done() || token.take(1) !== '0x01') return
  const raw = BigInt(token.take(32))
  if (raw === 0n || decoded[1] !== raw) return
  const pool = token.address(),
    input = token.address(),
    output = token.address(),
    recipient = token.address()
  token.blob()
  if (!token.done()) return
  return {
    from,
    to,
    sequence,
    ramp,
    remote,
    payer,
    raw: raw.toString(),
    pool,
    input,
    output,
    recipient,
  }
}

function verifiedEvent(c: Checked, span: Span, index: number, id: string, signature: string) {
  const log = c.source.receipt.logs.find((l) => l.logIndex === index)
  if (
    !log ||
    span.protocol !== 'CCIP' ||
    span.chain_id !== chainIds[c.network] ||
    c.source.receipt.status !== '0x1' ||
    log.address !== span.emitter ||
    log.topics.length !== 4 ||
    log.topics[0] !== signature ||
    log.topics[3] !== id ||
    c.time < span.start ||
    c.time >= span.end_exclusive ||
    c.block < span.first ||
    c.block > span.last ||
    c.block > span.final_height ||
    (c.block === span.final_height && c.version !== span.final_hash)
  )
    return
  return {
    log,
    evidence: {
      network: c.network,
      block: c.block,
      blockHash: c.version,
      transaction: c.tx,
      log: index,
      timestamp: c.time,
      emitterVerified: true,
      final: true,
    },
  }
}

export function readDispatch(
  c: Checked,
  index: number,
  id: string,
  span: Span
): Deposit | undefined {
  const verified = verifiedEvent(c, span, index, id, sent)
  const route = span.ccip
  if (
    !verified ||
    !route ||
    span.version !== 'onramp-2.0.0' ||
    span.direction !== 'OUTBOUND' ||
    c.network !== 'bittensor_evm' ||
    span.counterpart_chain_id !== chainIds.robinhood
  )
    return
  const { log, evidence: source } = verified
  let m
  try {
    m = decodePacket(log.data as Hex)
  } catch {
    return
  }
  if (
    !m ||
    m.ramp !== log.address ||
    m.remote !== route.off_ramp ||
    m.ramp !== route.on_ramp ||
    m.payer !== part(log.topics[2]) ||
    m.to !== uint(log.topics[1]) ||
    m.from !== route.origin_selector ||
    m.to !== route.destination_selector ||
    m.pool !== route.source_pool
  )
    return
  const pair = only(
    span.assets.filter((a) => a.input.contract === m.input && a.output.contract === m.output)
  )
  if (!pair || pair.input.decimals !== pair.output.decimals) return
  const logs = c.source.receipt.logs.filter((l) => l.logIndex < index)
  const lock = only(
    logs.filter(
      (l) =>
        l.address === m.pool &&
        l.topics.length === 2 &&
        l.topics[0] === locked &&
        part(l.topics[1]) === m.ramp &&
        uint(l.data) === m.raw
    )
  )
  if (!lock) return
  const debit = only(
    logs.filter(
      (l) =>
        l.logIndex < lock.logIndex &&
        l.address === m.input &&
        l.topics.length === 3 &&
        l.topics[0] === transfer &&
        part(l.topics[1]) === m.payer &&
        part(l.topics[2]) === m.pool &&
        uint(l.data) === m.raw
    )
  )
  if (!debit) return
  return {
    ccip: { ...route, sequence: m.sequence },
    outputDecimals: pair.output.decimals,
    debit: {
      network: c.network,
      transaction: c.tx,
      block: c.block,
      blockHash: c.version,
      sender: m.payer,
      receiver: m.pool,
      contract: m.input,
      decimals: pair.input.decimals,
      raw: m.raw,
      dispatchLog: index,
    },
    dispatch: {
      source,
      recipient: m.recipient,
      outputContract: m.output,
      grossRaw: m.raw,
      feeRaw: '0',
      mappingVerified: true,
      message: {
        origin: c.network,
        destination: 'robinhood',
        protocol: 'CCIP',
        namespace: 'CCIP_MESSAGE_ID',
        id,
      },
    },
  }
}

// A mismatch cannot certify even a window with no execution events.
export function matchesRoute(span: Span, sent: NonNullable<Deposit['ccip']>) {
  const route = span.ccip
  return (
    !!route &&
    span.emitter === sent.off_ramp &&
    route.off_ramp === sent.off_ramp &&
    route.on_ramp === sent.on_ramp &&
    route.source_pool === sent.source_pool &&
    route.destination_pool === sent.destination_pool &&
    route.origin_selector === sent.origin_selector &&
    route.destination_selector === sent.destination_selector
  )
}

export function readExecution(
  c: Checked,
  index: number,
  span: Span,
  deposit: Deposit
): Execution | undefined {
  const {
    dispatch: { message, recipient, outputContract, grossRaw },
    ccip,
  } = deposit
  const verified = verifiedEvent(c, span, index, message.id, executed)
  const route = span.ccip
  if (
    !ccip ||
    !route ||
    !verified ||
    span.version !== 'offramp-2.0.0' ||
    span.direction !== 'INBOUND' ||
    span.counterpart_chain_id !== chainIds[message.origin] ||
    c.network !== message.destination ||
    !matchesRoute(span, ccip)
  )
    return
  const { log, evidence: receipt } = verified
  if (uint(log.topics[1]) !== ccip.origin_selector || uint(log.topics[2]) !== ccip.sequence) return
  let state
  try {
    const data = decodeAbiParameters(receiveData, log.data as Hex)
    if (encodeAbiParameters(receiveData, data) !== log.data.toLowerCase()) return
    state = data[0]
  } catch {
    return
  }
  if (state === 3) return { message, receipt, status: 'failed' }
  if (state !== 2) return
  const logs = c.source.receipt.logs.filter((l) => l.logIndex < index)
  const pool = only(
    logs.filter(
      (l) =>
        l.address === route.destination_pool &&
        l.topics.length === 3 &&
        l.topics[0] === minted &&
        part(l.topics[1]) === span.emitter &&
        part(l.topics[2]) === recipient &&
        uint(l.data) === grossRaw
    )
  )
  if (!pool) return
  const credit = only(
    logs.filter(
      (l) =>
        l.address === outputContract &&
        l.logIndex < pool.logIndex &&
        l.topics.length === 3 &&
        l.topics[0] === transfer &&
        l.topics[1] === zero &&
        part(l.topics[2]) === recipient &&
        uint(l.data) === grossRaw
    )
  )
  if (!credit) return
  return {
    message,
    receipt,
    status: 'success',
    credit: { recipient, contract: outputContract, raw: grossRaw, event: credit.logIndex, edge: 0 },
  }
}

// A different selector is a local observation only. Do not query or
// name the other network, or infer its delivery, token or recipient.
export function outsideRoute(
  c: Checked,
  span: Span,
  payer: string,
  message: string,
  selector: string
) {
  const route = span.ccip
  if (
    !route ||
    c.network !== 'bittensor_evm' ||
    span.direction !== 'OUTBOUND' ||
    span.counterpart_chain_id !== chainIds.robinhood ||
    span.version !== 'onramp-2.0.0' ||
    span.emitter !== route.on_ramp ||
    selector === route.destination_selector ||
    BigInt(selector) <= 0n ||
    BigInt(selector) >= 1n << 64n
  )
    return
  const log = only(
    c.source.receipt.logs.filter((l) => l.address === route.on_ramp && l.topics[0] === sent)
  )
  if (
    !log ||
    !verifiedEvent(c, span, log.logIndex, message, sent) ||
    uint(log.topics[1]) !== selector ||
    part(log.topics[2]) !== payer
  )
    return
  return log.logIndex
}
