import { adapters, confirmsPayout, entryRouter } from './across-router.js'
import { findOrder, orderNext } from './router-reader.js'
import { mintObservations } from './mint-observations.js'
import { activityReader, scopeOf, beforeEnd, type ReceiptWindow } from './receipt-window.js'
import { grossRouterCall, handoverNext, handoverTarget, nativeHandover } from './native-handover.js'
import { matchSale, nativeSaleCredit, saleNext } from './sale-receipts.js'
import { settlement } from './result/settlement.js'
import { chainIds } from './bridge-coverage.js'
import { issuances } from './evm-payments.js'
import { discoverDeposit, traceDelivery, receipt, deliveryNext } from './bridge-reader.js'
import * as z from 'zod'
import { pairLimit, pairQuery, read, type EvidenceReader } from './payment-graph.js'
export type { EvidenceReader } from './payment-graph.js'
import {
  checkedProfile,
  fits,
  maxReads,
  participantPayments,
  profileQuery,
  readTrail,
} from './payment-discovery.js'
import { exchangeRole, sharedWallet } from './trail-wallet.js'
import { paymentSource, type PaymentSource } from './payment-source.js'
import { isEvmNetwork, paymentNetworkNames } from '../investigation/payments/networks.js'
import { parseNetworkAddress } from './network-address.js'
import { isDeepStrictEqual } from 'node:util'
import { answered, failedWith, respond, type ToolReply } from './result/decide.js'
import { EVM_TX_INPUT, EXTRINSIC_INPUT, savedPage, selectionToken } from './result/payments.js'
import {
  account,
  sameAsset,
  uniquePayments,
  displayedPayment,
  evidencePage,
  maxDepth,
  observedInput,
  selectPayment,
  type Block,
  type Locator,
  type Payment,
} from './payment-evidence.js'

export const AML_MONEY_TRAIL_TOOL = 'aml_money_trail'
export const AML_MONEY_TRAIL_DESCRIPTION =
  'Trace a payment forward from its recipient on Bittensor (native TAO) or an EVM network (native value and ERC-20). A transaction alone assigns no roles. A reported victim must be the sender and a reported scammer must be the recipient. Give a transaction or either reported address. Narrow with a UTC day. When several movements match, ask for the transaction, event_index and edge_index. Show checked transfers on pauses. Use the same selection and continuation to resume. For local pages use first_page as continuation with view=saved and pass saved_page for later pages. Saved pages cost no units. Report related.links separately from the forward trail. Match receipts in rows or related.extra_receipts by direction and time interval. A sending exchange is not a deposit. Only a separate SWEPT record shows a sweep. When asked for related exchanges, use first_page with view=exchanges for bounded free checks. Never infer ownership. Local cases remain until removed. Never retry an unknown bill. Separate observed transfers, FIFO estimates and possible withdrawals. A transfer-only estimate excludes Root staking, fees and opening balances. Use detail.handover for native Bittensor gateway payouts and router refunds. Follow only the indicated principal event on bittensor_evm. Never add the EVM call value twice. Keep detail.issuances separate from payments. Later debits by the recipient do not prove how they were funded. Use detail.sale for a matched order, debit and payment to its recorded receiver. A trade alone proves no proceeds. Check detail.crossing for a bridge. Only delivered permits following the exact destination receipt. A gap ends at end_exclusive. Open work proves no absence. Never add a credit to the source total. A payment alone cannot establish theft or ownership. In any answer, never call an address safe.'
