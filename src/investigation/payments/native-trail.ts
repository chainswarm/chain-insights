/** A single ledger and asset per walk. Each adapter supplies checked integer
 * movements and canonical positions. Only native TAO has Root stake events. */
import type { TraceAsset } from './types.js'

export type NativeTransfer = {
  transaction?: string
  block: number
  position: number
  event: number
  edge: number
  time: number
  from: string
  to: string
  raw: string
  usdE8?: string
}
export type NativeWallet = {
  roles: readonly string[]
  name?: string
  firstFunded?: number
  senders?: number
  degree?: number
}
// Only Root positions denominated in rao. Subnet alpha requires its own
// conversion receipt. Ownership stays with the same coldkey.
export type RootStake = Pick<NativeTransfer, 'block' | 'position' | 'event' | 'time' | 'raw'> & {
  owner: string
  hotkey: string
  side: 'stake' | 'unstake'
}
export type NativeWalkInput = {
  // Older callers supply only native TAO. New callers name the asset.
  asset?: TraceAsset
  stakes?: readonly RootStake[]
  seed: { kind: 'report'; drain: NativeTransfer }
  head: number
  transfers: readonly NativeTransfer[]
  wallets: Map<string, NativeWallet>
  // Membership certifies the whole interval, including unrelated movements.
  complete: Set<string>
  // Omit only for histories from inception. Otherwise supply the balance
  // immediately before the first receipt, including explicit zeroes.
  openings?: ReadonlyMap<string, string>
}
type Reason =
  | 'EXCHANGE'
  | 'PROTECTION'
  | 'ROOT_RETURN'
  | 'DEPOSIT_PASSED'
  | 'SUBNET_DISSOLVED'
  | 'FRESH_WALLET'
  | 'FOLLOW'
  | 'MIXER'
  | 'BRIDGE'
  | 'VALIDATOR'
  | 'SUBNET'
  | 'SERVICE'
export type NativeStep = {
  payment: NativeTransfer
  share: string
  reason: Reason
  after: NativeTransfer
  hops: number
  // One payment can spend multiple arrivals. Keep their shares separate.
  sources: { payment: NativeTransfer; raw: string }[]
}
export type NativeTrail = {
  /** Rejected input differs from valid principal still held or staked. */
  historyRejected?: true
  steps: NativeStep[]
  through: number | null
  open: { address: string; raw: string }[]
  needs: string[]
  // Accounts reached by attributed transfers, never proof of control.
  cluster: string[]
  candidates: NativeTransfer[]
  ambiguities: NativeTransfer[][]
}
export function nativeTransferKey(t: NativeTransfer): string {
  return `${t.transaction ?? t.block + '-' + t.position}.${t.event}.${t.edge}`
}
const order = (a: NativeTransfer, b: NativeTransfer) =>
  a.block - b.block || a.position - b.position || a.event - b.event || a.edge - b.edge
const index = (x: number) => Number.isSafeInteger(x) && x >= 0
const quantity = (raw: string, asset?: TraceAsset) =>
  typeof raw === 'string' &&
  /^(0|[1-9]\d{0,77})$/.test(raw) &&
  BigInt(raw) < (asset && asset.network !== 'bittensor' ? 1n << 256n : 1n << 64n)
const windowBlocks = 300

