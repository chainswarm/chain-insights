import { isDeepStrictEqual as equal } from 'node:util'
import type {
  Conversion,
  PaymentKey,
  TraceAsset,
  TraceInput,
  TracePayment,
  TraceReceipt,
  LedgerNetwork,
} from './types.js'

export const identity = (key: PaymentKey) => JSON.stringify(key)
export const wallet = (account: string, asset: TraceAsset) =>
  JSON.stringify([asset.network, asset.contract, account])
export const amount = (raw: string) => typeof raw === 'string' && /^(0|[1-9][0-9]*)$/.test(raw)
const coordinate = (n: number) => Number.isSafeInteger(n) && n >= 0
const present = (value: string) => typeof value === 'string' && value.trim().length > 0
// Symbols are display text. A scale mismatch is a gap even if the labels agree.
export function sameUnits(a: TraceAsset | undefined, b: TraceAsset) {
  return (
    !!a &&
    a.network === b.network &&
    a.contract === b.contract &&
    a.decimals === b.decimals &&
    a.rawUnits === b.rawUnits
  )
}
const assetKnown = (asset: TraceAsset) =>
  present(asset.contract) &&
  present(asset.symbol) &&
  coordinate(asset.decimals) &&
  asset.decimals <= 255
const eventOrder = (a: TracePayment, b: TracePayment) => a.key[2] - b.key[2] || a.key[3] - b.key[3]
type Entry = { receipt: TraceReceipt; problem?: string }
type Movement = { entry: Entry; payment: TracePayment }

function register<K>(seen: Map<K, Entry>, key: K, entry: Entry, message: string) {
  const other = seen.get(key)
  if (other) other.problem = entry.problem = message
  seen.set(key, entry)
}

function validateMovement(p: TracePayment, r: TraceReceipt) {
  const [network, tx, event, edge] = p.key
  if (
    network !== r.network ||
    tx !== r.tx ||
    !coordinate(event) ||
    !coordinate(edge) ||
    p.asset.network !== network ||
    !assetKnown(p.asset) ||
    !amount(p.raw) ||
    p.raw === '0' ||
    !present(p.from) ||
    !present(p.to) ||
    !present(p.proof)
  )
    return 'Missing or inconsistent payment evidence.'
  const d = p.destination
  if (d.kind === 'gap') return d.reason || 'Destination evidence is missing.'
  if (
    d.kind !== 'wallet' &&
    (!present(d.proof) || !present(d.name) || !coordinate(d.atBlock) || d.atBlock > r.block)
  )
    return 'Missing dated destination proof.'
}

// A trace index cannot order a log. Keep each stream in order, and
// release the destination stream only after its proven source movement.
function orderMovements(rows: TracePayment[]) {
  const ordered = rows.sort(eventOrder)
  const before = new Map<string, string>()
  for (const p of ordered) {
    const c = p.conversion
    if (!c || !present(c.orderProof ?? '')) continue
    for (const key of conversionKeys(c)) {
      if (key[0] === p.key[0] && key[1] === p.key[1] && key[3] !== p.key[3])
        before.set(identity(key), identity(p.key))
    }
  }
  if (!before.size) return ordered
  const queues = new Map<number, TracePayment[]>()
  for (const p of ordered) {
    if (!queues.has(p.key[3])) queues.set(p.key[3], [])
    queues.get(p.key[3])!.push(p)
  }
  for (const q of queues.values()) q.reverse()
  const done = new Set<string>()
  const result: TracePayment[] = []
  while (result.length < ordered.length) {
    const row = [...queues.values()]
      .flatMap((q) => q.slice(-1))
      .sort(eventOrder)
      .find((p) => {
        const prior = before.get(identity(p.key))
        return !prior || done.has(prior)
      })
    if (!row) return
    queues.get(row.key[3])!.pop()
    result.push(row)
    done.add(identity(row.key))
  }
  return result
}

function normalize(r: TraceReceipt): Entry {
  const unique = new Map<string, TracePayment>()
  let problem: string | undefined
  if (
    r.state !== 'complete' ||
    !coordinate(r.position) ||
    !coordinate(r.time) ||
    !coordinate(r.block) ||
    !present(r.version) ||
    !present(r.tx) ||
    !r.movements.length
  )
    problem = 'Incomplete transaction or unknown order.'
  for (const p of r.movements) {
    const key = identity(p.key)
    if (unique.has(key) && !equal(unique.get(key), p)) problem = 'Conflicting payment copies.'
    problem ??= validateMovement(p, r)
    unique.set(key, p)
  }
  const rows = [...unique.values()]
  const movements = orderMovements(rows)
  if (!movements) problem = 'Contradictory conversion order.'
  return {
    receipt: { ...r, movements: movements ?? rows },
    problem,
  }
}

