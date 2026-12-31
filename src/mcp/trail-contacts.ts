import type { PaymentNetwork } from '../investigation/payments/networks.js'
import type { NativeWallet } from '../investigation/payments/native-trail.js'
import { EXCHANGE_ROLES } from './graph-schema.js'
import { depositSweptQuery, SWEPT_LIMIT } from './exchange-deposit-check.js'
import {
  checkedProfile,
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

// Ordinary names, inferred roles and counterparties of a service confer no label.
function exchange(w: NativeWallet): ExchangeContact | undefined {
  const role =
    EXCHANGE_ROLES.find((r) => w.roles.includes(r)) ??
    (w.roles.includes('exchange') ? 'exchange' : undefined)
  if (role) return { role, ...(w.name ? { name: w.name } : {}) }
}

async function groups(reader: EvidenceReader, network: PaymentNetwork, queries: Query[]) {
  const answers = new Map<string, Facts>()
  for (let i = 0; i < queries.length; i += 10) {
    const group = await read(reader, queries.slice(i, i + 10), network)
    for (const [id, rows] of group) answers.set(id, rows)
  }
  return answers
}

// Only the optional inquiry reader may make new queries. The forward trace
// supplies the anchors. An inquiry cannot recursively recruit new anchors.
export async function trailContacts(
  rows: PaymentRow[],
  network: PaymentNetwork,
  history: Payment[],
  local: EvidenceReader,
  inquiry?: EvidenceReader
): Promise<RelatedEvidence | undefined> {
  const selected = rows.find((row) => row.part === 'selected')
  if (!selected) return
  const victim = selected.from_address
  const anchors = [...new Set(rows.map((p) => p.to_address).filter((a) => a !== victim))]
  const walletSet = new Set([victim, ...anchors])
  const profiles = new Map<string, NativeWallet>()
  const exchanges = new Map<string, ExchangeContact>()
  const conflicts = new Set<string>()
  const contacts = new Map<string, Contact>()
  const seen = new Set<string>()
  const clipped = new Set<string>()
  const limited = new Set<string>()
  const rawLinks = new Map<string, Link>()
  const blocked = new Set<string>()
  function mark(address: string, info: NativeWallet) {
    const role = exchange(info)
    if (!role) return
    const prior = exchanges.get(address)
    if (EXCHANGE_ROLES.filter((r) => info.roles.includes(r)).length > 1) {
      conflicts.add(address)
      blocked.add(address)
      exchanges.delete(address)
      return
    }
    if (
      prior &&
      ((prior.name && role.name && prior.name !== role.name) ||
        (prior.role !== role.role && prior.role !== 'exchange' && role.role !== 'exchange'))
    ) {
      conflicts.add(address)
      blocked.add(address)
      exchanges.delete(address)
    } else if (!conflicts.has(address)) {
      exchanges.set(address, {
        role: prior && role.role === 'exchange' ? prior.role : role.role,
        name: role.name ?? prior?.name,
      })
    }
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
        profiles.set(address, profile)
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
        query: links(a, direction, undefined, onlyExchanges),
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
        const peer = direction === 'out' ? pair.to : pair.from
        mark(peer, pair.peer)
        if (!onlyExchanges || exchanges.has(peer)) verified.push({ a, pair })
      }
    }
    for (const { a, pair } of verified) if (!terminal(a)) include(pair)
  }

  await checkProfiles(local, anchors)
  await checkDirections(local, anchors, false)
  // Prefer one-hop counterparties that forward-only discovery cannot visit.
  const forward = new Set(anchors)
  const eligible = [...walletSet]
    .filter((a) => a !== victim && !terminal(a))
    .sort((a, b) => Number(forward.has(a)) - Number(forward.has(b)) || (a < b ? -1 : a > b ? 1 : 0))
  const needDirection = (a: string) =>
    directions.some((side) => !seen.has(key(a, side)) || clipped.has(key(a, side)))
  const todo = eligible.filter(needDirection)
  const targets = todo.slice(0, maxWallets)
  if (inquiry) {
    await checkProfiles(inquiry, targets)
    await checkDirections(inquiry, targets, true)
  }

  // A transfer can be known even when its topology read was interrupted.
  for (const row of rows) {
    const { from_address: from, to_address: to, block_timestamp: at } = row
    const id = key(from, to)
    const contact = contacts.get(id)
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
        query: depositSweptQuery(a),
        needsEcho: () => true,
      }))
    )
    for (const [i, from] of limited.entries()) {
      const result = swept.get('sweep' + i)
      if (!result || result.length >= SWEPT_LIMIT) continue
      let complete = true
      for (const fact of result) {
        const {
          hot_wallet: to,
          first_seen_timestamp: first,
          last_seen_timestamp: last,
          sweep_count: count,
        } = fact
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
        const id = key(from, to)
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
        })
      }
      if (complete) incompleteSweeps--
    }
  }
  const pairs = [...rawLinks.values()].sort(
    (a, b) => a.first - b.first || (key(a.from, a.to) < key(b.from, b.to) ? -1 : 1)
  )
  const endpointDays = (pair: Link) =>
    [...new Set([dayOf(pair.first), dayOf(pair.last)])].map((date) => slots(pair, date)[0])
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
  const dates = requested.slice(0, maxPairDays)
  const cache = new Map<string, Payment[] | undefined>()
  if (inquiry) await loadPairs(paymentSource(network, inquiry), dates, cache)
  const localDays: Slot[] = []
  for (const pair of pairs) {
    if (localDays.length >= 1000) break
    localDays.push(...endpointDays(pair))
  }
  await loadPairs(paymentSource(network, local), localDays, cache)

  return decideContactEvidence({
    rows,
    network,
    history,
    selected,
    contacts,
    rawLinks,
    conflicts,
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
    inquiry: Boolean(inquiry),
    todo,
  })
}

type ContactEvidence = {
  rows: PaymentRow[]
  network: PaymentNetwork
  history: Payment[]
  selected: PaymentRow
  contacts: ReadonlyMap<string, Contact>
  rawLinks: ReadonlyMap<string, Link>
  conflicts: ReadonlySet<string>
  exchanges: ReadonlyMap<string, ExchangeContact>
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
  const forwardIds = new Set<string>()
  for (const row of rows) {
    forwardIds.add(coordinate(row))
    receipts.set(coordinate(row), receipt.parse(row))
  }
  let missingDays = 0
  for (const s of dates) {
    const checked = cache.get(slotKey(s))
    if (!checked || !s.requiredTimes.every((at) => checked.some((p) => p.time === at)))
      missingDays++
  }
  // Include checked intermediate days, even if a pair spans a long interval.
  for (const payments of [history, ...cache.values()]) {
    for (const p of payments ?? []) {
      const pair = rawLinks.get(key(p.from, p.to))
      if (
        !pair ||
        p.time < pair.first ||
        p.time > pair.last ||
        p.ambiguous ||
        p.incomplete ||
        p.asset.contract !== selected.asset_contract ||
        p.asset.decimals !== selected.decimals ||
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
    counts.set(pair, (counts.get(pair) ?? 0) + 1)
    if (!forwardIds.has(id)) extra.push(r)
  }
  const ordered: TrailLink[] = [...contacts].map(([id, c]) => ({
    ...c,
    receipts: counts.get(id) ?? 0,
    from_exchange: exchanges.get(c.from_address),
    to_exchange: exchanges.get(c.to_address),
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
    links_without_receipts: ordered.filter((c) => c.receipts === 0).length,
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
