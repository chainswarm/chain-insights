import { indexedCall, sellOrder } from './result/settlement.js'
import { toEventSelector } from 'viem'
import * as z from 'zod'
import { paymentNetworks, type EvmNetwork } from '../investigation/payments/networks.js'
import type { Payment } from './payment-evidence.js'
import { pairLimit, read, transferDay, type EvidenceReader } from './payment-graph.js'
import { isEpochMs } from './timestamp-text.js'
import { expandTransaction, type EventRange } from './transaction-ranges.js'
import { swapContacts } from './swap-contacts.js'

type Row = Record<string, unknown>
const transfer = toEventSelector('Transfer(address,address,uint256)')
const zero = '0x' + '0'.repeat(40)
const word = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .toLowerCase()
const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .toLowerCase()
const quantity = z
  .string()
  .regex(/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,63})$/)
  .transform((v) => BigInt(v))
const index = quantity.transform(Number).pipe(z.int().nonnegative())
const slot = {
  blockHash: word,
  blockNumber: index,
  transactionIndex: index.pipe(z.int().max(1048575)),
}
const endpoints = { from: address, to: address.nullable() }
const logSchema = z.object({
  ...slot,
  transactionHash: word,
  address,
  logIndex: index,
  removed: z.literal(false),
  topics: z.array(word).max(4),
  data: z.string().regex(/^0x(?:[0-9a-fA-F]{2})*$/),
})
const sourceSchema = z.object({
  network: z.string(),
  tx_hash: word,
  block_hash: word,
  transaction: z.object({
    ...slot,
    ...endpoints,
    hash: word,
    value: quantity,
    sell_order: sellOrder.optional(),
    native_calls: z.array(indexedCall).max(200).optional(),
  }),
  receipt: z.object({
    ...slot,
    ...endpoints,
    transactionHash: word,
    status: z.enum(['0x1', '0x0']),
    logs: z.array(logSchema),
  }),
  trace_available: z.boolean(),
  trace: z.unknown(),
})
type Source = z.infer<typeof sourceSchema>
export type Checked = {
  network: EvmNetwork
  tx: string
  block: number
  position: number
  time: number
  version: string
  source: Source
}

export function checkSource(network: EvmNetwork, tx: string, row: Row): Checked | undefined {
  const parsed = sourceSchema.safeParse(row.dex_source)
  if (!parsed.success || !isEpochMs(row.block_timestamp)) return
  const source = parsed.data
  const { transaction: t, receipt: r, block_hash: version } = source
  const { blockNumber: block, transactionIndex: position } = t
  if (
    source.network !== paymentNetworks[network].graph ||
    source.tx_hash !== tx ||
    t.hash !== tx ||
    r.transactionHash !== tx ||
    t.from !== r.from ||
    t.to !== r.to ||
    t.blockHash !== version ||
    r.blockHash !== version ||
    r.blockNumber !== block ||
    r.transactionIndex !== position ||
    !Number.isSafeInteger(row.tx_key) ||
    row.tx_key !== block * 1048576 + position
  )
    return
  let last = -1
  for (const log of r.logs) {
    if (
      log.logIndex <= last ||
      log.transactionHash !== tx ||
      log.blockHash !== version ||
      log.blockNumber !== block ||
      log.transactionIndex !== position
    )
      return
    last = log.logIndex
  }
  return { network, tx, block, position, time: row.block_timestamp, version, source }
}

// A zero-value Transfer can account for a topology timestamp. The graph
// amount alone cannot remove a payment from an investigation.
export function zeroTokenLog(c: Checked, row: Row) {
  if (
    !sameBlock(row, c) ||
    c.source.receipt.status !== '0x1' ||
    row.kind !== 'token' ||
    row.token_standard !== 'ERC20' ||
    row.raw_amount !== '0' ||
    (row.token_id != null && row.token_id !== '') ||
    row.edge_index !== 0 ||
    row.evidence_state !== 'RAW_CAPTURED_V1'
  )
    return false
  const log = c.source.receipt.logs.find((l) => l.logIndex === row.event_index)
  const endpoint = (topic: string, value: unknown) =>
    topic.startsWith('0x' + '0'.repeat(24)) && '0x' + topic.slice(-40) === value && value !== zero
  return (
    !!log &&
    log.address === row.asset_contract &&
    log.topics.length === 3 &&
    log.topics[0] === transfer &&
    endpoint(log.topics[1], row.from_address) &&
    endpoint(log.topics[2], row.to_address) &&
    log.data === '0x' + '0'.repeat(64)
  )
}