function ordered(input: NativeWalkInput) {
  const drain = input.seed.drain
  if (!index(input.head) || drain.from === drain.to) return
  if (input.asset && input.asset.network !== 'bittensor' && input.stakes?.length) return
  const byKey = new Map<string, NativeTransfer>()
  const positionsByTx = new Map<string, string>()
  const txByPosition = new Map<string, string>()
  for (const t of input.transfers) {
    if (
      ![t.block, t.position, t.event, t.edge, t.time].every(index) ||
      !t.from ||
      !t.to ||
      !quantity(t.raw, input.asset) ||
      t.raw === '0' ||
      t.block > input.head
    )
      return
    const id = nativeTransferKey(t)
    const position = t.block + '-' + t.position
    const tx = t.transaction ?? position
    if (
      (positionsByTx.get(tx) ?? position) !== position ||
      (txByPosition.get(position) ?? tx) !== tx
    )
      return
    positionsByTx.set(tx, position)
    txByPosition.set(position, tx)
    const previous = byKey.get(id)
    if (previous && !same(previous, t)) return
    byKey.set(id, t)
  }
  const seed = byKey.get(nativeTransferKey(drain))
  if (!seed || !same(seed, drain)) return
  const payments = [...byKey.values()].sort(order)
  const positions = new Set(payments.map((p) => [p.block, p.position, p.event].join('.')))
  for (const row of input.stakes ?? []) {
    const id = [row.block, row.position, row.event].join('.')
    if (
      positions.has(id) ||
      !row.owner ||
      !row.hotkey ||
      ![row.block, row.position, row.event, row.time].every(index) ||
      row.block > input.head ||
      !quantity(row.raw) ||
      row.raw === '0' ||
      !['stake', 'unstake'].includes(row.side)
    )
      return
    positions.add(id)
  }
  // Both sources describe the same chain clock. Check their merged order
  // before spending any principal, including changes within one block.
  const events = [...payments, ...(input.stakes ?? []).map((s) => ({ ...s, edge: 0 }))].sort(
    (a, b) => a.block - b.block || a.position - b.position || a.event - b.event || a.edge - b.edge
  )
  if (
    events.some(
      (p, i) =>
        i > 0 &&
        (p.time < events[i - 1].time ||
          (p.block === events[i - 1].block && p.time !== events[i - 1].time))
    )
  )
    return
  return { payments, events }
}
function same(a: NativeTransfer, b: NativeTransfer) {
  return (
    order(a, b) === 0 &&
    a.transaction === b.transaction &&
    a.from === b.from &&
    a.to === b.to &&
    a.raw === b.raw &&
    a.time === b.time
  )
}
function exchange(w: NativeWallet) {
  return w.roles.some((r) => ['exchange', 'hot_wallet', 'cold_wallet', 'withdrawal'].includes(r))
}
function deposit(w: NativeWallet) {
  return w.roles.includes('deposit') || w.roles.includes('exchange_deposit')
}
function classify(
  t: NativeTransfer,
  drain: NativeTransfer,
  w: NativeWallet,
  visit: 'first' | 'repeat'
): Reason {
  if (t.to === drain.from) return 'PROTECTION'
  if (t.to === drain.to && order(t, drain) > 0) return 'ROOT_RETURN'
  if (deposit(w)) return 'DEPOSIT_PASSED'
  if (exchange(w)) return 'EXCHANGE'
  if (w.roles.includes('mixer')) return 'MIXER'
  if (w.roles.includes('bridge')) return 'BRIDGE'
  if (w.roles.includes('service')) return 'SERVICE'
  if (w.roles.includes('reputable_validator')) return 'VALIDATOR'
  if (w.roles.includes('reputable_subnet')) return 'SUBNET'
  if (visit === 'first' && w.roles.includes('subnet_dissolved')) return 'SUBNET_DISSOLVED'
  return w.firstFunded !== undefined &&
    t.block >= w.firstFunded &&
    t.block - w.firstFunded <= windowBlocks
    ? 'FRESH_WALLET'
    : 'FOLLOW'
}
const follow = (reason: Reason) =>
  reason === 'DEPOSIT_PASSED' ||
  reason === 'FOLLOW' ||
  reason === 'FRESH_WALLET' ||
  reason === 'SUBNET_DISSOLVED'

