import { beforeEnd, type ReceiptWindow } from './receipt-window.js'
import {
  assetCheck,
  conflictingSlots,
  tokenPosition,
  pairAssets,
  type AssetCheck,
  type OtherAsset,
} from './pair-assets.js'
import { incomingIssuances } from './incoming-issuances.js'
import { receipt } from './bridge-reader.js'
import { zeroTokenLog } from './evm-payments.js'
import { addProtocolPairs, protocolContacts } from './protocol-contacts.js'
import { createHash } from 'node:crypto'
import {
  isEvmNetwork,
  paymentNetworks,
  type PaymentNetwork,
  observedMovements,
} from '../investigation/payments/index.js'
import {
  decidePaymentTrail,
  nativeTransferKey,
  type NativeTransfer,
  type RootStake,
} from '../investigation/payments/native-trail.js'
import {
  account,
  comparePayments,
  positionOf,
  sameAsset,
  uniquePayments,
  displayedPayment,
  observedInput,
  type Payment,
} from './payment-evidence.js'
import type { PaymentSource } from './payment-source.js'
import { pairLimit, pairQuery, read } from './payment-graph.js'
import type { RootHistory } from './payment-graph.js'
import { exchangeRoleRead } from './graph-schema.js'
import { exchangeRole, mergeWallet, sharedWallet, type TrailWallet } from './trail-wallet.js'
import type { PaymentRow } from './result/payments.js'

// Topology can identify a contact. Only a checked transfer can carry an amount.
type Fact = Record<string, unknown>
export type Direction = 'in' | 'out'
export type Slot = { from: string; to: string; day: string; requiredTimes: number[] }
export type Link = {
  from: string
  to: string
  first: number
  last: number
  count?: number
  peer: TrailWallet
}
export const dayMs = 86_400_000
export const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10)
export const maxLinks = 60
const batchSize = 10
// Bound counterparties and calendar days separately. A sparse pair
// can have a long history while the wallet has very few neighbours.
const maxWalletDays = 720
export const maxReads = 1000
export const validTime = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n < 253402300800000
export function links(
  address: string,
  direction: Direction,
  day?: string,
  exchangesOnly = false,
  window?: ReceiptWindow,
  firstAtLeast?: number,
  relation: 'FLOWED_TO' | 'TRANSFERRED' = 'FLOWED_TO'
) {
  const anchor = '(a:Address {address:"' + address + '"})'
  const out = direction === 'out'
  const edge = '-[f:' + relation + ']->'
  const pattern = out ? anchor + edge + '(b:Address)' : '(b:Address)' + edge + anchor
  const start = day ? Date.parse(day) : 0
  const filter = window
    ? ' WHERE f.first_seen_timestamp < ' +
      Math.min(day ? start + dayMs : Infinity, window.endExclusive) +
      ' AND f.last_seen_timestamp >= ' +
      Math.max(start, window.start) +
      (exchangesOnly
        ? ' AND (b.is_exchange IS NOT NULL OR ' + exchangeRoleRead('b') + ' IS NOT NULL)'
        : '')
    : day
      ? ' WHERE f.first_seen_timestamp < ' +
        (start + dayMs) +
        ' AND f.last_seen_timestamp >= ' +
        start
      : exchangesOnly
        ? ' WHERE b.is_exchange IS NOT NULL OR ' + exchangeRoleRead('b') + ' IS NOT NULL'
        : ''
  return (
    'USE topology MATCH ' +
    pattern +
    filter +
    (relation === 'TRANSFERRED' ? (filter ? ' AND ' : ' WHERE ') + 'b:Contract' : '') +
    (firstAtLeast === undefined ? '' : ' AND f.first_seen_timestamp >= ' + firstAtLeast) +
    ' RETURN a.address AS anchor, b.address AS peer, f.first_seen_timestamp AS first_seen_timestamp, ' +
    'f.last_seen_timestamp AS last_seen_timestamp, f.tx_count AS tx_count, b.identity AS identity, b.identity_name AS name, ' +
    'b.address_roles AS roles, b.is_exchange AS is_exchange, ' +
    exchangeRoleRead('b') +
    ' AS exchange_role, ' +
    'labels(b) AS marks ORDER BY first_seen_timestamp, peer LIMIT ' +
    (maxLinks + 1)
  )
}
export function profileQuery(address: string) {
  return (
    'USE topology MATCH (a:Address {address:"' +
    address +
    '"}) RETURN a.address AS address, a.identity AS identity, a.identity_name AS name, a.address_roles AS roles, a.is_exchange AS is_exchange, ' +
    exchangeRoleRead('a') +
    ' AS exchange_role, labels(a) AS marks LIMIT 1'
  )
}