// The zero address is an issuance marker, never a payer. Keep these
// observations outside the transfer ledger and every exposure calculation.
export function issuances(c: Checked) {
  if (c.source.receipt.status !== '0x1') return []
  const result = []
  for (const log of c.source.receipt.logs) {
    if (
      log.topics.length !== 3 ||
      log.topics[0] !== transfer ||
      !/^0x0{64}$/.test(log.topics[1]) ||
      !/^0x0{24}(?!0{40}$)[a-f0-9]{40}$/.test(log.topics[2]) ||
      log.address === zero ||
      !word.safeParse(log.data).success ||
      BigInt(log.data) === 0n
    )
      continue
    result.push({
      kind: 'issuance' as const,
      network: c.network,
      tx_id: c.tx,
      block_height: c.block,
      block_hash: c.version,
      block_timestamp: c.time,
      log_index: log.logIndex,
      edge_index: 0 as const,
      asset_contract: log.address,
      recipient: '0x' + log.topics[2].slice(-40),
      raw_amount: BigInt(log.data).toString(),
    })
  }
  return result
}

export function payment(
  c: Omit<Checked, 'source'>,
  kind: NonNullable<Payment['kind']>,
  event: number,
  from: string,
  to: string,
  raw: bigint,
  asset: Payment['asset'] = { network: c.network, ...paymentNetworks[c.network].native }
): Payment {
  const { network, tx, block, time, position, version } = c
  const edge = kind === 'erc20' ? 0 : kind === 'native' ? 1 : 2
  return {
    key: [network, tx, event, edge],
    from,
    to,
    asset,
    raw: raw.toString(),
    block,
    time,
    position,
    version,
    kind,
    proof: `${network}:${tx}.${event}.${edge}@${version}`,
    destination: { kind: 'wallet' },
  }
}

const frame = z.object({
  type: z.string().toUpperCase(),
  from: address,
  to: address.nullish(),
  value: quantity.optional(),
  error: z.string().optional(),
  revertReason: z.string().optional(),
  calls: z.array(z.unknown()).optional(),
})

function nativeMovements(c: Checked): Payment[] | undefined {
  const { transaction: t, trace_available, trace } = c.source
  const result: Payment[] = []
  if (t.value && t.to && t.to !== zero) result.push(payment(c, 'native', 0, t.from, t.to, t.value))
  if (!trace_available) return trace == null ? result : undefined
  // Count every frame, even a reverted subtree, to keep later sibling positions stable.
  const stack = [{ node: trace, reverted: false }]
  let event = -1
  while (stack.length) {
    const current = stack.pop()!
    const parsed = frame.safeParse(current.node)
    if (!parsed.success) return
    const f = parsed.data
    const reverted = current.reverted || !!f.error || !!f.revertReason
    if (++event === 0) {
      if (reverted || f.from !== t.from || f.to !== t.to || f.value !== t.value) return
    } else if (
      !reverted &&
      ['CALL', 'CREATE', 'CREATE2', 'SELFDESTRUCT'].includes(f.type) &&
      f.value
    ) {
      if (!f.to) return
      if (f.to !== zero) result.push(payment(c, 'internal', event, f.from, f.to, f.value))
    }
    for (let i = (f.calls?.length ?? 0) - 1; i >= 0; i--)
      stack.push({ node: f.calls![i], reverted })
  }
  return result
}

function sameBlock(row: Row, c: Omit<Checked, 'source' | 'position'>) {
  return (
    row.tx_id === c.tx &&
    row.block_height === c.block &&
    row.block_timestamp === c.time &&
    (row.network === undefined || row.network === paymentNetworks[c.network].graph) &&
    (row.block_hash == null || row.block_hash === c.version)
  )
}

// Some endpoints serve a checked transaction and canonical fungible logs
// without the full call tree. The amount is still exact in raw units. This
// response never supplies an internal call, token scale or balance history.
const rawInteger = z
  .string()
  .regex(/^(0|[1-9]\d{0,77})$/)
  .transform((value) => BigInt(value))
  .refine((value) => value < 1n << 256n)
