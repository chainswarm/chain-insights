import type { TokenToolDependencies } from './token-lookup.js'
import { isRecord } from './row-values.js'
import { graphReadFailed, readCount } from './result/core.js'
import { network } from './payment-evidence.js'
export type EvidenceReader = Pick<TokenToolDependencies, 'graphQueryBatch' | 'unavailable'>
type Query = { id: string; query: string }
// A clipped, repeated or misaddressed member cannot establish uniqueness.
// Keep a missing read distinct from a successful read of zero rows.
function matchesNetwork(fact: Record<string, unknown>) {
  const subject = fact.subject
  return (
    (fact.network === undefined || fact.network === network) &&
    (subject === undefined || (isRecord(subject) && subject.network === network))
  )
}
export async function read(reader: EvidenceReader, queries: Query[]) {
  const members = new Map<string, Record<string, unknown>[]>()
  if (!queries.length) return members
  try {
    const answer = await reader.graphQueryBatch({ network, queries })
    const content = answer.structuredContent
    if (answer.isError || !isRecord(content) || typeof content.code === 'string') return members
    const facts = content.facts
    if (
      !isRecord(facts) ||
      !Array.isArray(facts.queries) ||
      facts.queries.length !== queries.length ||
      [content, facts].some(
        (v) =>
          !matchesNetwork(v) || graphReadFailed(v) || v.truncated === true || v.complete === false
      )
    )
      return members
    for (const q of queries) {
      const byId = facts.queries.filter((r) => isRecord(r) && r.id === q.id)
      const m = byId[0]
      if (
        byId.length !== 1 ||
        !isRecord(m) ||
        m.ok !== true ||
        graphReadFailed(m) ||
        m.complete === false ||
        (m.truncated !== undefined && m.truncated !== false) ||
        !matchesNetwork(m) ||
        !Array.isArray(m.results) ||
        (m.count !== undefined && readCount(m.count) !== m.results.length) ||
        !m.results.every((r) => isRecord(r) && matchesNetwork(r))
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
export function transferDay(day: string, limit: number) {
  return `t.block_date = "${day}" RETURN ${columns} LIMIT ${limit}`
}

export const pairLimit = 100
type Pair = { from: string; to: string }
export function pairQuery({ from, to }: Pair, day: string): string {
  return (
    `USE facts MATCH (a:Address {address:"${from}"})-[t:TRANSFER]->(b:Address {address:"${to}"}) ` +
    `WHERE ${transferDay(day, pairLimit)}`
  )
}
