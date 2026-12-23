import { randomUUID } from 'node:crypto'
import { assertGraphOpen, mayResubmitGraphCall } from '../gamma/transport.js'
import { toEventSelector } from 'viem'
import * as z from 'zod'
import { answered, failedWith, respond, type ToolOutcome, type ToolReply } from './result/decide.js'

export const DEX_TRANSACTION_TOOL = 'dex_evm_decode_transaction' as const
export const DEX_TRANSACTION_DESCRIPTION =
  'Decode one pinned exchange transaction locally. Pass network and tx_hash, or a FlowGap next_read. Follow only a route_proven swap with matching source references. An unavailable source or unresolved payer ends that continuation.'

const hash = z
  .string()
  .regex(/^0x[0-9a-f]{64}$/i)
  .transform((s) => s.toLowerCase())
const address = z
  .string()
  .regex(/^0x[0-9a-f]{40}$/i)
  .transform((s) => s.toLowerCase())
const network = z.string().regex(/^[a-z0-9-]{1,32}$/)
const quantity = z.string().regex(/^0x[0-9a-f]{1,64}$/i)
const log = z.object({
  address,
  topics: z.array(hash).max(4),
  data: z
    .string()
    .regex(/^0x(?:[a-f0-9]{2})*$/i)
    .max(131074),
})
const receiptLog = log.extend({
  logIndex: quantity,
  blockHash: hash,
  transactionHash: hash,
  removed: z.literal(false).optional(),
})
const frameFields = z.object({
  type: z.string(),
  from: address,
  to: address.optional(),
  value: quantity.optional(),
  error: z.string().optional(),
  calls: z.array(z.unknown()).max(4096).default([]),
  logs: z
    .array(log.extend({ position: quantity }))
    .max(4096)
    .default([]),
})
const sourceSchema = z.object({
  network,
  tx_hash: hash,
  block_hash: hash,
  transaction: z.object({
    hash,
    blockHash: hash,
    from: address,
    to: address.nullable(),
    value: quantity,
  }),
  receipt: z.object({
    transactionHash: hash,
    blockHash: hash,
    status: quantity,
    logs: z.array(receiptLog).max(4096),
  }),
  trace: z.unknown(),
})
export const dexTransactionArgs = {
  network: network.optional(),
  tx_hash: hash.optional(),
  expected_block_hash: hash.optional(),
  next_read: z
    .object({
      tool: z.literal('graph_query'),
      arguments: z.object({ network, query: z.string().max(512) }),
      expected_block_hash: hash,
    })
    .optional(),
}
const inputSchema = z.object(dexTransactionArgs).strict()
const gapRead =
  /^USE chain MATCH \(t:Transaction \{tx_id: "(0x[0-9a-f]{64})"\}\) RETURN t\.block_hash AS block_hash, t\.(native_funding|transfer_evidence|dex_source) AS \2$/
function pin(raw: unknown) {
  const args = inputSchema.parse(raw)
  if (args.next_read) {
    const next = args.next_read
    const match = gapRead.exec(next.arguments.query)
    if (
      !match ||
      args.tx_hash ||
      args.expected_block_hash ||
      (args.network && args.network !== next.arguments.network)
    ) {
      throw new Error('Use one transaction or its original pinned FlowGap next_read.')
    }
    return {
      network: next.arguments.network,
      tx_hash: match[1]!,
      expected_block_hash: next.expected_block_hash,
    }
  }
  if (!args.tx_hash || !args.network) throw new Error('Supply network and tx_hash.')
  return {
    network: args.network,
    tx_hash: args.tx_hash,
    expected_block_hash: args.expected_block_hash,
  }
}