const compact = z.object({
  network: z.string(),
  status: z.enum(['success', 'reverted']),
  tx_id: word,
  tx_index: z.int().min(0).max(1048575),
  block_hash: word,
  block_height: z.int().nonnegative(),
  tx_key: z.int().nonnegative(),
  from_address: address,
  to_address: address.nullable(),
  value: rawInteger,
  transfer_evidence: z.object({
    transfers: z.array(
      z.object({
        log_index: z.int().nonnegative(),
        asset: address,
        raw_amount: rawInteger,
        from_address: address,
        to_address: address,
      })
    ),
  }),
})

const logsOnly = compact
  .omit({ from_address: true, to_address: true, value: true })
  .transform((v) => ({ ...v, from_address: undefined, to_address: undefined, value: undefined }))
const receiptColumns = (logs: boolean) =>
  [
    'tx_id',
    'status',
    'block_height',
    'block_hash',
    'tx_index',
    'tx_key',
    'block_timestamp',
    ...(logs ? [] : ['from_address', 'to_address', 'value']),
    'transfer_evidence',
    'network',
  ]
    .map((name) => 't.' + name + ' AS ' + name)
    .join(', ')

function checkedReceipt(network: EvmNetwork, tx: string, row: Row, logs: boolean) {
  const parsed = logs ? logsOnly.safeParse(row) : compact.safeParse(row)
  if (!parsed.success || !isEpochMs(row.block_timestamp)) return
  const r = parsed.data
  if (
    r.tx_id !== tx ||
    r.network !== paymentNetworks[network].graph ||
    r.tx_key !== r.block_height * 1048576 + r.tx_index
  )
    return
  const { transfers } = r.transfer_evidence
  if (r.status === 'reverted') return transfers.length ? undefined : []
  const c = {
    network,
    tx,
    version: r.block_hash,
    time: row.block_timestamp,
    block: r.block_height,
    position: r.tx_index,
  }
  const result: Payment[] = []
  if (r.value && r.to_address && r.to_address !== zero)
    result.push(payment(c, 'native', 0, r.from_address, r.to_address, r.value))
  let previous = -1
  for (const t of transfers) {
    if (
      t.log_index <= previous ||
      t.from_address === zero ||
      t.to_address === zero ||
      t.asset === zero
    )
      return
    previous = t.log_index
    if (!t.raw_amount) continue
    // Count indivisible units for display only. Do not assign token decimals.
    result.push(
      payment(c, 'erc20', t.log_index, t.from_address, t.to_address, t.raw_amount, {
        network,
        contract: t.asset,
        symbol: 'raw units of ' + t.asset,
        decimals: 0,
        rawUnits: true,
      })
    )
  }
  for (const p of result) {
    p.incomplete = true
    // The full transaction may include native value. Do not select one
    // remaining log automatically when that part of the read timed out.
    if (logs) p.ambiguous = true
  }
  return result
}

function tokenDetails(p: Payment, rows: Row[]) {
  const matches = rows.filter((r) => r.kind === 'token' && r.event_index === p.key[2])
  if (matches.length > 1) return 'conflict'
  const r = matches[0]
  if (!r) return 'missing'
  if (
    r.token_standard !== 'ERC20' ||
    (r.token_id != null && r.token_id !== '') ||
    r.asset_contract !== p.asset.contract ||
    r.edge_index !== 0 ||
    r.from_address !== p.from ||
    r.to_address !== p.to ||
    (r.raw_amount != null && r.raw_amount !== p.raw)
  )
    return 'conflict'
  if (r.decimals == null || r.evidence_state !== 'RAW_CAPTURED_V1') return 'missing'
  if (
    r.raw_amount !== p.raw ||
    typeof r.decimals !== 'number' ||
    !Number.isInteger(r.decimals) ||
    r.decimals < 0 ||
    r.decimals > 255
  )
    return 'conflict'
  const symbol =
    typeof r.asset_symbol === 'string' &&
    r.asset_symbol.trim() &&
    r.asset_symbol.length <= 128 &&
    !/[\p{Cc}]/u.test(r.asset_symbol)
      ? r.asset_symbol
      : p.asset.contract
  return { ...p.asset, decimals: r.decimals, symbol }
}