export function checkedProfile(address: string, rows?: Fact[]) {
  if (rows?.length !== 1 || rows[0].address !== address) return
  const row = rows[0]
  if (
    !Array.isArray(row.roles) &&
    !Array.isArray(row.marks) &&
    !row.exchange_role &&
    !row.is_exchange
  )
    return
  if (
    [row.roles, row.marks].some(
      (words) =>
        words != null && (!Array.isArray(words) || !words.every((word) => typeof word === 'string'))
    ) ||
    (row.is_exchange != null && typeof row.is_exchange !== 'boolean') ||
    (row.exchange_role != null && typeof row.exchange_role !== 'string')
  )
    return
  return wallet(row)
}

function wallet(row: Fact): TrailWallet {
  const words = [
    row.identity,
    row.exchange_role,
    ...(Array.isArray(row.roles) ? row.roles : []),
    ...(Array.isArray(row.marks) ? row.marks : []),
  ]
  const roles = words
    .filter((s): s is string => typeof s === 'string')
    .map((s) => s.toLowerCase().replace(/^exchange_/, ''))
  if (row.is_exchange === true) roles.push('exchange')
  const name =
    typeof row.name === 'string' && /^[\p{L}\p{N} ._()&-]{1,100}$/u.test(row.name)
      ? row.name
      : undefined
  return mergeWallet(undefined, { roles, name })
}
export function link(
  row: Fact,
  address: string,
  direction: Direction,
  network: PaymentNetwork
): Link | undefined {
  const { peer, anchor, first_seen_timestamp: first, last_seen_timestamp: last } = row
  if (
    anchor !== address ||
    !account(peer, network) ||
    !validTime(first) ||
    !validTime(last) ||
    first > last
  )
    return
  const [from, to] = direction === 'out' ? [address, peer] : [peer, address]
  const count = row.tx_count
  if (count != null && (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1))
    return
  return { from, to, first, last, count: count ?? undefined, peer: wallet(row) }
}
export const slotKey = (s: Slot) => JSON.stringify([s.from, s.to, s.day])

function activePeers(
  address: string,
  network: PaymentNetwork,
  w: ReceiptWindow,
  direction: Direction,
  rows: Fact[],
  newOnly = false
) {
  if (rows.length > maxLinks + 1) return
  const peers = new Set<string>()
  const active = new Set<string>()
  let previous: Link | undefined
  for (const row of rows) {
    const pair = link(row, address, direction, network)
    if (!pair || pair.to === pair.from || pair.first >= w.endExclusive || pair.last < w.start)
      return
    if (newOnly && pair.first < w.start) return
    const peer = direction === 'out' ? pair.to : pair.from
    if (peers.has(peer)) return
    if (previous && isEvmNetwork(network)) {
      const lastPeer = direction === 'out' ? previous.to : previous.from
      if (pair.first < previous.first || (pair.first === previous.first && peer <= lastPeer)) return
    }
    previous = pair
    peers.add(peer)
    if (pair.first >= w.start || pair.last < w.endExclusive) active.add(peer)
  }
  return active
}

