import type { PaymentNetwork } from '../investigation/payments/networks.js'
import type { Payment } from './payment-evidence.js'
import type { PaymentRow } from './result/payments.js'
import { settlement } from './result/settlement.js'
import { beforeEnd, type ReceiptWindow } from './receipt-window.js'

type Row = Record<string, unknown>
export type OtherAsset = { time: number; position: string; zero?: true }
export type AssetCheck = {
  contract: string | undefined
  other: Map<string, OtherAsset[]>
  slots: Map<string, string>
  verified: Set<string>
}

export function tokenPosition(network: Payment['key'][0], tx: string, event: number, edge: number) {
  return network + ':' + tx + '.' + event + '.' + edge
}

export function assetCheck(contract: string | undefined, verified: string[] = []): AssetCheck {
  return { contract, other: new Map(), slots: new Map(), verified: new Set(verified) }
}

// A token log has only one pair of endpoints. Other token contracts can
// explain a contact timestamp, but cannot claim a verified payment's log
// on another pair or day. Check both lookup orders and both directions.
export function conflictingSlots(
  scope: AssetCheck,
  slot: string,
  checked: Payment[],
  other: OtherAsset[]
) {
  const conflicts = new Set<string>()
  function claim(position: string) {
    const previous = scope.slots.get(position)
    if (previous !== undefined && previous !== slot) conflicts.add(previous)
    else scope.slots.set(position, slot)
  }
  for (const p of checked) {
    if (p.kind !== 'erc20') continue
    claim(tokenPosition(...p.key))
  }
  for (const row of other) {
    if (scope.verified.has(row.position)) conflicts.add(slot)
    claim(row.position)
  }
  return conflicts
}

// A complete pair page can rule out an unrelated token without a node
// lookup. These positions are graph facts only. Never turn them into a
// payment, an amount, a deposit or an authenticated receipt.
export function pairAssets(
  network: PaymentNetwork,
  w: ReceiptWindow,
  slot: { from: string; to: string; day: string },
  contract: string,
  rows: Row[],
  checkedZeros?: ReadonlySet<Row>
) {
  const relevant: Row[] = []
  const other: OtherAsset[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    const {
      asset_contract: asset,
      block_height: height,
      block_timestamp: time,
      tx_id: tx,
      event_index: event,
    } = row
    const zero = checkedZeros?.has(row) && asset === contract && row.raw_amount === '0'
    if (row.kind !== 'token' || (asset === contract && !zero)) {
      relevant.push(row)
      continue
    }
    if (
      row.from_address !== slot.from ||
      row.to_address !== slot.to ||
      typeof tx !== 'string' ||
      !/^0x[0-9a-f]{64}$/.test(tx) ||
      typeof asset !== 'string' ||
      !/^0x(?!0{40}$)[a-f0-9]{40}$/.test(asset) ||
      (!zero && asset === contract.toLowerCase()) ||
      typeof height !== 'number' ||
      !Number.isSafeInteger(height) ||
      height < 0 ||
      typeof time !== 'number' ||
      !Number.isSafeInteger(time) ||
      time <= 0 ||
      time >= 253402300800000 ||
      new Date(time).toISOString().slice(0, 10) !== slot.day ||
      typeof event !== 'number' ||
      !Number.isSafeInteger(event) ||
      event < 0 ||
      row.edge_index !== 0 ||
      (row.network != null && row.network !== network)
    )
      return
    const position = tokenPosition(network, tx, event, 0)
    if (seen.has(position)) return
    seen.add(position)
    if (!beforeEnd(w, time)) continue
    if (
      height > w.finalHeight ||
      (row.block_hash != null && height === w.finalHeight && row.block_hash !== w.finalHash)
    )
      return
    other.push({ time, position, ...(zero && { zero: true as const }) })
  }
  for (const r of relevant)
    if (
      r.kind === 'token' &&
      seen.has(tokenPosition(network, String(r.tx_id), Number(r.event_index), 0))
    )
      return
  return { relevant, other }
}

// Keep a separate incoming native transfer when a settlement recipient
// forwards the full token credit. Its use and source attribution are unknown.
// Only already checked, complete pairs may supply this context.
export function handoffFunding(
  selected: PaymentRow,
  rows: PaymentRow[],
  pairs: readonly (Payment[] | undefined)[],
  window: ReceiptWindow
): Payment | undefined {
  const { network, to_address: wallet, asset_contract: token } = selected
  if (
    (network !== 'ethereum' && network !== 'robinhood') ||
    !token ||
    token === 'native' ||
    selected.part !== 'selected' ||
    selected.from_address !== settlement ||
    selected.movement_kind !== 'erc20' ||
    selected.edge_index !== 0 ||
    selected.raw_units ||
    selected.decimals === undefined ||
    !selected.block_hash ||
    !beforeEnd(window, selected.block_timestamp)
  )
    return
  const outgoing = rows.filter((r) => r.from_address === wallet && r.asset_contract === token)
  const [send] = outgoing
  if (
    outgoing.length !== 1 ||
    send.part !== 'observed' ||
    send.network !== network ||
    send.to_address === wallet ||
    send.to_address === settlement ||
    send.raw_amount !== selected.raw_amount ||
    send.decimals !== selected.decimals ||
    send.raw_units ||
    !send.block_hash ||
    send.edge_index !== 0 ||
    send.movement_kind !== 'erc20' ||
    send.tx_id === selected.tx_id ||
    !beforeEnd(window, send.block_timestamp) ||
    send.block_height > window.finalHeight ||
    (send.block_height === window.finalHeight && send.block_hash !== window.finalHash)
  )
    return
  const incoming: Payment[] = []
  for (const pair of pairs) {
    // A missing or clipped day can conceal a competing payment, even
    // when another asset on the same pair already has a verified receipt.
    if (!pair) return
    for (const p of pair) {
      if (p.key[0] !== network || p.asset.network !== network || p.ambiguous || p.incomplete) return
      if (
        p.to === wallet &&
        p.asset.contract === 'native' &&
        p.block > selected.block_height &&
        p.block < send.block_height
      )
        incoming.push(p)
    }
  }
  const [fund] = incoming
  if (
    incoming.length !== 1 ||
    fund.ambiguous ||
    fund.incomplete ||
    !fund.version ||
    fund.kind !== 'native' ||
    fund.key[2] !== 0 ||
    fund.key[3] !== 1 ||
    fund.asset.network !== network ||
    fund.asset.decimals !== 18 ||
    fund.asset.rawUnits ||
    !/^[1-9][0-9]*$/.test(fund.raw) ||
    fund.position === undefined ||
    fund.from === wallet ||
    fund.from === settlement ||
    fund.time <= selected.block_timestamp ||
    fund.time >= send.block_timestamp ||
    fund.key[1] === selected.tx_id ||
    fund.key[1] === send.tx_id
  )
    return
  return fund
}
