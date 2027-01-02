import { describe, expect, it } from 'vitest'
import { keccak256, toEventSelector } from 'viem'
import {
  decideDelivery,
  messageWindows,
  type AttemptRead,
} from '../src/investigation/payments/bridge-delivery.js'
import { readDeposit, readFill, acrossVersion } from '../src/mcp/across-receipts.js'
import { traceDelivery } from '../src/mcp/bridge-reader.js'
import { wrappedInput } from '../src/mcp/across-native.js'
import { expandTransaction } from '../src/mcp/transaction-ranges.js'
import { handoffFunding, pairAssets } from '../src/mcp/pair-assets.js'
import { activityReader } from '../src/mcp/receipt-window.js'
import { displayedPayment } from '../src/mcp/payment-evidence.js'
import { settlement } from '../src/mcp/result/settlement.js'
import type { EvidenceReader } from '../src/mcp/payment-graph.js'
import { checkSource, payment } from '../src/mcp/evm-payments.js'
import {
  adapters,
  entryRouter,
  readEntry,
  bindOrder,
  readPayout,
} from '../src/mcp/across-router.js'
import { coverageFromReply, spansCover, type Span } from '../src/mcp/bridge-coverage.js'

const addr = (s: string) => '0x' + s.repeat(40)
const word = (n: number | string) => '0x' + BigInt(n).toString(16).padStart(64, '0')
const data = (...fields: (number | string)[]) => '0x' + fields.map((n) => word(n).slice(2)).join('')
const midnight = Date.UTC(2025, 2, 2)
const sentAt = midnight - 1000
it('keeps the host pin and later delivery checks separate from the dated wallet search', () => {
  const w = {
    start: midnight - 86400000,
    endExclusive: midnight + 86400000,
    finalHeight: 99,
    finalHash: word(52),
  }
  const reader: EvidenceReader = {
    receiptWindow: w,
    activityDay: '2025-03-01',
    graphQueryBatch: async () => {
      throw new Error()
    },
  }
  expect(activityReader(reader, 'ethereum', sentAt).receiptWindow).toEqual({
    ...w,
    endExclusive: midnight,
  })
  expect(activityReader(reader, 'robinhood', midnight)).toBe(reader)
  expect(activityReader(reader, 'bittensor', sentAt)).toBe(reader)
  expect(
    activityReader({ ...reader, activityDay: undefined }, 'ethereum', sentAt).receiptWindow
  ).toBe(w)
})
const sender = addr('1'),
  receiver = addr('2'),
  relayer = addr('3'),
  pool = addr('4'),
  destinationPool = addr('5')
const input = addr('6'),
  output = addr('7')
const id = word(0)
const from: Span = {
  protocol: 'ACROSS',
  chain_id: '4663',
  counterpart_chain_id: '1',
  direction: 'OUTBOUND',
  emitter: pool,
  version: acrossVersion,
  decoder_digest: word(3),
  start: sentAt,
  end_exclusive: midnight + 1000,
  first: 9,
  last: 10,
  final_height: 11,
  final_hash: word(8),
  canonical_logs: 1,
  matched_logs: 1,
  reconciled: true,
  assets: [{ input: { contract: input, decimals: 6 }, output: { contract: output, decimals: 6 } }],
}
const to: Span = {
  ...from,
  chain_id: '1',
  counterpart_chain_id: '4663',
  direction: 'INBOUND',
  emitter: destinationPool,
}
const tx = word(40),
  out = word(41)
