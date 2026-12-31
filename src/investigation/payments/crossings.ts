/** Decoded, authenticated protocol events from the receipt reader only.
 * A message is a protocol ID or the paired event reference for a local
 * conversion. The emitter is the verified origin emitter on both sides.
 * Never infer a pair from amounts, timestamps, labels or wallet similarity. */
import { isDeepStrictEqual as equal } from 'node:util'
import { verifiedRoute } from './protocols.js'
import { amount, identity, keepsInterval, prepare, samePrefix, sameUnits } from './ledger.js'
import { extendOpenings, traceSelectedPayments } from './trace.js'
import type {
  Conversion,
  EvidenceStep,
  LedgerNetwork,
  PaymentKey,
  TraceAsset,
  TraceInput,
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
  kind: 'handover' | 'wrap' | 'unwrap' | 'swap' | 'bridge'
  // Optional authenticated return in input units and 1:1 bridge terms.
  refund?: PaymentKey
  amountBasis?: 'same-units'
  wrappedContract?: string
  orderProof?: string
  input: PaymentKey
  outputAsset: TraceAsset
  recipient: string
  // Total expected net delivery across all parts. Both quantities are in the output asset's smallest units.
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
  receivedRaw?: string
  outstandingRaw?: string
  outputs?: PaymentKey[]
  verified?: { receipts: TraceReceipt[]; deliveries: CrossingDelivery[] }
  send: CrossingSend
  reason: 'ambiguous' | 'awaiting-delivery' | 'unverified'
}
type Snapshot = TraceInput & { crossings?: { sends: CrossingSend[]; pending: Pending[] } }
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

function after(send: CrossingSend, key: PaymentKey) {
  return key[3] === send.input[3]
    ? key[2] > send.input[2]
    : typeof send.orderProof === 'string' && !!send.orderProof.trim()
}

function resolve(step: CrossingStep) {
  const source = prepare(step.input)
  const sends = index(step.sends, (s) => eventId(s.input[0], s))
  const inputs = index(step.sends, (s) => identity(s.input))
  const deliveries = new Map<string, Map<string, CrossingDelivery>>()
  const outputs = index(step.deliveries, (d) => identity(d.output))
  const refunds = index(
    step.sends.filter((s) => s.refund),
    (s) => identity(s.refund!)
  )
  for (const delivery of step.deliveries) {
    const event = eventId(delivery.origin, delivery)
    if (!deliveries.has(event)) deliveries.set(event, new Map())
    deliveries.get(event)!.set(identity(delivery.output), delivery)
  }
  const position = new Map(source.entries.map((entry, i) => [entry, i]))
  const verified = (key: PaymentKey) => {
    const row = source.payments.get(identity(key))
    return row && !row.entry.problem && covered(row.entry.receipt) && !row.payment.fee
      ? row
      : undefined
  }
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
    const parts = [...(deliveries.get(event)?.values() ?? [])]
    if (
      !sends.get(event) ||
      !inputs.get(id) ||
      parts.some((d) => !outputs.get(identity(d.output)) || refunds.has(identity(d.output))) ||
      (send.refund && (!refunds.get(identity(send.refund)) || outputs.has(identity(send.refund))))
    ) {
      pending.push({ send, reason: 'ambiguous' })
      continue
    }
    const debit = verified(send.input)
    const refund = send.refund && verified(send.refund)
    const { protocol, message, emitter, recipient, outputAsset, feeRaw, deliveredRaw } = send
    const available = (key: PaymentKey) =>
      !inputs.has(identity(key)) && !source.selected.has(identity(key))
    const local = send.kind !== 'bridge' && send.kind !== 'handover'
    if (
      !debit ||
      debit.payment.destination.kind !== 'wallet' ||
      ![protocol, message, emitter, recipient, send.proof].every(
        (s) => typeof s === 'string' && s.trim()
      ) ||
      !amount(feeRaw) ||
      !amount(deliveredRaw) ||
      deliveredRaw === '0' ||
      (send.refund &&
        (!refund ||
          !available(send.refund) ||
          !sameUnits(refund.payment.asset, debit.payment.asset) ||
          refund.payment.from !== debit.payment.to ||
          refund.payment.to !== debit.payment.from ||
          BigInt(refund.payment.raw) >= BigInt(debit.payment.raw) ||
          position.get(refund.entry)! < position.get(debit.entry)! ||
          (refund.entry === debit.entry && !after(send, send.refund)))) ||
      !verifiedRoute(send, debit.payment, BigInt(refund?.payment.raw ?? '0'))
    ) {
      pending.push({ send, reason: 'unverified' })
      continue
    }
    const credits = []
    for (const part of parts) {
      const row = verified(part.output)
      if (
        !row ||
        !available(part.output) ||
        typeof part.proof !== 'string' ||
        !part.proof.trim() ||
        !sameUnits(outputAsset, row.payment.asset) ||
        row.payment.to !== recipient ||
        (local && (row.entry !== debit.entry || !after(send, part.output)))
      )
        break
      credits.push({ part, row })
    }
    const received = credits.reduce((n, c) => n + BigInt(c.row.payment.raw), 0n)
    const outstanding = BigInt(deliveredRaw) - received
    if (credits.length !== parts.length || outstanding < 0n) {
      pending.push({ send, reason: 'unverified' })
      continue
    }
    credits.sort(
      (a, b) =>
        position.get(a.row.entry)! - position.get(b.row.entry)! ||
        a.part.output[2] - b.part.output[2] ||
        a.part.output[3] - b.part.output[3]
    )
    const keys = credits.map((c) => c.part.output)
    if (outstanding) {
      pending.push({
        send,
        reason: 'awaiting-delivery',
        outputs: keys,
        verified: {
          receipts: [
            ...new Set([
              debit.entry.receipt,
              ...(refund ? [refund.entry.receipt] : []),
              ...credits.map((c) => c.row.entry.receipt),
            ]),
          ],
          deliveries: credits.map((c) => c.part),
        },
        receivedRaw: String(received),
        outstandingRaw: String(outstanding),
      })
      continue
    }
    const proof = JSON.stringify([
      send.kind,
      protocol,
      emitter,
      message,
      send.proof,
      ...credits.map((c) => c.part.proof),
    ])
    const common = {
      output: keys[0],
      feeRaw,
      proof,
      ...(keys.length > 1 ? { additionalOutputs: keys.slice(1) } : {}),
      ...(send.refund ? { refund: send.refund } : {}),
      ...(send.orderProof ? { orderProof: send.orderProof } : {}),
    }
    const conversion: Conversion = local
      ? { kind: 'swap', ...common }
      : { kind: 'bridge', ...common, protocol, message, emitter, recipient, outputAsset }
    matched.set(id, { send, conversion })
  }
  return { matched, pending, source }
}

