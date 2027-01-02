import type { TokenToolDependencies } from './token-lookup.js'
import { isRecord } from './row-values.js'
import { graphReadFailed, graphSubjectMatches, readCount } from './result/core.js'
import { paymentNetworks, type PaymentNetwork } from '../investigation/payments/networks.js'
import type { RootStake } from '../investigation/payments/native-trail.js'

/** Optional trusted history, independent of subnet pool trades. The host
 * verifies the archive. No caller-supplied argument can attach a ledger. */
export type RootHistory = {
  network: 'bittensor'
  owner: string
  through: number
  revision: string
  complete: boolean
  changes: readonly (RootStake & { netuid: 0 })[]
}
export type EvidenceReader = Pick<TokenToolDependencies, 'graphQueryBatch' | 'unavailable'> & {
  receiptWindow?: import('./receipt-window.js').ReceiptWindow
  activityDay?: string
  embeddedWindow?: import('./receipt-window.js').ReceiptWindow
  payoutOnly?: true
  bridgeOrigin?: string
  bridgeCoverage?: () => Promise<import('./bridge-coverage.js').Coverage>
  checkedRead?: (
    queries: Query[],
    ledger: PaymentNetwork,
    onPointTimeout?: () => void
  ) => Promise<Map<string, Record<string, unknown>[]>>
  rootHistory?: (owner: string, through: number) => Promise<RootHistory | undefined>
}
export type Query = {
  id: string
  query: string
  // Some rows omit the native transaction ID. Bind those rows to the
  // precise point lookup before accepting an alternative identifier.
  needsEcho?: (row: Record<string, unknown>) => boolean
}
// A clipped, repeated or misaddressed member cannot establish uniqueness.
// Keep a missing read distinct from a successful read of zero rows.
function matchesNetwork(fact: Record<string, unknown>, network: string) {
  const subject = fact.subject
  return (
    (fact.network === undefined || fact.network === network) &&
    (subject === undefined || (isRecord(subject) && subject.network === network))
  )
}
export async function read(
  reader: EvidenceReader,
  queries: Query[],
  ledger: PaymentNetwork = 'bittensor',
  onPointTimeout?: () => void
) {
  if (reader.checkedRead) return reader.checkedRead(queries, ledger, onPointTimeout)
  const network = paymentNetworks[ledger].graph
  const members = new Map<string, Record<string, unknown>[]>()
  if (!queries.length) return members
  try {
    const answer = await reader.graphQueryBatch({
      network,
      queries: queries.map(({ id, query }) => ({ id, query })),
    })
    const content = answer.structuredContent
    if (answer.isError || !isRecord(content) || typeof content.code === 'string') return members
    const facts = content.facts
    if (
      !isRecord(facts) ||
      !graphSubjectMatches(network, content) ||
      (paymentNetworks[ledger].family === 'evm' &&
        facts.network === undefined &&
        facts.subject === undefined &&
        content.network === undefined) ||
      !Array.isArray(facts.queries) ||
      facts.queries.length !== queries.length ||
      [content, facts].some(
        (v) =>
          !matchesNetwork(v, network) ||
          graphReadFailed(v) ||
          v.truncated === true ||
          v.complete === false
      )
    )
      return members
    for (const q of queries) {
      const byId = facts.queries.filter((r) => isRecord(r) && r.id === q.id)
      const m = byId[0]
      if (
        queries.length === 1 &&
        byId.length === 1 &&
        isRecord(m) &&
        m.ok === false &&
        matchesNetwork(m, network) &&
        m.truncated !== true &&
        Array.isArray(m.results) &&
        m.results.length === 0 &&
        typeof m.error === 'string' &&
        m.error.startsWith('chain_query_timeout:')
      )
        onPointTimeout?.()
      if (
        byId.length !== 1 ||
        !isRecord(m) ||
        m.ok !== true ||
        (m.query !== undefined && m.query !== q.query) ||
        graphReadFailed(m) ||
        m.complete === false ||
        (m.truncated !== undefined && m.truncated !== false) ||
        !matchesNetwork(m, network) ||
        !Array.isArray(m.results) ||
        (m.count !== undefined && readCount(m.count) !== m.results.length) ||
        !m.results.every((r) => isRecord(r) && matchesNetwork(r, network)) ||
        (m.query === undefined && q.needsEcho && m.results.some(q.needsEcho))
      )
        continue
      members.set(q.id, m.results)
    }
  } catch {
    // A provider exception can contain private transport data.
    return new Map<string, Record<string, unknown>[]>()
  }
  return members
}

const columns =
  'a.address AS from_address, b.address AS to_address, t.block_height AS block_height, ' +
  't.block_timestamp AS block_timestamp, t.tx_id AS tx_id, t.event_index AS event_index, ' +
  't.edge_index AS edge_index, t.raw_amount AS raw_amount, t.asset_symbol AS asset_symbol, ' +
  't.asset_contract AS asset_contract, t.decimals AS decimals'
// A transaction or a pair plus the day selects a bounded read. Filtering
// on the asset here prevents that lookup. Keep all asset fields so
// checkedPayments can verify native TAO after checking the full page size.
export function transferDay(day: string, limit: number, evm = false, position = false) {
  const extra = evm
    ? ', t.kind AS kind, t.token_standard AS token_standard, t.token_id AS token_id, t.evidence_state AS evidence_state'
    : position
      ? ', t.tx_key AS tx_key'
      : ''
  return `t.block_date = "${day}" RETURN ${columns}${extra} LIMIT ${limit}`
}

export const pairLimit = 100
type Pair = { from: string; to: string }
export function pairQuery({ from, to }: Pair, day: string, evm = false, position = false): string {
  return (
    `USE facts MATCH (a:Address {address:"${from}"})-[t:TRANSFER]->(b:Address {address:"${to}"}) ` +
    `WHERE ${transferDay(day, pairLimit, evm, position)}`
  )
}