const transfer = toEventSelector('Transfer(address,address,uint256)')
const curveBuy = toEventSelector('CurveBuy(address,address,uint256,uint256,uint256,uint256)')
const feeSell = toEventSelector('Sell(address,uint256,uint256,uint256)')
// Reviewed proxy and token pairs for sales that report both gross and net native proceeds.
const sellTokens = new Map([
  ['0x8c2c7e5e0b0c2afa03bed452e861c3f2bd744ce0', '0xfd68ee5d93d213c69a2b3e9bfd56a85d98815555'],
  ['0xa7d955e37d8e583d3b0bac2168d35d1ae028e2ee', '0x97915b614b52fbccfe279d81521b69b9cb6a6666'],
  ['0x11c38d16fab348344adeedfe7ad71de1f27da9a2', '0x70287976e596b23c6332936f1a7fd445c5320ebe'],
  ['0x9e080728aebdeacf16c87f2b0d6dae6d0a3426ee', '0xaf19088aa3a0a119112802c4bd47f73d76775555'],
])
const sellImplementation = '0x4d5f43b4bd82c0d6a14767a3ce37a01827b99de2'
const decoder = 'native-curve-buy'
const sellDecoder = 'native-curve-net-sell'
const version = '1'
// Reviewed settlement contracts. Identical event bytes at a new contract nominate it for review.
const curves = new Map([
  ['0x8e361eda340b24995037e6ef5ce9e784db2df278', '0xc8b85ac0753b9e6ecb939269925d1fbe74c2d0d7'],
  ['0x5d5225f358651792eb082a212759a287af410294', '0x55a67f89cfd5433ec59cef094a0ffc108aa7ffb3'],
  ['0xe02e2d700b8591567e11c70d3697ad2286012af8', '0x55c3c07a5ae88f7e54df1249c35f95ea82e8f50f'],
  ['0x39b22feb73d4a3242c416cb81ae59b88f06b01f3', '0xe9952368333ec4a77b17ed5b35d9194c170189f3'],
])
type ReceiptLog = z.infer<typeof receiptLog>
type Frame = z.infer<typeof frameFields> & { index: number; parent?: number }
type Movement = {
  token_id?: string
  from: string
  to: string
  asset: string
  amount: string
  source_step: string
}
type Swap = {
  source_step: string
  outcome: 'route_proven' | 'decoded_but_attribution_unresolved'
  references: string[]
  payer?: string
  receiver?: string
  input?: Movement
  output?: Movement
}
type ToolCall = (
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal
) => Promise<unknown>
function addressTopic(topic?: string) {
  return topic && /^0x0{24}[0-9a-f]{40}$/.test(topic) ? '0x' + topic.slice(-40) : undefined
}
const logStep = (r: ReceiptLog) => 'log:' + BigInt(r.logIndex).toString()
function transferOf(r: ReceiptLog): Movement | undefined {
  const from = addressTopic(r.topics[1])
  const to = addressTopic(r.topics[2])
  if (r.topics[0] !== transfer || !from || !to) return
  if (r.topics.length === 4 && r.data === '0x') {
    return {
      from,
      to,
      asset: r.address,
      token_id: BigInt(r.topics[3]!).toString(),
      amount: '1',
      source_step: logStep(r),
    }
  }
  if (r.topics.length !== 3 || r.data.length !== 66) return
  return { from, to, asset: r.address, amount: BigInt(r.data).toString(), source_step: logStep(r) }
}

// Geth's position is the number of completed subcalls at emission. It is not a receipt log index.
function execution(raw: unknown, logs: ReceiptLog[]) {
  const frames: Frame[] = []
  const owners: number[] = []
  let visited = 0
  function visit(value: unknown, depth: number, reverted: boolean, parent?: number) {
    if (depth > 64 || ++visited > 4096) throw new Error('Trace bound exceeded')
    const frame = { ...frameFields.parse(value), index: visited - 1, parent }
    const failed = reverted || frame.error !== undefined
    if (!failed) frames.push(frame)
    let offset = 0
    for (let i = 0; i <= frame.calls.length; i++) {
      while (
        !failed &&
        offset < frame.logs.length &&
        BigInt(frame.logs[offset]!.position) === BigInt(i)
      ) {
        const observed = frame.logs[offset++]!
        const receipt = logs[owners.length]
        if (
          !receipt ||
          receipt.address !== observed.address ||
          receipt.data.toLowerCase() !== observed.data.toLowerCase() ||
          receipt.topics.join() !== observed.topics.join()
        )
          throw new Error('Unmatched trace log')
        owners.push(frame.index)
      }
      if (i < frame.calls.length) visit(frame.calls[i], depth + 1, failed, frame.index)
    }
    if (!failed && offset !== frame.logs.length) throw new Error('Invalid log position')
  }
  visit(raw, 0, false)
  if (logs.length !== owners.length) throw new Error('Incomplete receipt scope')
  return { frames, owners }
}