function graph(result: TraceResult, sends: readonly CrossingSend[]) {
  const sources = new Map(sends.map((s) => [identity(s.input), s]))
  const legs = new Map(result.legs.map((l) => [identity(l.key), l]))
  return result.legs.flatMap((leg) => {
    const send = sources.get(identity(leg.key))
    const conversion = leg.conversion
    if (!send || !conversion) return []
    const outputs = [conversion.output, ...(conversion.additionalOutputs ?? [])].flatMap(
      (k) => legs.get(identity(k)) ?? []
    )
    return outputs.map((output, i) => ({
      kind: send.kind,
      input: leg.key,
      output: output.key,
      from: leg.from,
      to: output.to,
      inputAsset: leg.asset,
      outputAsset: output.asset,
      inputShare: i === 0 ? leg.share : '0',
      outputShare: output.share,
      feeShare: i === 0 ? conversion.feeShare : '0',
      ...(conversion.refund
        ? { refund: conversion.refund, refundShare: i === 0 ? conversion.refundShare : '0' }
        : {}),
      proof: conversion.proof,
    }))
  })
}

// Pending sends have no processed ledger entry yet. Bind their checked
// receipts and event proofs separately until the final delivery arrives.
function retained(prior: Pending, step: CrossingStep, source: ReturnType<typeof prepare>) {
  if (!step.sends.some((s) => equal(s, prior.send))) return false
  if (!prior.verified) return true
  return (
    prior.verified.deliveries.every((d) => step.deliveries.some((current) => equal(current, d))) &&
    prior.verified.receipts.every((r) =>
      equal(source.payments.get(identity(r.movements[0].key))?.entry.receipt, r)
    )
  )
}

