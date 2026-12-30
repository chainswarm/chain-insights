/** Decoded, authenticated protocol events from the receipt reader only.
 * A message is a protocol ID or the paired event reference for a local
 * conversion. The emitter is the verified origin emitter on both sides.
 * Never infer a pair from amounts, timestamps, labels or wallet similarity. */
import { isDeepStrictEqual as equal } from 'node:util'
import { amount, identity, prepare } from './ledger.js'
import { traceSelectedPayments } from './trace.js'
import type {
  Conversion,
  EvidenceStep,
  LedgerNetwork,
  PaymentKey,
  TraceAsset,
  TracePayment,
  TraceResult,
  TraceReceipt,
} from './types.js'

type Event = {
  protocol: string
  emitter: string
  message: string
  proof: string
}
export type CrossingSend = Event & {
  kind: 'handover' | 'wrap' | 'swap' | 'bridge'
  input: PaymentKey
  outputAsset: TraceAsset
  recipient: string
  // Both quantities are in the output asset's smallest units.
  deliveredRaw: string
  feeRaw: string
}
export type CrossingDelivery = Event & {
  origin: LedgerNetwork
  output: PaymentKey
}
export type CrossingStep = EvidenceStep & {
  sends: readonly CrossingSend[]
  deliveries: readonly CrossingDelivery[]
}
type Pending = {
  send: CrossingSend
  reason: 'ambiguous' | 'awaiting-delivery' | 'unverified'
}
type Match = { send: CrossingSend; conversion: Conversion }
const eventId = (origin: LedgerNetwork, e: Event) =>
  JSON.stringify([origin, e.protocol, e.emitter, e.message])

// Two identical copies are one observation. Conflicting copies permanently
// disqualify that key in this snapshot, even if a later copy matches.
function index<T>(values: readonly T[], key: (value: T) => string) {
  const found = new Map<string, T | null>()
  for (const value of values) {
    const id = key(value)
    const other = found.get(id)
    found.set(id, other === undefined || equal(other, value) ? value : null)
  }
  return found
}

function route(send: CrossingSend, input: TracePayment, output: TracePayment) {
  const a = input.asset,
    b = output.asset
  const origin = a.network,
    destination = b.network
  if (send.kind === 'bridge') {
    return (
      (origin === 'bittensor_evm' &&
        (destination === 'base' || destination === 'robinhood') &&
        send.protocol === 'ccip') ||
      (origin === 'ethereum' && (destination === 'robinhood' || destination === 'bittensor_evm')) ||
      (destination === 'ethereum' && (origin === 'robinhood' || origin === 'bittensor_evm'))
    )
  }
  if (send.kind === 'handover') {
    if (
      !(
        (origin === 'bittensor' && destination === 'bittensor_evm') ||
        (destination === 'bittensor' && origin === 'bittensor_evm')
      ) ||
      a.contract !== 'native' ||
      b.contract !== 'native' ||
      a.symbol !== 'TAO' ||
      b.symbol !== 'TAO'
    )
      return false
  } else {
    if (
      origin === 'bittensor' ||
      origin !== destination ||
      input.key[1] !== output.key[1] ||
      a.contract === b.contract ||
      input.key[2] > output.key[2] ||
      (input.key[2] === output.key[2] && input.key[3] >= output.key[3])
    )
      return false
    if (send.kind === 'swap') return true
    if (send.kind !== 'wrap' || origin !== 'bittensor_evm') return false
    const [native, wrapped] = a.contract === 'native' ? [a, b] : [b, a]
    if (
      native.contract !== 'native' ||
      native.symbol !== 'TAO' ||
      wrapped.symbol.toUpperCase() !== 'WTAO'
    )
      return false
  }
  // A handover or wrap is 1:1, including fees. Never round a conversion
  // between the chain's native precision and the token's precision.
  return (
    BigInt(input.raw) * 10n ** BigInt(b.decimals) ===
    (BigInt(output.raw) + BigInt(send.feeRaw)) * 10n ** BigInt(a.decimals)
  )
}