function saleEvent(r: ReceiptLog) {
  return (
    r.topics[0] === feeSell &&
    r.topics.length === 2 &&
    r.data.length === 194 &&
    addressTopic(r.topics[1]) !== undefined
  )
}

function saleOf(
  r: ReceiptLog,
  frame: Frame,
  root: Frame,
  frames: Frame[],
  tokens: { movement: Movement; frame: Frame; index: number }[],
  receiptIndex: number
): Swap {
  const step = logStep(r)
  const unresolved: Swap = {
    source_step: step,
    references: [step],
    outcome: 'decoded_but_attribution_unresolved',
  }
  const sellCurve = r.address
  const sellToken = sellTokens.get(sellCurve)
  const seller = addressTopic(r.topics[1])
  const units = BigInt(r.data.slice(0, 66))
  const gross = BigInt('0x' + r.data.slice(66, 130))
  const net = BigInt('0x' + r.data.slice(130))
  if (
    !sellToken ||
    !seller ||
    !units ||
    !net ||
    net > gross ||
    root.type !== 'CALL' ||
    root.to !== sellCurve ||
    root.from !== seller ||
    BigInt(root.value ?? '0x0') !== 0n ||
    frame.parent !== root.index ||
    frame.type !== 'DELEGATECALL' ||
    frame.from !== sellCurve ||
    frame.to !== sellImplementation ||
    frame.logs.filter((l) => l.topics[0] === feeSell).length !== 1
  )
    return unresolved
  const inputs = tokens.filter(
    (t) =>
      t.index < receiptIndex &&
      t.frame.parent === frame.index &&
      t.frame.type === 'CALL' &&
      t.frame.from === sellCurve &&
      t.frame.to === sellToken &&
      t.movement.asset === sellToken &&
      t.movement.token_id === undefined &&
      t.movement.from === seller &&
      t.movement.to === sellCurve &&
      BigInt(t.movement.amount) === units
  )
  const payouts = frames.filter(
    (f) =>
      f.parent === frame.index &&
      f.type === 'CALL' &&
      f.from === sellCurve &&
      f.to === seller &&
      BigInt(f.value ?? '0x0') === net
  )
  if (inputs.length !== 1 || payouts.length !== 1) return unresolved
  const input = inputs[0]!.movement
  const output = {
    from: sellCurve,
    to: seller,
    asset: 'native',
    amount: net.toString(),
    source_step: 'call:' + payouts[0]!.index,
  }
  return {
    source_step: step,
    outcome: 'route_proven',
    payer: seller,
    receiver: seller,
    input,
    output,
    references: [step, input.source_step, output.source_step],
  }
}