// A successful call is an observation at an indexed position, never a
// reconstructed trace. Check both directions of the join. Missing or
// conflicting calls cannot establish an exhaustive transaction.
function checkedCalls(c: Checked, rows: Row[]) {
  const calls = c.source.transaction.native_calls ?? []
  const facts = rows.filter((r) => r.kind === 'internal')
  if (calls.length !== facts.length) return
  const result: Payment[] = []
  let previous = 0
  for (const call of calls) {
    const { call_index: event, from_address: from, to_address: to, raw_amount: raw } = call
    const matches = facts.filter((r) => r.event_index === event)
    const [row] = matches
    if (
      matches.length !== 1 ||
      event <= previous ||
      BigInt(raw) >= 2n ** 256n ||
      from === zero ||
      to === zero ||
      row.edge_index !== 0 ||
      row.from_address !== from ||
      row.to_address !== to ||
      row.asset_contract !== 'native' ||
      row.token_standard !== 'NATIVE' ||
      (row.raw_amount != null && row.raw_amount !== raw) ||
      (row.decimals != null && row.decimals !== 18)
    )
      return
    result.push(payment(c, 'internal', event, from, to, BigInt(raw)))
    previous = event
  }
  return result
}

function decide(c: Checked, rows: Row[], observed: boolean): Payment[] | undefined {
  const result = nativeMovements(c)
  if (!result || !rows.every((row) => sameBlock(row, c))) return
  const calls =
    observed && !c.source.trace_available && c.network !== 'bittensor_evm'
      ? checkedCalls(c, rows)
      : undefined
  if (calls) result.push(...calls)
  const missingCalls =
    !c.source.trace_available &&
    !calls &&
    (rows.some((row) => row.kind === 'internal') || !!c.source.transaction.native_calls?.length)
  let missingTokens = false
  for (const log of c.source.receipt.logs) {
    const [signature, a, b] = log.topics
    if (signature !== transfer || log.topics.length !== 3) continue
    if (
      !word.safeParse(log.data).success ||
      ![a, b].every((v) => v.startsWith('0x' + '0'.repeat(24)))
    )
      return
    const from = '0x' + a.slice(-40),
      to = '0x' + b.slice(-40),
      raw = BigInt(log.data)
    if (!raw || from === zero || to === zero) continue
    const p = payment(c, 'erc20', log.logIndex, from, to, raw, {
      network: c.network,
      contract: log.address,
      symbol: log.address,
      decimals: 0,
    })
    const details = tokenDetails(p, rows)
    if (details === 'conflict') return
    if (details === 'missing') missingTokens = true
    else result.push({ ...p, asset: details })
  }
  const ambiguous = missingCalls || missingTokens
  if (ambiguous && !result.length) return
  for (const movement of result) {
    if (ambiguous) movement.ambiguous = true
    if (missingCalls && !missingTokens) movement.ambiguityScope = 'native-only'
    if (ambiguous || (!c.source.trace_available && !observed)) movement.incomplete = true
  }
  return result
}

function dayOf(time: number) {
  return new Date(time).toISOString().slice(0, 10)
}

export const pointReceipt =
  't.receipt_source AS dex_source, t.tx_key AS tx_key, t.block_timestamp AS block_timestamp'

