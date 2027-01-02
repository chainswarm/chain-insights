import type { PaymentNetwork } from '../investigation/payments/networks.js'
import { protocolContacts } from './protocol-contacts.js'
import { adapters, entryRouter } from './across-router.js'
import { chainIds } from './bridge-coverage.js'
import {
  exchangeRole,
  mergeWallet,
  otherService,
  sharedWallet,
  type TrailWallet,
} from './trail-wallet.js'
import { depositSweptQuery, SWEPT_LIMIT } from './exchange-deposit-check.js'
import {
  checkedProfile,
  coversEndpoints,
  dayMs,
  dayOf,
  link,
  links,
  loadPairs,
  maxLinks,
  profileQuery,
  slotKey,
  slots,
  validTime,
  type Direction,
  type Link,
  type Slot,
} from './payment-discovery.js'
import { account, displayedPayment, type Payment } from './payment-evidence.js'
import { read, type EvidenceReader, type Query } from './payment-graph.js'
import { paymentSource } from './payment-source.js'
import { activityReader } from './receipt-window.js'
import { assetCheck, handoffFunding, tokenPosition, type AssetCheck } from './pair-assets.js'
import { inspectShared } from './shared-follow-up.js'
import {
  extraReceipt,
  type ExchangeContact,
  type PaymentRow,
  type Receipt,
  type RelatedEvidence,
  type TrailLink,
} from './result/payments.js'

const maxWallets = 40
const maxPairDays = 80
const directions: Direction[] = ['out', 'in']
const key = (from: string, to: string) => from + ':' + to
const coordinate = (p: Receipt) => [p.tx_id, p.event_index, p.edge_index].join('.')
const receipt = extraReceipt.strip()
type Facts = Record<string, unknown>[]
type Contact = Omit<TrailLink, 'receipts' | 'from_exchange' | 'to_exchange'>
type Sweep = {
  first: number
  last: number
  firstHeight: number
  lastHeight: number
  raw: bigint
  count: number
}

async function groups(reader: EvidenceReader, network: PaymentNetwork, queries: Query[]) {
  const answers = new Map<string, Facts>()
  for (let i = 0; i < queries.length; i += 10) {
    const group = await read(reader, queries.slice(i, i + 10), network)
    for (const [id, rows] of group) answers.set(id, rows)
  }
  return answers
}

// Reuse spare date slots on a known outgoing exchange link. Only a
// forward receipt can supply a date. Separate contacts never seed more work.
function arrivalDays(rows: PaymentRow[], pairs: Link[]): Slot[] {
  const arrivals = new Map<string, Map<string, number>>()
  for (const row of rows) {
    const days = arrivals.get(row.to_address) ?? new Map<string, number>()
    for (const at of [row.block_timestamp, row.block_timestamp + dayMs]) {
      const day = dayOf(at)
      days.set(day, (days.get(day) ?? 0) + 1)
    }
    arrivals.set(row.to_address, days)
  }
  const candidates: { slot: Slot; arrivals: number }[] = []
  for (const pair of pairs) {
    if ((pair.count ?? 0) <= 2) continue
    const first = dayOf(pair.first)
    const last = dayOf(pair.last)
    for (const [day, hits] of arrivals.get(pair.from) ?? []) {
      if (first < day && day < last) candidates.push({ slot: slots(pair, day)[0], arrivals: hits })
    }
  }
  return candidates
    .sort((a, b) => b.arrivals - a.arrivals || a.slot.day.localeCompare(b.slot.day))
    .map((item) => item.slot)
}