// This is an observed boundary, never the identity of a service. A busy
// source, a missing direction or an invalid page cannot establish one.
export async function sharedActivity(
  address: string,
  network: PaymentNetwork,
  reader: PaymentSource['reader'],
  incoming?: Fact[],
  outgoing?: Fact[]
) {
  const w = reader.receiptWindow
  if (!w || !incoming || outgoing?.length !== maxLinks + 1) return false
  if (network !== 'bittensor' && incoming.length !== maxLinks + 1) return false
  const pending = new Map<Direction, Set<string>>()
  for (const [direction, rows] of [
    ['in', incoming],
    ['out', outgoing],
  ] as const) {
    const active = activePeers(address, network, w, direction, rows)
    if (!active) return false
    if (active.size < 2) pending.set(direction, active)
  }
  if (!pending.size) return true
  if (!isEvmNetwork(network)) return false
  // The oldest contacts may span the whole window without a payment in
  // it. Ask only for peers first seen inside it, without following them.
  const pages = await read(
    reader,
    [...pending.keys()].map((direction) => ({
      id: 'active' + direction,
      query: links(address, direction, undefined, false, w, w.start),
    })),
    network
  )
  for (const [direction, prior] of pending) {
    const rows = pages.get('active' + direction)
    const peers = rows && activePeers(address, network, w, direction, rows, true)
    if (!peers || new Set([...prior, ...peers]).size < 2) return false
  }
  return true
}
export function slots(pair: Link, day?: string, window?: ReceiptWindow): Slot[] {
  const { from, to, first, last } = pair
  const left = window ? Math.max(first, window.start) : first
  const right = window ? Math.min(last, window.endExclusive - 1) : last
  if (left > right) return []
  const slot = (date: string): Slot => ({
    from,
    to,
    day: date,
    requiredTimes: [first, last].filter(
      (time) => dayOf(time) === date && (!window || beforeEnd(window, time))
    ),
  })
  if (day) return window && (day < dayOf(left) || day > dayOf(right)) ? [] : [slot(day)]
  if (pair.count === 2 && dayOf(first) !== dayOf(last))
    return [first, last].filter((t) => !window || beforeEnd(window, t)).map((t) => slot(dayOf(t)))
  const list: Slot[] = []
  for (
    let at = Math.floor(left / dayMs) * dayMs;
    at <= right && list.length <= maxReads;
    at += dayMs
  )
    list.push(slot(dayOf(at)))
  return list
}
export function coversEndpoints(
  request: Slot,
  rows?: Payment[],
  other?: OtherAsset[]
): rows is Payment[] {
  return (
    !!rows &&
    request.requiredTimes.every(
      (time) => rows.some((p) => p.time === time) || other?.some((p) => p.time === time)
    )
  )
}
export async function loadPairs(
  source: PaymentSource,
  requests: Slot[],
  cache: Map<string, Payment[] | undefined>,
  observe?: (slot: Slot, rows: Fact[]) => void,
  scope?: AssetCheck
) {
  const { network, reader } = source
  const window =
    scope?.contract && (network === 'ethereum' || network === 'robinhood')
      ? reader.receiptWindow
      : undefined
  const distinct = new Map(requests.map((s) => [slotKey(s), s]))
  const todo = [...distinct.values()]
    .filter((s) => !cache.has(slotKey(s)))
    .slice(0, maxReads - cache.size)
  for (let i = 0; i < todo.length; i += batchSize) {
    const group = todo.slice(i, i + batchSize)
    const answer = await read(
      reader,
      group.map((s, j) => ({ id: 'pair' + j, query: pairQuery(s, s.day, isEvmNetwork(network)) })),
      network
    )
    for (const [j, s] of group.entries()) {
      const rows = answer.get('pair' + j)
      const zeros = new Set<Record<string, unknown>>()
      if (rows && rows.length < pairLimit && window && isEvmNetwork(network)) {
        for (const row of rows) {
          if (
            row.kind !== 'token' ||
            row.asset_contract !== scope?.contract ||
            row.raw_amount !== '0' ||
            typeof row.tx_id !== 'string' ||
            !/^0x[0-9a-f]{64}$/.test(row.tx_id)
          )
            continue
          const point = await receipt(reader, network, row.tx_id)
          if (
            point &&
            zeroTokenLog(point, row) &&
            (point.block !== window.finalHeight || point.version === window.finalHash)
          )
            zeros.add(row)
        }
      }
      const invalidZero =
        !!window &&
        rows?.some(
          (row) =>
            row.kind === 'token' &&
            row.asset_contract === scope?.contract &&
            row.raw_amount === '0' &&
            !zeros.has(row)
        )
      const subset =
        rows && rows.length < pairLimit && !invalidZero
          ? window && scope?.contract
            ? pairAssets(network, window, s, scope.contract, rows, zeros)
            : { relevant: rows, other: [] }
          : undefined
      const checked = subset && (await source.pair(subset.relevant, s.from, s.to, s.day))
      const key = slotKey(s)
      if (checked && subset && scope && window) {
        const conflicts = conflictingSlots(scope, key, checked, subset.other)
        if (conflicts.size) {
          for (const prior of conflicts) cache.set(prior, undefined)
          cache.set(key, undefined)
          continue
        }
        if (subset.other.length) scope.other.set(key, subset.other)
      }
      if (checked && rows) observe?.(s, rows)
      cache.set(key, checked)
    }
  }
}

