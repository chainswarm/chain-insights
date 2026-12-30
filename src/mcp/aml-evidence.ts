import * as z from 'zod'
import { pairLimit, pairQuery, read, transferDay, type EvidenceReader } from './payment-graph.js'
export type { EvidenceReader } from './payment-graph.js'
import { fits, maxReads, participantPayments, readTrail } from './native-discovery.js'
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
  'Trace a native Bittensor TAO payment. Give the block-extrinsic ID or a reported victim or scammer wallet. Narrow wallet searches with day. FIFO estimates are separate from receipts. Withdrawal candidates do not prove ownership. If several transfers match, ask for event_index and edge_index. Continue with the same payment and token. Distinguish observed transfers from attributed amounts. A link alone proves no transfer or ownership. In any answer, never call an address safe.'
export const evidenceRequest = z.strictObject({
  network: z.literal(network),
  tx_hash: z
    .string()
    .regex(EXTRINSIC_INPUT)
    .optional()
    .describe('Bittensor block and extrinsic number, for example 1234567-2.'),
  victim: z.string().optional().describe('Reported sender, full Bittensor account.'),
  scammer: z.string().optional().describe('Reported recipient, full Bittensor account.'),
  day: z.iso.date().optional().describe('UTC day to narrow a participant search.'),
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

const selectionLimit = 200
const maxPairs = 8
const scope =
  'Native TAO on the UTC day of the selected transaction. Up to 3 onward hops and 8 address pairs. Each page covers up to 32 transaction positions.'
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
  const { victim, scammer, day, continuation } = parsed.data
  let participant: Payment | undefined
  let { tx_hash, event_index, edge_index } = parsed.data
  if (
    (victim !== undefined && !account(victim)) ||
    (scammer !== undefined && !account(scammer)) ||
    (victim && victim === scammer) ||
    (day && !victim && !scammer) ||
    (continuation && (victim || scammer))
  )
    return refuse()
  if (!tx_hash) {
    if (
      (!victim && !scammer) ||
      continuation ||
      event_index !== undefined ||
      edge_index !== undefined
    )
      return refuse()
    const matches = await participantPayments(parsed.data, reader).catch(() => undefined)
    if (!matches?.length)
      return respond(
        AML_EVIDENCE_TOOL,
        args,
        failedWith(
          'invalid_tx_hash: No unique checked payment. Narrow the wallet search with a UTC day or supply the transaction ID.'
        )
      )
    if (matches.length > 1)
      return respond(
        AML_EVIDENCE_TOOL,
        args,
        answered({
          network,
          rows: matches.map((p) => displayedPayment('choice', p, p.block, p.time)),
          detail: {
            state: 'choose',
            tx_hash: null,
            event_index: null,
            edge_index: null,
            day: day ?? null,
            transactions: 0,
            scope: 'Native TAO receipts matching the reported participants.',
            continuation: null,
          },
          hint: 'Choose a transaction ID, event and edge. A matching receipt alone does not establish theft.',
        })
      )
    const [match] = matches
    participant = match
    ;[, tx_hash, event_index, edge_index] = match.key
  }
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
  if (selection.kind === 'selected' && !fits(selection.selected, parsed.data)) return refuse()
  if (selection.kind === 'choose' && (victim || scammer)) {
    const matches = selection.candidates.filter((p) => fits(p, parsed.data))
    if (!matches.length) return unavailable()
    if (matches.length === 1)
      return handleAmlEvidence(
        { ...parsed.data, tx_hash, event_index: matches[0].key[2], edge_index: matches[0].key[3] },
        reader
      )
  }
  if (selection.kind === 'choose')
    return report({
      rows: selection.candidates
        .filter((p) => fits(p, parsed.data))
        .map((p) => displayedPayment('choice', p, p.block, p.time)),
      detail: { ...base, state: 'choose' },
      hint: 'Choose one payment by event and edge before tracing.',
    })
  const { selected, later } = selection
  if (
    participant &&
    (selected.raw !== participant.raw ||
      selected.time !== participant.time ||
      selected.from !== participant.from ||
      selected.to !== participant.to)
  )
    return unavailable()
  const indexes = { event_index: selected.key[2], edge_index: selected.key[3] }
  const trail = await readTrail(selected, later, reader, continuation)
  if (trail?.kind === 'invalid') return continuation ? refuse() : unavailable()
  if (trail) {
    const more = trail.continuation
    const gaps = [
      missing(
        'allocation',
        'FIFO shares estimate the selected payment from native transfers and available Root stake changes. Opening balances, fees and complete stake history are not verified.'
      ),
    ]
    if (trail.limited)
      gaps.push(missing('transfers', 'Some branches have incomplete history or ambiguous payouts.'))
    return report({
      found: true,
      rows: trail.rows,
      truncated: Boolean(more),
      not_read: gaps,
      detail: {
        ...base,
        ...indexes,
        mode: 'native-trail',
        transactions: trail.transactions,
        continuation: more,
        state: more ? 'continue' : 'waiting',
        scope:
          'Native TAO across UTC days. FIFO estimates hold back the newest 300 blocks. Up to 80 wallets and ' +
          maxReads +
          ' pair-day reads.',
        ...(!more ? { cluster: trail.cluster, candidates: trail.candidates } : {}),
      },
      next: more
        ? [
            {
              tool: AML_EVIDENCE_TOOL,
              arguments: { network, tx_hash, ...indexes, continuation: more },
              why: 'Continue this payment on the same receipts.',
            },
          ]
        : [],
      hint: 'Report receipts and FIFO estimates separately. Do not sum intermediate transfers. A cluster or a possible withdrawal does not prove common ownership.',
    })
  }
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