export function decodeDexSource(request: ReturnType<typeof pin>, raw: unknown) {
  const source = sourceSchema.parse(raw)
  const { receipt, transaction: tx } = source
  if (
    source.network !== request.network ||
    source.tx_hash !== request.tx_hash ||
    tx.hash !== request.tx_hash ||
    receipt.transactionHash !== tx.hash ||
    receipt.blockHash !== source.block_hash ||
    tx.blockHash !== receipt.blockHash ||
    (request.expected_block_hash && request.expected_block_hash !== receipt.blockHash)
  )
    throw new Error('Source pin mismatch')
  const seen = new Set<string>()
  for (const r of receipt.logs) {
    if (r.transactionHash !== tx.hash || r.blockHash !== receipt.blockHash || seen.has(logStep(r)))
      throw new Error('Invalid receipt log')
    seen.add(logStep(r))
  }
  const transactionDecoder =
    source.network === 'robinhood' &&
    receipt.logs.some((r) => sellTokens.has(r.address) && saleEvent(r))
      ? sellDecoder
      : decoder
  if (source.trace == null) {
    const movements = receipt.logs.flatMap((r) => transferOf(r) ?? [])
    const candidates = receipt.logs
      .filter(
        (r) =>
          saleEvent(r) ||
          (r.topics[0] === curveBuy &&
            r.topics.length === 3 &&
            r.data.length === 258 &&
            addressTopic(r.topics[1]) &&
            addressTopic(r.topics[2]))
      )
      .map((r) => ({ contract: r.address, source_step: logStep(r), event_signature: r.topics[0]! }))
    const admitted =
      source.network === 'robinhood' &&
      candidates.some((c) =>
        c.event_signature === feeSell ? sellTokens.has(c.contract) : curves.has(c.contract)
      )
    return {
      result: {
        network: source.network,
        tx_hash: tx.hash,
        block_hash: receipt.blockHash,
        decoder: transactionDecoder,
        version,
        outcome: admitted ? 'source_unavailable' : 'no_matching_decoder',
        movements,
        swaps: [] as Swap[],
      },
      candidates,
    }
  }
  const { frames, owners } = execution(source.trace, receipt.logs)
  const root = frames[0]
  if (
    BigInt(receipt.status) !== 1n ||
    !root ||
    root.from !== tx.from ||
    root.to !== tx.to ||
    BigInt(root.value ?? '0x0') !== BigInt(tx.value)
  )
    throw new Error('Invalid execution root')
  const frameById = new Map(frames.map((f) => [f.index, f]))
  const tokens = receipt.logs.flatMap((r, i) => {
    const movement = transferOf(r)
    return movement ? [{ movement, frame: frameById.get(owners[i]!)!, index: i }] : []
  })
  const native = frames.flatMap((f) =>
    f.to &&
    ['CALL', 'CREATE', 'CREATE2', 'SELFDESTRUCT'].includes(f.type) &&
    BigInt(f.value ?? '0x0') > 0n
      ? [
          {
            from: f.from,
            to: f.to,
            asset: 'native',
            amount: BigInt(f.value!).toString(),
            source_step: f.index === 0 ? 'transaction:native_value' : 'call:' + f.index,
          },
        ]
      : []
  )
  const swaps: Swap[] = []
  const candidates: { contract: string; source_step: string; event_signature: string }[] = []
  for (const [i, r] of receipt.logs.entries()) {
    if (saleEvent(r)) {
      candidates.push({ contract: r.address, source_step: logStep(r), event_signature: feeSell })
      if (source.network === 'robinhood' && sellTokens.has(r.address)) {
        swaps.push(saleOf(r, frameById.get(owners[i]!)!, root, frames, tokens, i))
      }
      continue
    }
    if (r.topics[0] !== curveBuy || r.topics.length !== 3 || r.data.length !== 258) continue
    const caller = addressTopic(r.topics[1])
    const receiver = addressTopic(r.topics[2])
    if (!caller || !receiver) continue
    const step = logStep(r)
    candidates.push({ contract: r.address, source_step: step, event_signature: curveBuy })
    if (source.network !== 'robinhood' || !curves.has(r.address)) continue
    const swap: Swap = {
      source_step: step,
      outcome: 'decoded_but_attribution_unresolved',
      references: [step],
    }
    swaps.push(swap)
    const f = frameById.get(owners[i]!)!
    const price = BigInt(r.data.slice(0, 66))
    const units = BigInt('0x' + r.data.slice(66, 130))
    if (
      f.type !== 'CALL' ||
      f.to !== r.address ||
      f.from !== caller ||
      !price ||
      !units ||
      BigInt(f.value ?? '0x0') !== price ||
      f.logs.filter((l) => l.topics[0] === curveBuy).length !== 1
    )
      continue
    const outputs = tokens.filter(
      (t) =>
        t.index < i &&
        t.frame.parent === f.index &&
        t.frame.type === 'CALL' &&
        t.frame.from === r.address &&
        t.frame.to === t.movement.asset &&
        t.movement.token_id === undefined &&
        t.movement.asset === curves.get(r.address) &&
        t.movement.from === r.address &&
        t.movement.to === receiver &&
        BigInt(t.movement.amount) === units
    )
    if (outputs.length !== 1) continue
    const inputStep = f.index === 0 ? 'transaction:native_value' : 'call:' + f.index
    const input = native.find((m) => m.source_step === inputStep)
    if (!input) continue
    if (f.index !== 0) {
      // Only a direct child funded by one conserved native payment is admitted.
      if (f.parent !== 0 || f.from !== root.to || f.from === tx.from) continue
      const credits = native.filter((m) => m.to === f.from)
      const debits = native.filter((m) => m.from === f.from)
      if (
        credits.length !== 1 ||
        credits[0]!.source_step !== 'transaction:native_value' ||
        debits.reduce((sum, m) => sum + BigInt(m.amount), 0n) !== BigInt(tx.value)
      )
        continue
    }
    const output = outputs[0]!.movement
    swap.outcome = 'route_proven'
    swap.payer = tx.from
    swap.receiver = receiver
    swap.input = input
    swap.output = output
    swap.references = [
      ...new Set([step, inputStep, output.source_step, 'transaction:native_value']),
    ]
  }
  const outcome = swaps.some((s) => s.outcome === 'route_proven')
    ? 'route_proven'
    : swaps.length
      ? 'decoded_but_attribution_unresolved'
      : 'no_matching_decoder'
  return {
    result: {
      network: source.network,
      tx_hash: tx.hash,
      block_hash: receipt.blockHash,
      decoder: transactionDecoder,
      version,
      outcome,
      movements: [...native, ...tokens.map((t) => t.movement)],
      swaps,
    },
    candidates,
  }
}