export type Participant = { victim?: string; scammer?: string; day?: string }
export function fits(p: Payment, subject: Participant) {
  return (
    (!subject.victim || p.from === subject.victim) &&
    (!subject.scammer || p.to === subject.scammer) &&
    (!subject.day || dayOf(p.time) === subject.day)
  )
}
export async function participantPayments(subject: Participant, provider: PaymentSource) {
  const address = subject.victim ?? subject.scammer
  if (!address) return
  return addressPayments(provider, address, subject.victim ? 'out' : 'in', {
    day: subject.day,
    recipient: subject.scammer,
  })
}

// The address and direction describe a lookup, without assigning a role to its owner.
export async function addressPayments(
  provider: PaymentSource,
  address: string,
  direction: Direction,
  {
    day,
    recipient,
    scope,
    pools,
  }: { day?: string; recipient?: string; scope?: AssetCheck; pools?: ReadonlySet<string> } = {}
) {
  const { reader, network } = provider
  if (await reader.unavailable?.()) return
  const queries = [
    { id: 'participant', query: links(address, direction, day, false, reader.receiptWindow) },
  ]
  // FLOWED_TO can omit contract calls. On a dated EVM wallet search,
  // use the per-asset links to locate those pairs too. Neither graph
  // supplies the payment amount or a bridge match.
  if (day && !scope && (network === 'ethereum' || network === 'robinhood'))
    queries.push({
      id: 'contracts',
      query: links(address, direction, day, false, reader.receiptWindow, undefined, 'TRANSFERRED'),
    })
  const results = await read(reader, queries, network)
  const requests: Slot[] = []
  for (const { id } of queries) {
    const source = results.get(id)
    if (!source || source.length > maxLinks) return
    for (const row of source) {
      const pair = link(row, address, direction, network)
      if (!pair) return
      if (recipient && pair.to !== recipient) continue
      requests.push(...slots(pair, day, reader.receiptWindow))
      if (requests.length > maxWalletDays) return
    }
  }
  const contacts = await protocolContacts(network, reader)
  if (direction === 'in' && scope?.contract && reader.receiptWindow)
    for (const peer of pools ?? [])
      if (!contacts.has(peer))
        contacts.set(peer, { address: peer, role: 'service', direction: 'in' })
  if (
    !addProtocolPairs(requests, contacts, reader, address, direction, day, recipient) ||
    requests.length > maxWalletDays
  )
    return
  const cache = new Map<string, Payment[] | undefined>()
  // An issuance fixes the token contract. Other token positions can
  // explain a contact timestamp but must never become mint payments.
  // A standalone address search still needs every asset.
  await loadPairs(provider, requests, cache, undefined, scope)
  const payments = new Map<string, Payment[]>()
  for (const request of requests) {
    const key = slotKey(request)
    const group = cache.get(key)
    // Both layers may name the same pair. Check every time bound and
    // count its verified payments only once.
    if (!coversEndpoints(request, group, scope?.other.get(key))) return
    payments.set(
      key,
      group.filter(
        (p) =>
          (direction === 'out' ? p.from : p.to) === address &&
          (!day || dayOf(p.time) === day) &&
          (!recipient || p.to === recipient)
      )
    )
  }
  const candidates = [...payments.values()].flat()
  if (candidates.length > 200) return
  return uniquePayments(candidates)
}

function movement(p: Payment): NativeTransfer {
  return {
    from: p.from,
    to: p.to,
    raw: p.raw,
    time: p.time,
    block: p.block,
    position: positionOf(p),
    transaction: p.key[1],
    event: p.key[2],
    edge: p.key[3],
  }
}
function exchangeService(w?: TrailWallet) {
  const role = exchangeRole(w)
  return Boolean(role && role !== 'deposit')
}

