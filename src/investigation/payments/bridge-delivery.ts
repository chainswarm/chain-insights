/** Delivery evidence from authenticated receipt readers. No user supplied
 * message or address can certify its own route, finality or coverage. */
import { isDeepStrictEqual } from 'node:util'
import type { EvmNetwork } from './networks.js'

const day = 86_400_000
const word = /^0x[0-9a-f]{64}$/
const address = /^0x[0-9a-f]{40}$/
const unsigned = (raw: string) =>
  typeof raw === 'string' && /^(0|[1-9]\d{0,77})$/.test(raw) && BigInt(raw) < 1n << 256n
const time = (n: number) => Number.isSafeInteger(n) && n > 0 && n < 253402300800000

export type BridgeMessage = {
  protocol: 'ACROSS' | 'CCIP'
  origin: EvmNetwork
  destination: EvmNetwork
  namespace: string
  id: string
}

type Evidence = {
  network: EvmNetwork
  block: number
  blockHash: string
  transaction: string
  log: number
  timestamp: number
  final: boolean
  emitterVerified: boolean
}

export type PoolRelease = {
  pool: string
  wrapped_asset: string
  funding_log: number
  release_log: number
  release_call: number
  payout_call: number
}

type Credit = {
  recipient: string
  contract: string
  raw: string
  event: number
  edge: number
  release?: PoolRelease
}

export type Dispatch = {
  message: BridgeMessage
  source: Evidence
  recipient: string
  outputContract: string
  // The protocol quote and fee must be denominated in output units.
  grossRaw: string
  feeRaw: string
  mappingVerified: boolean
}

export type Execution = {
  message: BridgeMessage
  receipt: Evidence
} & ({ status: 'failed' } | { status: 'success'; credit: Credit })

export type MessageWindow = {
  start: number
  end: number
  day: string
}

export type AttemptRead = {
  window: MessageWindow
  attempts: readonly Execution[]
  coverage: 'complete' | 'more' | 'timeout' | 'refused' | 'unavailable'
  // Set only when the reader independently checked the route, emitter,
  // versions and final blocks over the whole requested interval.
  routeCovered: boolean
}

export function messageWindows(sentAt: number, endExclusive: number): MessageWindow[] {
  if (!time(sentAt) || !time(endExclusive) || endExclusive <= sentAt) return []
  const midnight = (Math.floor(sentAt / day) + 1) * day
  const windows: MessageWindow[] = []
  for (const [start, end] of [
    [sentAt, midnight],
    [midnight, midnight + day],
  ]) {
    if (start >= endExclusive) break
    windows.push({
      start,
      end: Math.min(end, endExclusive),
      day: new Date(start).toISOString().slice(0, 10),
    })
  }
  return windows
}

function verified(r: Evidence, network: EvmNetwork) {
  return (
    r.network === network &&
    r.final === true &&
    r.emitterVerified === true &&
    word.test(r.blockHash) &&
    word.test(r.transaction) &&
    time(r.timestamp) &&
    Number.isSafeInteger(r.log) &&
    r.log >= 0 &&
    Number.isSafeInteger(r.block) &&
    r.block >= 0
  )
}

export type DeliveryDecision = {
  attempts: Execution[]
} & (
  | { state: 'open'; reason: 'source' | 'coverage' | 'receipt' | 'conflict' | 'credit' }
  | { state: 'gap'; endExclusive: number }
  | { state: 'delivered'; delivery: Execution & { status: 'success' } }
)

/** Resolve only after collecting all admitted days. A failed execution can be
 * retried. Two distinct successes cannot silently become a single payment. */
export function decideDelivery(
  dispatch: Dispatch,
  endExclusive: number,
  reads: readonly AttemptRead[]
): DeliveryDecision {
  const { message, source, recipient, grossRaw, feeRaw, outputContract } = dispatch
  const windows = messageWindows(source.timestamp, endExclusive)
  const attempts: Execution[] = []
  const open = (
    reason: Extract<DeliveryDecision, { state: 'open' }>['reason']
  ): DeliveryDecision => ({ state: 'open', reason, attempts })
  if (
    !verified(source, message.origin) ||
    message.origin === message.destination ||
    !['ACROSS', 'CCIP'].includes(message.protocol) ||
    !word.test(message.id) ||
    !/^[A-Z0-9_]{1,32}$/.test(message.namespace) ||
    !address.test(recipient) ||
    (outputContract !== 'native' && !address.test(outputContract)) ||
    dispatch.mappingVerified !== true ||
    !unsigned(grossRaw) ||
    !unsigned(feeRaw) ||
    BigInt(grossRaw) <= BigInt(feeRaw) ||
    !windows.length
  )
    return open('source')

  const seen = new Map<string, Execution>()
  let complete = windows.length === reads.length && windows.at(-1)?.end === endExclusive
  let conflict = false
  let invalid = false
  for (const [i, read] of reads.entries()) {
    const expected = windows[i]
    if (!expected || !isDeepStrictEqual(expected, read.window)) {
      complete = false
      continue
    }
    complete &&= read.coverage === 'complete' && read.routeCovered === true
    for (const attempt of read.attempts) {
      if (!isDeepStrictEqual(attempt.message, message)) continue
      const r = attempt.receipt
      if (
        !verified(r, message.destination) ||
        r.timestamp < expected.start ||
        r.timestamp >= expected.end ||
        !['failed', 'success'].includes(attempt.status)
      ) {
        invalid = true
        continue
      }
      const key = JSON.stringify([r.network, r.blockHash, r.transaction, r.log])
      const previous = seen.get(key)
      if (previous) {
        if (!isDeepStrictEqual(previous, attempt)) conflict = true
        continue
      }
      seen.set(key, attempt)
      attempts.push(attempt)
    }
  }
  const successes = attempts.filter((a) => a.status === 'success')
  if (conflict || successes.length > 1) return open('conflict')
  if (invalid) return open('receipt')
  if (!complete) return open('coverage')
  const delivery = successes[0]
  if (!delivery) return { state: 'gap', endExclusive, attempts }
  const c = delivery.credit
  const release = c?.release
  if (
    !c ||
    c.recipient !== recipient ||
    (release
      ? message.protocol !== 'ACROSS' ||
        c.contract !== 'native' ||
        c.edge !== 2 ||
        c.event !== release.payout_call ||
        release.wrapped_asset !== outputContract ||
        !address.test(outputContract) ||
        !address.test(release.pool) ||
        release.pool === recipient ||
        ![release.funding_log, release.release_log, release.release_call].every(
          Number.isSafeInteger
        ) ||
        release.funding_log <= delivery.receipt.log ||
        release.release_log <= release.funding_log ||
        release.release_call <= 0 ||
        release.payout_call <= release.release_call
      : c.contract !== outputContract) ||
    !Number.isSafeInteger(c.event) ||
    c.event < 0 ||
    !Number.isSafeInteger(c.edge) ||
    c.edge < 0 ||
    c.raw !== (BigInt(grossRaw) - BigInt(feeRaw)).toString()
  )
    return open('credit')
  return { state: 'delivered', attempts, delivery }
}