// Only the optional inquiry reader may make new queries. The forward trace
// supplies the anchors. An inquiry cannot recursively recruit new anchors.
export async function trailContacts(
  rows: PaymentRow[],
  network: PaymentNetwork,
  history: Payment[],
  local: EvidenceReader,
  inquiry?: EvidenceReader
): Promise<{ related: RelatedEvidence; conflicts: ReadonlySet<string> } | undefined> {
  const selected = rows.find((row) => row.part === 'selected')
  if (!selected) return
  local = activityReader(local, network, selected.block_timestamp)
  if (inquiry) inquiry = activityReader(inquiry, network, selected.block_timestamp)
  const w = local.receiptWindow
  const victim = selected.from_address
  const anchors = [...new Set(rows.map((p) => p.to_address).filter((a) => a !== victim))]
  const walletSet = new Set([victim, ...anchors])
  const profiles = new Set<string>()
  const wallets = new Map<string, TrailWallet>()
  const exchanges = new Map<string, ExchangeContact>()
  const conflicts = new Set<string>()
  const contacts = new Map<string, Contact>()
  const sweeps = new Map<string, Sweep>()
  const seen = new Set<string>()
  const clipped = new Set<string>()
  const limited = new Set<string>()
  const rawLinks = new Map<string, Link>()
  const blocked = new Set<string>()
  function mark(address: string, info: TrailWallet) {
    const wallet = mergeWallet(wallets.get(address), info)
    wallets.set(address, wallet)
    if (wallet.disputed) {
      conflicts.add(address)
      exchanges.delete(address)
    }
    const role = exchangeRole(wallet)
    if (role) exchanges.set(address, { role, name: wallet.name })
    if (sharedWallet(wallet)) blocked.add(address)
  }
  const terminal = (address: string) => exchanges.has(address) || blocked.has(address)
  async function checkProfiles(reader: EvidenceReader, addresses: string[]) {
    const todo = addresses.filter((a) => !profiles.has(a) && !terminal(a))
    const result = await groups(
      reader,
      network,
      todo.map((a, i) => ({ id: 'profile' + i, query: profileQuery(a) }))
    )
    for (const [i, address] of todo.entries()) {
      const profile = checkedProfile(address, result.get('profile' + i))
      if (profile) {
        profiles.add(address)
        mark(address, profile)
      }
    }
  }
  function include(pair: Link) {
    const { from, to, first, last, count } = pair
    const id = key(from, to)
    const prior = rawLinks.get(id)
    if (prior && (prior.first !== first || prior.last !== last || prior.count !== count)) {
      conflicts.add(id)
      rawLinks.delete(id)
      contacts.delete(id)
    }
    if (conflicts.has(id)) return
    rawLinks.set(id, pair)
    contacts.set(id, {
      from_address: from,
      to_address: to,
      basis: 'flow',
      first_seen_timestamp: first,
      last_seen_timestamp: last,
      tx_count: count,
    })
    walletSet.add(from)
    walletSet.add(to)
  }
  async function checkDirections(
    reader: EvidenceReader,
    addresses: string[],
    onlyExchanges: boolean
  ) {
    const lookups = addresses
      .filter((a) => profiles.has(a) && !terminal(a))
      .flatMap((a) => directions.map((direction) => ({ a, direction, tag: key(a, direction) })))
      .filter(({ tag }) => !seen.has(tag) || clipped.has(tag))
    const answers = await groups(
      reader,
      network,
      lookups.map(({ a, direction }, i) => ({
        id: 'contact' + i,
        query: links(a, direction, undefined, onlyExchanges, w),
      }))
    )
    const verified: { a: string; pair: Link }[] = []
    for (const [i, { a, direction, tag }] of lookups.entries()) {
      const facts = answers.get('contact' + i)
      if (!facts) continue
      seen.add(tag)
      if (facts.length > maxLinks) {
        clipped.add(tag)
        limited.add(tag)
      } else if (onlyExchanges) clipped.delete(tag)
      for (const fact of facts.slice(0, maxLinks)) {
        const pair = link(fact, a, direction, network)
        if (!pair || pair.from === pair.to) {
          limited.add(tag)
          clipped.add(tag)
          continue
        }
        if (w && !slots(pair, undefined, w).length) continue
        const peer = direction === 'out' ? pair.to : pair.from
        mark(peer, pair.peer)
        if (!onlyExchanges || exchanges.has(peer)) verified.push({ a, pair })
      }
    }
    for (const { a, pair } of verified) if (!terminal(a)) include(pair)
  }

  const shared = new Map<string, number>()
  if (w)
    for (const row of rows) {
      if (row.reason !== 'SHARED_ACTIVITY' || row.part === 'choice') continue
      mark(row.to_address, { roles: ['shared_activity'] })
      if (network !== 'bittensor' || selected.asset_contract !== 'native') continue
      const start = Date.parse(dayOf(row.block_timestamp)) + dayMs
      if (start < w.endExclusive)
        shared.set(row.to_address, Math.min(start, shared.get(row.to_address) ?? Infinity))
    }
  const endpoints = await protocolContacts(network, local)
  for (const { address, role } of endpoints.values()) mark(address, { roles: [role] })
  // A verified payment into the outbound pool terminates the local wallet
  // search. Its recipient on the other ledger needs a separate receipt.
  if (network === 'bittensor_evm' && w) {
    const coverage = await local.bridgeCoverage?.()
    if (
      coverage?.some(
        (span) =>
          span.protocol === 'CCIP' &&
          span.chain_id === chainIds.bittensor_evm &&
          span.direction === 'OUTBOUND' &&
          span.ccip?.source_pool === selected.to_address &&
          span.first <= selected.block_height &&
          selected.block_height <= span.last &&
          span.start <= selected.block_timestamp &&
          selected.block_timestamp < span.end_exclusive &&
          span.assets.some(
            ({ input }) =>
              input.contract === selected.asset_contract && input.decimals === selected.decimals
          )
      )
    )
      mark(selected.to_address, { roles: ['bridge'] })
  }
  await checkProfiles(local, anchors)
  await checkDirections(local, anchors, false)
  // Prefer one-hop counterparties that forward-only discovery cannot visit.
  const forward = new Set(anchors)
  const eligible = [...walletSet]
    // A dated payee's earlier funder is evidence of a balance. It is
    // not another payee. Do not recruit its unrelated exchange contacts.
    .filter(
      (a) =>
        a !== victim &&
        !terminal(a) &&
        (!w ||
          forward.has(a) ||
          [...rawLinks.values()].some((p) => forward.has(p.from) && p.to === a))
    )
    .sort((a, b) => Number(forward.has(a)) - Number(forward.has(b)) || (a < b ? -1 : a > b ? 1 : 0))
  const needDirection = (a: string) =>
    directions.some((side) => !seen.has(key(a, side)) || clipped.has(key(a, side)))
  const todo = eligible.filter(needDirection)
  const targets = todo.slice(0, maxWallets)
  if (inquiry) {
    await checkProfiles(inquiry, targets)
    await checkDirections(inquiry, targets, true)
  }

  // The reached payee may have paid a router before this payout. Shared
  // contracts can be absent from topology. Keep an actual earlier receipt
  // as context only, without making the router another wallet to visit.
  const prior = new Set<Payment>()
  const reviews: NonNullable<RelatedEvidence['shared_follow_up']> = []
  if (w && inquiry)
    for (const [wallet, start] of shared) {
      const { summary, paths } = await inspectShared(inquiry, wallet, w, start)
      reviews.push(summary)
      for (const { pair, receipts } of paths) {
        mark(pair.to, pair.peer)
        walletSet.add(pair.to)
        for (const payment of receipts) prior.add(payment)
      }
    }
  if (
    inquiry &&
    w &&
    (network === 'ethereum' || network === 'robinhood') &&
    endpoints.get(entryRouter)?.direction === 'out' &&
    selected.from_address === adapters[network].adapter &&
    selected.movement_kind === 'internal' &&
    selected.asset_contract === 'native' &&
    selected.decimals === 18 &&
    selected.block_hash &&
    selected.edge_index === 2 &&
    profiles.has(selected.to_address) &&
    !terminal(selected.to_address)
  ) {
    for (const p of history)
      if (
        p.from === selected.to_address &&
        p.to === entryRouter &&
        p.key[0] === network &&
        p.asset.network === network &&
        p.asset.contract === 'native' &&
        p.asset.decimals === 18 &&
        !p.asset.rawUnits &&
        !p.incomplete &&
        !p.ambiguous &&
        p.version &&
        p.position !== undefined &&
        ((p.kind === 'native' && p.key[3] === 1) || (p.kind === 'internal' && p.key[3] === 2)) &&
        p.time >= w.start &&
        p.time < w.endExclusive &&
        p.time < selected.block_timestamp &&
        p.block < selected.block_height &&
        p.block <= w.finalHeight &&
        (p.block !== w.finalHeight || p.version === w.finalHash)
      )
        prior.add(p)
  }
  // A transfer can be known even when its topology read was interrupted.
  for (const row of [
    ...rows,
    ...[...prior].map((p) => displayedPayment('observed', p, p.block, p.time)),
  ]) {
    const { from_address: from, to_address: to, block_timestamp: at } = row
    const id = key(from, to)
    const contact = contacts.get(id)
    if (
      contact?.basis === 'flow' &&
      (at < contact.first_seen_timestamp || at > contact.last_seen_timestamp)
    )
      conflicts.add(id)
    if (!contact)
      contacts.set(id, {
        from_address: from,
        to_address: to,
        basis: 'transfer',
        first_seen_timestamp: at,
        last_seen_timestamp: at,
      })
    else if (contact.basis === 'transfer') {
      contact.first_seen_timestamp = Math.min(contact.first_seen_timestamp, at)
      contact.last_seen_timestamp = Math.max(contact.last_seen_timestamp, at)
    }
  }
  const deposits = [...exchanges]
    .filter(([a, x]) => a !== victim && x.role === 'deposit')
    .map(([a]) => a)
    .sort()
  let incompleteSweeps = deposits.length
  if (inquiry) {
    const limited = deposits.slice(0, maxWallets)
    const swept = await groups(
      inquiry,
      network,
      limited.map((a, i) => ({
        id: 'sweep' + i,
        query: depositSweptQuery(a, true),
        needsEcho: () => true,
      }))
    )
    // Keep an old saved aggregate visible. A replay may use the previous
    // projection from this case, but cannot make a second live request.
    const legacy =
      inquiry === local && local.checkedRead
        ? await groups(
            local,
            network,
            limited.flatMap((a, i) =>
              swept.has('sweep' + i)
                ? []
                : [{ id: 'sweep' + i, query: depositSweptQuery(a), needsEcho: () => true }]
            )
          )
        : undefined
    for (const [i, from] of limited.entries()) {
      const result = swept.get('sweep' + i) ?? legacy?.get('sweep' + i)
      if (!result || result.length >= SWEPT_LIMIT) continue
      let complete = true
      const endpoints = new Map<string, Sweep>()
      for (const fact of result) {
        const {
          hot_wallet: to,
          first_seen_timestamp: first,
          last_seen_timestamp: last,
          sweep_count: count,
          first_seen_height: firstHeight,
          last_seen_height: lastHeight,
          sweep_raw: total,
        } = fact
        if (fact.sweep_asset !== undefined && fact.sweep_asset !== selected.asset_contract) continue
        if (
          !account(to, network) ||
          from === to ||
          fact.hot_wallet_role !== 'hot_wallet' ||
          !validTime(first) ||
          !validTime(last) ||
          last < first ||
          typeof count !== 'number' ||
          !Number.isSafeInteger(count) ||
          count < 1
        ) {
          complete = false
          continue
        }
        if (w && (first >= w.endExclusive || last < w.start)) continue
        const id = key(from, to)
        if (contacts.get(id)?.sweep_count !== undefined) {
          conflicts.add(id)
          complete = false
          continue
        }
        mark(to, { roles: ['hot_wallet'] })
        walletSet.add(to)
        contacts.set(id, {
          ...(contacts.get(id) ?? {
            basis: 'sweep',
            from_address: from,
            to_address: to,
            first_seen_timestamp: first,
            last_seen_timestamp: last,
          }),
          sweep_count: count,
          ...(fact.sweep_asset !== undefined && { sweep_receipts: [] }),
        })
        if (
          fact.sweep_asset &&
          fact.sweep_asset === selected.asset_contract &&
          typeof total === 'string' &&
          /^[1-9][0-9]{0,95}$/.test(total) &&
          typeof firstHeight === 'number' &&
          Number.isSafeInteger(firstHeight) &&
          firstHeight >= 0 &&
          typeof lastHeight === 'number' &&
          Number.isSafeInteger(lastHeight) &&
          (count === 1
            ? first === last && firstHeight === lastHeight
            : first < last && firstHeight < lastHeight)
        )
          endpoints.set(id, { first, last, firstHeight, lastHeight, raw: BigInt(total), count })
      }
      if (complete) {
        incompleteSweeps--
        for (const [id, range] of endpoints) sweeps.set(id, range)
      }
    }
  }
  const pairs = [...rawLinks.values()].sort(
    (a, b) => a.first - b.first || (key(a.from, a.to) < key(b.from, b.to) ? -1 : 1)
  )
  const endpointDays = (pair: Link) =>
    w
      ? slots(pair, undefined, w)
      : [...new Set([dayOf(pair.first), dayOf(pair.last)])].map((date) => slots(pair, date)[0])
  // Check exchange contacts first. Use any remaining date slots to verify
  // the graph-only links connecting those wallets to the original branch.
  const leads = (pair: Link) => terminal(pair.from) || terminal(pair.to)
  const targetSet = new Set(targets)
  const knownPairs = new Set(history.map((p) => key(p.from, p.to)))
  const missingLinks = pairs.filter(
    (pair) =>
      !leads(pair) &&
      pair.from !== victim &&
      pair.to !== victim &&
      (targetSet.has(pair.from) || targetSet.has(pair.to)) &&
      !knownPairs.has(key(pair.from, pair.to))
  )
  const requested = [...pairs.filter(leads), ...missingLinks].flatMap(endpointDays)
  if (inquiry && !w) {
    const outgoing = pairs.filter(
      (pair) =>
        pair.from !== victim && pair.to !== victim && !terminal(pair.from) && exchanges.has(pair.to)
    )
    for (const date of arrivalDays(rows, outgoing)) requested.push(date)
  }
  const dates = requested.slice(0, maxPairDays)
  const cache = new Map<string, Payment[] | undefined>()
  const sweepPages = new Map<string, Facts>()
  function rememberSweepPage(slot: Slot, facts: Facts) {
    if (sweeps.has(key(slot.from, slot.to))) sweepPages.set(slotKey(slot), facts)
  }
  const assetScope = assetCheck(
    selected.asset_contract,
    rows
      .filter((r) => r.movement_kind === 'erc20' && r.asset_contract === selected.asset_contract)
      .map((r) => tokenPosition(network, r.tx_id, r.event_index, r.edge_index))
  )
  if (inquiry)
    await loadPairs(paymentSource(network, inquiry), dates, cache, rememberSweepPage, assetScope)
  const localDays: Slot[] = []
  // Reopen the original full pair page, including different assets that
  // are intentionally absent from the forward trail. Read the cache only.
  if (local.checkedRead)
    for (const [id, sweep] of sweeps) {
      const { from_address: from, to_address: to } = contacts.get(id)!
      for (const at of [sweep.first, sweep.last])
        if (!w || (at >= w.start && at < w.endExclusive))
          localDays.push({ from, to, day: dayOf(at), requiredTimes: [at] })
    }
  for (const pair of pairs) {
    if (localDays.length >= 1000) break
    localDays.push(...endpointDays(pair))
  }
  await loadPairs(paymentSource(network, local), localDays, cache, rememberSweepPage, assetScope)

  const related = decideContactEvidence({
    assetScope,
    window: w,
    prior,
    rows,
    network,
    history: [...history, ...prior],
    selected,
    contacts,
    sweeps,
    sweepPages,
    rawLinks,
    conflicts,
    exchanges,
    seen,
    clipped,
    limited,
    eligible: eligible.filter((a) => !terminal(a)),
    wallets,
    walletSet,
    requested,
    dates,
    cache,
    incompleteSweeps,
    inquiry: Boolean(inquiry),
    todo,
  })
  if (reviews.length) related.shared_follow_up = reviews
  return { related, conflicts }
}