// SubnetTrade only records pools. Root principal is a different ledger
// and must be read in raw rao from the host's verified native history.
function checkedRootHistory(
  history: RootHistory | undefined,
  owner: string,
  height: number,
  until: number
): RootStake[] | undefined {
  if (
    !history ||
    history.network !== 'bittensor' ||
    history.owner !== owner ||
    history.complete !== true ||
    history.through !== height ||
    typeof history.revision !== 'string' ||
    !history.revision.trim() ||
    !Array.isArray(history.changes) ||
    history.changes.length > maxReads
  )
    return
  const positions = new Set<string>()
  const rows: RootStake[] = []
  for (const change of history.changes) {
    if (!change || change.owner !== owner || change.netuid !== 0) return
    const { block, position, event, time, hotkey, side, raw } = change
    const key = [block, position, event].join('.')
    if (
      positions.has(key) ||
      !account(hotkey) ||
      !validTime(time) ||
      time > until ||
      block > height ||
      ![block, position, event].every((n) => Number.isSafeInteger(n) && n >= 0) ||
      (side !== 'stake' && side !== 'unstake') ||
      typeof raw !== 'string' ||
      !/^[1-9]\d{0,19}$/.test(raw) ||
      BigInt(raw) > 18446744073709551615n
    )
      return
    positions.add(key)
    rows.push({ owner, hotkey, block, position, event, time, side, raw })
  }
  rows.sort((a, b) => a.block - b.block || a.position - b.position || a.event - b.event)
  return rows
}

export async function coveredHead(
  { reader, network }: PaymentSource,
  origin: { block: number; time: number }
) {
  const w = reader.receiptWindow
  const [head] =
    (
      await read(
        reader,
        [
          {
            id: 'head',
            query: 'USE chain MATCH (h:Head) RETURN h.block_height, h.block_timestamp',
          },
        ],
        network
      )
    ).get('head') ?? []
  const height = head?.block_height
  if (
    typeof height !== 'number' ||
    !Number.isSafeInteger(height) ||
    height < origin.block ||
    !validTime(head.block_timestamp) ||
    head.block_timestamp < origin.time ||
    (w && (height < w.finalHeight || head.block_timestamp < w.endExclusive))
  )
    return
  return { height, time: head.block_timestamp }
}