// A send may arrive between checks, without a prior pending observation.
// Only a checked crossing can introduce a new ledger's opening lots.
function withNewDestination(
  step: CrossingStep,
  matched: Map<string, Match>,
  source: ReturnType<typeof prepare>
) {
  const previous = step.previous
  if (!previous) return
  const old: Snapshot = previous.input
  const known = new Set([
    ...old.coverage.map((c) => c.network),
    ...old.receipts.map((r) => r.network),
    ...old.openings.map((o) => o.asset.network),
  ])
  const arriving = new Set(
    old.crossings?.pending.flatMap((p) => {
      const network = p.send.outputAsset.network
      return p.verified &&
        p.reason === 'awaiting-delivery' &&
        !known.has(network) &&
        step.input.coverage.some((c) => c.network === network && c.kind === 'complete')
        ? [network]
        : []
    })
  )
  for (const { send } of matched.values()) {
    const network = send.outputAsset.network
    const debit = source.payments.get(identity(send.input))?.entry.receipt
    const cutoff = old.coverage.find((c) => c.network === send.input[0])
    if (
      !known.has(network) &&
      debit &&
      cutoff?.kind === 'complete' &&
      debit.block > cutoff.block &&
      step.input.coverage.some(
        (c) => c.network === debit.network && c.kind === 'complete' && c.block >= debit.block
      ) &&
      step.input.coverage.some((c) => c.network === network && c.kind === 'complete')
    )
      arriving.add(network)
  }
  return extendOpenings(step.input, previous, arriving)
}

/** Supply the full source snapshot on each check. Only the returned input
 * and result together may be saved as previous. Re-evaluate pending messages
 * from the source on the next check, never from a caller's proposed link. */
export function traceCrossings(step: CrossingStep) {
  const { matched, pending, source } = resolve(step)
  const sends = [...matched.values()].map((m) => m.send)
  const blocked = new Set(pending.map((p) => identity(p.send.input)))
  const unresolvedEvents = new Set(pending.map(({ send }) => eventId(send.input[0], send)))
  const held = new Set(
    step.deliveries
      .filter((d) => unresolvedEvents.has(eventId(d.origin, d)))
      .map((d) => identity(d.output))
  )
  const input: Snapshot = {
    ...step.input,
    crossings: { sends, pending },
    receipts: step.input.receipts.map((r) => ({
      ...r,
      movements: r.movements.map((p): TracePayment => {
        const id = identity(p.key)
        const match = matched.get(id)
        if (
          (p.conversion && !equal(p.conversion, match?.conversion)) ||
          blocked.has(id) ||
          held.has(id)
        )
          return {
            ...p,
            destination: { kind: 'gap', reason: 'A unique checked conversion is required.' },
          }
        return match ? { ...p, conversion: match.conversion } : p
      }),
    })),
  }
  for (const r of input.receipts) for (const p of r.movements) blocked.delete(identity(p.key))
  const previous = withNewDestination(step, matched, source)
  if (step.previous && previous) {
    const old: Snapshot = step.previous.input
    const saved = step.previous.result
    if (
      blocked.size ||
      !keepsInterval(old, input, saved.status === 'continue') ||
      !samePrefix(prepare(input), prepare(previous.input), saved.processed) ||
      old.crossings?.sends.some((s) => !equal(matched.get(identity(s.input))?.send, s)) ||
      old.crossings?.pending.some(
        (p) =>
          !retained(p, step, source) ||
          (p.verified &&
            pending.some((next) => equal(next.send.input, p.send.input) && !next.verified))
      )
    ) {
      return {
        input: old,
        result: {
          ...saved,
          status: 'waiting' as const,
          gaps: [...new Set([...saved.gaps, 'Saved crossing evidence changed.'])],
        },
        pending: old.crossings?.pending ?? [],
        edges: graph(saved, old.crossings?.sends ?? []),
      }
    }
  }
  // Missing debit receipts have no position at which to stop the ledger.
  // Never publish progress past an unlocated send.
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
  const result = traceSelectedPayments({ input, previous, limit: step.limit })
  // An unpaired message can precede the local clock of the destination.
  // Never publish that chain as caught up while a delivery remains unresolved.
  const unresolved = new Set(pending.map((p) => p.send.outputAsset.network))
  const checked = result.checked.map((c) =>
    unresolved.has(c.network) ? { ...c, kind: 'gap' as const, reason: 'Pending delivery.' } : c
  )
  return { input, result: { ...result, checked }, pending, edges: graph(result, sends) }
}