type ContactEvidence = {
  assetScope: AssetCheck
  window?: EvidenceReader['receiptWindow']
  prior: ReadonlySet<Payment>
  rows: PaymentRow[]
  network: PaymentNetwork
  history: Payment[]
  selected: PaymentRow
  contacts: ReadonlyMap<string, Contact>
  sweeps: ReadonlyMap<string, Sweep>
  sweepPages: ReadonlyMap<string, Facts>
  rawLinks: ReadonlyMap<string, Link>
  conflicts: ReadonlySet<string>
  exchanges: ReadonlyMap<string, ExchangeContact>
  wallets: ReadonlyMap<string, TrailWallet>
  seen: ReadonlySet<string>
  clipped: ReadonlySet<string>
  limited: ReadonlySet<string>
  eligible: string[]
  walletSet: ReadonlySet<string>
  requested: Slot[]
  dates: Slot[]
  cache: ReadonlyMap<string, Payment[] | undefined>
  incompleteSweeps: number
  inquiry: boolean
  todo: string[]
}

// The receipt decoder can omit a transfer it cannot interpret. A second
// row on the original page still prevents a unique payment match.
function uniqueSweepFact(network: PaymentNetwork, facts: Facts | undefined, r: Receipt) {
  const raw = facts?.filter((f) => f.block_timestamp === r.block_timestamp)
  if (raw?.length !== 1) return false
  const [f] = raw
  if (
    f.from_address !== r.from_address ||
    f.to_address !== r.to_address ||
    f.block_height !== r.block_height ||
    f.tx_id !== (r.evm_tx_hash ?? r.tx_id) ||
    f.event_index !== r.event_index ||
    f.asset_contract !== r.asset_contract ||
    f.decimals !== r.decimals ||
    f.raw_amount !== r.raw_amount
  )
    return false
  if (network === 'bittensor') return f.edge_index === r.edge_index
  // The graph uses edge zero for these transfers. A receipt splits the
  // same event into token, root value and internal call positions.
  return (
    f.edge_index === 0 &&
    r.edge_index <= 2 &&
    f.kind === ['token', 'native', 'internal'][r.edge_index]
  )
}