const deposit = {
  address: pool,
  topics: [
    toEventSelector(
      'FundsDeposited(bytes32,bytes32,uint256,uint256,uint256,uint256,uint32,uint32,uint32,bytes32,bytes32,bytes32,bytes)'
    ),
    word(1),
    id,
    word(sender),
  ],
  data: data(input, output, 88, 84, 20, 40, 30, receiver, 0, 320, 0),
}
const fill = {
  address: destinationPool,
  topics: [
    toEventSelector(
      'FilledRelay(bytes32,bytes32,uint256,uint256,uint256,uint256,uint256,uint32,uint32,bytes32,bytes32,bytes32,bytes32,bytes32,(bytes32,bytes32,uint256,uint8))'
    ),
    word(4663),
    id,
    word(relayer),
  ],
  data: data(input, output, 88, 84, 1, 40, 30, 0, sender, receiver, 0, receiver, 0, 84, 0),
}
const credit = {
  address: output,
  topics: [toEventSelector('Transfer(address,address,uint256)'), word(relayer), word(receiver)],
  data: word(84),
}
function checked(
  network: 'ethereum' | 'robinhood',
  hash: string,
  at: number,
  logs: { address: string; topics: string[]; data: string }[]
) {
  const slot = { blockHash: word(100), blockNumber: '0xa', transactionIndex: '0x0' }
  const endpoints = { from: sender, to: pool }
  return checkSource(network, hash, {
    tx_key: 10 * 1048576,
    block_timestamp: at,
    dex_source: {
      network,
      tx_hash: hash,
      block_hash: slot.blockHash,
      transaction: { ...slot, ...endpoints, hash, value: '0x0' },
      receipt: {
        ...slot,
        ...endpoints,
        transactionHash: hash,
        status: '0x1',
        logs: logs.map((l, i) => ({
          ...l,
          ...slot,
          transactionHash: hash,
          removed: false,
          logIndex: '0x' + (i + 5).toString(16),
        })),
      },
      trace_available: false,
      trace: null,
    },
  })!
}

