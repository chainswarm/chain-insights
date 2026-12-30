/** Pure decisions on checked, network-qualified Bittensor transfer rows. */
import { createHash } from 'node:crypto'
import {
  compareNativePayments,
  observedMovements,
  paymentIdentity,
  type PaymentKey,
  type TraceInput,
  type TracePayment,
  type TraceReceipt,
} from '../investigation/payments/index.js'
import { parseNetworkAddress } from './network-address.js'
import { EXTRINSIC_INPUT, type PaymentRow } from './result/payments.js'

export const network = 'bittensor'
const native = { network, contract: 'native', symbol: 'TAO', decimals: 9 } as const
const dayMs = 86_400_000
export const units = 1_000_000_000n
const limit = 32
export const maxDepth = 3
export type Block = { day: string; height: number; time: number; end: number }
export type Locator = { tx_hash: string; network: typeof network } & (
  | { event_index: number; edge_index: number; continuation?: string }
  | { event_index?: never; edge_index?: never; continuation?: never }
)
type Fact = Record<string, unknown>
export type Payment = TracePayment & { block: number; time: number }
const index = (x: unknown): x is number => Number.isSafeInteger(x) && Number(x) >= 0
const time = (x: unknown): x is number => index(x) && x > 0 && x < 253402300800000
export function account(x: unknown): x is string {
  return typeof x === 'string' && x.length === 48 && parseNetworkAddress(network, x).ok
}

export function checkedBlock(rows: Fact[] | undefined, tx: string): Block | undefined {
  if (rows?.length !== 1) return
  const b = rows[0]
  if (b.network !== undefined && b.network !== network) return
  const { block_date: day, block_timestamp: at, block_height: height } = b
  if (
    typeof day !== 'string' ||
    !index(height) ||
    height !== Number(tx.split('-')[0]) ||
    !time(at) ||
    day !== new Date(at).toISOString().slice(0, 10)
  )
    return
  return { day, time: at, height, end: Math.floor(at / dayMs) * dayMs + dayMs - 1 }
}

function payment(r: Fact, day: string): Payment | undefined {
  const {
    block_height: block,
    block_timestamp: at,
    tx_id: tx,
    event_index: event,
    edge_index: edge,
    from_address: from,
    to_address: to,
    raw_amount: raw,
  } = r
  if (
    !index(block) ||
    !time(at) ||
    new Date(at).toISOString().slice(0, 10) !== day ||
    typeof tx !== 'string' ||
    !EXTRINSIC_INPUT.test(tx) ||
    block !== Number(tx.split('-')[0]) ||
    !index(event) ||
    !index(edge) ||
    !account(from) ||
    !account(to) ||
    typeof raw !== 'string' ||
    !/^[1-9]\d{0,19}$/.test(raw) ||
    BigInt(raw) > 18446744073709551615n ||
    r.asset_contract !== 'native' ||
    r.asset_symbol !== 'TAO' ||
    r.decimals !== 9 ||
    (r.network !== undefined && r.network !== network) ||
    (r.layer !== undefined && r.layer !== 'facts') ||
    (r.block_date !== undefined && r.block_date !== day) ||
    (r.extrinsic_index !== undefined && r.extrinsic_index !== Number(tx.split('-')[1])) ||
    (r.success !== undefined && r.success !== true) ||
    (r.failed !== undefined && r.failed !== false) ||
    (r.status !== undefined && r.status !== 'success')
  )
    return
  return {
    block,
    time: at,
    key: [network, tx, event, edge],
    from,
    to,
    asset: native,
    raw,
    destination: { kind: 'wallet' },
    proof: `bittensor:${tx}.${event}.${edge}`,
  }
}

function unique(payments: Payment[]) {
  const map = new Map<string, Payment>()
  const blocks = new Map<number, number>()
  for (const p of payments) {
    const id = paymentIdentity(p.key)
    const prior = map.get(id)
    if (
      (prior && JSON.stringify(prior) !== JSON.stringify(p)) ||
      (blocks.has(p.block) && blocks.get(p.block) !== p.time)
    )
      return
    map.set(id, p)
    blocks.set(p.block, p.time)
  }
  const sorted = [...map.values()].sort(compareNativePayments)
  if (sorted.some((p, i) => i > 0 && p.time < sorted[i - 1].time)) return
  return sorted
}

export function checkedPayments(
  rows: Fact[] | undefined,
  day: string,
  matches: (p: Payment) => boolean
) {
  if (!rows) return
  const payments: Payment[] = []
  for (const r of rows) {
    const p = payment(r, day)
    if (!p || !matches(p)) return
    payments.push(p)
  }
  return unique(payments)
}