async function discover(selected: Payment, later: Payment[], source: PaymentSource) {
  const { network, reader } = source
  const w = reader.receiptWindow
  const readRoot =
    !w && paymentNetworks[network].history === 'transfers-and-root'
      ? reader.rootHistory?.bind(reader)
      : undefined
  const revisions: [string, string][] = []
  const terminals = new Set<string>()
  const payoutChecks = new Set<string>()
  const head = await coveredHead(source, selected)
  if (!head) return
  const { height } = head
  const wallets = new Map<string, TrailWallet>()
  const endpoints = await protocolContacts(network, reader)
  for (const { address, role } of endpoints.values()) wallets.set(address, { roles: [role] })
  const checkedSenders = new Set<string>()
  const complete = new Set<string>()
  const assetScope = assetCheck(
    selected.asset.contract,
    [selected, ...later]
      .filter((p) => p.kind === 'erc20' && p.asset.contract === selected.asset.contract)
      .map((p) => tokenPosition(...p.key))
  )
  const visited = new Set<string>([selected.from])
  const cache = new Map<string, Payment[] | undefined>()
  const payments = new Map<string, Payment>()
  const stakes: RootStake[] = []
  const histories = new Map<string, Set<string>>()
  let partial = Boolean(selected.incomplete || selected.ambiguous)
  function save(p: Payment) {
    const id = nativeTransferKey(movement(p))
    const prior = payments.get(id)
    if (prior && JSON.stringify(prior) !== JSON.stringify(p)) return false
    payments.set(id, p)
    return true
  }
  for (const p of [selected, ...later]) save(p)
  let frontier = endpoints.has(selected.to) ? [] : [selected.to]
  while (frontier.length && visited.size < 81 && cache.size < maxReads) {
    const group = frontier.splice(0, Math.min(3, 81 - visited.size))
    const queries = group.flatMap((address, i) => [
      {
        id: 'profile' + i,
        query: profileQuery(address),
      },
      { id: 'out' + i, query: links(address, 'out', undefined, false, w) },
      { id: 'in' + i, query: links(address, 'in', undefined, false, w) },
    ])
    const results = await read(reader, queries, network)
    const work = new Map<string, Slot[]>()
    const clipped = new Set<string>()
    for (const [i, address] of group.entries()) {
      visited.add(address)
      const profile = checkedProfile(address, results.get('profile' + i))
      // Only a checked deposit payment can ask for the legacy amount-matched
      // payout candidates. The service never becomes a forward branch.
      const prior = wallets.get(address)
      let verified = profile && mergeWallet(prior, profile)
      if (
        verified &&
        !verified.disputed &&
        !exchangeRole(verified) &&
        !sharedWallet(verified) &&
        (await sharedActivity(
          address,
          network,
          reader,
          results.get('in' + i),
          results.get('out' + i)
        ))
      )
        verified = mergeWallet(verified, { roles: ['shared_activity'] })
      if (verified) wallets.set(address, verified)
      if (w && verified && sharedWallet(verified) && !verified.disputed) {
        terminals.add(address)
        continue
      }
      const canMatch =
        payoutChecks.has(address) &&
        exchangeService(profile) &&
        exchangeService(verified) &&
        ['in', 'out'].every((side) => (results.get(side + i)?.length ?? Infinity) <= maxLinks)
      if (
        !profile ||
        !verified ||
        (sharedWallet(verified) && !canMatch) ||
        (wallets.get(address)?.roles.includes('deposit') && !profile.roles.includes('deposit'))
      ) {
        if (verified && sharedWallet(verified)) terminals.add(address)
        partial = true
        continue
      }
      if (!sharedWallet(verified)) checkedSenders.add(address)
      const requests: Slot[] = []
      if (readRoot) {
        const history = await Promise.resolve()
          .then(() => readRoot(address, height))
          .catch(() => undefined)
        const changes = checkedRootHistory(history, address, height, head.time)
        if (!changes || !history) clipped.add(address)
        else {
          revisions.push([address, history.revision])
          stakes.push(...changes)
        }
      }
      for (const direction of ['out', 'in'] as const) {
        const rows = results.get(direction + i)
        if (!rows || rows.length > maxLinks) clipped.add(address)
        for (const row of rows?.slice(0, maxLinks) ?? []) {
          const pair = link(row, address, direction, network)
          if (!pair) {
            clipped.add(address)
            continue
          }
          const peer = direction === 'out' ? pair.to : pair.from
          wallets.set(peer, mergeWallet(wallets.get(peer), pair.peer))
          if (requests.length > maxWalletDays) {
            clipped.add(address)
            break
          }
          const days = slots(pair, undefined, w)
          if (!days.length) continue
          // Reserve capacity for other branches. Keep both dated endpoints
          // as observations when the full interval will not fit.
          if (days.length + requests.length > maxWalletDays) {
            clipped.add(address)
            requests.push(days[0], ...slots(pair, dayOf(pair.last), w))
          } else requests.push(...days)
        }
      }
      for (const direction of ['out', 'in'] as const) {
        if (!addProtocolPairs(requests, endpoints, reader, address, direction)) clipped.add(address)
      }
      if (requests.length > maxWalletDays) clipped.add(address)
      work.set(address, requests.slice(0, maxWalletDays))
    }
    // Date ranges can contain months of empty days. Read observed dates
    // across all branches first so a pause still preserves their receipts.
    const dated = [...work.values()]
      .flat()
      .sort(
        (a, b) => Number(Boolean(b.requiredTimes.length)) - Number(Boolean(a.requiredTimes.length))
      )
    await loadPairs(source, dated, cache, undefined, assetScope)
    for (const [address, requests] of work) {
      const seen = new Set<string>()
      histories.set(address, seen)
      let hasArrival = false
      let firstFunded: number | undefined
      for (const request of requests) {
        const rows = cache.get(slotKey(request))
        if (!coversEndpoints(request, rows, assetScope.other.get(slotKey(request)))) {
          clipped.add(address)
          continue
        }
        for (const p of rows) {
          if (p.incomplete || p.ambiguous) {
            partial = true
            if (p.ambiguous || selected.asset.contract === 'native') clipped.add(address)
          }
          if (!sameAsset(selected, p)) continue
          if (p.block > height || !save(p)) return { conflict: true } as const
          seen.add(nativeTransferKey(movement(p)))
          if (p.to === address) {
            firstFunded = Math.min(firstFunded ?? p.block, p.block)
            if (address !== selected.to || comparePayments(p, selected) === 0) hasArrival = true
          }
          if (
            p.from !== address ||
            comparePayments(p, selected) <= 0 ||
            sharedWallet(wallets.get(address))
          )
            continue
          const deposit = wallets.get(address)?.roles.includes('deposit') === true
          const toService = exchangeService(wallets.get(p.to))
          if (sharedWallet(wallets.get(p.to)) && !toService) continue
          if (deposit !== toService) continue
          if (deposit) payoutChecks.add(p.to)
          if (!visited.has(p.to) && !frontier.includes(p.to)) frontier.push(p.to)
        }
      }
      if (!clipped.has(address) && hasArrival) {
        complete.add(address)
        const profile = wallets.get(address)
        if (profile) wallets.set(address, { ...profile, firstFunded })
      } else partial = true
    }
  }
  // A transfer found from one endpoint must also be present in the
  // other endpoint's claimed history, including later-discovered merges.
  for (const [id, p] of payments) {
    for (const address of [p.from, p.to]) {
      if (complete.has(address) && !histories.get(address)?.has(id)) {
        complete.delete(address)
        partial = true
      }
    }
  }
  return {
    height,
    stakes,
    revisions: readRoot ? revisions : null,
    rootIncomplete: Boolean(
      readRoot && (revisions.length !== visited.size - 1 - terminals.size || frontier.length)
    ),
    wallets,
    checkedSenders,
    complete,
    payments,
    partial: partial || frontier.length > 0,
    conflict: false,
  } as const
}

