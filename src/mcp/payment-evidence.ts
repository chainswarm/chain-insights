/** Normalize native facts and render checked movements of either family. */
import { createHash } from 'node:crypto'
import {
  paymentNetworks,
  type PaymentNetwork,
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
const native = { network, ...paymentNetworks[network].native } as const
const dayMs = 86_400_000
const limit = 32
export const maxDepth = 3
export type Block = { day: string; height: number; time: number; end: number }
export type Locator = { tx_hash: string; network: PaymentNetwork } & (
  | { event_index: number; edge_index: number; continuation?: string }
  | { event_index?: never; edge_index?: never; continuation?: never }
)
type Fact = Record<string, unknown>
export type Payment = TracePayment & {
  block: number
  time: number
  position?: number
  version?: string
  evmTxHash?: string
  kind?: 'native' | 'internal' | 'erc20'
  incomplete?: true
  ambiguous?: true
  ambiguityScope?: 'native-only'
}
const index = (x: unknown): x is number => Number.isSafeInteger(x) && Number(x) >= 0
const time = (x: unknown): x is number => index(x) && x > 0 && x < 253402300800000
export function account(x: unknown, ledger: PaymentNetwork = network): x is string {
  const checked = parseNetworkAddress(ledger, x)
  return checked.ok && checked.address === x
}

export function positionOf(p: Payment) {
  return p.position ?? Number(p.key[1].split('-')[1])
}

export function comparePayments(a: Payment, b: Payment) {
  return (
    a.block - b.block || positionOf(a) - positionOf(b) || a.key[2] - b.key[2] || a.key[3] - b.key[3]
  )
}

export function sameAsset(a: Payment, b: Payment) {
  return a.asset.network === b.asset.network && a.asset.contract === b.asset.contract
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

export function uniquePayments(payments: Payment[]) {
  const positions = new Map<string, string>()
  const hashes = new Map<number, string>()
  const slots = new Map<string, string>()
  const map = new Map<string, Payment>()
  const blocks = new Map<number, number>()
  for (const p of payments) {
    const id = paymentIdentity(p.key)
    const prior = map.get(id)
    const tx = p.key[1]
    const slot = p.block + '-' + positionOf(p)
    if (
      !index(positionOf(p)) ||
      (slots.get(tx) ?? slot) !== slot ||
      (positions.get(slot) ?? tx) !== tx ||
      (p.version && (hashes.get(p.block) ?? p.version) !== p.version)
    )
      return
    slots.set(tx, slot)
    positions.set(slot, tx)
    if (p.version) hashes.set(p.block, p.version)
    if (
      (prior && JSON.stringify(prior) !== JSON.stringify(p)) ||
      (blocks.has(p.block) && blocks.get(p.block) !== p.time)
    )
      return
    map.set(id, p)
    blocks.set(p.block, p.time)
  }
  const sorted = [...map.values()].sort(comparePayments)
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
  return uniquePayments(payments)
}

export function selectPayment(
  command: Locator,
  candidates: Payment[] | undefined,
  matches: (p: Payment) => boolean
) {
  if (!candidates?.length) return { kind: 'missing' } as const
  const eligible = candidates.filter(
    (p) =>
      matches(p) &&
      (command.event_index === undefined ||
        (p.key[2] === command.event_index && p.key[3] === command.edge_index))
  )
  if (!eligible.length) return { kind: 'conflict' } as const
  if (eligible.length > 1 || (command.event_index === undefined && eligible[0].ambiguous))
    return { kind: 'choose', candidates: eligible } as const
  const selected = eligible[0]
  // Mixed log and call indices cannot order a conversion. Only follow the
  // same ledger and contract until a protocol reader supplies that proof.
  const later = candidates.filter((p) => sameAsset(p, selected) && comparePayments(p, selected) > 0)
  return { kind: 'selected', selected, later } as const
}

export function observedInput(selected: Payment, movements: Payment[]): TraceInput | undefined {
  const network = selected.key[0]
  const ordered = uniquePayments([selected, ...movements.filter((p) => sameAsset(p, selected))])
  if (!ordered) return
  const receipts: TraceReceipt[] = []
  for (const p of ordered) {
    if (
      p.asset.decimals !== selected.asset.decimals ||
      p.asset.rawUnits !== selected.asset.rawUnits
    )
      return
    if (comparePayments(p, selected) < 0) continue
    const tx = p.key[1]
    if (receipts.at(-1)?.tx !== tx)
      receipts.push({
        network,
        tx,
        block: p.block,
        time: p.time,
        position: positionOf(p),
        version: p.version ?? 'facts.transfer',
        state: 'complete',
        movements: [],
      })
    receipts[receipts.length - 1].movements.push({ ...p, asset: selected.asset })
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
        version: selected.version ?? 'facts.transfer',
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
  p: TracePayment & Partial<Pick<Payment, 'position' | 'kind' | 'version' | 'evmTxHash'>>,
  block: number,
  at: number,
  after?: PaymentKey,
  hops = 0
): PaymentRow {
  const n = BigInt(p.raw)
  const units = 10n ** BigInt(p.asset.decimals)
  const fraction = String(n % units)
    .padStart(p.asset.decimals, '0')
    .replace(/0+$/, '')
  return {
    part,
    ...coordinates(p.key),
    from_address: p.from,
    to_address: p.to,
    ...(p.key[0] !== 'base' ? { network: p.key[0] } : {}),
    asset: p.asset.symbol,
    asset_contract: p.asset.contract,
    ...(p.asset.rawUnits ? { raw_units: true as const } : { decimals: p.asset.decimals }),
    movement_kind: p.kind ?? 'native',
    ...(p.evmTxHash ? { evm_tx_hash: p.evmTxHash } : {}),
    ...(p.position !== undefined ? { tx_position: p.position, block_hash: p.version } : {}),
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
function token(input: TraceInput, offset: number, report: unknown) {
  const digest = createHash('sha256')
    .update(
      JSON.stringify(['observation-v2', report, input.selected, input.receipts, input.coverage])
    )
    .digest('hex')
  return `v1.${offset}.${digest}`
}
export function evidencePage(
  input: TraceInput,
  continuation?: string,
  report?: unknown,
  collectAll = false
) {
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
    (offset % limit !== 0 ||
      offset >= receipts.length ||
      token(bounded, offset, report) !== continuation)
  )
    return
  const end = collectAll ? receipts.length : Math.min(receipts.length, offset + limit)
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
    continuation: end < receipts.length ? token(bounded, end, report) : null,
  }
}
