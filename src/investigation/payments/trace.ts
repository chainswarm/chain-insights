import type {
  EvidenceTool,
  PaymentKey,
  TraceBalance,
  TraceCoverage,
  TraceInput,
  TraceLeg,
  TraceLot,
  TracePayment,
  TraceReceipt,
  TraceResult,
  TraceStop,
} from './types.js'
import { amount, identity, prepare, samePrefix, wallet, type Source } from './ledger.js'

type Book = {
  source: Source
  balances: Map<string, TraceBalance>
  pending: Map<string, TraceBalance>
  legs: TraceLeg[]
  stops: TraceStop[]
}
const total = (lots: TraceLot[]) => lots.reduce((sum, l) => sum + BigInt(l.raw), 0n)
const traced = (l: TraceLot) => l.path.length > 0
const last = (path: PaymentKey[]) => identity(path[path.length - 1])

function restore(source: Source, saved?: TraceResult): Book {
  const balances = new Map<string, TraceBalance>()
  const pending = new Map<string, TraceBalance>()
  const legs = saved?.legs.slice() ?? []
  const seen = new Set(legs.map((l) => identity(l.key)))
  // In-flight lots end in a future output key. Keep them out of the
  // spendable queue until that exact movement arrives.
  if (saved) {
    for (const balance of saved.balances) {
      const { account, asset } = balance
      const fifo: TraceLot[] = []
      for (const lot of balance.fifo) {
        if (!traced(lot) || seen.has(last(lot.path))) fifo.push(lot)
        else {
          const key = last(lot.path)
          if (!pending.has(key)) pending.set(key, { account, asset, fifo: [] })
          pending.get(key)!.fifo.push(lot)
        }
      }
      const key = wallet(account, asset)
      if (fifo.length || source.openings.has(key)) balances.set(key, { account, asset, fifo })
    }
  } else {
    for (const [key, { account, asset, raw }] of source.openings) {
      balances.set(key, {
        account,
        asset,
        fifo: raw === '0' ? [] : [{ raw, path: [] }],
      })
    }
  }
  return { source, balances, pending, legs, stops: saved?.stops.slice() ?? [] }
}

function debit(book: Book, p: TracePayment) {
  const key = wallet(p.from, p.asset)
  const balance = book.balances.get(key)
  const fifo = balance?.fifo ?? []
  const known = book.source.openings.has(key)
  const selected = book.source.selected.has(identity(p.key))
  if (!known && fifo.some(traced)) return 'Opening balance unknown for ' + p.from
  const parts: TraceLot[] = []
  let left = BigInt(p.raw),
    i = 0
  while (left && i < fifo.length) {
    const lot = fifo[i++]
    const n = BigInt(lot.raw)
    if (n > left) {
      parts.push({ raw: String(left), path: lot.path })
      book.balances.set(key, {
        account: p.from,
        asset: p.asset,
        fifo: [{ raw: String(n - left), path: lot.path }, ...fifo.slice(i)],
      })
      left = 0n
      break
    }
    parts.push(lot)
    left -= n
  }
  if (balance && book.balances.get(key) === balance) {
    if (i === fifo.length && !known) book.balances.delete(key)
    else book.balances.set(key, { ...balance, fifo: fifo.slice(i) })
  }
  if (left) {
    if (known) return 'Payment exceeds verified funds for ' + p.from
    parts.push({ raw: String(left), path: [] })
  }
  // Selection starts at the receipt. Debit any overlapping older lot once.
  return selected
    ? [{ raw: p.raw, path: [p.key] }]
    : parts.map((l) => (traced(l) ? { raw: l.raw, path: [...l.path, p.key] } : l))
}

function convert(book: Book, p: TracePayment, parts: TraceLot[]) {
  const conversion = p.conversion!
  const output = book.source.payments.get(identity(conversion.output))!.payment
  const units = BigInt(p.raw)
  let used = 0n,
    fee = 0n
  const fifo: TraceLot[] = []
  for (const l of parts) {
    const end = used + BigInt(l.raw)
    const allocate = (raw: string) => (BigInt(raw) * end) / units - (BigInt(raw) * used) / units
    const value = allocate(output.raw)
    if (traced(l)) {
      fee += allocate(conversion.feeRaw)
      if (!value)
        book.stops.push({
          key: p.key,
          kind: 'dust',
          asset: p.asset,
          raw: l.raw,
          proof: conversion.proof,
        })
    }
    // A single output key marks the unrelated portion in transit.
    if (value) fifo.push({ raw: String(value), path: [...l.path, output.key] })
    used = end
  }
  book.pending.set(identity(output.key), {
    account: output.to,
    asset: output.asset,
    fifo,
  })
  return { ...conversion, outputAsset: output.asset, feeShare: String(fee) }
}