function pageOf(rows: PaymentRow[], edition: unknown, continuation?: string) {
  const start = continuation ? Number(continuation.split('.')[1]) : 0
  const digest = createHash('sha256')
    .update(JSON.stringify(['payment-history-v2', edition, rows]))
    .digest('hex')
  const token = (n: number) => 'v1.' + n + '.' + digest
  if (continuation && token(start) !== continuation) return
  const page = transactionPage(rows, start)
  if (page) return { ...page, continuation: page.more ? token(page.transactions) : null }
}

export function transactionPage(rows: PaymentRow[], start: number, byPage = false) {
  const counts = new Map<string, number>()
  for (const row of rows) counts.set(row.tx_id, (counts.get(row.tx_id) ?? 0) + 1)
  const transactions = [...counts.keys()]
  if (start >= transactions.length) return
  let end = 0,
    page = 0,
    base = 0
  do {
    base = end
    let size = 0
    while (end < transactions.length && end - base < 32) {
      const n = counts.get(transactions[end])!
      if (size + n > 1000) break
      size += n
      end++
    }
    if (end === base || (!byPage && base < start && end > start)) return
    if (byPage ? page === start : base === start) break
    if (end === transactions.length) return
    page++
  } while (end < transactions.length)
  const visible = new Set(transactions.slice(base, end))
  return {
    page,
    rows: rows.filter((r) => visible.has(r.tx_id)),
    transactions: end,
    more: end < transactions.length,
  }
}