// A sweep count describes an interval. Only its observed endpoints can
// identify a receipt, and two payments at one endpoint leave it unresolved.
function sweepProofs(
  input: ContactEvidence,
  conflicts: ReadonlySet<string>,
  receipts: ReadonlyMap<string, Receipt>
) {
  const candidates = new Map<string, Map<number, Receipt | null>>()
  for (const [id, r] of receipts) {
    const { from_address: from, to_address: to, block_timestamp: at } = r
    const pair = key(from, to)
    const sweep = input.sweeps.get(pair)
    const contact = input.contacts.get(pair)
    if (!sweep || !contact || (at !== sweep.first && at !== sweep.last)) continue
    if (at < contact.first_seen_timestamp || at > contact.last_seen_timestamp) continue
    if (r.block_height !== (at === sweep.first ? sweep.firstHeight : sweep.lastHeight)) continue
    const slot = slotKey({ from, to, day: dayOf(at), requiredTimes: [] })
    if (!uniqueSweepFact(input.network, input.sweepPages.get(slot), r)) continue
    const day = input.cache.get(slot)
    const matches = day?.filter((p) => p.time === at)
    if (
      matches?.length !== 1 ||
      matches[0].proof !== r.proof ||
      matches[0].incomplete ||
      matches[0].ambiguous ||
      matches[0].asset.contract !== r.asset_contract ||
      matches[0].raw !== r.raw_amount
    )
      continue
    const w = input.window
    if (w && (at < w.start || at >= w.endExclusive || r.block_height > w.finalHeight)) continue
    const source = input.exchanges.get(from)
    const target = input.exchanges.get(to)
    if (
      source?.role !== 'deposit' ||
      target?.role !== 'hot_wallet' ||
      !source.name?.trim() ||
      source.name !== target.name ||
      conflicts.has(pair) ||
      conflicts.has(from) ||
      conflicts.has(to)
    )
      continue
    const times = candidates.get(pair) ?? new Map<number, Receipt | null>()
    times.set(at, times.has(at) || conflicts.has(id) ? null : r)
    candidates.set(pair, times)
  }
  const proofs = new Map<string, string[]>()
  for (const [pair, times] of candidates) {
    const { raw, count } = input.sweeps.get(pair)!
    const rows = [...times.values()].filter((r): r is Receipt => r !== null)
    const remaining = raw - rows.reduce((sum, r) => sum + BigInt(r.raw_amount), 0n)
    if (rows.length === count ? remaining === 0n : remaining >= BigInt(count - rows.length))
      proofs.set(pair, rows.map((r) => r.proof).sort())
  }
  return proofs
}