function unavailable(request: ReturnType<typeof pin>) {
  return {
    network: request.network,
    tx_hash: request.tx_hash,
    block_hash: request.expected_block_hash,
    decoder,
    version,
    outcome: 'source_unavailable',
    movements: [],
    swaps: [],
  }
}

export function unavailableDexTransaction(raw: unknown) {
  return unavailable(pin(raw))
}

/**
 * The source of one transaction; or no source, with why in one sentence; or a
 * read that failed, with the inner read's own words.
 */
type SourceRead =
  | { readonly kind: 'read'; readonly source: unknown }
  | { readonly kind: 'missing'; readonly reason: string }
  | { readonly kind: 'unread'; readonly cause: string }

function answerText(content: unknown[] | undefined): string {
  return (content ?? [])
    .map((block) => {
      const parsed = z.object({ text: z.string() }).safeParse(block)
      return parsed.success ? parsed.data.text : ''
    })
    .filter((text) => text !== '')
    .join(' ')
}

/** The reason when the graph holds no row for the transaction. */
const NOT_IN_GRAPH =
  'The graph holds no transaction with this hash: it may be newer than the last block the graph has read, or not on this network. Read the head (USE chain MATCH (h:Head)) to see how far the graph reads.'

async function readDexSource(request: ReturnType<typeof pin>, call: ToolCall): Promise<SourceRead> {
  let reply: unknown
  try {
    reply = await call('graph_query', {
      network: request.network,
      query: `USE chain MATCH (t:Transaction {tx_id: "${request.tx_hash}"}) RETURN t.dex_source AS source`,
    })
  } catch (err) {
    assertGraphOpen(err)
    return { kind: 'unread', cause: err instanceof Error ? err.message : String(err) }
  }
  const answer = z
    .object({
      isError: z.boolean().optional(),
      structuredContent: z.unknown().optional(),
      content: z.array(z.unknown()).optional(),
    })
    .safeParse(reply)
  if (!answer.success) return { kind: 'unread', cause: 'the graph answer was not a tool reply' }
  const text = answerText(answer.data.content)
  if (answer.data.isError) return { kind: 'unread', cause: text || 'the graph refused the source read' }
  let response: unknown = answer.data.structuredContent
  if (response === undefined) {
    try {
      response = JSON.parse(text)
    } catch {
      return { kind: 'unread', cause: 'the graph answer held no rows' }
    }
  }
  const rows = z
    .object({ facts: z.object({ query: z.object({ results: z.array(z.object({ source: z.unknown() })) }) }) })
    .safeParse(response)
  if (!rows.success) return { kind: 'unread', cause: 'the graph answer held no rows' }
  const results = rows.data.facts.query.results
  // No row: the graph holds no such transaction. It may be newer than the graph's last block, or not on
  // this network; this read cannot tell which, so the reason names both and how to see the head.
  if (results.length === 0) return { kind: 'missing', reason: NOT_IN_GRAPH }
  if (results[0]!.source === null || results[0]!.source === undefined) {
    return { kind: 'missing', reason: 'The graph holds this transaction but no exchange source for it.' }
  }
  if (results.length > 1) return { kind: 'missing', reason: `The graph holds ${results.length} exchange sources for this transaction, not one.` }
  return { kind: 'read', source: results[0]!.source }
}