function resolve(step: CrossingStep) {
  const source = prepare(step.input)
  const sends = index(step.sends, (s) => eventId(s.input[0], s))
  const inputs = index(step.sends, (s) => identity(s.input))
  const deliveries = index(step.deliveries, (d) => eventId(d.origin, d))
  const outputs = index(step.deliveries, (d) => identity(d.output))
  function covered(receipt: TraceReceipt) {
    const cuts = step.input.coverage.filter((c) => c.network === receipt.network)
    return (
      cuts.length === 1 &&
      cuts[0].kind === 'complete' &&
      Number.isSafeInteger(cuts[0].block) &&
      cuts[0].block >= receipt.block &&
      !!cuts[0].version
    )
  }
  const matched = new Map<string, Match>()
  const pending: Pending[] = []
  const seen = new Set<string>()
  for (const send of step.sends) {
    const id = identity(send.input)
    if (seen.has(id)) continue
    seen.add(id)
    const event = eventId(send.input[0], send)
    const delivery = deliveries.get(event)
    if (
      !sends.get(event) ||
      !inputs.get(id) ||
      delivery === null ||
      (delivery && !outputs.get(identity(delivery.output)))
    ) {
      pending.push({ send, reason: 'ambiguous' })
      continue
    }
    if (!delivery) {
      pending.push({ send, reason: 'awaiting-delivery' })
      continue
    }
    const debit = source.payments.get(id)
    const credit = source.payments.get(identity(delivery.output))
    const { protocol, message, emitter, recipient, outputAsset, feeRaw } = send
    if (
      !debit ||
      !credit ||
      debit.entry.problem ||
      credit.entry.problem ||
      !covered(debit.entry.receipt) ||
      !covered(credit.entry.receipt) ||
      debit.payment.destination.kind !== 'wallet' ||
      debit.payment.fee ||
      credit.payment.fee ||
      inputs.has(identity(delivery.output)) ||
      source.selected.has(identity(delivery.output)) ||
      ![protocol, message, emitter, send.proof, delivery.proof].every(
        (s) => typeof s === 'string' && s.trim()
      ) ||
      !amount(feeRaw) ||
      !equal(outputAsset, credit.payment.asset) ||
      credit.payment.to !== recipient ||
      send.deliveredRaw !== credit.payment.raw ||
      !route(send, debit.payment, credit.payment)
    ) {
      pending.push({ send, reason: 'unverified' })
      continue
    }
    const proof = JSON.stringify([
      send.kind,
      protocol,
      emitter,
      message,
      send.proof,
      delivery.proof,
    ])
    const common = { output: delivery.output, feeRaw, proof }
    const conversion: Conversion =
      send.kind === 'swap' || send.kind === 'wrap'
        ? { kind: 'swap', ...common }
        : { kind: 'bridge', ...common, protocol, message, emitter, recipient, outputAsset }
    matched.set(id, { send, conversion })
  }
  return { matched, pending }
}

function graph(result: TraceResult, matched: Map<string, Match>) {
  const legs = new Map(result.legs.map((l) => [identity(l.key), l]))
  return result.legs.flatMap((leg) => {
    const match = matched.get(identity(leg.key))
    const output = leg.conversion && legs.get(identity(leg.conversion.output))
    if (!match || !output || !leg.conversion) return []
    return [
      {
        kind: match.send.kind,
        input: leg.key,
        output: output.key,
        from: leg.from,
        to: output.to,
        inputAsset: leg.asset,
        outputAsset: output.asset,
        inputShare: leg.share,
        outputShare: output.share,
        feeShare: leg.conversion.feeShare,
        proof: leg.conversion.proof,
      },
    ]
  })
}

/** Supply the full source snapshot on each check. Only the returned input
 * and result together may be saved as previous. Re-evaluate pending messages
 * from the source on the next check, never from a caller's proposed link. */
export function traceCrossings(step: CrossingStep) {
  const { matched, pending } = resolve(step)
  const blocked = new Set(pending.map((p) => identity(p.send.input)))
  const input = {
    ...step.input,
    receipts: step.input.receipts.map((r) => ({
      ...r,
      movements: r.movements.map((p): TracePayment => {
        const id = identity(p.key)
        const match = matched.get(id)
        if ((p.conversion && !equal(p.conversion, match?.conversion)) || blocked.has(id))
          return {
            ...p,
            destination: { kind: 'gap', reason: 'A unique checked conversion is required.' },
          }
        return match ? { ...p, conversion: match.conversion } : p
      }),
    })),
  }
  // Missing debit receipts have no position at which to stop the ledger.
  // Never publish progress past an unlocated send.
  for (const r of input.receipts) for (const p of r.movements) blocked.delete(identity(p.key))
  if (blocked.size) {
    const result: TraceResult = {
      status: 'waiting',
      gaps: ['Missing conversion input.'],
      checked: [],
      legs: [],
      stops: [],
      open: [],
      balances: [],
      processed: 0,
    }
    return { input, result, pending, edges: [] }
  }
  const result = traceSelectedPayments({ input, previous: step.previous, limit: step.limit })
  // An unpaired message can precede the local clock of the destination.
  // Never publish that chain as caught up while a delivery remains unresolved.
  const unresolved = new Set(pending.map((p) => p.send.outputAsset.network))
  const checked = result.checked.map((c) =>
    unresolved.has(c.network) ? { ...c, kind: 'gap' as const, reason: 'Pending delivery.' } : c
  )
  return { input, result: { ...result, checked }, pending, edges: graph(result, matched) }
}
