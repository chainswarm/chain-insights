import type { PaymentNetwork } from '../investigation/payments/networks.js'
import { beforeEnd, type ReceiptWindow } from './receipt-window.js'

type Row = Record<string, unknown>
export type OtherAsset = { time: number; position: string }
export type AssetCheck = {
  contract: string | undefined
  other: Map<string, OtherAsset[]>
}

// A complete pair page can rule out an unrelated token without a node
// lookup. These positions are graph facts only. Never turn them into a
// payment, an amount, a deposit or an authenticated receipt.
export function pairAssets(
  network: PaymentNetwork,
  w: ReceiptWindow,
  slot: { from: string; to: string; day: string },
  contract: string,
  rows: Row[]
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
    if (row.kind !== 'token' || asset === contract) {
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
      asset === contract.toLowerCase() ||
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
    const position = network + ':' + tx + '.' + event + '.0'
    if (seen.has(position)) return
    seen.add(position)
    if (!beforeEnd(w, time)) continue
    if (
      height > w.finalHeight ||
      (row.block_hash != null && height === w.finalHeight && row.block_hash !== w.finalHash)
    )
      return
    other.push({ time, position })
  }
  for (const r of relevant)
    if (
      r.kind === 'token' &&
      seen.has(network + ':' + String(r.tx_id) + '.' + String(r.event_index) + '.0')
    )
      return
  return { relevant, other }
}
