import type { Coverage } from './bridge-coverage.js'
import {
  type Entry,
  adapters,
  bindOrder,
  hasRelease,
  readEntry,
  type RouterOrder,
} from './across-router.js'
import { discoverDeposit, receipt } from './bridge-reader.js'
import { type PaymentSource } from './payment-source.js'
import type { Payment } from './payment-evidence.js'
import { pairLimit, read, transferDay } from './payment-graph.js'
import { hash } from './result/crossing.js'

const dayMs = 86_400_000

// Search only the configured router/adapter pair. Each page still needs
// receipt evidence. Two matching identifiers are a conflict even when
// only one of the transactions could complete the route.
async function releases(provider: PaymentSource, entry: Entry, end: number) {
  const { reader } = provider
  const p = entry.selected
  const adapter = adapters[entry.network].adapter
  const upper = p.block + 1024
  const last = Math.min(end, reader.receiptWindow?.endExclusive ?? end)
  const day = Math.floor(p.time / dayMs) * dayMs
  const candidates: { tx: string; event: number; block: number; time: number }[] = []
  for (let at = day; at < Math.min(last, day + 2 * dayMs); at += dayMs) {
    const query =
      `USE facts MATCH (a:Address {address:"${p.to}"})-[t:TRANSFER]->(b:Address {address:"${adapter}"}) WHERE t.block_height >= ${p.block} AND t.block_height < ${upper} AND ` +
      transferDay(new Date(at).toISOString().slice(0, 10), pairLimit, true)
    const page = (await read(reader, [{ id: 'release', query }], entry.network)).get('release')
    if (!page || page.length >= pairLimit) return
    for (const row of page) {
      const { block_height: block, block_timestamp: time, event_index: event, tx_id: tx } = row
      if (
        row.from_address !== p.to ||
        row.to_address !== adapter ||
        typeof block !== 'number' ||
        !Number.isSafeInteger(block) ||
        block < p.block ||
        block >= upper ||
        typeof time !== 'number' ||
        !Number.isSafeInteger(time) ||
        time < at ||
        time >= at + dayMs
      )
        return
      if (time < p.time || time >= last || row.kind !== 'internal') continue
      if (
        typeof tx !== 'string' ||
        !hash.safeParse(tx).success ||
        row.edge_index !== 0 ||
        typeof event !== 'number' ||
        !Number.isSafeInteger(event) ||
        event < 1 ||
        row.asset_contract !== 'native' ||
        row.token_standard !== 'NATIVE' ||
        candidates.some((v) => v.tx === tx && v.event === event)
      )
        return
      candidates.push({ tx, event, block, time })
    }
  }
  return candidates
}

export async function findOrder(
  provider: PaymentSource,
  p: Payment,
  coverage: Coverage,
  end: number
) {
  const { network, reader } = provider
  if (network !== 'ethereum' && network !== 'robinhood') return
  const start = await receipt(reader, network, p.key[1])
  const entry = start && readEntry(start, p)
  if (!entry) return
  const candidates = await releases(provider, entry, end)
  if (!candidates) return
  let order: RouterOrder | undefined
  for (const row of candidates) {
    const c = await receipt(reader, network, row.tx)
    if (!c || c.block !== row.block || c.time !== row.time || c.source.receipt.status !== '0x1')
      return
    if (!hasRelease(c, entry.id)) continue
    if (order) return
    const movements = await provider.transaction(row.tx)
    const deposit = movements && (await discoverDeposit(reader, network, movements, coverage))
    if (!deposit) return
    order = bindOrder(entry, c, row.event, deposit.sent, deposit.selected)
    if (!order) return
  }
  return order
}

export function orderNext(order?: RouterOrder, end?: string) {
  if (!order) return []
  return [
    {
      tool: 'aml_money_trail',
      arguments: {
        network: order.deposit.network,
        tx_hash: order.deposit.tx_id,
        event_index: order.debit_event,
        edge_index: 0,
        ...(end && { bridge_end: end }),
      },
      why: 'Verify the pool debit for the matched order. Count the original payment only once.',
    },
  ]
}
