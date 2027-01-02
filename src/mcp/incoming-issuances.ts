import type { EvmNetwork } from '../investigation/payments/networks.js'
import { receipt } from './bridge-reader.js'
import { issuances } from './evm-payments.js'
import { pairLimit, pairQuery, read, type EvidenceReader } from './payment-graph.js'
import { beforeEnd, type ReceiptWindow } from './receipt-window.js'

const zero = '0x' + '0'.repeat(40)
const dayMs = 86_400_000
type Issue = ReturnType<typeof issuances>[number]

// Issuance is absent from ordinary wallet links. Search only for the
// reached recipient. A transfer fact locates the log but cannot replace it.
export async function incomingIssuances(
  reader: EvidenceReader,
  network: EvmNetwork,
  recipient: string,
  w: ReceiptWindow
) {
  const first = Math.floor(w.start / dayMs) * dayMs
  if (w.endExclusive <= w.start || w.endExclusive - first > 2 * dayMs) return
  const days: string[] = []
  for (let at = first; at < w.endExclusive; at += dayMs)
    days.push(new Date(at).toISOString().slice(0, 10))
  const pages = await read(
    reader,
    days.map((day, i) => ({
      id: 'issue' + i,
      query: pairQuery({ from: zero, to: recipient }, day, true),
    })),
    network
  )
  const confirmed = new Map<string, Issue>()
  const seen = new Set<string>()
  const checked = new Set<string>()
  for (const [i, day] of days.entries()) {
    const rows = pages.get('issue' + i)
    if (!rows || rows.length >= pairLimit) return
    for (const r of rows) {
      if (
        r.from_address !== zero ||
        r.to_address !== recipient ||
        typeof r.block_timestamp !== 'number' ||
        !Number.isSafeInteger(r.block_timestamp) ||
        r.block_timestamp < Date.parse(day) ||
        r.block_timestamp >= Date.parse(day) + dayMs
      )
        return
      if (!beforeEnd(w, r.block_timestamp)) continue
      if (
        r.kind !== 'token' ||
        r.token_standard !== 'ERC20' ||
        (r.token_id != null && r.token_id !== '') ||
        r.evidence_state !== 'RAW_CAPTURED_V1' ||
        r.edge_index !== 0 ||
        typeof r.tx_id !== 'string' ||
        !/^0x[0-9a-f]{64}$/.test(r.tx_id)
      )
        return
      if (!checked.has(r.tx_id)) {
        const c = await receipt(reader, network, r.tx_id)
        if (
          !c ||
          c.block > w.finalHeight ||
          (c.block === w.finalHeight && c.version !== w.finalHash)
        )
          return
        for (const item of issuances(c))
          if (item.recipient === recipient) confirmed.set(item.tx_id + '.' + item.log_index, item)
        checked.add(r.tx_id)
      }
      const key = r.tx_id + '.' + r.event_index
      const item = confirmed.get(key)
      if (
        !item ||
        seen.has(key) ||
        item.log_index !== r.event_index ||
        item.block_timestamp !== r.block_timestamp ||
        item.block_height !== r.block_height ||
        item.asset_contract !== r.asset_contract ||
        item.raw_amount !== r.raw_amount ||
        (r.block_hash != null && r.block_hash !== item.block_hash)
      )
        return
      seen.add(key)
    }
  }
  if (confirmed.size !== seen.size) return
  return [...confirmed.values()].sort(
    (a, b) => a.block_height - b.block_height || a.log_index - b.log_index
  )
}
