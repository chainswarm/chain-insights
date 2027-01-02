import { readPayout, type Payout } from './across-router.js'
import { wrappedInput, type NativeInput } from './across-native.js'
import { matchesRoute, readDispatch, readExecution } from './ccip-receipts.js'
import * as z from 'zod'
import {
  decideDelivery,
  messageWindows,
  type AttemptRead,
  type Execution,
} from '../investigation/payments/bridge-delivery.js'
import type { EvmNetwork } from '../investigation/payments/networks.js'
import { principal } from '../investigation/payments/principal.js'
import { readDeposit, readFill, acrossVersion, type Deposit } from './across-receipts.js'
import { chainIds, only, spansCover, type Coverage, type Span } from './bridge-coverage.js'
import { checkSource, pointReceipt, createEvmPayments } from './evm-payments.js'
import type { Payment } from './payment-evidence.js'
import { read, type EvidenceReader } from './payment-graph.js'

import { hash, index, amount, type crossingSchema } from './result/crossing.js'
const observation = z.object({
  // The graph can render a warehouse DATE as UTC midnight. Refuse a
  // timestamp with a nonzero time or offset instead of shifting its day.
  block_date: z
    .string()
    .transform((v) => v.replace(/T00:00:00(?:\.000)?Z$/, ''))
    .pipe(z.iso.date()),
  block_height: index,
  tx_id: hash,
  source_kind: z.literal('LOG'),
  source_index: index,
  protocol: z.enum(['ACROSS', 'CCIP']),
  direction: z.enum(['INBOUND', 'OUTBOUND']),
  message_namespace: z.enum(['ACROSS_DEPOSIT_ID', 'CCIP_MESSAGE_ID']),
  message_id: hash,
  counterpart_chain_id: z.string(),
  amount_raw: amount.nullable(),
  lifecycle_state: z.string(),
})
const prefix = 'USE facts MATCH (a:Address)-[x:BRIDGE_CROSSING]->(b:Address) WHERE '
const projection =
  ' RETURN ' +
  Object.keys(observation.shape)
    .map((k) => 'x.' + k + ' AS ' + k)
    .join(', ') +
  ' LIMIT 50'

async function lookup(reader: EvidenceReader, ledger: EvmNetwork, where: string) {
  const page = (
    await read(reader, [{ id: 'bridge', query: prefix + where + projection }], ledger)
  ).get('bridge')
  if (!page || page.length >= 50) return
  const parsed = z.array(observation).safeParse(page)
  return parsed.success ? parsed.data : undefined
}

export async function receipt(reader: EvidenceReader, ledger: EvmNetwork, tx: string) {
  const available = await reader.bridgeCoverage?.()
  const projection =
    reader.receiptWindow || available?.some((s) => s.chain_id === chainIds[ledger])
      ? pointReceipt
      : 't.dex_source AS dex_source, t.tx_key AS tx_key, t.block_timestamp AS block_timestamp'
  const query = 'USE chain MATCH (t:Transaction {tx_id: "' + tx + '"}) RETURN ' + projection
  const rows = (await read(reader, [{ id: 'receipt', query }], ledger)).get('receipt')
  if (rows?.length === 1) return checkSource(ledger, tx, rows[0])
}

function atBlock(spans: Span[], block: number, time: number) {
  return only(
    spans.filter(
      (s) => s.first <= block && s.last >= block && s.start <= time && time < s.end_exclusive
    )
  )
}
type Source = { selected: Payment; sent: Deposit; inbound: Span[]; nativeInput?: NativeInput }