function returned(source: Source, p: TracePayment, path: PaymentKey[]) {
  for (const key of path.slice(0, -1)) {
    const prior = source.payments.get(identity(key))!.payment
    if (
      prior.asset.network === p.asset.network &&
      prior.asset.contract === p.asset.contract &&
      (prior.from === p.to || prior.to === p.to)
    )
      return true
  }
  return p.from === p.to
}

function credit(book: Book, p: TracePayment, parts: TraceLot[]) {
  const d = p.destination
  const key = wallet(p.to, p.asset)
  const fifo = book.balances.get(key)?.fifo.slice() ?? []
  let loops = 0n,
    ended = 0n
  for (const lot of parts) {
    if (!traced(lot)) {
      fifo.push(lot)
      continue
    }
    if (d.kind === 'deposit' || d.kind === 'exchange') ended += BigInt(lot.raw)
    else if (returned(book.source, p, lot.path)) loops += BigInt(lot.raw)
    else {
      fifo.push(lot)
      continue
    }
    // A stopped share still occupies its place in subsequent spending order.
    fifo.push({ raw: lot.raw, path: [] })
  }
  if (loops)
    book.stops.push({
      kind: 'loop',
      key: p.key,
      asset: p.asset,
      raw: String(loops),
      proof: p.proof,
    })
  if (ended && (d.kind === 'deposit' || d.kind === 'exchange'))
    book.stops.push({
      kind: d.kind,
      name: d.name,
      key: p.key,
      asset: p.asset,
      raw: String(ended),
      proof: d.proof,
      atBlock: d.atBlock,
    })
  book.balances.set(key, { account: p.to, asset: p.asset, fifo })
}

function move(book: Book, r: TraceReceipt, p: TracePayment) {
  const k = identity(p.key)
  const delivery = book.pending.get(k)
  const mixed = book.balances.get(wallet(p.from, p.asset))?.fifo.some((l) => !traced(l))
  const parts = delivery
    ? delivery.fifo.map((l) => (l.path.length === 1 ? { raw: l.raw, path: [] } : l))
    : debit(book, p)
  if (typeof parts === 'string') return parts
  book.pending.delete(k)
  const share = total(parts.filter(traced))
  const selected = book.source.selected.has(k)
  const conversion = p.conversion ? convert(book, p, parts) : undefined
  if (share) {
    const leg: TraceLeg = {
      key: p.key,
      from: p.from,
      to: p.to,
      block: r.block,
      time: r.time,
      asset: p.asset,
      raw: p.raw,
      share: String(share),
      basis: selected ? 'selected' : mixed || parts.length > 1 || delivery ? 'estimate' : 'ordered',
      proof: p.proof,
      kind: p.fee ? 'fee' : delivery ? 'output' : (p.conversion?.kind ?? 'transfer'),
    }
    if (conversion) leg.conversion = conversion
    if (delivery) {
      const path = parts.find(traced)!.path
      leg.via = path[path.length - 2]
    }
    book.legs.push(leg)
    if (p.fee)
      book.stops.push({
        key: p.key,
        asset: p.asset,
        kind: 'fee',
        raw: String(share),
        proof: p.proof,
      })
  }
  if (!p.fee && !p.conversion) credit(book, p, parts)
}

// Queue entries are immutable. Publish the entire transaction or discard
// the tentative queues, fee allocations, proof and stops together.
function apply(book: Book, r: TraceReceipt) {
  const draft: Book = {
    ...book,
    balances: new Map(book.balances),
    pending: new Map(book.pending),
    legs: [],
    stops: [],
  }
  for (const p of r.movements) {
    const problem = move(draft, r, p)
    if (problem) return problem
  }
  book.balances = draft.balances
  book.pending = draft.pending
  book.legs.push(...draft.legs)
  book.stops.push(...draft.stops)
}

function boundaries(
  input: TraceInput,
  source: Source,
  processed: number,
  gaps: Set<string>,
  saved?: TraceResult
) {
  const checked = new Map<string, TraceCoverage>()
  for (const c of input.coverage) {
    if (checked.has(c.network) || !Number.isSafeInteger(c.block) || c.block < 0 || !c.version)
      gaps.add('Invalid coverage.')
    if (c.kind === 'gap') gaps.add(c.reason || 'Incomplete coverage.')
    checked.set(c.network, c)
  }
  for (const [index, { receipt: r }] of source.entries.entries()) {
    const c = checked.get(r.network)
    if (!c) {
      gaps.add('Missing coverage for ' + r.network)
      continue
    }
    if (index >= processed && r.block <= c.block) {
      if (r.block === 0) checked.delete(r.network)
      else checked.set(r.network, { ...c, block: r.block - 1 })
    }
  }
  // An unavailable or stale source cannot move an established cutoff.
  for (const old of saved?.checked ?? []) {
    const current = checked.get(old.network)
    const head = input.coverage.find((c) => c.network === old.network)
    if (!head || head.kind === 'gap' || head.block < old.block) {
      const reason = current?.kind === 'gap' ? current.reason : 'Source behind the saved point.'
      gaps.add(reason)
      checked.set(old.network, { ...old, kind: 'gap', reason })
    }
  }
  return [...checked.values()]
}

