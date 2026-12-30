import { isDeepStrictEqual as equal } from 'node:util'
import type {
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
  return {
    receipt: { ...r, movements: [...unique.values()].sort(eventOrder) },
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
    return equal(assets.get(k), asset)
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
    const key = identity(c.output)
    register(outputs, key, entry, 'More than one input claims this output.')
    if (c.kind === 'bridge') {
      register(
        messages,
        JSON.stringify([p.key[0], c.protocol, c.emitter, c.message]),
        entry,
        'Ambiguous bridge message.'
      )
    }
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
    if (c.kind === 'swap') {
      if (out.entry !== entry || eventOrder(p, out.payment) >= 0)
        entry.problem = 'Unproven swap order.'
    } else {
      if (
        !present(c.protocol) ||
        !present(c.message) ||
        !present(c.emitter) ||
        c.output[0] === p.key[0] ||
        !equal(out.payment.asset, c.outputAsset) ||
        out.payment.to !== c.recipient
      )
        entry.problem = 'Unverified bridge delivery.'
      if (!dependencies.has(out.entry)) dependencies.set(out.entry, new Set())
      dependencies.get(out.entry)!.add(entry)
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
      const key = identity(p.conversion.output)
      if (!equal(a.payments.get(key), b.payments.get(key))) return false
    }
  }
  return true
}