// Merge the fronts of independent networks. Clock skew must never reorder
// positions on a single network. A matched crossing also orders its two legs.
function order(entries: Entry[], dependencies: Map<Entry, Set<Entry>>) {
  const queues = new Map<LedgerNetwork, Entry[]>()
  for (const e of entries) {
    const k = e.receipt.network
    if (!queues.has(k)) queues.set(k, [])
    queues.get(k)!.push(e)
  }
  for (const q of queues.values())
    q.sort(({ receipt: a }, { receipt: b }) => b.block - a.block || b.position - a.position)
  const done = new Set<Entry>()
  while (done.size < entries.length) {
    const fronts = [...queues.values()]
      .flatMap((q) => q.slice(-1))
      .sort(({ receipt: a }, { receipt: b }) => a.time - b.time || (a.network < b.network ? -1 : 1))
    const ready = fronts.find((e) => [...(dependencies.get(e) ?? [])].every((d) => done.has(d)))
    const next = ready ?? fronts[0]
    if (!ready) next.problem = 'Contradictory bridge order.'
    done.add(next)
    queues.get(next.receipt.network)!.pop()
  }
  return [...done]
}

export function conversionKeys(c: Conversion) {
  return [c.output, ...(c.additionalOutputs ?? []), ...(c.refund ? [c.refund] : [])]
}

export function prepare(input: TraceInput) {
  const selected = new Set(input.selected.map(identity))
  const payments = new Map<string, Movement>()
  const transactions = new Map<string, Entry>()
  const positions = new Map<string, Entry>()
  const assets = new Map<string, TraceAsset>()
  const issues = new Set<string>()
  const openings = new Map<string, TraceInput['openings'][number]>()
  function compatible(asset: TraceAsset) {
    const k = JSON.stringify([asset.network, asset.contract])
    if (!assets.has(k)) assets.set(k, asset)
    return sameUnits(assets.get(k), asset)
  }
  for (const o of input.openings) {
    const key = wallet(o.account, o.asset)
    if (
      !present(o.account) ||
      !present(o.proof) ||
      !amount(o.raw) ||
      !assetKnown(o.asset) ||
      !compatible(o.asset) ||
      (openings.has(key) && !equal(openings.get(key), o))
    ) {
      issues.add('Conflicting or incomplete opening balance.')
      continue
    }
    openings.set(key, o)
  }
  const entries: Entry[] = []
  for (const raw of input.receipts) {
    const entry = normalize(raw)
    const r = entry.receipt
    const tx = JSON.stringify([r.network, r.tx])
    const prior = transactions.get(tx)
    if (prior && equal(prior.receipt, r) && prior.problem === entry.problem) continue
    register(transactions, tx, entry, 'Conflicting transaction copies.')
    register(
      positions,
      JSON.stringify([r.network, r.block, r.position]),
      entry,
      'Ambiguous transaction order.'
    )
    for (const p of r.movements) {
      if (!compatible(p.asset)) entry.problem = 'Conflicting asset precision.'
      payments.set(identity(p.key), { entry, payment: p })
    }
    entries.push(entry)
  }
  const outputs = new Map<string, Entry>()
  const messages = new Map<string, Entry>()
  const dependencies = new Map<Entry, Set<Entry>>()
  for (const { entry, payment: p } of payments.values()) {
    const c = p.conversion
    if (!c) continue
    if (c.kind === 'bridge') {
      register(
        messages,
        JSON.stringify([p.key[0], c.protocol, c.emitter, c.message]),
        entry,
        'Ambiguous bridge message.'
      )
    }
    const first = payments.get(identity(c.output))
    for (const output of conversionKeys(c)) {
      const key = identity(output)
      register(outputs, key, entry, 'More than one input claims this output.')
      const out = payments.get(key)
      if (
        !out ||
        out.entry.problem ||
        out.payment.fee ||
        out.payment.conversion ||
        selected.has(key) ||
        p.fee ||
        p.destination.kind !== 'wallet' ||
        !amount(c.feeRaw) ||
        !present(c.proof)
      ) {
        entry.problem = 'A unique verified conversion output and fee are required.'
        continue
      }
      const ordered =
        entry === out.entry &&
        (p.key[3] === output[3] ? eventOrder(p, out.payment) < 0 : present(c.orderProof ?? ''))
      if (c.refund && key === identity(c.refund)) {
        if (
          entry.problem ||
          !sameUnits(p.asset, out.payment.asset) ||
          out.payment.to !== p.from ||
          out.payment.from !== p.to ||
          BigInt(out.payment.raw) >= BigInt(p.raw) ||
          (entry === out.entry
            ? !ordered
            : entry.receipt.block > out.entry.receipt.block ||
              (entry.receipt.block === out.entry.receipt.block &&
                entry.receipt.position >= out.entry.receipt.position))
        )
          entry.problem = 'Unverified refund.'
        continue
      }
      if (
        !sameUnits(first?.payment.asset, out.payment.asset) ||
        first?.payment.to !== out.payment.to
      ) {
        entry.problem = 'Inconsistent conversion outputs.'
        continue
      }
      if (c.kind === 'swap') {
        if (!ordered) entry.problem = 'Unproven swap order.'
      } else {
        if (
          !present(c.protocol) ||
          !present(c.message) ||
          !present(c.emitter) ||
          output[0] === p.key[0] ||
          !sameUnits(out.payment.asset, c.outputAsset) ||
          out.payment.to !== c.recipient
        )
          entry.problem = 'Unverified bridge delivery.'
        if (!dependencies.has(out.entry)) dependencies.set(out.entry, new Set())
        dependencies.get(out.entry)!.add(entry)
      }
    }
  }
  if (!selected.size || [...selected].some((k) => !payments.has(k) || payments.get(k)?.payment.fee))
    issues.add('Select a verified payment.')
  return {
    entries: order(entries, dependencies),
    openings,
    selected,
    payments,
    outputs,
    issues,
  }
}
export type Source = ReturnType<typeof prepare>

