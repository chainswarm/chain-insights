import { describe, expect, it } from 'vitest'
import { keccak256, toEventSelector } from 'viem'
import {
  decideDelivery,
  messageWindows,
  type AttemptRead,
} from '../src/investigation/payments/bridge-delivery.js'
import { readDeposit, readFill, acrossVersion } from '../src/mcp/across-receipts.js'
import { traceDelivery } from '../src/mcp/bridge-reader.js'
import type { EvidenceReader } from '../src/mcp/payment-graph.js'
import { checkSource } from '../src/mcp/evm-payments.js'
import { coverageFromReply, spansCover, type Span } from '../src/mcp/bridge-coverage.js'

const addr = (s: string) => '0x' + s.repeat(40)
const word = (n: number | string) => '0x' + BigInt(n).toString(16).padStart(64, '0')
const data = (...fields: (number | string)[]) => '0x' + fields.map((n) => word(n).slice(2)).join('')
const midnight = Date.UTC(2025, 2, 2)
const sentAt = midnight - 1000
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