export const moneyTrailRequest = z.strictObject({
  view: z
    .enum(['saved', 'exchanges'])
    .optional()
    .describe(
      'With first_page and the original selection, saved reads only local evidence. exchanges checks related wallets using free units.'
    ),
  saved_page: z
    .string()
    .regex(savedPage)
    .optional()
    .describe(
      'Next local evidence page. Use only with view=saved and the same first_page continuation.'
    ),
  budget_units: z
    .int()
    .positive()
    .optional()
    .describe(
      'Cumulative free-unit threshold. A batch can cross it. Omit to use available free units.'
    ),
  network: z.enum(paymentNetworkNames),
  tx_hash: z
    .union([z.string().regex(EXTRINSIC_INPUT), z.string().regex(EVM_TX_INPUT)])
    .optional()
    .describe('Bittensor block-extrinsic ID or 0x transaction hash on an EVM network.'),
  victim: z.string().optional().describe('Reported sender of the selected payment.'),
  scammer: z.string().optional().describe('Reported recipient of the selected payment.'),
  bridge_end: z.iso
    .datetime()
    .optional()
    .describe(
      'Exclusive UTC end of the bridge check. Defaults to midnight after the following UTC day. Later requests report the two-day limit in end_exclusive and preserve requested_end_exclusive.'
    ),
  day: z.iso.date().optional().describe('UTC day of the selected payment.'),
  event_index: z
    .int()
    .nonnegative()
    .optional()
    .describe('Event number. Use both indexes together.'),
  edge_index: z
    .int()
    .nonnegative()
    .optional()
    .describe(
      'Transfer edge within the event. For EVM use 0 for a token log, 1 for root value and 2 for an internal call.'
    ),
  continuation: z
    .string()
    .regex(selectionToken)
    .optional()
    .describe('Use the exact original selection with the returned local cursor.'),
})

const maxPairs = 8
const scope =
  'Native TAO on the UTC day of the selected transaction. Up to 3 onward hops and 8 address pairs. Each page covers up to 32 transaction positions.'
type Gap = { part: string; code: string; reason: string }
const missing = (part: string, reason: string): Gap => ({ part, code: 'incomplete', reason })

// A hosted point lookup can finish its own receipt. Its payout, delivery
// or conversion still needs an independent selection on the next branch.
function pointStatus(window: ReceiptWindow | undefined, gap?: Gap) {
  return window && !gap
    ? { state: 'complete' as const, observations: scopeOf(window) }
    : { state: 'waiting' as const }
}
const selectedGap = missing(
  'payment',
  'No unique checked payment could be read. Check the transaction, event and edge, or retry when the source is available.'
)
const historyGap = missing(
  'allocation',
  'The opening balance and full history are unknown. Later observed payments have no attributed amount.'
)