// Called only after narrowing to a single transaction. An unverified
// dispatch can never replace an explicit selection or identify a victim.
export async function discoverDeposit(
  reader: EvidenceReader,
  origin: EvmNetwork,
  payments: Payment[],
  coverage: Coverage
): Promise<Source | undefined> {
  const first = payments[0]
  if (!first || !hash.safeParse(first.key[1]).success) return
  const ccip = origin === 'bittensor_evm'
  const protocol = ccip ? 'CCIP' : 'ACROSS'
  const source = coverage.filter(
    (s) =>
      s.direction === 'OUTBOUND' &&
      s.protocol === protocol &&
      s.version === (ccip ? 'onramp-2.0.0' : acrossVersion) &&
      s.chain_id === chainIds[origin] &&
      first.block >= s.first &&
      first.block <= s.last &&
      first.time >= s.start &&
      first.time < s.end_exclusive
  )
  if (!source.some((s) => payments.some((p) => p.to === (ccip ? s.ccip?.source_pool : s.emitter))))
    return
  const tx = first.key[1]
  const found = await lookup(reader, origin, 'x.tx_id = "' + tx + '"')
  if (found?.length !== 1) return
  const [row] = found
  if (
    row.protocol !== protocol ||
    row.message_namespace !== (ccip ? 'CCIP_MESSAGE_ID' : 'ACROSS_DEPOSIT_ID') ||
    row.tx_id !== tx ||
    row.block_height !== first.block ||
    row.direction !== 'OUTBOUND' ||
    row.lifecycle_state !== 'INITIATED' ||
    row.block_date !== new Date(first.time).toISOString().slice(0, 10)
  )
    return
  const destination = only(
    (['ethereum', 'robinhood'] as const).filter(
      (n) => chainIds[n] === row.counterpart_chain_id && n !== origin
    )
  )
  if (!destination || (ccip && destination !== 'robinhood')) return
  const span = atBlock(
    source.filter((s) => s.counterpart_chain_id === chainIds[destination]),
    first.block,
    first.time
  )
  if (!span) return
  const checked = await receipt(reader, origin, tx)
  if (!checked || checked.time !== first.time || checked.block !== row.block_height) return
  const sent = ccip
    ? readDispatch(checked, row.source_index, row.message_id, span)
    : readDeposit(checked, row.source_index, row.message_id, span, destination)
  if (!sent || sent.debit.raw !== row.amount_raw) return
  const token = principal(payments, sent.debit)
  const native = reader.receiptWindow && wrappedInput(checked, payments, sent)
  if (
    sent.across &&
    token &&
    payments.some(
      (p) =>
        p.asset.contract === 'native' &&
        p.from === sent.debit.sender &&
        p.to === sent.debit.receiver &&
        p.raw === sent.debit.raw
    )
  )
    return
  const selected = native?.selected ?? token
  if (!selected) return
  const inbound = coverage.filter(
    (s) =>
      s.direction === 'INBOUND' &&
      s.protocol === protocol &&
      s.version === (ccip ? 'offramp-2.0.0' : acrossVersion) &&
      s.chain_id === chainIds[destination] &&
      s.counterpart_chain_id === chainIds[origin] &&
      (!ccip || (!!sent.ccip && matchesRoute(s, sent.ccip))) &&
      s.assets.some(
        (a) =>
          a.input.contract === sent.debit.contract &&
          a.output.contract === sent.dispatch.outputContract &&
          a.input.decimals === sent.debit.decimals &&
          a.output.decimals === sent.outputDecimals
      )
  )
  return { selected, sent, inbound, ...(native && { nativeInput: native.proof }) }
}

function position(r: Execution['receipt']) {
  return {
    network: r.network,
    tx_id: r.transaction,
    block_height: r.block,
    block_hash: r.blockHash,
    block_timestamp: r.timestamp,
    log_index: r.log,
  }
}