type Origin = { payment: NativeTransfer; hops: number }
type Lot = { raw: bigint; origin?: Origin }
type Queue = { lots: Lot[]; next: number; total: bigint; traced: bigint }
function credit(queue: Queue, raw: bigint, origin?: Origin) {
  queue.total += raw
  if (origin) queue.traced += raw
  const last = queue.lots.at(-1)
  if (!origin && last && !last.origin && queue.next < queue.lots.length) last.raw += raw
  else queue.lots.push({ raw, origin })
}
function debit(queue: Queue, amount: bigint) {
  const sources: NativeStep['sources'] = []
  const lots: Lot[] = []
  let first: Origin | undefined
  let share = 0n
  while (amount && queue.next < queue.lots.length) {
    const lot = queue.lots[queue.next]
    const raw = amount < lot.raw ? amount : lot.raw
    lots.push({ raw, origin: lot.origin })
    if (lot.origin) {
      first ??= lot.origin
      const prev = sources.at(-1)
      if (prev?.payment === lot.origin.payment) prev.raw = String(BigInt(prev.raw) + raw)
      else sources.push({ payment: lot.origin.payment, raw: String(raw) })
      share += raw
    }
    lot.raw -= raw
    amount -= raw
    queue.total -= raw
    if (!lot.raw) queue.next++
  }
  queue.traced -= share
  return { first, share, sources, lots }
}

// Only the exchange wallet's own payouts qualify. Compare the whole incoming
// receipts, including their clean parts. Never credit a lead back to the FIFO.
function payouts(
  input: NativeWalkInput,
  payments: NativeTransfer[],
  steps: NativeStep[],
  needs: Set<string>
) {
  const matches = new Map<string, NativeTransfer[]>()
  const uses = new Map<string, number>()
  for (const step of steps) {
    if (step.reason !== 'EXCHANGE') continue
    const { from, to } = step.payment
    const sender = input.wallets.get(from)
    if (!sender || !deposit(sender)) continue
    if (!input.complete.has(to) || input.head < step.payment.block + windowBlocks) {
      needs.add(to)
      continue
    }
    const arrivals = step.sources.map((s) => s.payment)
    const first = arrivals[0]
    const last = arrivals[arrivals.length - 1]
    const gross = arrivals.reduce((n, t) => n + BigInt(t.raw), 0n)
    const eligible = payments.filter((t) => {
      if (
        t.from !== to ||
        order(t, last) <= 0 ||
        t.block > first.block + windowBlocks ||
        t.to === input.seed.drain.from ||
        t.to === input.seed.drain.to
      )
        return false
      const amount = BigInt(t.raw)
      if (amount > gross || amount * 100n < gross * 99n) return false
      const recipient = input.wallets.get(t.to)
      if (!recipient) needs.add(t.to)
      return !recipient || (!exchange(recipient) && !deposit(recipient))
    })
    for (const e of eligible) {
      const key = nativeTransferKey(e)
      uses.set(key, (uses.get(key) ?? 0) + 1)
    }
    if (eligible.length) matches.set(nativeTransferKey(step.payment), eligible)
  }
  const candidates: NativeTransfer[] = []
  const ambiguities: NativeTransfer[][] = []
  for (const group of matches.values()) {
    const [payment] = group
    if (group.length > 1 || uses.get(nativeTransferKey(payment)) !== 1) ambiguities.push(group)
    else if (input.wallets.has(payment.to)) candidates.push(payment)
  }
  return { candidates, ambiguities }
}