export function selectPayment(command: Locator, candidates: Payment[] | undefined) {
  if (!candidates?.length) return { kind: 'missing' } as const
  if (command.event_index === undefined && candidates.length > 1)
    return { kind: 'choose', candidates } as const
  const selected =
    command.event_index === undefined
      ? candidates[0]
      : candidates.find((p) => p.key[2] === command.event_index && p.key[3] === command.edge_index)
  return selected
    ? ({
        kind: 'selected',
        selected,
        later: candidates.slice(candidates.indexOf(selected) + 1),
      } as const)
    : ({ kind: 'missing' } as const)
}

export function observedInput(selected: Payment, movements: Payment[]): TraceInput | undefined {
  const ordered = unique([selected, ...movements])
  if (!ordered) return
  const receipts: TraceReceipt[] = []
  for (const p of ordered) {
    if (compareNativePayments(p, selected) < 0) continue
    const tx = p.key[1]
    if (receipts.at(-1)?.tx !== tx)
      receipts.push({
        network,
        tx,
        block: p.block,
        time: p.time,
        position: Number(tx.split('-')[1]),
        version: 'facts.transfer',
        state: 'complete',
        movements: [],
      })
    receipts[receipts.length - 1].movements.push(p)
  }
  return {
    receipts,
    openings: [],
    selected: [selected.key],
    coverage: [
      {
        network,
        kind: 'gap',
        block: selected.block,
        version: 'facts.transfer',
        reason: 'The opening balance and intervening history are unknown.',
      },
    ],
  }
}

function coordinates([, tx_id, event_index, edge_index]: PaymentKey) {
  return { tx_id, event_index, edge_index }
}
export function displayedPayment(
  part: PaymentRow['part'],
  p: TracePayment,
  block: number,
  at: number,
  after?: PaymentKey,
  hops = 0
): PaymentRow {
  const n = BigInt(p.raw)
  const fraction = String(n % units)
    .padStart(9, '0')
    .replace(/0+$/, '')
  return {
    part,
    ...coordinates(p.key),
    from_address: p.from,
    to_address: p.to,
    asset: 'TAO',
    raw_amount: p.raw,
    amount: String(n / units) + (fraction ? '.' + fraction : ''),
    share_raw: part === 'selected' ? p.raw : null,
    proof: p.proof,
    block_height: block,
    block_timestamp: at,
    after: after ? coordinates(after) : null,
    hops,
  }
}

// A token only points into the re-read data. It grants no authority and
// carries no quantity or account. A changed receipt invalidates the offset.
function token(input: TraceInput, offset: number) {
  const digest = createHash('sha256')
    .update(JSON.stringify([input.selected, input.receipts.slice(0, offset)]))
    .digest('hex')
  return `v1.${offset}.${digest}`
}
export function evidencePage(input: TraceInput, continuation?: string) {
  // A verified payment remains a fact when an onward debit in the same
  // transaction cannot be allocated. Apply the hop limit to the chronological
  // witness too. A later shortcut can make a deeper wallet discoverable early.
  const first = input.receipts[0]
  if (!first || input.selected.length !== 1) return
  const root = paymentIdentity(input.selected[0])
  const selected = first.movements.find((p) => paymentIdentity(p.key) === root)
  if (!selected) return
  const observed = observedMovements(input)
  const within = observed.filter((item) => item.hops <= maxDepth)
  const ids = new Set([root, ...within.map((item) => paymentIdentity(item.payment.key))])
  const receipts = input.receipts
    .map((r) => ({ ...r, movements: r.movements.filter((p) => ids.has(paymentIdentity(p.key))) }))
    .filter((r) => r.movements.length)
  const bounded = { ...input, receipts }
  const offset = continuation ? Number(continuation.split('.')[1]) : 0
  if (
    continuation &&
    (offset % limit !== 0 || offset >= receipts.length || token(bounded, offset) !== continuation)
  )
    return
  const end = Math.min(receipts.length, offset + limit)
  const visible = new Set(receipts.slice(offset, end).map((r) => r.tx))
  const rows: PaymentRow[] = []
  if (offset === 0) rows.push(displayedPayment('selected', selected, first.block, first.time))
  for (const item of within) {
    if (visible.has(item.payment.key[1]))
      rows.push(
        displayedPayment('observed', item.payment, item.block, item.time, item.after, item.hops)
      )
  }
  return {
    rows,
    limited: observed.length !== within.length,
    transactions: end,
    continuation: end < receipts.length ? token(bounded, end) : null,
  }
}
