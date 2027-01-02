// A shared wallet is a stopping point. A separate inspection can rank
// recipients on the following day. It never allocates the original funds.
import { isDeepStrictEqual } from 'node:util'
import {
  checkedProfile,
  coversEndpoints,
  dayOf,
  dayMs,
  link,
  links,
  loadPairs,
  maxLinks,
  maxReads,
  profileQuery,
  slotKey,
  slots,
  type Link,
} from './payment-discovery.js'
import { comparePayments, type Payment } from './payment-evidence.js'
import { read, type EvidenceReader } from './payment-graph.js'
import { paymentSource } from './payment-source.js'
import type { ReceiptWindow } from './receipt-window.js'
import type { RelatedEvidence } from './result/payments.js'
import { exchangeRole, mergeWallet, sharedWallet } from './trail-wallet.js'

type Day = { pair: Link; receipts: Payment[] }
type Summary = NonNullable<RelatedEvidence['shared_follow_up']>[number]
export type FollowUp = { summary: Summary; paths: Day[] }

async function recipients(reader: EvidenceReader, from: string, w: ReceiptWindow) {
  const found = new Map<string, Link>()
  let after: number | undefined
  let seam: Link | undefined
  while (found.size < maxReads) {
    const page = (
      await read(
        reader,
        [
          {
            id: 'recipients',
            query: links(from, 'out', undefined, false, w, after),
          },
        ],
        'bittensor'
      )
    ).get('recipients')
    if (!page || page.length > maxLinks + 1 || (seam && !page.length)) return
    const peers = new Set<string>()
    let last: Link | undefined
    for (const row of page) {
      const pair = link(row, from, 'out', 'bittensor')
      if (
        !pair ||
        peers.has(pair.to) ||
        pair.first >= w.endExclusive ||
        pair.last < w.start ||
        (after !== undefined && pair.first < after) ||
        (last && pair.first < last.first) ||
        pair.peer.disputed
      )
        return
      peers.add(pair.to)
      const prior = found.get(pair.to)
      if (prior && (!isDeepStrictEqual(prior, pair) || pair.first !== after)) return
      found.set(pair.to, pair)
      last = pair
    }
    // Require a common boundary record. An old or out-of-order page
    // must not turn a partial ranking into a definitive result.
    if (seam && !peers.has(seam.to)) return
    if (found.size > maxReads) return
    if (page.length <= maxLinks) return [...found.values()]
    if (!last || (after !== undefined && last.first <= after)) return
    after = last.first
    seam = last
  }
}

async function datedPayments(reader: EvidenceReader, w: ReceiptWindow, from: string) {
  const pairs = await recipients(reader, from, w)
  if (!pairs) return
  const days = pairs.flatMap((pair) => slots(pair, dayOf(w.start), w))
  if (days.length !== pairs.length) return
  const cache = new Map<string, Payment[] | undefined>()
  await loadPairs(paymentSource('bittensor', reader), days, cache)
  const seen = new Set<string>()
  const parties: Day[] = []
  for (const [i, pair] of pairs.entries()) {
    const slot = days[i]
    const rows = cache.get(slotKey(slot))
    if (!coversEndpoints(slot, rows)) return
    const receipts: Payment[] = []
    for (const p of rows) {
      const key = JSON.stringify(p.key)
      if (
        seen.has(key) ||
        p.time < pair.first ||
        p.time > pair.last ||
        p.time < w.start ||
        p.time >= w.endExclusive ||
        p.from !== from ||
        p.to !== pair.to ||
        p.ambiguous ||
        p.incomplete
      )
        return
      seen.add(key)
      if (p.asset.contract !== 'native') continue
      if (p.asset.network !== 'bittensor' || p.asset.decimals !== 9 || p.asset.rawUnits) return
      if (p.from !== p.to && BigInt(p.raw) > 0n) receipts.push(p)
    }
    if (receipts.length) parties.push({ pair, receipts: receipts.sort(comparePayments) })
  }
  return parties
}

export function largestRecipient(days: Day[]): Day | undefined {
  let top = 0n
  let selected: Day | undefined
  for (const day of days) {
    const sum = day.receipts.reduce((v, p) => v + BigInt(p.raw), 0n)
    if (sum < top) continue
    selected = sum > top ? day : undefined
    top = sum
  }
  return selected
}

const deposit = (d: Day) => exchangeRole(d.pair.peer) === 'deposit' && d.pair.peer.name
const unnamedDeposit = (d: Day) =>
  exchangeRole(d.pair.peer) === 'deposit' && !d.pair.peer.name?.trim()

export function depositPaths(direct: Day[], first: Day, next: Day[]) {
  // Supporting receipts must precede the lead. Retain all chronological
  // payments to this recipient without matching a balance or naming an owner.
  const onward = next.flatMap((d) => {
    if (!deposit(d)) return []
    const receipts = d.receipts.filter((r) => comparePayments(first.receipts[0], r) < 0)
    return receipts.length ? [{ ...d, receipts }] : []
  })
  const names = new Set([deposit(first), ...onward.map(deposit)].filter(Boolean))
  const paths = direct.filter((d) => deposit(d) && names.has(deposit(d)))
  if (onward.length) {
    const last = onward
      .map((x) => x.receipts.at(-1)!)
      .sort(comparePayments)
      .at(-1)!
    paths.push(
      { ...first, receipts: first.receipts.filter((p) => comparePayments(p, last) < 0) },
      ...onward
    )
  }
  return paths
}

export async function inspectShared(
  reader: EvidenceReader,
  wallet: string,
  w: ReceiptWindow,
  start: number
): Promise<FollowUp> {
  const window = { ...w, start, endExclusive: Math.min(w.endExclusive, start + dayMs) }
  const summary: Summary = {
    wallet,
    day: dayOf(start),
    recipients: 0,
    basis: 'largest_native_recipient',
    outcome: 'incomplete',
    source_attribution: 'unknown',
  }
  const incomplete = { summary, paths: [] }
  const direct = await datedPayments(reader, window, wallet)
  if (!direct) return incomplete
  summary.recipients = direct.length
  const first = largestRecipient(direct)
  if (!first) return { summary: { ...summary, outcome: 'no_unique_recipient' }, paths: [] }
  const address = first.pair.to
  const profile = checkedProfile(
    address,
    (await read(reader, [{ id: 'recipient', query: profileQuery(address) }], 'bittensor')).get(
      'recipient'
    )
  )
  if (!profile) return incomplete
  const verified = mergeWallet(first.pair.peer, profile)
  if (verified.disputed) return incomplete
  first.pair = { ...first.pair, peer: verified }
  const next =
    sharedWallet(verified) || exchangeRole(verified)
      ? []
      : await datedPayments(reader, window, address)
  // An unnamed deposit is a lead. It cannot prove a venue or support a
  // negative finding. Ignore onward payments that predate this path.
  if (
    !next ||
    direct.some(unnamedDeposit) ||
    next.some(
      (d) => unnamedDeposit(d) && d.receipts.some((r) => comparePayments(first.receipts[0], r) < 0)
    )
  )
    return incomplete
  const paths = depositPaths(direct, first, next)
  return { summary: { ...summary, outcome: paths.length ? 'deposit' : 'no_deposit' }, paths }
}