// The evidence decision has no access to the reader or case store.
function decideContactEvidence(input: ContactEvidence): RelatedEvidence {
  const {
    rows,
    network,
    history,
    selected,
    contacts,
    rawLinks,
    exchanges,
    seen,
    clipped,
    limited,
    eligible,
    walletSet,
    requested,
    dates,
    cache,
    incompleteSweeps,
    inquiry,
    todo,
  } = input
  const conflicts = new Set(input.conflicts)
  const terminal = (address: string) => exchanges.has(address) || conflicts.has(address)
  const receipts = new Map<string, Receipt>()
  const outside = new Map<string, Set<string>>()
  const otherFacts = new Map<string, Set<string>>()
  const zeroOnly = new Set<string>()
  const recipient = selected.to_address
  const recipientPairs: (Payment[] | undefined)[] = []
  // A contact can use a different token. Preserve its checked positions
  // separately. An unchecked day, uncertain row or scale conflict leaves
  // the contact open. These proofs can never authorize a lead or a debit.
  if (input.window && network !== 'bittensor') {
    for (const [id, pair] of rawLinks) {
      const positions = new Set<string>()
      const facts = new Set<string>()
      let nonMoving = false
      const verified: Payment[] = []
      let sameAsset = false
      const complete = slots(pair, undefined, input.window).every((s) => {
        const payments = cache.get(slotKey(s))
        const other = input.assetScope.other.get(slotKey(s))
        if (!coversEndpoints(s, payments, other)) return false
        for (const row of other ?? []) {
          if (row.time < pair.first || row.time > pair.last || facts.has(row.position)) return false
          if (row.zero) nonMoving = true
          else facts.add(row.position)
        }
        for (const p of payments) {
          if (
            p.ambiguous ||
            p.incomplete ||
            !p.version ||
            p.asset.rawUnits ||
            p.asset.network !== network ||
            p.time < pair.first ||
            p.time > pair.last ||
            p.from !== pair.from ||
            p.to !== pair.to ||
            p.key[0] !== network
          )
            return false
          verified.push(p)
          if (p.asset.contract === selected.asset_contract) {
            if (p.asset.decimals !== selected.decimals) return false
            sameAsset = true
          } else positions.add(p.proof)
        }
        return true
      })
      if (pair.to === recipient || pair.from === recipient)
        recipientPairs.push(complete ? verified : undefined)
      if (complete && !sameAsset && positions.size) outside.set(id, positions)
      if (complete && !sameAsset && facts.size) otherFacts.set(id, facts)
      if (complete && nonMoving && !verified.length && !facts.size && !input.sweeps.has(id))
        zeroOnly.add(id)
    }
  }
  const forwardIds = new Set<string>()
  for (const row of rows) {
    forwardIds.add(coordinate(row))
    receipts.set(coordinate(row), receipt.parse(row))
  }
  let missingDays = 0
  for (const s of dates) {
    const checked = cache.get(slotKey(s))
    if (!coversEndpoints(s, checked, input.assetScope.other.get(slotKey(s)))) missingDays++
  }
  const complete = directions.every(
    (side) =>
      seen.has(key(recipient, side)) &&
      !limited.has(key(recipient, side)) &&
      !clipped.has(key(recipient, side))
  )
  const funding =
    input.window && complete && !terminal(recipient) && !conflicts.size
      ? handoffFunding(selected, rows, recipientPairs, input.window)
      : undefined
  // Include checked intermediate days, even if a pair spans a long interval.
  for (const payments of [history, ...cache.values()]) {
    for (const p of payments ?? []) {
      const pair = rawLinks.get(key(p.from, p.to))
      if (
        (pair ? p.time < pair.first || p.time > pair.last : !input.prior.has(p)) ||
        p.ambiguous ||
        p.incomplete ||
        (p !== funding &&
          (p.asset.contract !== selected.asset_contract ||
            p.asset.decimals !== selected.decimals)) ||
        p.asset.rawUnits ||
        p.asset.network !== network
      )
        continue
      const checked = receipt.parse(displayedPayment('observed', p, p.block, p.time))
      const id = coordinate(checked)
      const prior = receipts.get(id)
      if (
        prior &&
        (prior.from_address !== p.from ||
          prior.to_address !== p.to ||
          prior.raw_amount !== p.raw ||
          prior.block_timestamp !== p.time ||
          prior.block_height !== p.block ||
          prior.block_hash !== checked.block_hash ||
          prior.tx_position !== checked.tx_position ||
          prior.evm_tx_hash !== checked.evm_tx_hash)
      ) {
        conflicts.add(id)
        if (!forwardIds.has(id)) receipts.delete(id)
      } else if (!conflicts.has(id) && !prior) receipts.set(id, checked)
    }
  }
  const counts = new Map<string, number>()
  const extra: Receipt[] = []
  for (const [id, r] of receipts) {
    const pair = key(r.from_address, r.to_address)
    const link = contacts.get(pair)
    if (
      link &&
      r.block_timestamp >= link.first_seen_timestamp &&
      r.block_timestamp <= link.last_seen_timestamp
    )
      counts.set(pair, (counts.get(pair) ?? 0) + 1)
    if (!forwardIds.has(id)) extra.push(r)
  }
  const proofs = sweepProofs(input, conflicts, receipts)
  const ordered: TrailLink[] = [...contacts]
    .filter(([id]) => !zeroOnly.has(id) || counts.has(id))
    .map(([id, c]) => ({
      ...c,
      receipts: counts.get(id) ?? 0,
      ...(input.sweeps.has(id) && { sweep_receipts: proofs.get(id) ?? [] }),
      ...(outside.has(id) &&
        !counts.has(id) && { other_asset_proofs: [...outside.get(id)!].sort() }),
      ...(otherFacts.has(id) &&
        !counts.has(id) && { other_asset_facts: [...otherFacts.get(id)!].sort() }),
      from_exchange: exchanges.get(c.from_address),
      to_exchange: exchanges.get(c.to_address),
      from_service: otherService(input.wallets.get(c.from_address)),
      to_service: otherService(input.wallets.get(c.to_address)),
    }))
  const isLead = (c: TrailLink) => Boolean(c.from_exchange || c.to_exchange)
  ordered.sort(
    (a, b) =>
      Number(isLead(b)) - Number(isLead(a)) ||
      a.first_seen_timestamp - b.first_seen_timestamp ||
      (key(a.from_address, a.to_address) < key(b.from_address, b.to_address) ? -1 : 1)
  )
  extra.sort(
    (a, b) => a.block_timestamp - b.block_timestamp || (coordinate(a) < coordinate(b) ? -1 : 1)
  )
  const inspectable = eligible.filter((a) => !terminal(a))
  const missing = (a: string) => directions.filter((side) => !seen.has(key(a, side))).length
  const checked = inspectable.filter(
    (a) => missing(a) === 0 && !directions.some((side) => clipped.has(key(a, side)))
  )
  return {
    wallets: walletSet.size,
    total_links: ordered.length,
    total_extra_receipts: extra.length,
    links_without_receipts: ordered.filter(
      (c) => c.receipts === 0 && !c.other_asset_proofs?.length && !c.other_asset_facts?.length
    ).length,
    exchange_links: ordered.filter(isLead).length,
    links: ordered,
    extra_receipts: extra,
    inspection_requested: inquiry,
    checked_wallets: checked.length,
    unchecked_wallets: inspectable.length - checked.length,
    omitted_wallets: Math.max(0, todo.length - maxWallets),
    missing_directions: inspectable.reduce((total, a) => total + missing(a), 0),
    clipped_directions: limited.size,
    receipt_days_missing: missingDays,
    receipt_days_omitted: Math.max(0, requested.length - maxPairDays),
    incomplete_sweeps: incompleteSweeps,
    conflicts: conflicts.size,
  }
}
