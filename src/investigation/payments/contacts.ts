import type { PaymentChoice, PaymentKey, ContactPath, ExposureView } from './types.js'
import { identity } from './ledger.js'

export type ContactQuery = {
  account: string
  cutoff: PaymentChoice
  receipts: readonly PaymentChoice[]
  exclude: readonly PaymentKey[]
  services: ReadonlySet<unknown>
  limit?: number
}

export function compareNativePayments(a: PaymentChoice, b: PaymentChoice) {
  return (
    a.block - b.block ||
    Number(a.key[1].split('-')[1]) - Number(b.key[1].split('-')[1]) ||
    a.key[2] - b.key[2] ||
    a.key[3] - b.key[3]
  )
}

// Scan once in each direction per period. At a join, keep a single example
// for each wallet path. Repeated payments cannot produce a cross product.
export function exposureContacts(options: ContactQuery): ExposureView {
  const { account, cutoff, receipts, exclude, services, limit = 60 } = options
  const excluded = new Set([cutoff.key, ...exclude].map(identity))
  const pool = receipts
    .filter(
      (p) =>
        p.from !== p.to &&
        p.key[0] === 'bittensor' &&
        p.asset.network === 'bittensor' &&
        p.asset.contract === 'native' &&
        !excluded.has(identity(p.key))
    )
    .sort(compareNativePayments)
  const paths = new Map<string, ContactPath>()
  function remember(path: ContactPath) {
    const first = path.payments[0],
      last = path.payments.at(-1)!
    const name = JSON.stringify([path.period, path.direction, first.from, first.to, last.to])
    const old = paths.get(name)
    if (
      !old ||
      compareNativePayments(last, old.payments.at(-1)!) > 0 ||
      (compareNativePayments(last, old.payments.at(-1)!) === 0 &&
        compareNativePayments(first, old.payments[0]) > 0)
    )
      paths.set(name, path)
  }
  for (const period of ['before', 'after'] as const) {
    const group = pool.filter((p) =>
      period === 'before'
        ? compareNativePayments(p, cutoff) < 0
        : compareNativePayments(p, cutoff) > 0
    )
    for (const direction of ['out', 'in'] as const) {
      const out = direction === 'out'
      const near = new Map<string, PaymentChoice>()
      for (const p of out ? group : group.slice().reverse()) {
        const [from, to] = out ? [p.from, p.to] : [p.to, p.from]
        if (from === account) {
          remember({ period, direction, payments: [p] })
          if (!services.has(to)) near.set(to, p)
        } else if (to !== account) {
          const other = near.get(from)
          if (!other) continue
          const [a, b] = out ? [other, p] : [p, other]
          if (compareNativePayments(a, b) < 0 && a.time <= b.time)
            remember({ period, direction, payments: [a, b] })
        }
      }
    }
  }
  const ordered = [...paths.values()].sort(
    (a, b) =>
      (a.period === b.period ? 0 : a.period === 'before' ? -1 : 1) ||
      a.payments.length - b.payments.length ||
      compareNativePayments(b.payments.at(-1)!, a.payments.at(-1)!)
  )
  const contacts = ordered.slice(0, limit)
  return {
    account,
    cutoff,
    contacts,
    omitted: ordered.length - contacts.length,
    coverage:
      'Partial history from saved Bittensor receipts. One example per path and direction, before or after the first selected payment. Traced payments are excluded.',
  }
}
