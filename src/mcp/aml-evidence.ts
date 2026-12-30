import * as z from 'zod'
import type { TokenToolDependencies } from './token-lookup.js'
import { isRecord } from './row-values.js'
import { graphReadFailed, readCount } from './result/core.js'
import { answered, failedWith, respond, type ToolReply } from './result/decide.js'
import { EXTRINSIC_INPUT, selectionToken } from './result/payments.js'
import {
  account,
  checkedBlock,
  checkedPayments,
  displayedPayment,
  evidencePage,
  network,
  maxDepth,
  observedInput,
  selectPayment,
  type Block,
  type Locator,
  type Payment,
} from './payment-evidence.js'

export const AML_EVIDENCE_TOOL = 'aml_evidence'
export const AML_EVIDENCE_DESCRIPTION =
  'Trace a native Bittensor TAO payment. Give the block-extrinsic ID. If several transfers match, ask for event_index and edge_index. Continue with the same payment and token. Distinguish observed transfers from attributed amounts. A link alone proves no transfer or ownership. In any answer, never call an address safe.'
export const evidenceRequest = z.strictObject({
  network: z.literal(network),
  tx_hash: z
    .string()
    .regex(EXTRINSIC_INPUT)
    .describe('Bittensor block and extrinsic number, for example 1234567-2.'),
  event_index: z
    .int()
    .nonnegative()
    .optional()
    .describe('Event number. Use both indexes together.'),
  edge_index: z.int().nonnegative().optional().describe('Transfer edge within the event.'),
  continuation: z
    .string()
    .regex(selectionToken)
    .optional()
    .describe('Token from this exact selection. Send both indexes.'),
})

export type EvidenceReader = Pick<TokenToolDependencies, 'graphQueryBatch' | 'unavailable'>
const selectionLimit = 200
const pairLimit = 100
const maxPairs = 8
const scope =
  'Native TAO on the UTC day of the selected transaction. Up to 3 onward hops and 8 address pairs. Each page covers up to 32 transaction positions.'
type Query = { id: string; query: string }
type Gap = { part: string; code: string; reason: string }
const missing = (part: string, reason: string): Gap => ({ part, code: 'incomplete', reason })
const selectedGap = missing(
  'payment',
  'No unique checked payment could be read. Check the transaction, event and edge, or retry when the source is available.'
)
const historyGap = missing(
  'allocation',
  'The opening balance and full history are unknown. Later observed payments have no attributed amount.'
)