export async function traceDelivery(
  reader: EvidenceReader,
  source: Pick<Source, 'sent' | 'inbound' | 'nativeInput'>,
  requested: number
): Promise<z.infer<typeof crossingSchema>> {
  const { sent, inbound } = source
  const { dispatch } = sent
  const { message } = dispatch
  const { origin, destination } = message
  const reads: AttemptRead[] = []
  const payouts = new Map<Execution, Payout>()
  const remote = chainIds[origin]
  const windows = messageWindows(dispatch.source.timestamp, requested)
  const cutoff = windows.at(-1)?.end ?? requested
  for (const window of windows) {
    const page: AttemptRead = {
      window,
      attempts: [],
      coverage: 'unavailable',
      routeCovered: spansCover(inbound, window.start, window.end),
    }
    reads.push(page)
    if (!page.routeCovered) continue
    const where =
      'x.block_date = "' +
      window.day +
      '" AND x.protocol = "' +
      message.protocol +
      '" AND x.direction = "INBOUND" AND x.counterpart_chain_id = "' +
      remote +
      '" AND x.message_namespace = "' +
      message.namespace +
      '" AND x.message_id = "' +
      message.id +
      '"'
    const found = await lookup(reader, destination, where)
    if (!found) continue
    const attempts: Execution[] = []
    page.attempts = attempts
    page.coverage = 'complete'
    for (const row of found) {
      if (
        row.protocol !== message.protocol ||
        row.message_namespace !== message.namespace ||
        row.direction !== 'INBOUND' ||
        row.message_id !== message.id ||
        row.counterpart_chain_id !== remote ||
        row.block_date !== window.day ||
        !['EXECUTED', 'FAILED'].includes(row.lifecycle_state)
      ) {
        page.coverage = 'unavailable'
        continue
      }
      const c = await receipt(reader, destination, row.tx_id)
      if (
        !c ||
        c.block !== row.block_height ||
        new Date(c.time).toISOString().slice(0, 10) !== window.day
      ) {
        page.coverage = 'unavailable'
        continue
      }
      if (c.time < window.start || c.time >= window.end) continue
      const span = atBlock(inbound, c.block, c.time)
      let execution =
        span &&
        (sent.ccip
          ? readExecution(c, row.source_index, span, sent)
          : readFill(c, row.source_index, span, sent))
      if (
        !execution &&
        span &&
        sent.across &&
        !sent.across.action &&
        reader.receiptWindow &&
        c.source.transaction.native_calls?.length
      ) {
        const payments = await createEvmPayments(destination, reader).transaction(row.tx_id)
        if (payments) execution = readFill(c, row.source_index, span, sent, payments)
      }
      if (
        !execution ||
        (execution.status === 'success'
          ? row.lifecycle_state !== 'EXECUTED' || execution.credit.raw !== row.amount_raw
          : row.lifecycle_state !== 'FAILED')
      ) {
        page.coverage = 'unavailable'
        continue
      }
      if (sent.across?.action && execution.status === 'success') {
        const payout = readPayout(c, row.source_index, sent)
        if (payout) payouts.set(execution, payout)
      }
      attempts.push(execution)
    }
  }
  const decision = decideDelivery(dispatch, cutoff, reads)
  const out = {
    protocol: message.protocol,
    message_namespace: message.namespace,
    message_id: message.id,
    source: position(dispatch.source),
    destination,
    fee_raw: dispatch.feeRaw,
    ...(source.nativeInput && { native_input: source.nativeInput }),
    end_exclusive: cutoff,
    ...(cutoff < requested && { requested_end_exclusive: requested }),
    attempts: decision.attempts.map((a) => ({ ...position(a.receipt), status: a.status })),
  }
  if (decision.state === 'delivered') {
    const { credit, receipt } = decision.delivery
    return {
      ...out,
      result: {
        state: 'delivered',
        ...(credit.release && { native_output: credit.release }),
        ...(sent.across?.action && {
          action_id: sent.across.action,
          payout: payouts.get(decision.delivery),
        }),
        receipt: position(receipt),
        credit: {
          asset_contract: credit.contract,
          raw_amount: credit.raw,
          recipient: credit.recipient,
          decimals: sent.outputDecimals,
          event_index: credit.event,
          edge_index: credit.edge,
        },
      },
    }
  }
  return {
    ...out,
    result:
      decision.state === 'gap' ? { state: 'gap' } : { state: 'open', reason: decision.reason },
  }
}

export function deliveryNext(
  crossing: z.infer<typeof crossingSchema> | undefined,
  bridgeEnd?: string
) {
  if (!crossing || crossing.result.state !== 'delivered') return []
  const { receipt, credit, payout } = crossing.result
  return [
    {
      tool: 'aml_money_trail',
      arguments: {
        network: crossing.destination,
        tx_hash: receipt.tx_id,
        event_index: credit.event_index,
        edge_index: credit.edge_index,
        ...(bridgeEnd && { bridge_end: bridgeEnd }),
      },
      why: 'Inspect the verified destination credit without counting the principal again.',
    },
    ...(payout
      ? [
          {
            tool: 'aml_money_trail',
            arguments: {
              network: crossing.destination,
              tx_hash: receipt.tx_id,
              event_index: payout.payout_call,
              edge_index: 2,
              ...(bridgeEnd && { bridge_end: bridgeEnd }),
            },
            why: 'Check the separate native payout from the adapter. Keep the token credit as a receipt of the same crossing.',
          },
        ]
      : []),
  ]
}