export function decidePaymentTrail(input: NativeWalkInput): NativeTrail {
  const drain = input.seed.drain
  const through =
    input.asset && input.asset.network !== 'bittensor' ? input.head : input.head - windowBlocks
  const history = ordered(input)
  if (!history || through < drain.block)
    return {
      ...(!history ? { historyRejected: true as const } : {}),
      steps: [],
      needs: [drain.to],
      through: null,
      cluster: [],
      open: [],
      candidates: [],
      ambiguities: [],
    }

  const needs = new Set<string>()
  const reached = new Set<string>()
  const cluster = new Set<string>()
  const steps: NativeStep[] = []
  const queues = new Map<string, Queue>()
  const invalid = new Set<string>()
  function balance(address: string) {
    const existing = queues.get(address)
    if (existing) return existing
    const queue: Queue = { lots: [], next: 0, total: 0n, traced: 0n }
    const opening = input.openings ? input.openings.get(address) : '0'
    if (opening === undefined || !quantity(opening, input.asset)) invalid.add(address)
    else if (opening !== '0') credit(queue, BigInt(opening))
    queues.set(address, queue)
    return queue
  }
  function arrive(t: NativeTransfer, lots: Lot[], hops: number) {
    const wallet = input.wallets.get(t.to)
    const reason = classify(
      t,
      drain,
      wallet ?? { roles: [] },
      reached.has(t.to) ? 'repeat' : 'first'
    )
    const queue = balance(t.to)
    reached.add(t.to)
    if (follow(reason)) {
      if (!wallet || !input.complete.has(t.to) || invalid.has(t.to)) needs.add(t.to)
      if (wallet && !deposit(wallet)) cluster.add(t.to)
      for (const part of lots)
        credit(queue, part.raw, part.origin ? { payment: t, hops } : undefined)
    } else credit(queue, BigInt(t.raw))
    return reason
  }

  const locked = new Map<string, Queue>()
  const { payments, events } = history
  for (const t of events) {
    if (t.block > through) break
    if ('owner' in t) {
      const id = JSON.stringify([t.owner, t.hotkey])
      const position = locked.get(id) ?? { lots: [], next: 0, total: 0n, traced: 0n }
      locked.set(id, position)
      const cash = balance(t.owner)
      const [source, target] = t.side === 'stake' ? [cash, position] : [position, cash]
      const raw = BigInt(t.raw)
      if (t.side === 'stake' && source.total < raw) {
        invalid.add(t.owner)
        if (reached.has(t.owner)) needs.add(t.owner)
      }
      // Only principal can carry the original share. Excess returned rao
      // have no traced origin. Never multiply a share by staking rewards.
      const known = raw < source.total ? raw : source.total
      const spent = debit(source, known)
      for (const lot of spent.lots) credit(target, lot.raw, lot.origin)
      if (known < raw) credit(target, raw - known)
      continue
    }
    if (t.from === t.to) continue
    const raw = BigInt(t.raw)
    const source = balance(t.from)
    const target = balance(t.to)
    // An unproved source cannot allocate an outgoing payment. Still leave
    // the observed gross credit in the recipient's spending order.
    if (source.total < raw) {
      invalid.add(t.from)
      if (reached.has(t.from) && source.traced) needs.add(t.from)
    }
    const parts = needs.has(t.from) ? undefined : debit(source, raw)
    if (order(t, drain) === 0) {
      arrive(t, [{ raw, origin: { payment: t, hops: 0 } }], 0)
    } else if (parts?.first) {
      const hops = parts.first.hops + 1
      const reason = arrive(t, parts.lots, hops)
      steps.push({
        payment: t,
        after: parts.first.payment,
        hops,
        reason,
        share: String(parts.share),
        sources: parts.sources,
      })
    } else credit(target, raw)
  }

  const leads = payouts(input, payments, steps, needs)
  // Keep the remaining principal separate from liquid lots. A missing
  // release proof blocks completion while this principal is still staked.
  for (const [id, position] of locked) {
    if (!position.traced) continue
    const [owner] = JSON.parse(id) as string[]
    needs.add(owner)
  }
  const open = [...queues].flatMap(([address, q]) =>
    q.traced ? [{ address, raw: String(q.traced) }] : []
  )
  return {
    steps,
    open,
    needs: [...needs],
    through: needs.size ? null : through,
    cluster: [...cluster],
    ...leads,
  }
}

/** Existing native callers keep their original entry point. */
export const decideNativeTrail = decidePaymentTrail
