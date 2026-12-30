// Positive observations can survive a gap. The absence of a payment, the
// remaining balance and the amount attributable to the selection cannot.
// Never feed these rows back into allocation, an alert, a label or a score.
import type { PaymentKey, TraceInput, ObservedMovement } from './types.js'
import { identity, prepare } from './ledger.js'

type Arrival = {
  origin: string
  key: PaymentKey
  hops: number
  prior?: Arrival
  from: string
}
function returned(path: Arrival, to: string) {
  for (let at: Arrival | undefined = path; at; at = at.prior) if (at.from === to) return true
  return false
}
export function observedMovements(
  input: TraceInput,
  services: ReadonlySet<unknown> = new Set()
): ObservedMovement[] {
  const { entries, selected, issues } = prepare(input)
  if (issues.size) return []
  // Keep the shortest witness per selected origin, not a path for every
  // possible pairing through a busy wallet. A return for one source may
  // be an onward payment for another source.
  const received = new Map<string, Map<string, Arrival>>()
  const out: ObservedMovement[] = []
  for (const { receipt, problem } of entries) {
    if (problem || receipt.network !== 'bittensor') continue
    for (const p of receipt.movements) {
      if (
        p.asset.contract !== 'native' ||
        p.asset.symbol !== 'TAO' ||
        p.asset.decimals !== 9 ||
        p.fee ||
        p.conversion
      )
        continue
      const initial = selected.has(identity(p.key))
      const service = services.has(p.to) || p.destination.kind !== 'wallet'
      const reached = received.get(p.to) ?? new Map<string, Arrival>()
      if (initial) {
        if (!service && p.from !== p.to) {
          const origin = identity(p.key)
          reached.set(origin, { origin, key: p.key, hops: 0, from: p.from })
          received.set(p.to, reached)
        }
        continue
      }
      const paths = received.get(p.from)
      if (!paths || services.has(p.from)) continue
      let first: Arrival | undefined, onward: Arrival | undefined
      for (const path of paths.values()) {
        if (!first || path.hops < first.hops) first = path
        if (service || p.from === p.to || returned(path, p.to)) continue
        if (!onward || path.hops < onward.hops) onward = path
        const earlier = reached.get(path.origin)
        if (!earlier || earlier.hops > path.hops + 1)
          reached.set(path.origin, {
            origin: path.origin,
            key: p.key,
            hops: path.hops + 1,
            prior: path,
            from: p.from,
          })
      }
      if (onward) received.set(p.to, reached)
      // A receipt has one displayed witness, even when several origins meet.
      const prior = onward ?? first
      if (!prior) continue
      const stop = service ? 'service' : onward ? undefined : 'return'
      out.push({
        payment: p,
        time: receipt.time,
        block: receipt.block,
        hops: prior.hops + 1,
        after: prior.key,
        ...(stop ? { stop } : {}),
      })
    }
  }
  return out
}