describe('directed receipt evidence', () => {
  it('keeps only a unique native receipt between a settlement credit and the complete token handoff', () => {
    const w = { start: sentAt, endExclusive: midnight, finalHeight: 14, finalHash: word(100) }
    const start = checked('robinhood', tx, sentAt, [])
    const token = { network: 'robinhood' as const, contract: output, decimals: 6, symbol: 'TOKEN' }
    const credit = payment(start, 'erc20', 5, settlement, receiver, 80n, token)
    const native = payment(
      { ...start, tx: word(90), block: 11, time: sentAt + 1 },
      'native',
      0,
      sender,
      receiver,
      2n
    )
    const debit = payment(
      { ...start, tx: out, block: 12, time: sentAt + 2 },
      'erc20',
      1,
      receiver,
      relayer,
      80n,
      token
    )
    const a = displayedPayment('selected', credit, credit.block, credit.time)
    const b = displayedPayment('observed', debit, debit.block, debit.time)
    const mixed = [{ ...credit, from: sender }, native]
    expect(handoffFunding(a, [a, b], [mixed], w)).toBe(native)
    expect(handoffFunding(a, [a, b], [mixed, undefined], w)).toBeUndefined()
    expect(handoffFunding(a, [a, b], [[native], [native]], w)).toBeUndefined()
    for (const bad of [
      [native, native],
      [{ ...native, ambiguous: true as const }],
      [{ ...native, block: 13 }],
      [{ ...native, from: receiver }],
    ])
      expect(handoffFunding(a, [a, b], [bad], w)).toBeUndefined()
    for (const changed of [
      { raw_amount: '79' },
      { asset_contract: input },
      { network: 'ethereum' as const },
      { block_hash: undefined },
    ])
      expect(handoffFunding(a, [a, { ...b, ...changed }], [mixed], w)).toBeUndefined()
    expect(handoffFunding(a, [a, b, b], [mixed], w)).toBeUndefined()
  })

  it('reopens a full transaction between event indexes and checks the original observations', async () => {
    const records = Array.from({ length: 211 }, (_, n) => ({
      kind: 'internal',
      event_index: Math.floor(n / 2) + 1,
      edge_index: n % 2,
      raw_amount: String(n + 1),
    }))
    const sample = records.slice(0, 100)
    const check = (missing?: number) =>
      expandTransaction(
        sample,
        async ({ start, end }) =>
          records
            .filter((row, i) => i !== missing && row.event_index >= start && row.event_index < end)
            .slice(0, 100),
        () => true
      )
    expect(await check()).toEqual(records)
    expect(await check(32)).toBeUndefined()
    expect(
      await expandTransaction(
        sample,
        async () => sample,
        () => true
      )
    ).toBeUndefined()
    expect(
      await expandTransaction(
        sample,
        async () => undefined,
        () => true
      )
    ).toBeUndefined()
  })

  it('joins a direct fill to its wrapped funding, burn, release and native payment', () => {
    const a = adapters.ethereum.token,
      b = adapters.robinhood.token
    const assets = [{ input: { contract: a, decimals: 18 }, output: { contract: b, decimals: 18 } }]
    const start = checked('ethereum', tx, sentAt, [
      {
        ...deposit,
        topics: [deposit.topics[0], word(4663), id, word(sender)],
        data: data(a, b, 88, 84, 20, 40, 30, receiver, 0, 320, 0),
      },
    ])
    const sent = readDeposit(
      start,
      5,
      id,
      { ...from, assets, chain_id: '1', counterpart_chain_id: '4663' },
      'robinhood'
    )!
    const destination = { ...to, assets, chain_id: '4663', counterpart_chain_id: '1' }
    const paid = checked('robinhood', out, midnight, [
      {
        ...fill,
        topics: [fill.topics[0], word(1), id, word(relayer)],
        data: data(a, b, 88, 84, 1, 40, 30, 0, sender, receiver, 0, receiver, 0, 84, 0),
      },
      { ...credit, address: b, topics: [credit.topics[0], word(relayer), word(destinationPool)] },
      { ...credit, address: b, topics: [credit.topics[0], word(destinationPool), word(0)] },
    ])
    const pay = payment(paid, 'internal', 2, destinationPool, receiver, 84n)
    const release = payment(paid, 'internal', 1, b, destinationPool, 84n)
    const token = payment(paid, 'erc20', 6, relayer, destinationPool, 84n, {
      ...pay.asset,
      contract: b,
    })
    const facts = [release, pay, token]
    paid.source.transaction.native_calls = [release, pay].map((p) => ({
      call_index: p.key[2],
      from_address: p.from,
      to_address: p.to,
      raw_amount: p.raw,
    }))
    const result = readFill(paid, 5, destination, sent, facts)!
    expect(result).toMatchObject({
      status: 'success',
      credit: {
        contract: 'native',
        raw: '84',
        recipient: receiver,
        event: 2,
        edge: 2,
        release: {
          wrapped_asset: b,
          pool: destinationPool,
          funding_log: 6,
          release_log: 7,
          release_call: 1,
          payout_call: 2,
        },
      },
    })
    const end = midnight + 1000
    expect(
      decideDelivery(
        sent.dispatch,
        end,
        messageWindows(sentAt, end).map((window, i) => ({
          window,
          coverage: 'complete',
          routeCovered: true,
          attempts: i ? [result] : [],
        }))
      )
    ).toMatchObject({ state: 'delivered' })
    for (const bad of [
      facts.slice(1),
      facts.slice(0, 2),
      [...facts, pay],
      [release, token, { ...pay, raw: '83' }],
    ])
      expect(readFill(paid, 5, destination, sent, bad)).toBeUndefined()
    paid.source.receipt.logs[2].topics[2] = word(sender)
    expect(readFill(paid, 5, destination, sent, facts)).toBeUndefined()
  })
  it.each([false, true])(
    'binds native pool funding and its wrap to one Across deposit, self-call %s',
    (self) => {
      const token = adapters.robinhood.token
      const target = adapters.ethereum.token
      const wrap = {
        address: token,
        topics: [toEventSelector('Deposit(address,uint256)'), word(pool)],
        data: word(88),
      }
      const c = checked('robinhood', tx, sentAt, [
        wrap,
        { ...deposit, data: data(token, target, 88, 84, 20, 40, 30, receiver, 0, 320, 0) },
      ])
      const top = self ? sender : pool
      c.source.transaction.to = top
      c.source.receipt.to = top
      c.source.transaction.value = 88n
      const debit = self
        ? payment(c, 'internal', 2, sender, pool, 88n)
        : payment(c, 'native', 0, sender, pool, 88n)
      const wrapped = payment(c, 'internal', 3, pool, token, 88n)
      const values = [debit, wrapped]
      c.source.transaction.native_calls = values
        .filter((p) => p.kind === 'internal')
        .map((p) => ({
          from_address: p.from,
          to_address: p.to,
          raw_amount: p.raw,
          call_index: p.key[2],
        }))
      const readFunding = () =>
        readDeposit(
          c,
          6,
          id,
          {
            ...from,
            assets: [
              {
                input: { contract: token, decimals: 18 },
                output: { contract: target, decimals: 18 },
              },
            ],
          },
          'ethereum'
        )
      const sent = readFunding()!
      c.source.receipt.logs.push({ ...c.source.receipt.logs[1], logIndex: 7 })
      expect(readFunding()).toBeUndefined()
      c.source.receipt.logs.pop()
      expect(wrappedInput(c, values, sent)).toEqual({
        selected: debit,
        proof: {
          pool,
          payer: sender,
          wrapped_asset: token,
          raw_amount: '88',
          payment_edge: self ? 2 : 1,
          payment_event: self ? 2 : 0,
          wrap_call: 3,
          wrap_log: 5,
        },
      })
      for (const invalid of [
        [debit],
        [wrapped],
        [debit, { ...wrapped, raw: '87' }],
        [debit, wrapped, wrapped],
        [{ ...debit, incomplete: true }, wrapped],
        [
          debit,
          wrapped,
          payment(c, 'erc20', 1, sender, pool, 88n, { ...debit.asset, contract: token }),
        ],
      ])
        expect(wrappedInput(c, invalid, sent)).toBeUndefined()
      c.source.receipt.logs[0].topics[1] = word(sender)
      expect(wrappedInput(c, values, sent)).toBeUndefined()
      c.source.receipt.logs[0].topics[1] = word(pool)
      c.source.transaction.native_calls = []
      expect(wrappedInput(c, values, sent)).toBeUndefined()
    }
  )

  it('uses a different token as a scoped graph exclusion only', () => {
    const slot = { from: sender, to: pool, day: '2025-03-01' }
    const w = { start: sentAt, endExclusive: midnight, finalHeight: 10, finalHash: word(100) }
    const r = {
      network: 'ethereum',
      kind: 'token',
      from_address: sender,
      to_address: pool,
      tx_id: tx,
      event_index: 2,
      edge_index: 0,
      asset_contract: input,
      block_height: 10,
      block_hash: w.finalHash,
      block_timestamp: sentAt,
    }
    const relevant = { ...r, asset_contract: output, event_index: 3 }
    const pairs = (rows: Record<string, unknown>[]) => pairAssets('ethereum', w, slot, output, rows)
    expect(pairs([r, relevant])).toEqual({
      relevant: [relevant],
      other: [{ time: sentAt, position: 'ethereum:' + tx + '.2.0' }],
    })
    for (const bad of [
      { from_address: receiver },
      { network: 'robinhood' },
      { block_height: 11 },
      { block_hash: word(101) },
      { block_timestamp: midnight },
      { asset_contract: '' },
      { event_index: 3 },
      { edge_index: 1 },
    ])
      expect(pairs([{ ...r, ...bad }, relevant])).toBeUndefined()
    expect(pairs([r, r])).toBeUndefined()
  })

  it('binds a router order to a later deposit and distinguishes an unwrap from a native payout', () => {
    const order = word(17),
      action = word(18)
    const opened = '0x5d48f46b5dc16d228768bab74bb2e371f21c82004e9fadc08ce039cfe89304c5'
    const released = '0x3e6cc90e9cc5956a578f74eef6d3b5caabacde74296bbdd5c3eddcada1ef6d59'
    const instruction = '0x89ae4bc75915265a3f10e926c3894a29534f1d6362ee8959cb0e5be00f3527fd'
    const done = (id: string) => ({
      address: '0x998d7c178a1f9607b47ea3a8e22426451b3ce707',
      topics: ['0xbfaace7f8cacff136c141bc1e2fe47b7b4f342f392b7d21b6090ced86ad1d364', id, word(42)],
      data: word(relayer),
    })
    const call = (i: number, a: string, b: string, n: number) => ({
      call_index: i,
      from_address: a,
      to_address: b,
      raw_amount: String(n),
    })
    const a = adapters.robinhood,
      b = adapters.ethereum
    const original = checked('robinhood', word(51), sentAt, [
      { address: entryRouter, topics: [opened, order], data: data(0, 88) },
    ])
    Object.assign(original.source.transaction, { native_calls: [call(3, sender, entryRouter, 88)] })
    const paid = payment(original, 'internal', 3, sender, entryRouter, 88n)
    const entry = readEntry(original, paid)!
    expect(readEntry(original, { ...paid, raw: '87' })).toBeUndefined()
    const wrap = {
      address: a.token,
      topics: [credit.topics[0], word(0), word(a.adapter)],
      data: word(88),
    }
    const receipt = checked('robinhood', tx, sentAt, [
      { address: entryRouter, topics: [released, order], data: data(0, 88, a.adapter) },
      wrap,
      { ...wrap, topics: [credit.topics[0], word(a.adapter), word(pool)] },
      {
        ...deposit,
        data: data(
          a.token,
          b.token,
          88,
          84,
          20,
          40,
          30,
          b.adapter,
          0,
          320,
          64,
          instruction,
          action
        ),
      },
      done(order),
    ])
    receipt.position = 1
    receipt.source.transaction.native_calls = [
      call(2, entryRouter, a.adapter, 88),
      call(3, a.adapter, a.token, 88),
    ]
    const sent = readDeposit(
      receipt,
      8,
      id,
      {
        ...from,
        assets: [
          {
            input: { contract: a.token, decimals: 18 },
            output: { contract: b.token, decimals: 18 },
          },
        ],
      },
      'ethereum'
    )!
    const debit = payment(receipt, 'erc20', 7, a.adapter, pool, 88n, {
      network: 'robinhood',
      contract: a.token,
      symbol: 'WETH',
      decimals: 18,
    })
    expect(bindOrder(entry, receipt, 2, sent, debit)).toMatchObject({
      order_id: order,
      action_id: action,
      debit_event: 7,
    })
    expect(bindOrder({ ...entry, id: action }, receipt, 2, sent, debit)).toBeUndefined()
    expect(bindOrder(entry, receipt, 3, sent, debit)).toBeUndefined()
    const destination = checked('ethereum', out, midnight, [
      {
        address: b.token,
        topics: [toEventSelector('Withdrawal(address,uint256)'), word(b.adapter)],
        data: word(84),
      },
      done(action),
    ])
    const calls = [call(7, b.token, b.adapter, 84), call(9, b.adapter, sender, 84)]
    destination.source.transaction.native_calls = calls
    expect(readPayout(destination, 4, sent)).toMatchObject({
      payout_call: 9,
      action_id: action,
      recipient: sender,
    })
    expect(readPayout(destination, 5, sent)).toBeUndefined()
    for (const terminal of [
      [],
      [call(9, b.adapter, sender, 85)],
      [call(9, b.adapter, receiver, 84)],
      [calls[1], calls[1]],
    ]) {
      destination.source.transaction.native_calls = [calls[0], ...terminal]
      expect(readPayout(destination, 4, sent)).toBeUndefined()
    }
  })
  const send = checked('robinhood', tx, sentAt, [deposit])
  const received = checked('ethereum', out, midnight, [credit, fill])
  it('skips partial days and states the exact checked end of a long request', async () => {
    const sent = readDeposit(send, 5, id, from, 'ethereum')!
    const queries: string[] = []
    const reader: EvidenceReader = {
      graphQueryBatch: async () => {
        throw Error('unchecked')
      },
      checkedRead: async (batch) => {
        queries.push(...batch.map((q) => q.query))
        return new Map(batch.map((q) => [q.id, []]))
      },
    }
    const requested = midnight + 2 * 86400000
    const limit = midnight + 86400000
    const partial = await traceDelivery(reader, { sent, inbound: [to] }, requested)
    expect(partial.result).toEqual({ state: 'open', reason: 'coverage' })
    expect(queries).toHaveLength(1)
    expect(queries[0]).toContain('2025-03-01')
    const complete = await traceDelivery(
      reader,
      { sent, inbound: [{ ...to, end_exclusive: limit }] },
      requested
    )
    expect(complete).toMatchObject({
      result: { state: 'gap' },
      end_exclusive: limit,
      requested_end_exclusive: requested,
    })
    expect(queries.slice(1)).toHaveLength(2)
    expect(queries[2]).toContain('2025-03-02')
  })

  it('resolves a zero identifier over midnight and credits the transfer only once', () => {
    const sent = readDeposit(send, 5, id, from, 'ethereum')!
    expect(sent.dispatch.feeRaw).toBe('4')
    const delivered = readFill(received, 6, to, sent)!
    const end = midnight + 1000
    const reads: AttemptRead[] = messageWindows(sentAt, end).map((window, i) => ({
      window,
      coverage: 'complete',
      routeCovered: spansCover([to], window.start, window.end),
      attempts: i ? [delivered, delivered] : [],
    }))
    expect(reads.map((r) => [r.window.start, r.window.end])).toEqual([
      [sentAt, midnight],
      [midnight, end],
    ])
    expect(decideDelivery(sent.dispatch, end, reads)).toMatchObject({
      state: 'delivered',
      attempts: [delivered],
      delivery: { credit: { raw: '84', recipient: receiver, event: 5, edge: 0 } },
    })
    expect(decideDelivery(sent.dispatch, end, reads.slice(0, 1))).toMatchObject({ state: 'open' })
    expect(decideDelivery(sent.dispatch, midnight, reads.slice(0, 1))).toMatchObject({
      state: 'gap',
      endExclusive: midnight,
    })
    expect(decideDelivery(sent.dispatch, midnight + 86400001, reads)).toMatchObject({
      state: 'open',
    })
  })
  it('keeps a wrapping executor separate from the depositor and binds routed instructions to the original fill', () => {
    const executor = addr('8')
    const mint = {
      address: input,
      topics: [credit.topics[0], word(0), word(executor)],
      data: word(88),
    }
    const pay = { ...mint, topics: [credit.topics[0], word(executor), word(pool)] }
    const routed = {
      ...deposit,
      data: data(input, output, 88, 84, 20, 40, 30, receiver, 0, 320, 64, 100, 200),
    }
    const source = (logs: (typeof pay)[]) =>
      readDeposit(
        checked('robinhood', tx, sentAt, [...logs, routed]),
        5 + logs.length,
        id,
        from,
        'ethereum'
      )
    const sent = source([mint, pay])!
    expect(sent.debit.sender).toBe(executor)
    expect(source([pay])).toBeUndefined()
    expect(source([mint, pay, pay])).toBeUndefined()
    const deliver = (body: string) =>
      readFill(
        checked('ethereum', out, midnight, [
          credit,
          {
            ...fill,
            data: data(
              input,
              output,
              88,
              84,
              1,
              40,
              30,
              0,
              sender,
              receiver,
              body,
              receiver,
              0,
              84,
              0
            ),
          },
        ]),
        6,
        to,
        sent
      )
    expect(deliver(keccak256(data(100, 200) as `0x${string}`))).toMatchObject({
      credit: { recipient: receiver, raw: '84' },
    })
    expect(deliver(word(0))).toBeUndefined()
    expect(deliver(keccak256(data(100, 201) as `0x${string}`))).toBeUndefined()
  })
  it('rejects a wrong pool, precision, recipient, unmatched quote or missing credit', () => {
    const sent = readDeposit(send, 5, id, from, 'ethereum')!
    expect(
      readDeposit(send, 5, id, { ...from, emitter: destinationPool }, 'ethereum')
    ).toBeUndefined()
    expect(
      readDeposit(
        send,
        5,
        id,
        { ...from, assets: [{ ...from.assets[0], input: { contract: input, decimals: 18 } }] },
        'ethereum'
      )
    ).toBeUndefined()
    for (const payment of [
      { ...credit, data: word(83) },
      { ...credit, topics: [credit.topics[0], word(relayer), word(sender)] },
      { ...credit, topics: [credit.topics[0], word(sender), word(receiver)] },
    ]) {
      expect(
        readFill(checked('ethereum', out, midnight, [payment, fill]), 6, to, sent)
      ).toBeUndefined()
    }
    expect(readFill(checked('ethereum', out, midnight, [fill]), 5, to, sent)).toBeUndefined()
  })
  it('rejects overlapping or incomplete route history and stale network advertisements', () => {
    expect(spansCover([to, to], sentAt, midnight)).toBe(false)
    expect(spansCover([{ ...to, start: sentAt + 1 }], sentAt, midnight)).toBe(false)
    const advertised = (spans: Span[], state: string) => ({
      structuredContent: {
        facts: {
          capabilities: {
            networks: [
              {
                network: 'ethereum',
                state,
                status: 'live',
                layers: {
                  chain: { enabled: true },
                  facts: {
                    enabled: true,
                    relationships: ['BRIDGE_CROSSING'],
                    bridge_message: true,
                    bridge_coverage: spans,
                  },
                },
              },
            ],
          },
        },
      },
    })
    expect(coverageFromReply(advertised([to], 'ready'))).toEqual([to])
    expect(coverageFromReply(advertised([{ ...to, matched_logs: 0 }], 'ready'))).toEqual([])
    expect(coverageFromReply(advertised([to], 'not_ready'))).toEqual([])
  })
})
