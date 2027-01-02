import type { PaymentNetwork } from '../investigation/payments/networks.js'
import { evmAccount } from '../lib/evm-account.js'
import { adapters, entryRouter } from './across-router.js'
import { chainIds } from './bridge-coverage.js'
import type { EvidenceReader } from './payment-graph.js'
import type { Direction, Slot } from './payment-discovery.js'
import { settlement } from './result/settlement.js'

export const gateway = '0x0000000000000000000000000000000000000800'
export const router = '0xd5fa238aa4177f6c1341491969d9cbeec94eed69'

type Endpoint = { address: string; role: 'bridge' | 'service'; direction?: Direction }
const dayMs = 86_400_000

// Shared contracts can be absent from the wallet graph. They are search
// endpoints only. Never infer a transfer, delivery or order from this list.
export async function protocolContacts(network: PaymentNetwork, reader: EvidenceReader) {
  const w = reader.receiptWindow
  const contacts = new Map<string, Endpoint>()
  if (!w || network === 'bittensor_evm') return contacts
  const spans = await reader.bridgeCoverage?.()
  const add = (address: string, role: Endpoint['role'], direction?: Direction) =>
    contacts.set(address, { address, role, direction })
  // A local payment into a known router is still observable while the
  // bridge is unverified. Keep it as an open lead. Only the bridge reader
  // can match a dispatch and establish delivery in a verified interval.
  if (network === 'bittensor') {
    add(evmAccount(gateway), 'bridge')
    add(evmAccount(router), 'bridge')
  } else {
    add(settlement, 'service')
    add(entryRouter, 'bridge', 'out')
    add(adapters[network].adapter, 'bridge', 'in')
    for (const span of spans ?? []) {
      if (
        span.protocol === 'ACROSS' &&
        span.chain_id === chainIds[network] &&
        span.start < w.endExclusive &&
        w.start < span.end_exclusive
      )
        add(span.emitter, 'bridge')
    }
  }
  return contacts
}

// Preserve any stronger topology requirements on the same pair and day.
// Even an empty probe must have an explicit successful response.
export function addProtocolPairs(
  requests: Slot[],
  contacts: ReadonlyMap<string, Endpoint>,
  reader: EvidenceReader,
  address: string,
  direction: Direction,
  day?: string,
  recipient?: string
) {
  const w = reader.receiptWindow
  if (!w || !contacts.size || contacts.has(address)) return true
  const left = Math.max(day ? Date.parse(day) : w.start, w.start)
  const right = Math.min(day ? Date.parse(day) + dayMs : w.endExclusive, w.endExclusive)
  const first = Math.floor(left / dayMs) * dayMs
  if (!Number.isFinite(first) || right - first > 2 * dayMs) return false
  for (const endpoint of contacts.values()) {
    if (endpoint.direction && endpoint.direction !== direction) continue
    const [from, to] =
      direction === 'out' ? [address, endpoint.address] : [endpoint.address, address]
    if (recipient && to !== recipient) continue
    for (let at = first; left < right && at < right; at += dayMs) {
      const date = new Date(at).toISOString().slice(0, 10)
      if (!requests.some((s) => s.from === from && s.to === to && s.day === date))
        requests.push({ from, to, day: date, requiredTimes: [] })
    }
  }
  return true
}