export function createEvmPayments(network: EvmNetwork, reader: EvidenceReader) {
  const cache = new Map<string, Promise<Payment[] | undefined>>()
  const swaps = new Map<string, Map<string, Set<string>>>()
  async function lookup(tx: string) {
    if (await reader.unavailable?.()) return
    const select = 'USE chain MATCH (t:Transaction {tx_id: "' + tx + '"}) RETURN '
    const useTrace = paymentNetworks[network].receipt === 'trace'
    const point = reader.bridgeOrigin === tx || !!reader.receiptWindow
    const columns = point
      ? pointReceipt
      : useTrace
        ? 't.dex_source AS dex_source, t.tx_key AS tx_key, t.block_timestamp AS block_timestamp'
        : receiptColumns(false)
    let logs = false
    const fetch = async (projection: string, timeout?: () => void) =>
      (await read(reader, [{ id: 'receipt', query: select + projection }], network, timeout)).get(
        'receipt'
      )
    // The point reader already owns the single transient retry. Never
    // restart a refused point read with a second projection.
    let rows = await fetch(
      columns,
      point
        ? undefined
        : () => {
            logs = true
          }
    )
    // A header and the successful receipt suffice for a log. This bounded
    // fallback skips the transaction body and the trace. Never retry a
    // denied, malformed, conflicting or wrong-ledger response.
    if (logs) rows = await fetch(receiptColumns(true))
    if (!rows?.length) return rows ? [] : undefined
    if (rows.length !== 1) return
    const lookupFacts = async (time: number, range?: EventRange) =>
      (
        await read(
          reader,
          [
            {
              id: 'payment',
              query:
                'USE facts MATCH (a:Address)-[t:TRANSFER]->(b:Address) WHERE t.tx_id = "' +
                tx +
                '" AND ' +
                (range
                  ? 't.event_index >= ' +
                    range.start +
                    ' AND t.event_index < ' +
                    range.end +
                    ' AND '
                  : '') +
                transferDay(dayOf(time), pairLimit, true),
            },
          ],
          network
        )
      ).get('payment')
    if ((!useTrace && !point) || logs) {
      const payments = checkedReceipt(network, tx, rows[0], logs)
      if (!payments?.length) return payments
      const facts = await lookupFacts(payments[0].time)
      if (!facts) return payments
      if (
        !facts.every((r) =>
          sameBlock(r, {
            network,
            tx,
            block: payments[0].block,
            time: payments[0].time,
            version: payments[0].version!,
          })
        )
      )
        return
      // The compact receipt omits the call tree. A known internal payment
      // or a clipped set of siblings rules out automatic selection, even
      // when the transaction has only a single root value or token log.
      if (facts.length >= pairLimit || facts.some((r) => r.kind === 'internal'))
        for (const p of payments) p.ambiguous = true
      if (facts.length >= pairLimit) return payments
      for (const p of payments) {
        if (!p.asset.rawUnits) continue
        const details = tokenDetails(p, facts)
        if (details === 'conflict') return
        if (details !== 'missing') {
          p.asset = details
          delete p.asset.rawUnits
        }
      }
      return payments
    }
    const c = checkSource(network, tx, rows[0])
    if (!c) return
    if (c.source.receipt.status === '0x0') return []
    let facts = await lookupFacts(c.time)
    if (facts?.length === pairLimit && reader.receiptWindow && network !== 'bittensor_evm') {
      facts = await expandTransaction(
        facts,
        (range) => lookupFacts(c.time, range),
        (row) => sameBlock(row, c)
      )
    } else if (facts && facts.length >= pairLimit) return
    if (!facts) return
    const checked = decide(c, facts, !!reader.receiptWindow)
    if (checked && reader.receiptWindow && network !== 'bittensor_evm') {
      const contacts = swapContacts(c, checked)
      if (contacts.size) swaps.set(tx, contacts)
    }
    return checked
  }

  async function transaction(hash: string): Promise<Payment[] | undefined> {
    const parsed = word.safeParse(hash)
    if (!parsed.success) return
    const tx = parsed.data
    if (!cache.has(tx)) {
      // The per-pair page limit still rejects clipped reads. A dated case
      // can have many independent complete pages for different contacts.
      if (cache.size >= (reader.receiptWindow ? 1000 : pairLimit)) return
      cache.set(tx, lookup(tx))
    }
    return cache.get(tx)
  }

  async function pair(
    rows: Row[],
    from: string,
    to: string,
    day: string
  ): Promise<Payment[] | undefined> {
    if (rows.length >= pairLimit) return
    const results: Payment[] = []
    const seen = new Map<string, Payment[]>()
    for (const row of rows) {
      if (
        typeof row.tx_id !== 'string' ||
        row.from_address !== from ||
        row.to_address !== to ||
        (row.network !== undefined && row.network !== paymentNetworks[network].graph)
      )
        return
      const tx = row.tx_id.toLowerCase()
      if (!seen.has(tx)) {
        const movements = await transaction(tx)
        if (!movements) return
        const matches = movements.filter(
          (p) => p.from === from && p.to === to && dayOf(p.time) === day
        )
        seen.set(tx, matches)
        results.push(...matches)
      }
      const matches = seen.get(tx)!
      if (
        !matches.length ||
        matches.some(
          (p) =>
            p.block !== row.block_height ||
            p.time !== row.block_timestamp ||
            (row.block_hash != null && row.block_hash !== p.version)
        )
      )
        return
    }
    return results
  }
  return {
    transaction,
    pair,
    swapPeers: (p: Payment) => swaps.get(p.key[1])?.get(p.asset.contract),
  }
}