// A clipped, repeated or misaddressed member cannot establish uniqueness.
// Keep a missing read distinct from a successful read of zero rows.
function matchesNetwork(fact: Record<string, unknown>) {
  const subject = fact.subject
  return (
    (fact.network === undefined || fact.network === network) &&
    (subject === undefined || (isRecord(subject) && subject.network === network))
  )
}
async function read(reader: EvidenceReader, queries: Query[]) {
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
function transferDay(day: string, limit: number) {
  return `t.block_date = "${day}" RETURN ${columns} LIMIT ${limit}`
}

async function locate(cmd: Locator, reader: EvidenceReader) {
  if (await reader.unavailable?.()) return
  const tx = cmd.tx_hash
  const height = Number(tx.split('-')[0])
  const blocks = await read(reader, [
    {
      id: 'block',
      query: `USE chain MATCH (b:Block {block_height: ${height}}) RETURN b.block_height, b.block_date, b.block_timestamp`,
    },
  ])
  const block = checkedBlock(blocks.get('block'), tx)
  if (!block) return
  const rows = (
    await read(reader, [
      {
        id: 'payment',
        query:
          `USE facts MATCH (a:Address)-[t:TRANSFER]->(b:Address) WHERE t.tx_id = "${tx}" AND ` +
          transferDay(block.day, selectionLimit),
      },
    ])
  ).get('payment')
  if (!rows || rows.length >= selectionLimit) return
  const candidates = checkedPayments(
    rows,
    block.day,
    (p) => p.key[1] === tx && p.block === block.height && p.time === block.time
  )
  return { block, selection: selectPayment(cmd, candidates) }
}

type Pair = { from: string; to: string }
function candidates(address: string, block: Block): string {
  return (
    `USE topology MATCH (a:Address {address:"${address}"})-[f:FLOWED_TO]->(b:Address) ` +
    `WHERE f.first_seen_timestamp <= ${block.end} AND f.last_seen_timestamp >= ${block.time} ` +
    'RETURN a.address AS from_address, b.address AS to_address, f.first_seen_timestamp AS first_seen_timestamp, ' +
    `f.last_seen_timestamp AS last_seen_timestamp ORDER BY first_seen_timestamp, to_address LIMIT ${maxPairs + 1}`
  )
}
function pairQuery({ from, to }: Pair, day: string): string {
  return (
    `USE facts MATCH (a:Address {address:"${from}"})-[t:TRANSFER]->(b:Address {address:"${to}"}) ` +
    `WHERE ${transferDay(day, pairLimit)}`
  )
}
async function follow(selected: Payment, later: Payment[], block: Block, reader: EvidenceReader) {
  // A transaction can contain the next transfer before the topology
  // index knows the link. Retain the checked rows even on a partial read.
  const movements = [...later]
  const seen = new Set([selected.from])
  const pairs = new Set<string>()
  let frontier = [selected.to]
  let partial = false
  for (let depth = 0; depth < maxDepth && frontier.length && pairs.size < maxPairs; depth++) {
    const unvisited = [...new Set(frontier)].filter((a) => !seen.has(a)).sort()
    if (unvisited.length > maxPairs) partial = true
    const wallets = unvisited.slice(0, maxPairs)
    frontier = later.filter((p) => wallets.includes(p.from)).map((p) => p.to)
    const links = await read(
      reader,
      wallets.map((a, i) => ({ id: 'links' + i, query: candidates(a, block) }))
    )
    const batch: Pair[] = []
    for (const [i, from] of wallets.entries()) {
      seen.add(from)
      const rows = links.get('links' + i)
      if (!rows || rows.length > maxPairs) partial = true
      for (const row of rows?.slice(0, maxPairs) ?? []) {
        const { to_address: to, first_seen_timestamp: first, last_seen_timestamp: last } = row
        if (
          !account(to) ||
          row.from_address !== from ||
          typeof first !== 'number' ||
          typeof last !== 'number' ||
          !Number.isSafeInteger(first) ||
          !Number.isSafeInteger(last) ||
          first < 0 ||
          first > last ||
          first > block.end ||
          last < block.time ||
          pairs.size >= maxPairs
        ) {
          partial = true
          continue
        }
        if (pairs.has(from + to)) continue
        pairs.add(from + to)
        batch.push({ from, to })
      }
    }
    const facts = await read(
      reader,
      batch.map((pair, i) => ({ id: 'pair' + i, query: pairQuery(pair, block.day) }))
    )
    for (const [i, { from, to }] of batch.entries()) {
      const rows = facts.get('pair' + i)
      if (!rows || rows.length >= pairLimit) {
        partial = true
        continue
      }
      const payments = checkedPayments(rows, block.day, (p) => p.from === from && p.to === to)
      if (!payments) {
        partial = true
        continue
      }
      movements.push(...payments)
      if (payments.some((p) => p.time >= block.time)) frontier.push(to)
    }
  }
  return { movements, partial: partial || frontier.some((a) => !seen.has(a)) }
}

export async function handleAmlEvidence(args: unknown, reader: EvidenceReader): Promise<ToolReply> {
  const parsed = evidenceRequest.safeParse(args)
  const refuse = () =>
    respond(
      AML_EVIDENCE_TOOL,
      args,
      failedWith(
        'invalid_tx_hash: Use a Bittensor block-extrinsic ID and paired event and edge indexes. Continue with the same selection and matching receipts.'
      )
    )
  if (!parsed.success) return refuse()
  const { tx_hash, event_index, edge_index, continuation } = parsed.data
  if (
    (event_index === undefined) !== (edge_index === undefined) ||
    (continuation && event_index === undefined)
  )
    return refuse()
  const command: Locator =
    event_index !== undefined && edge_index !== undefined
      ? { network, tx_hash, event_index, edge_index, continuation }
      : { network, tx_hash }
  const source = await locate(command, reader).catch(() => undefined)
  const base = {
    tx_hash,
    event_index: event_index ?? null,
    edge_index: edge_index ?? null,
    day: source?.block.day ?? null,
    transactions: 0,
    scope,
    continuation: null,
  }
  const report = (values: object) =>
    respond(AML_EVIDENCE_TOOL, command, answered({ network, ...values }))
  const unavailable = () =>
    report({ rows: [], detail: { ...base, state: 'unavailable' }, not_read: [selectedGap] })
  if (!source || source.selection.kind === 'missing') return unavailable()
  const { selection, block } = source
  if (selection.kind === 'choose')
    return report({
      rows: selection.candidates.map((p) => displayedPayment('choice', p, p.block, p.time)),
      detail: { ...base, state: 'choose' },
      hint: 'Choose one payment by event and edge before tracing.',
    })
  const { selected, later } = selection
  const { movements, partial } = await follow(selected, later, block, reader)
  const input = observedInput(selected, movements)
  if (!input) return unavailable()
  const page = evidencePage(input, continuation)
  if (!page)
    return continuation
      ? respond(
          AML_EVIDENCE_TOOL,
          args,
          failedWith(
            'invalid_tx_hash: Recheck the payment. The continuation no longer matches the receipts.'
          )
        )
      : unavailable()
  const indexes = { event_index: selected.key[2], edge_index: selected.key[3] }
  const more = page.continuation
  const not_read = [historyGap]
  if (partial || page.limited)
    not_read.push(missing('transfers', 'The onward reads were incomplete or reached their limit.'))
  return report({
    found: true,
    rows: page.rows,
    truncated: Boolean(more),
    not_read,
    detail: {
      ...base,
      ...indexes,
      transactions: page.transactions,
      state: more ? 'continue' : 'waiting',
      continuation: more,
    },
    next: more
      ? [
          {
            tool: AML_EVIDENCE_TOOL,
            arguments: { network, tx_hash, ...indexes, continuation: more },
            why: 'Read the next whole transactions.',
          },
        ]
      : [],
    hint: 'Cite the proof on each payment. Later payments are observations only. Do not infer a service, crossing, theft or remaining balance.',
  })
}