export async function readTrail(
  selected: Payment,
  later: Payment[],
  source: PaymentSource,
  report: Participant,
  continuation?: string
) {
  const snapshot = await discover(selected, later, source)
  if (!snapshot) return
  if (snapshot.conflict) return { kind: 'invalid' } as const
  const { height, wallets, checkedSenders, complete, payments, partial } = snapshot
  const all = [...payments.values()].sort(comparePayments)
  if (all.some((p) => p.asset.rawUnits || p.asset.decimals !== selected.asset.decimals))
    return { kind: 'precision' } as const
  const input = observedInput(
    selected,
    all.filter(
      (p) =>
        comparePayments(p, selected) === 0 ||
        (checkedSenders.has(p.from) &&
          !sharedWallet(wallets.get(p.from)) &&
          (exchangeRole(wallets.get(p.from)) !== 'deposit' || exchangeService(wallets.get(p.to))))
    )
  )
  if (!input) return { kind: 'invalid' } as const
  const trail = source.reader.receiptWindow
    ? { steps: [], candidates: [], cluster: [], needs: [], ambiguities: [], historyRejected: false }
    : decidePaymentTrail({
        asset: selected.asset,
        head: height,
        stakes: snapshot.stakes,
        seed: { kind: 'report', drain: movement(selected) },
        transfers: all.map(movement),
        wallets,
        complete,
      })
  const stops = new Set([...wallets].filter(([, w]) => sharedWallet(w)).map(([address]) => address))
  const steps = new Map(trail.steps.map((s) => [nativeTransferKey(s.payment), s]))
  const rows: PaymentRow[] = [displayedPayment('selected', selected, selected.block, selected.time)]
  const root = wallets.get(selected.to)
  if (root?.roles.includes('shared_activity')) rows[0].reason = 'SHARED_ACTIVITY'
  if (root?.name && exchangeRole(root)) rows[0].exchange = root.name
  // Fees and other balance changes can be absent, even with complete transfer reads.
  const depths = new Map([[selected.key.slice(1).join('.'), 0]])
  for (const item of observedMovements(input, stops)) {
    const p = item.payment
    const id = p.key.slice(1).join('.')
    const step = steps.get(id)
    const w = wallets.get(p.to)
    const parent = step ? payments.get(nativeTransferKey(step.after))?.key : item.after
    const depth = parent && depths.get(parent.slice(1).join('.'))
    if (!parent || depth === undefined) return { kind: 'invalid' } as const
    const row = displayedPayment('observed', p, item.block, item.time, parent, depth + 1)
    depths.set(id, row.hops)
    if (step) {
      row.sources = step.sources.map(({ payment, raw }) => ({
        tx_id: payment.transaction!,
        event_index: payment.event,
        edge_index: payment.edge,
        share_raw: raw,
      }))
      row.share_raw = step.share
      row.reason = step.reason
      row.allocation = 'estimate'
    }
    if (w?.roles.includes('shared_activity')) row.reason = 'SHARED_ACTIVITY'
    else if (exchangeRole(w) === 'deposit') row.reason ??= 'DEPOSIT_PASSED'
    else if (exchangeService(w)) row.reason ??= 'EXCHANGE'
    if (w?.name && exchangeRole(w)) row.exchange = w.name
    rows.push(row)
  }
  const candidates = trail.candidates.map((p) => ({
    tx_id: p.transaction!,
    event_index: p.event,
    edge_index: p.edge,
    from_address: p.from,
    to_address: p.to,
    raw_amount: p.raw,
    block_timestamp: p.time,
  }))
  const { network, reader } = source
  const wallet =
    reader.receiptWindow &&
    (network === 'ethereum' || network === 'robinhood') &&
    complete.has(selected.to) &&
    !sharedWallet(root) &&
    !exchangeRole(root)
  const incoming =
    wallet &&
    reader.receiptWindow &&
    (await incomingIssuances(reader, network, selected.to, reader.receiptWindow))
  const limited =
    partial || trail.needs.length > 0 || trail.ambiguities.length > 0 || (!!wallet && !incoming)
  const page = pageOf(
    rows,
    [
      source.network,
      report,
      selected.key,
      all,
      snapshot.stakes,
      snapshot.revisions,
      ...(source.reader.receiptWindow ? [source.reader.receiptWindow] : []),
      ...(incoming ? [incoming] : []),
      snapshot.rootIncomplete,
      trail.cluster,
      candidates,
      limited,
    ],
    continuation
  )
  if (!page) return { kind: 'invalid' } as const
  return {
    kind: 'page',
    allRows: rows,
    checkedPayments: all,
    incoming: incoming || undefined,
    ...page,
    limited,
    candidates,
    cluster: trail.cluster,
    rootCoverage: !snapshot.revisions
      ? 'absent'
      : snapshot.rootIncomplete || trail.historyRejected
        ? 'partial'
        : 'complete',
  } as const
}