// The saved proof, queue paths and displayed frontier belong to the same
// committed prefix. Reject inconsistent state without replaying transactions.
function consistent(source: Source, result: TraceResult) {
  const n = result.processed
  if (!Number.isSafeInteger(n) || n < 0 || n > source.entries.length) return false
  const prefix = new Set(source.entries.slice(0, n).map((e) => e))
  const seen = new Set<string>()
  for (const leg of result.legs) {
    const key = identity(leg.key)
    const row = source.payments.get(key)
    if (
      !row ||
      !prefix.has(row.entry) ||
      seen.has(key) ||
      row.payment.raw !== leg.raw ||
      !amount(leg.share) ||
      leg.share === '0' ||
      BigInt(leg.share) > BigInt(leg.raw)
    )
      return false
    seen.add(key)
  }
  for (const key of source.selected) {
    const row = source.payments.get(key)
    if (row && prefix.has(row.entry) && !seen.has(key)) return false
  }
  const keys = new Set<string>()
  const frontier = new Map<string, string>()
  for (const b of result.balances) {
    const key = wallet(b.account, b.asset)
    if (keys.has(key)) return false
    keys.add(key)
    let open = 0n
    for (const lot of b.fifo) {
      if (!amount(lot.raw) || lot.raw === '0') return false
      if (!traced(lot)) continue
      const tail = last(lot.path)
      const row = source.payments.get(tail)
      if (
        !row ||
        wallet(row.payment.to, row.payment.asset) !== key ||
        lot.path.slice(0, -1).some((k) => !seen.has(identity(k)))
      )
        return false
      if (seen.has(tail)) open += BigInt(lot.raw)
      else if (prefix.has(row.entry) || !source.outputs.has(tail)) return false
    }
    if (open) frontier.set(key, String(open))
  }
  return (
    result.open.length === frontier.size &&
    result.open.every((b) => {
      const key = wallet(b.account, b.asset)
      return frontier.get(key) === b.raw && frontier.delete(key)
    })
  )
}

export const traceSelectedPayments: EvidenceTool = ({ input, limit, previous }) => {
  const source = prepare(input)
  const gaps = new Set(source.issues)
  if (!Number.isSafeInteger(limit) || limit < 1) gaps.add('Invalid transaction limit.')
  let saved: TraceResult | undefined
  if (previous) {
    const { result } = previous
    const prior = prepare(previous.input)
    if (!consistent(prior, result)) gaps.add('Inconsistent saved position.')
    else if (!gaps.size && samePrefix(source, prior, result.processed)) saved = result
  }
  const book = restore(source, saved)
  let processed = saved?.processed ?? 0
  const stop = Math.min(source.entries.length, processed + limit)
  while (!gaps.size && processed < stop) {
    const { receipt, problem } = source.entries[processed]
    const coverage = input.coverage.find((c) => c.network === receipt.network)
    const failure =
      problem ??
      (coverage?.kind === 'complete' && receipt.block > coverage.block
        ? 'Receipt beyond the verified block.'
        : apply(book, receipt))
    if (failure) {
      gaps.add(failure)
      break
    }
    processed++
  }
  // A partial interval does not turn a normal batch cut into a dead end.
  // Stop before a defective receipt, but permit the owner to reach the
  // rest of an already saved page. Its coverage still cannot enable monitoring.
  const cut = !gaps.size && processed < source.entries.length
  const checked = boundaries(input, source, processed, gaps, saved)
  const balances = new Map(book.balances)
  const open: TraceResult['open'] = []
  const more = processed < source.entries.length
  for (const [key, { account, asset, fifo }] of balances) {
    const raw = total(fifo.filter(traced))
    if (!raw) continue
    open.push({ account, asset, raw: String(raw) })
    if (!more && !source.openings.has(key)) gaps.add('Opening balance unknown for ' + account)
  }
  for (const pending of book.pending.values()) {
    const key = wallet(pending.account, pending.asset)
    balances.set(key, {
      ...pending,
      fifo: [...(balances.get(key)?.fifo ?? []), ...pending.fifo],
    })
  }
  if (!more && book.pending.size) gaps.add('Missing conversion output.')
  return {
    processed,
    checked,
    balances: [...balances.values()],
    legs: book.legs,
    stops: book.stops,
    open,
    gaps: [...gaps],
    status: cut ? 'continue' : gaps.size ? 'waiting' : open.length ? 'caught-up' : 'ended',
  }
}