type Pair = { from: string; to: string }
function candidates(address: string, block: Block): string {
  return (
    `USE topology MATCH (a:Address {address:"${address}"})-[f:FLOWED_TO]->(b:Address) ` +
    `WHERE f.first_seen_timestamp <= ${block.end} AND f.last_seen_timestamp >= ${block.time} ` +
    'RETURN a.address AS from_address, b.address AS to_address, f.first_seen_timestamp AS first_seen_timestamp, ' +
    `f.last_seen_timestamp AS last_seen_timestamp ORDER BY first_seen_timestamp, to_address LIMIT ${maxPairs + 1}`
  )
}
async function follow(selected: Payment, later: Payment[], block: Block, provider: PaymentSource) {
  const { network, reader } = provider
  // A later event in the same transaction still needs an eligible sender.
  const movements: Payment[] = []
  const seen = new Set([selected.from])
  const pairs = new Set<string>()
  let frontier = [selected.to]
  let partial = Boolean(selected.incomplete || selected.ambiguous)
  for (let depth = 0; depth < maxDepth && frontier.length && pairs.size < maxPairs; depth++) {
    const unvisited = [...new Set(frontier)].filter((a) => !seen.has(a)).sort()
    if (unvisited.length > maxPairs) partial = true
    const candidatesToCheck = unvisited.slice(0, maxPairs)
    const profiles = await read(
      reader,
      candidatesToCheck.map((a, i) => ({
        id: 'profile' + i,
        query: profileQuery(a),
      })),
      network
    )
    const wallets = candidatesToCheck.filter((a, i) => {
      seen.add(a)
      const w = checkedProfile(a, profiles.get('profile' + i))
      if (w && !sharedWallet(w) && !exchangeRole(w)) return true
      partial = true
      return false
    })
    const debits = later.filter((p) => wallets.includes(p.from))
    movements.push(...debits)
    frontier = debits.map((p) => p.to)
    if (!wallets.length) break
    const links = await read(
      reader,
      wallets.map((a, i) => ({ id: 'links' + i, query: candidates(a, block) })),
      network
    )
    const batch: Pair[] = []
    for (const [i, from] of wallets.entries()) {
      const rows = links.get('links' + i)
      if (!rows || rows.length > maxPairs) partial = true
      for (const row of rows?.slice(0, maxPairs) ?? []) {
        const { to_address: to, first_seen_timestamp: first, last_seen_timestamp: last } = row
        if (
          !account(to, network) ||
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
      batch.map((pair, i) => ({
        id: 'pair' + i,
        query: pairQuery(pair, block.day, isEvmNetwork(network)),
      })),
      network
    )
    for (const [i, { from, to }] of batch.entries()) {
      const rows = facts.get('pair' + i)
      if (!rows || rows.length >= pairLimit) {
        partial = true
        continue
      }
      const payments = (await provider.pair(rows, from, to, block.day))?.filter((p) =>
        sameAsset(p, selected)
      )
      if (!payments) {
        partial = true
        continue
      }
      if (payments.some((p) => p.incomplete || p.ambiguous)) partial = true
      movements.push(...payments)
      if (payments.some((p) => p.time >= block.time)) frontier.push(to)
    }
  }
  return { movements, partial: partial || frontier.some((a) => !seen.has(a)) }
}

export async function handleAmlMoneyTrail(
  args: unknown,
  reader: EvidenceReader,
  collect?: (
    rows: import('./result/payments.js').PaymentRow[],
    final: object,
    history?: Payment[]
  ) => void
): Promise<ToolReply> {
  const parsed = moneyTrailRequest.safeParse(args)
  const refuse = (
    why = 'Check the network, transaction and reported addresses. Use event and edge together. Continue with the same selection and matching receipts.'
  ) => respond(AML_MONEY_TRAIL_TOOL, args, failedWith('invalid_tx_hash: ' + why))
  if (!parsed.success || parsed.data.view || parsed.data.saved_page) return refuse()
  const { network, day, continuation, victim, scammer } = parsed.data
  const evm = isEvmNetwork(network)
  const sender = victim === undefined ? undefined : parseNetworkAddress(network, victim)
  const recipient = scammer === undefined ? undefined : parseNetworkAddress(network, scammer)
  let { tx_hash, event_index, edge_index } = parsed.data
  if (
    (sender && !sender.ok) ||
    (recipient && !recipient.ok) ||
    (sender && recipient && sender.address === recipient.address) ||
    (tx_hash && !(evm ? EVM_TX_INPUT : EXTRINSIC_INPUT).test(tx_hash)) ||
    (!tx_hash && ((!sender && !recipient) || event_index !== undefined)) ||
    (event_index === undefined) !== (edge_index === undefined) ||
    (continuation && event_index === undefined)
  )
    return refuse()

  const subject = { victim: sender?.address, scammer: recipient?.address, day }
  const roles = {
    direction: 'forward',
    reported_victim: subject.victim ?? null,
    reported_scammer: subject.scammer ?? null,
    sender: null,
    recipient: null,
  }
  const coverage =
    evm && !reader.payoutOnly && reader.bridgeCoverage ? await reader.bridgeCoverage() : []
  const directed = !!(sender || recipient)
  // Use a point receipt for the seed of an authenticated bridge search.
  // Leave ordinary transaction exploration and exposure calls unchanged.
  const point =
    evm &&
    tx_hash &&
    (directed || parsed.data.bridge_end || event_index !== undefined) &&
    coverage.some(
      (s) =>
        s.chain_id === chainIds[network] &&
        ((edge_index === 0 && !!parsed.data.bridge_end) ||
          (s.direction === 'OUTBOUND' && edge_index === undefined))
    )
  // Read settlement evidence only for an explicitly selected internal payment.
  // Keep the normal transaction reader for unrelated calls.
  const payoutReceipt =
    evm &&
    tx_hash &&
    edge_index === 2 &&
    event_index !== undefined &&
    (reader.receiptWindow || coverage.some((s) => s.chain_id === chainIds[network]))
      ? await receipt(reader, network, tx_hash.toLowerCase())
      : undefined
  const payoutTx = payoutReceipt?.source.transaction
  const payout =
    payoutTx?.sell_order ||
    payoutTx?.native_calls?.some(
      (call) => call.from_address === settlement && call.call_index === event_index
    )
      ? payoutReceipt
      : undefined
  const source = paymentSource(
    network,
    point || payout ? { ...reader, bridgeOrigin: tx_hash?.toLowerCase() } : reader
  )
  const activitySource = (time: number) => {
    const daily = activityReader(source.reader, network, time)
    return daily === source.reader ? source : paymentSource(network, daily)
  }
  const report = (values: object) =>
    respond(AML_MONEY_TRAIL_TOOL, args, answered({ network, ...values }))
  const choice = (payments: Payment[], selectedDay?: string, gross?: Payment) =>
    report({
      rows: payments.map((p) => displayedPayment('choice', p, p.block, p.time)),
      detail: {
        ...roles,
        state: 'choose',
        tx_hash: tx_hash ?? null,
        event_index: null,
        edge_index: null,
        day: selectedDay ?? null,
        transactions: 0,
        continuation: null,
        scope: gross
          ? 'Token legs of the router call. The gross call value (' +
            gross.raw +
            ' raw units, event 0, edge 1) funds these legs. Do not add it again.'
          : 'Checked transfers matching the requested payment or reported participants.',
      },
      ...(payments.some((p) => p.ambiguous)
        ? {
            not_read: [
              missing(
                'transfers',
                'The transaction has additional movements that could not be verified.'
              ),
            ],
          }
        : {}),
      hint: 'Choose a transaction ID, event and edge. A matching receipt alone does not establish theft.',
    })

  const noMatch = (hint: string) =>
    collect
      ? report({
          rows: [],
          hint,
          not_read: [selectedGap],
          detail: {
            ...roles,
            tx_hash: tx_hash?.toLowerCase() ?? null,
            event_index: event_index ?? null,
            edge_index: edge_index ?? null,
            day: day ?? null,
            transactions: 0,
            state: 'unavailable',
            continuation: null,
            scope: 'No unique receipt matched the supplied payment selection.',
          },
        })
      : refuse(hint)
  let participant: Payment | undefined
  if (!tx_hash) {
    const matches = await participantPayments(subject, source).catch(() => undefined)
    if (!matches?.length)
      return noMatch(
        'No unique checked payment. Narrow the wallet search with a UTC day or supply the transaction ID.'
      )
    if (matches.length > 1 || matches[0].ambiguous) return choice(matches, day)
    participant = matches[0]
    ;[, tx_hash, event_index, edge_index] = participant.key
  }
  tx_hash = tx_hash.toLowerCase()
  const command: Locator =
    event_index !== undefined && edge_index !== undefined
      ? { network, tx_hash, event_index, edge_index, continuation }
      : { network, tx_hash }
  const candidates = await source.transaction(tx_hash).catch(() => undefined)
  let payments = candidates && uniquePayments(candidates)
  if (payout && payments && event_index !== undefined) {
    const credit = nativeSaleCredit(payout, payments, event_index)
    if (credit) payments = uniquePayments([...payments, credit])
  }
  let selection = selectPayment(command, payments, (p) => fits(p, subject))
  // A transaction on its own still presents all the choices. A reported
  // role narrows the search but cannot replace the authenticated debit.
  const bridge =
    evm &&
    payments &&
    !reader.payoutOnly &&
    reader.bridgeCoverage &&
    (selection.kind === 'selected' ||
      (selection.kind === 'choose' &&
        (directed || network === 'bittensor_evm') &&
        event_index === undefined))
      ? await discoverDeposit(reader, network, payments, coverage)
      : undefined
  if (selection.kind === 'choose' && bridge && selection.candidates.includes(bridge.selected)) {
    if (!directed && network === 'bittensor_evm') {
      const call = await receipt(reader, network, tx_hash)
      const gross = call && grossRouterCall(call, bridge, selection.candidates)
      return choice(
        selection.candidates.filter((p) => p !== gross),
        day,
        gross
      )
    }
    const [, , event_index, edge_index] = bridge.selected.key
    selection = selectPayment({ network, tx_hash, event_index, edge_index }, payments, (p) =>
      fits(p, subject)
    )
  }
  // Keep the receiver distinct from the seller. A transfer to a
  // settlement alone cannot prove a sale or a spendable output.
  const possibleSales =
    selection.kind === 'selected'
      ? [selection.selected]
      : selection.kind === 'choose' && directed && event_index === undefined
        ? selection.candidates
        : []
  const debits = possibleSales.filter((p) => p.kind === 'erc20' && p.to === settlement)
  const saleReceipt =
    evm &&
    payments &&
    debits.length &&
    (reader.receiptWindow || coverage.some((s) => s.chain_id === chainIds[network]))
      ? await receipt(reader, network, tx_hash)
      : undefined
  const sales =
    saleReceipt && payments
      ? debits.flatMap((debit) => {
          const sale = matchSale(saleReceipt, debit, payments)
          return sale ? [{ ...sale, debit }] : []
        })
      : []
  const verifiedSale = sales.length === 1 ? sales[0] : undefined
  if (selection.kind === 'choose' && verifiedSale) {
    const [, , event_index, edge_index] = verifiedSale.debit.key
    selection = selectPayment({ network, tx_hash, event_index, edge_index }, payments, (p) =>
      fits(p, subject)
    )
  }
  const at = payments?.[0]?.time
  const base = {
    ...roles,
    tx_hash,
    event_index: event_index ?? null,
    edge_index: edge_index ?? null,
    day: at ? new Date(at).toISOString().slice(0, 10) : null,
    transactions: 0,
    scope: evm ? 'Verified EVM payments on the requested network.' : scope,
    continuation: null,
  }
  const unavailable = () =>
    report({ rows: [], detail: { ...base, state: 'unavailable' }, not_read: [selectedGap] })
  if (
    evm &&
    !sender &&
    !recipient &&
    !continuation &&
    (selection.kind === 'missing' || selection.kind === 'conflict') &&
    (event_index === undefined || edge_index === 0) &&
    reader.bridgeCoverage
  ) {
    const checked = await receipt(reader, network, tx_hash)
    if (
      checked &&
      (!reader.receiptWindow ||
        (beforeEnd(reader.receiptWindow, checked.time) &&
          checked.block <= reader.receiptWindow.finalHeight &&
          (checked.block !== reader.receiptWindow.finalHeight ||
            checked.version === reader.receiptWindow.finalHash))) &&
      (!day || new Date(checked.time).toISOString().slice(0, 10) === day)
    ) {
      const issued = issuances(checked).filter(
        (i) => event_index === undefined || i.log_index === event_index
      )
      const window = reader.receiptWindow
      if (window && issued.length === 1 && event_index !== undefined && edge_index === 0) {
        const {
          rows,
          issuerGap = false,
          ...context
        } = (await mintObservations(activitySource(checked.time), checked, issued[0]).catch(
          () => undefined
        )) ?? {
          rows: undefined,
          issuerGap: false,
        }
        return report({
          found: true,
          rows: rows ?? [],
          detail: {
            ...base,
            day: new Date(checked.time).toISOString().slice(0, 10),
            state: rows && !issuerGap ? 'complete' : 'waiting',
            transactions: new Set(rows?.map((row) => row.tx_id)).size,
            issuances: issued,
            ...context,
            observations: scopeOf(window),
            scope:
              'Token issuance and separate later debits by the recipient within the verified window. Stop at custody.',
          },
          not_read: issuerGap
            ? [
                missing(
                  'incoming issuances',
                  'Earlier issuer evidence for an incoming sender could not be checked.'
                ),
              ]
            : rows
              ? []
              : [
                  missing(
                    'transfers',
                    'The recipient or its later token payments could not be checked.'
                  ),
                ],
          hint: 'Reopen each candidate by transaction, event and edge. The issuance has no payer and does not establish how the recipient funded a later payment.',
        })
      }
      if (issued.length && issued.length <= 100)
        return report({
          found: true,
          rows: [],
          detail: {
            ...base,
            day: new Date(checked.time).toISOString().slice(0, 10),
            state: 'waiting',
            transactions: 1,
            issuances: issued,
            scope: 'Checked token issuance in raw units. No upstream transfer is implied.',
          },
          not_read: [
            missing(
              'allocation',
              'The issuance alone cannot establish a payer or source allocation.'
            ),
          ],
          hint: 'Report issuance separately. Follow the recipient only as an observation unless a directed message proves the source.',
        })
    }
  }
  if (selection.kind === 'missing') {
    // A failed reread does not make the saved selection invalid.
    if (!payments) return unavailable()
    return continuation ? refuse() : unavailable()
  }
  if (selection.kind === 'conflict')
    return noMatch('No movement matches all supplied roles, dates and coordinates.')
  if (selection.kind === 'choose') return choice(selection.candidates, base.day ?? undefined)
  const { selected, later } = selection
  if (participant && !isDeepStrictEqual(participant, selected)) return unavailable()
  const indexes = { event_index: selected.key[2], edge_index: selected.key[3] }
  const end = parsed.data.bridge_end
    ? Date.parse(parsed.data.bridge_end)
    : (Math.floor(selected.time / 86400000) + 2) * 86400000
  if (parsed.data.bridge_end && (!evm || !Number.isSafeInteger(end) || end <= selected.time))
    return refuse('The exclusive bridge end must follow the selected EVM payment.')
  const crossing =
    bridge?.selected === selected ? await traceDelivery(reader, bridge, end) : undefined
  const selectedDetails = {
    ...(crossing && { crossing }),
    ...base,
    ...indexes,
    sender: selected.from,
    recipient: selected.to,
    ...(evm ? { mode: 'evm-trail' } : {}),
  }
  if (reader.payoutOnly) {
    const window = reader.receiptWindow
    if (
      continuation ||
      !window ||
      !payoutReceipt ||
      !confirmsPayout(payoutReceipt, selected) ||
      !beforeEnd(window, selected.time) ||
      selected.block > window.finalHeight ||
      (selected.block === window.finalHeight && selected.version !== window.finalHash)
    )
      return refuse('The requested adapter payout cannot be verified.')
    const rows = [displayedPayment('selected', selected, selected.block, selected.time)]
    collect?.(rows, {}, [selected])
    return report({
      found: true,
      rows,
      detail: {
        ...selectedDetails,
        ...pointStatus(window),
        transactions: 1,
        scope: 'One earlier native payout. No onward wallet search or attribution.',
      },
    })
  }
  if (network === 'bittensor' && handoverTarget(selected)) {
    if (continuation) return refuse()
    const pair = payments && (await nativeHandover(reader, payments, selected))
    const handover = pair?.handover
    const principal = handover?.kind === 'router' ? handover.dispatch : undefined
    const gap = !handover
      ? missing(
          'handover',
          'The native call, EVM receipt or matching payment could not be verified.'
        )
      : handover.kind === 'router' && !handover.outside_route && !principal
        ? missing(
            'router',
            'Only the native debit and refund were verified. No supported dispatch was established.'
          )
        : undefined
    const rows = [displayedPayment('selected', selected, selected.block, selected.time)]
    if (pair) {
      rows.push(
        displayedPayment('observed', pair.other, pair.other.block, pair.other.time, selected.key, 1)
      )
      for (const row of rows) row.block_hash = pair.handover.native_block_hash
    }
    collect?.(rows, {}, pair ? [selected, pair.other] : [selected])
    return report({
      found: true,
      rows,
      detail: {
        ...selectedDetails,
        ...(handover && { handover }),
        ...pointStatus(reader.receiptWindow, gap),
        transactions: 1,
        scope:
          'One native call and its embedded EVM transaction. Call value and native debit represent the same funds.',
      },
      not_read: gap ? [gap] : [],
      next: handoverNext(handover, rows),
      hint:
        handover?.kind === 'gateway'
          ? 'Follow the gateway payout once. Never add the native and EVM values.'
          : handover?.kind === 'router' && handover.outside_route
            ? 'The observed selector is outside this route. Stop at the source. No remote delivery is established.'
            : 'Keep gross, refund, execution, charge and principal separate. An observed debit does not establish a delivery.',
    })
  }
  if (
    (network === 'ethereum' || network === 'robinhood') &&
    reader.receiptWindow &&
    selected.to === entryRouter &&
    selected.asset.contract === 'native'
  ) {
    if (continuation) return refuse()
    const order = await findOrder(source, selected, coverage, end)
    const gap = order
      ? undefined
      : missing(
          'router',
          'No unique order release and matching deposit were verified. Keep this branch open.'
        )
    const rows = [displayedPayment('selected', selected, selected.block, selected.time)]
    collect?.(rows, {}, [selected])
    return report({
      found: true,
      rows,
      detail: {
        ...selectedDetails,
        ...(order && { router_order: order }),
        transactions: 1,
        ...pointStatus(reader.receiptWindow, gap),
        scope:
          'One router payment. The order lookup checks the same day and the next day within 1,024 blocks and the case cutoff.',
      },
      not_read: gap ? [gap] : [],
      next: orderNext(order, parsed.data.bridge_end),
      hint: 'Follow only a matched order. Never trace pooled router funds by amount or proximity.',
    })
  }
  // The receiving adapter is shared. Its token balance does not give
  // a caller authority to trace another user's withdrawal. A separate
  // crossing result identifies a native payout, when one can be proved.
  if (
    (network === 'ethereum' || network === 'robinhood') &&
    reader.receiptWindow &&
    selected.to === adapters[network].adapter &&
    selected.asset.contract === adapters[network].token
  ) {
    if (continuation) return refuse()
    const rows = [displayedPayment('selected', selected, selected.block, selected.time)]
    collect?.(rows, {}, [selected])
    return report({
      found: true,
      rows,
      detail: {
        ...selectedDetails,
        transactions: 1,
        ...pointStatus(reader.receiptWindow),
        scope: 'Token receipt at a shared adapter. This branch ends at the adapter.',
      },
      hint: 'A separate verified crossing must identify the native payout. Never trace the shared balance.',
    })
  }
  if (verifiedSale && selected === verifiedSale.debit) {
    if (continuation) return refuse()
    const { credit, sale } = verifiedSale
    const rows = [
      displayedPayment('selected', selected, selected.block, selected.time),
      displayedPayment('observed', credit, credit.block, credit.time, selected.key, 1),
    ]
    collect?.(rows, {}, [selected, credit])
    return report({
      found: true,
      rows,
      detail: {
        ...selectedDetails,
        sale,
        ...pointStatus(reader.receiptWindow),
        transactions: 1,
        scope:
          'One settled sell order with its checked seller debit and payee credit. No upstream allocation is implied.',
      },
      next: saleNext(sale, rows, parsed.data.bridge_end),
      hint: 'Show proceeds in their own asset. Follow the actual receiver separately and keep the trade fee separate from any service fees.',
    })
  }
  if (
    selected.to === settlement &&
    selected.kind === 'erc20' &&
    (saleReceipt || reader.receiptWindow)
  ) {
    if (continuation) return refuse()
    const rows = [displayedPayment('selected', selected, selected.block, selected.time)]
    collect?.(rows, {}, [selected])
    return report({
      found: true,
      rows,
      detail: {
        ...selectedDetails,
        state: 'waiting',
        transactions: 1,
        scope: 'Transfer to a settlement contract. The sale or its payee credit is unverified.',
      },
      not_read: [missing('settlement', 'Order, debit and credit could not all be matched.')],
      hint: 'Do not follow pooled settlement funds or infer proceeds.',
    })
  }
  if (crossing) {
    if (continuation) return refuse()
    const rows = [displayedPayment('selected', selected, selected.block, selected.time)]
    collect?.(rows, {}, [selected])
    const result = crossing.result
    const gap =
      result.state === 'open'
        ? missing('bridge', 'Incomplete bridge evidence. Keep this branch open.')
        : result.state === 'delivered' && result.action_id && !result.payout && reader.receiptWindow
          ? missing('router', 'The token credit is verified. The native payout remains unverified.')
          : crossing.requested_end_exclusive
            ? missing(
                'bridge',
                'The interval from end_exclusive to requested_end_exclusive was not searched.'
              )
            : undefined
    return report({
      found: true,
      rows,
      detail: {
        ...selectedDetails,
        transactions: 1,
        ...pointStatus(reader.receiptWindow, gap),
        scope:
          'One dispatch and its directed message through end_exclusive. Any later interval is unsearched. The destination credit belongs to the same payment.',
      },
      not_read: gap ? [gap] : [],
      next: deliveryNext(crossing, parsed.data.bridge_end),
      hint:
        result.state === 'delivered'
          ? 'Continue only from the destination credit. Keep allocation unknown.'
          : result.state === 'gap'
            ? 'No matching delivery through end_exclusive.'
            : 'Do not infer a delivery or absence from unfinished reads.',
    })
  }
  // A verified receipt can be available before token metadata and wallet
  // history. Preserve its exact units without inventing a decimal scale.
  if (selected.asset.rawUnits) {
    if (continuation) return refuse()
    return report({
      found: true,
      rows: [displayedPayment('selected', selected, selected.block, selected.time)],
      detail: {
        ...selectedDetails,
        transactions: 1,
        state: 'waiting',
        scope:
          'Verified token transfer in raw units. Token decimals and onward history are unavailable.',
      },
      not_read: [
        historyGap,
        missing('asset', 'No checked token decimals. The amount is in raw units.'),
        missing(
          'transfers',
          'The receipt does not establish internal calls or the subsequent balance history.'
        ),
      ],
      hint: 'Report the payment in raw units. Leave onward spending and the remaining balance unknown.',
    })
  }
  const next = (token: string | null) =>
    token
      ? [
          {
            tool: AML_MONEY_TRAIL_TOOL,
            arguments: {
              network,
              tx_hash,
              ...indexes,
              ...subject,
              ...(parsed.data.bridge_end && { bridge_end: parsed.data.bridge_end }),
              continuation: token,
            },
            why: 'Continue this payment on the same receipts.',
          },
        ]
      : []
  const precisionGap = () =>
    continuation
      ? refuse()
      : report({
          found: true,
          rows: [displayedPayment('selected', selected, selected.block, selected.time)],
          detail: { ...selectedDetails, transactions: 1, state: 'waiting' },
          not_read: [
            historyGap,
            missing(
              'asset',
              'Token precision changed or could not be verified. Only the selected receipt is shown.'
            ),
          ],
          hint: 'Use the selected receipt. Leave later amounts unknown.',
        })
  const daily = activitySource(selected.time)
  const trail = await readTrail(selected, later, daily, subject, continuation)
  if (trail?.kind === 'precision') return precisionGap()
  if (trail?.kind === 'invalid') return continuation ? refuse() : unavailable()
  if (trail) {
    collect?.(
      trail.allRows,
      { cluster: trail.cluster, candidates: trail.candidates },
      trail.checkedPayments
    )
    const more = trail.continuation
    const window = reader.receiptWindow
    const gaps = window
      ? []
      : [
          missing(
            'allocation',
            evm
              ? 'FIFO shares estimate spending of this asset. Opening balances, network fees and finality of the full history are unverified.'
              : trail.rootCoverage === 'partial'
                ? 'Root history is incomplete or inconsistent for one or more wallets. Shares for affected paths are unavailable. Opening balances and fees remain unverified.'
                : trail.rootCoverage === 'complete'
                  ? 'FIFO shares estimate native transfers with the supplied Root history. Opening balances and fees remain unverified.'
                  : 'Transfer-only FIFO estimate. Root staking, fees and opening balances are missing. Do not treat the shares as confirmed amounts.'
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
        ...selectedDetails,
        mode: evm ? 'evm-trail' : 'native-trail',
        transactions: trail.transactions,
        continuation: more,
        state: more ? 'continue' : window && !trail.limited ? 'complete' : 'waiting',
        ...(window && { observations: scopeOf(window) }),
        ...(trail.incoming?.length ? { incoming_issuances: trail.incoming } : {}),
        scope: window
          ? daily !== source
            ? 'Wallet payments for ' +
              reader.activityDay +
              ' UTC. Separate bridge and exchange checks can use the full verified window. No attribution.'
            : 'Recorded payments for one asset within the verified window. No attribution, balances, staking or fee calculation.'
          : (evm
              ? 'One EVM asset across UTC days. '
              : 'Native TAO across UTC days. FIFO estimates hold back the newest 300 blocks. ') +
            'Up to 80 wallets and ' +
            maxReads +
            ' pair-day reads.',
        ...(!more ? { cluster: trail.cluster, candidates: trail.candidates } : {}),
      },
      next: next(more),
      hint: window
        ? 'Report observed amounts only. Opening inventory, staking, fees and allocation are unknown.'
        : 'Report receipts and FIFO estimates separately. Do not sum intermediate transfers. A cluster or a possible withdrawal does not prove common ownership.',
    })
  }
  const block = {
    day: base.day!,
    height: selected.block,
    time: selected.time,
    end: Date.parse(base.day!) + 86_400_000 - 1,
  }
  const { movements, partial } = await follow(selected, later, block, source)
  if (movements.some((p) => p.asset.rawUnits || p.asset.decimals !== selected.asset.decimals))
    return precisionGap()
  const input = observedInput(selected, movements)
  if (!input) return unavailable()
  const page = evidencePage(input, continuation, subject)
  if (!page) return continuation ? refuse() : unavailable()
  if (collect) collect(evidencePage(input, undefined, subject, true)!.rows, {})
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
      ...selectedDetails,
      transactions: page.transactions,
      state: more ? 'continue' : 'waiting',
      continuation: more,
      ...(evm
        ? {
            scope:
              'One EVM asset on the selected UTC day. Up to 3 onward hops and 8 address pairs.',
          }
        : {}),
    },
    next: next(more),
    hint: 'Cite the proof on each payment. Later payments are observations only. Do not infer a service, crossing, theft or remaining balance.',
  })
}