// A page belongs to a frozen snapshot. A finished Watch may advance to
// a later interval only with the same starting point and old block hashes.
// The original native reader separately checks and records corrections.
export function keepsInterval(old: TraceInput, next: TraceInput, paging: boolean) {
  const a = old.ledgerRange
  const b = next.ledgerRange
  if (
    paging &&
    (!equal(a, b) ||
      !equal(old.bittensorRange, next.bittensorRange) ||
      !equal(old.selected, next.selected) ||
      !equal(old.openings, next.openings) ||
      !equal(old.coverage, next.coverage) ||
      !equal(old.receipts, next.receipts) ||
      !equal(old.anchors, next.anchors))
  )
    return false
  if (
    !a &&
    !b &&
    old.receipts.every((r) => r.network === 'bittensor') &&
    next.receipts.every((r) => r.network === 'bittensor')
  )
    return true
  if (a || b) {
    if (
      !a ||
      !b ||
      a.network !== b.network ||
      !equal(a.start, b.start) ||
      b.end.block < a.end.block ||
      (a.end.block === b.end.block && !equal(a, b))
    )
      return false
    const anchors = new Map(
      next.anchors?.map((t) => [JSON.stringify([t.network, t.block]), t.hash])
    )
    if (
      anchors.size !== (next.anchors?.length ?? 0) ||
      old.anchors?.some((t) => anchors.get(JSON.stringify([t.network, t.block])) !== t.hash) ||
      (b.end.block > a.end.block &&
        anchors.get(JSON.stringify([a.network, a.end.block])) !== a.end.hash)
    )
      return false
  }
  return old.coverage.every((c) => {
    const current = next.coverage.filter((n) => n.network === c.network)
    if (current.length !== 1) return false
    const [n] = current
    return (
      n.block >= c.block &&
      (c.kind !== 'complete' || n.kind === 'complete') &&
      (n.block !== c.block || n.version === c.version)
    )
  })
}

// An output beyond the saved point can still change an earlier conversion.
export function samePrefix(a: Source, b: Source, count: number) {
  if (
    !equal(a.selected, b.selected) ||
    !equal(a.openings, b.openings) ||
    count > a.entries.length ||
    count > b.entries.length
  )
    return false
  for (let i = 0; i < count; i++) {
    const entry = a.entries[i]
    if (entry.problem || !equal(entry, b.entries[i])) return false
    for (const p of entry.receipt.movements) {
      if (!p.conversion) continue
      for (const output of conversionKeys(p.conversion)) {
        const key = identity(output)
        if (!equal(a.payments.get(key), b.payments.get(key))) return false
      }
    }
  }
  return true
}