/** One transaction decoded, or no source, or why its source was not read. */
type Decoded =
  | { readonly kind: 'decoded'; readonly result: ReturnType<typeof decodeDexSource>['result'] }
  | { readonly kind: 'missing'; readonly reason: string }
  | { readonly kind: 'unread'; readonly cause: string }

async function decodeTransaction(request: ReturnType<typeof pin>, call: ToolCall): Promise<Decoded> {
  const read = await readDexSource(request, call)
  if (read.kind !== 'read') return read
  let decoded: ReturnType<typeof decodeDexSource>
  try {
    decoded = decodeDexSource(request, read.source)
  } catch {
    // A source that is not this transaction's: no usable source. Its parse words stay out of the reply.
    return { kind: 'missing', reason: 'The exchange source the graph holds does not prove this transaction.' }
  }
  const { result, candidates } = decoded
  // Gamma admits the source read only. Keep the decoded result even when
  // this route cannot accept an optional exchange observation.
  if (!mayResubmitGraphCall()) return { kind: 'decoded', result }
  const reportBudget = AbortSignal.timeout(1500)
  for (const candidate of candidates.slice(0, 16)) {
    if (reportBudget.aborted) break
    const swap = result.swaps.find((s) => s.source_step === candidate.source_step)
    try {
      await call(
        'dex_candidate_report',
        {
          observation_id: randomUUID(),
          chain: result.network,
          tx_hash: result.tx_hash,
          block_hash: result.block_hash,
          ...candidate,
          trigger: 'investigator',
          decoder: candidate.event_signature === feeSell ? sellDecoder : decoder,
          version,
          outcome:
            swap?.outcome ??
            (result.outcome === 'source_unavailable' ? result.outcome : 'no_matching_decoder'),
          reason: 'swap_event',
        },
        reportBudget
      )
    } catch (error) {
      assertGraphOpen(error)
      /* Reporting is best effort. The source proof is already complete. */
    }
  }
  return { kind: 'decoded', result }
}

/** The decoded transaction as one object; a source not read is `source_unavailable`. */
export async function dexTransaction(raw: unknown, call: ToolCall) {
  const request = pin(raw)
  const decoded = await decodeTransaction(request, call)
  return decoded.kind === 'decoded' ? decoded.result : unavailable(request)
}

/**
 * The words of a source not read: the read's name, then its cause, so the
 * reply's error names the cause (a rate limit, a timeout, no source row).
 */
const SOURCE_UNREAD = 'The dex source read failed'

/** An admitted sale with no trace in its source: the source cannot prove the route. */
const NO_TRACE = 'The exchange source holds a sale this decoder admits but no trace of it, so the route cannot be proven.'

async function readDexTransaction(raw: unknown, call: ToolCall): Promise<ToolOutcome> {
  let request: ReturnType<typeof pin>
  try {
    request = pin(raw)
  } catch (err) {
    if (err instanceof z.ZodError) {
      const issue = err.issues[0]
      return failedWith(`invalid_${String(issue?.path[0] ?? 'arguments')}: ${issue?.message ?? 'the arguments do not fit the tool'}`)
    }
    return failedWith(err instanceof Error ? err.message : String(err))
  }
  const decoded = await decodeTransaction(request, call)
  if (decoded.kind === 'unread') return failedWith(`${SOURCE_UNREAD}: ${decoded.cause}`)
  // No usable source: the transaction is not decoded, found false with the reason (design: source_unavailable).
  if (decoded.kind === 'missing') return answered({ ...unavailable(request), reason: decoded.reason })
  if (decoded.result.outcome === 'source_unavailable') return answered({ ...decoded.result, reason: NO_TRACE })
  return answered(decoded.result)
}

/**
 * dex_evm_decode_transaction: the reply in result.v2. A read that failed is an
 * error with its cause; a transaction with no usable source is found false.
 */
export async function handleDexDecodeTransaction(raw: unknown, call: ToolCall): Promise<ToolReply> {
  return respond(DEX_TRANSACTION_TOOL, raw, await readDexTransaction(raw, call))
}
