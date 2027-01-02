import type { Checked, issuances } from './evm-payments.js'
import { incomingIssuances } from './incoming-issuances.js'
import { assetCheck, tokenPosition, type AssetCheck } from './pair-assets.js'
import { protocolContacts } from './protocol-contacts.js'
import {
  extraReceipt,
  type RelatedEvidence,
  type TrailLink,
  type Receipt,
} from './result/payments.js'
import {
  addressPayments,
  checkedProfile,
  coveredHead,
  maxLinks,
  profileQuery,
} from './payment-discovery.js'
import { settlement } from './result/settlement.js'
import { displayedPayment } from './payment-evidence.js'
import { read } from './payment-graph.js'
import type { PaymentSource } from './payment-source.js'
import { exchangeRole, sharedWallet, otherService } from './trail-wallet.js'

type Mint = ReturnType<typeof issuances>[number]

// A zero-sender log does not enter the payment ledger. For an explicit
// issuance in a signed window, offer separate receipts for re-selection.
// An empty result means custody or no later debit. Undefined means unread.
export async function mintObservations(source: PaymentSource, origin: Checked, mint: Mint) {
  const { network, reader } = source
  if (!reader.receiptWindow || network !== origin.network || !(await coveredHead(source, origin)))
    return
  const address = mint.recipient
  const profile = checkedProfile(
    address,
    (await read(reader, [{ id: 'profile', query: profileQuery(address) }], network)).get('profile')
  )
  if (!profile || profile.disputed) return
  if (sharedWallet(profile) || exchangeRole(profile)) return { rows: [], issuerGap: false }
  // The zero-address mint is never part of a wallet pair lookup.
  // Reserve its verified log before either direction can claim it.
  const scope = assetCheck(mint.asset_contract, [
    tokenPosition(mint.network, mint.tx_id, mint.log_index, mint.edge_index),
  ])
  const payments = await addressPayments(source, address, 'out', { scope })
  if (!payments) return
  const rows = []
  const pools = new Set<string>()
  let precision: number | undefined
  for (const p of payments) {
    // A missing native call cannot change the order of validated ERC-20 logs.
    if (p.ambiguous && p.ambiguityScope !== 'native-only') return
    if (p.kind !== 'erc20' || p.asset.contract !== mint.asset_contract) continue
    if (p.asset.rawUnits || !p.version || p.position === undefined) return
    if (p.from === address && p.to === settlement) {
      for (const peer of source.swapPeers?.(p) ?? []) if (peer !== address) pools.add(peer)
      if (pools.size > maxLinks) return
    }
    if (p.block < origin.block) {
      if (p.time > origin.time || p.key[1] === origin.tx) return
      continue
    }
    if (p.block === origin.block) {
      if (
        p.version !== origin.version ||
        p.time !== origin.time ||
        (p.position === origin.position) !== (p.key[1] === origin.tx) ||
        (p.position < origin.position && p.key[2] >= mint.log_index) ||
        (p.position > origin.position && p.key[2] <= mint.log_index) ||
        p.key[2] === mint.log_index
      )
        return
      if (p.key[2] < mint.log_index) continue
    } else if (p.time < origin.time || p.key[1] === origin.tx) return
    precision ??= p.asset.decimals
    if (precision !== p.asset.decimals) return
    rows.push(displayedPayment('choice', p, p.block, p.time))
  }
  const context = await issuerContacts(source, mint, scope, pools).catch(() => undefined)
  return context ? { rows, issuerGap: false, ...context } : { rows, issuerGap: true }
}

// Other receipts of the same token are independent evidence. A sender's
// earlier mint is a separate observation, never an allocation to its payment.
async function issuerContacts(
  source: PaymentSource,
  mint: Mint,
  scope: AssetCheck,
  pools: ReadonlySet<string>
) {
  const { network, reader } = source
  const w = reader.receiptWindow
  if (!w || network !== mint.network) return
  const transfers = await addressPayments(source, mint.recipient, 'in', { scope, pools })
  if (!transfers) return
  const contacts = await protocolContacts(network, reader)
  const credits: Receipt[] = []
  const links = new Map<string, TrailLink>()
  for (const p of transfers) {
    if (p.kind !== 'erc20' || p.asset.contract !== mint.asset_contract) continue
    if (
      p.asset.rawUnits ||
      !p.version ||
      p.position === undefined ||
      (p.ambiguous && p.ambiguityScope !== 'native-only')
    )
      return
    const r = extraReceipt.strip().parse(displayedPayment('observed', p, p.block, p.time))
    credits.push(r)
    const link = links.get(p.from) ?? {
      from_address: p.from,
      to_address: mint.recipient,
      basis: 'transfer' as const,
      receipts: 0,
      first_seen_timestamp: p.time,
      last_seen_timestamp: p.time,
    }
    link.receipts++
    link.first_seen_timestamp = Math.min(link.first_seen_timestamp, p.time)
    link.last_seen_timestamp = Math.max(link.last_seen_timestamp, p.time)
    links.set(p.from, link)
  }
  if (!credits.length) return {}
  const incoming: Mint[] = []
  for (const [sender, link] of links) {
    if (contacts.has(sender)) {
      link.from_service = contacts.get(sender)!.role
      continue
    }
    // A swap emitter is a search boundary, never a new wallet to attribute.
    if (sender === mint.recipient || pools.has(sender)) continue
    const profile = checkedProfile(
      sender,
      (await read(reader, [{ id: 'sender', query: profileQuery(sender) }], network)).get('sender')
    )
    if (!profile || profile.disputed) return
    const role = exchangeRole(profile)
    if (role) {
      link.from_exchange = { role, name: profile.name }
      continue
    }
    if (sharedWallet(profile)) {
      link.from_service = otherService(profile)
      continue
    }
    const issued = await incomingIssuances(reader, network, sender, w)
    if (!issued) return
    for (const i of issued)
      if (
        i.asset_contract === mint.asset_contract &&
        credits.some(
          (r) =>
            r.from_address === sender &&
            i.block_timestamp <= r.block_timestamp &&
            (i.block_height < r.block_height ||
              (i.block_height === r.block_height &&
                i.block_hash === r.block_hash &&
                i.log_index < r.event_index))
        )
      )
        incoming.push(i)
    if (incoming.length > 198) return
  }
  const related: RelatedEvidence = {
    wallets: new Set([mint.recipient, ...links.keys()]).size,
    total_links: links.size,
    total_extra_receipts: credits.length,
    links_without_receipts: 0,
    exchange_links: [...links.values()].filter((l) => l.from_exchange).length,
    links: [...links.values()],
    extra_receipts: credits,
    inspection_requested: false,
    checked_wallets: 1,
    unchecked_wallets: 0,
    omitted_wallets: 0,
    missing_directions: 0,
    clipped_directions: 0,
    receipt_days_missing: 0,
    receipt_days_omitted: 0,
    incomplete_sweeps: 0,
    conflicts: 0,
  }
  return { related, ...(incoming.length && { incoming_issuances: incoming }) }
}
