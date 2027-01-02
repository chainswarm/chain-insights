import { encodeAddress } from '@polkadot/util-crypto'
import type { EvidenceReader } from '../src/mcp/aml-money-trail.js'

const network = 'bittensor'
const [sender, recipient, deposit, collector, other] = [1, 2, 3, 4, 5].map((n) =>
  encodeAddress(new Uint8Array(32).fill(n), 42)
)
const start = Date.UTC(2025, 0, 1, 23, 59, 50)
const payment = (block: number, from: string, to: string, raw: string) => ({
  block_height: block,
  block_timestamp: start + (block - 100) * 12000,
  tx_id: block + '-2',
  event_index: 0,
  edge_index: 0,
  asset_contract: 'native',
  asset_symbol: 'TAO',
  decimals: 9,
  from_address: from,
  to_address: to,
  raw_amount: raw,
})
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
function graph(
  receipts: ReturnType<typeof payment>[],
  topology = receipts,
  points: Record<string, ReturnType<typeof payment>[]> = {},
  profiles: Record<string, { roles: string[]; name?: string } | null> = {}
): EvidenceReader {
  function profile(address: string) {
    if (profiles[address]) return { address, ...profiles[address] }
    const role =
      address === deposit
        ? 'exchange_deposit'
        : address === collector
          ? 'exchange_hot_wallet'
          : null
    return { address, roles: role ? [role] : [], name: role ? 'Market' : null }
  }
  function lookup(query: string) {
    const [address, to] = [...query.matchAll(/address:"(\w+)"/g)].map((m) => m[1])
    if (query.includes(':Head'))
      return [{ block_height: 1200000, block_timestamp: start + 1199900 * 12000 }]
    if (query.includes('b.native_block_hash') && query.includes('block_height: 101}'))
      return [
        {
          block_height: 101,
          block_timestamp: start + 12000,
          block_date: day(start + 12000),
          native_block_hash: '0x' + 'b'.repeat(64),
        },
      ]
    if (query.includes(':Block'))
      return [{ block_height: 100, block_timestamp: start, block_date: day(start) }]
    if (query.includes(':FLOWED_TO')) {
      const outgoing = query.includes(']->(b:')
      const pairs = new Map<string, number[]>()
      for (const row of topology) {
        const { from_address: f, to_address: t, block_timestamp: at } = row
        if (address !== (outgoing ? f : t)) continue
        const peer = outgoing ? t : f
        pairs.set(peer, [...(pairs.get(peer) ?? []), at])
      }
      return [...pairs].map(([peer, times]) => ({
        ...profile(peer),
        anchor: address,
        tx_count: times.length,
        peer,
        first_seen_timestamp: Math.min(...times),
        last_seen_timestamp: Math.max(...times),
      }))
    }
    const tx = query.match(/t\.tx_id = "([^"]+)"/)?.[1]
    if (tx && points[tx]) return points[tx]
    if (query.includes(':TRANSFER'))
      return receipts.filter(
        (r) =>
          query.includes('"' + day(r.block_timestamp) + '"') &&
          (address
            ? r.from_address === address && r.to_address === to
            : query.includes('"' + r.tx_id + '"'))
      )
    if (query.includes(':SWEPT') || profiles[address] === null) return []
    return [profile(address)]
  }
  return {
    graphQueryBatch: async ({ queries }) => ({
      structuredContent: {
        facts: {
          network,
          queries: queries.map(({ id, query }) => ({
            id,
            query,
            ok: true,
            results: lookup(query),
          })),
        },
      },
    }),
  }
}
const seed = payment(100, sender, recipient, '9007199254740993')
const tx_hash = '100-2'
export {
  graph,
  network,
  payment,
  seed,
  tx_hash,
  sender,
  recipient,
  deposit,
  collector,
  other,
  start,
  day,
}
