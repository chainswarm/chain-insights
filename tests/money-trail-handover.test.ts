import { runMoneyTrail } from '../src/mcp/trail-case.js'
import type { TrailTransport } from '../src/mcp/trail-transport.js'
import { expect, it } from 'vitest'
import { evmAccount } from '../src/lib/evm-account.js'
import { handleAmlMoneyTrail } from '../src/mcp/aml-money-trail.js'
import { evidenceBody } from '../src/mcp/result/payments.js'
import { addProtocolPairs, protocolContacts } from '../src/mcp/protocol-contacts.js'
import type { Slot } from '../src/mcp/payment-discovery.js'
import { day, start, payment, recipient, other } from './trail-fixture.js'

const native = '0x' + 'a'.repeat(64),
  evm = '0x' + 'b'.repeat(64),
  tx = '0x' + 'c'.repeat(64)
const from = '0x' + '1'.repeat(40)
const gateway = '0x0000000000000000000000000000000000000800'
const router = '0xd5fa238aa4177f6c1341491969d9cbeec94eed69'
const sender = evmAccount(from)
const slot = { blockHash: evm, blockNumber: '0x64', transactionIndex: '0x0', from }
const amount = 12345678901234567n

function provider(
  to: string,
  payouts: string[],
  value = amount * 1000000000n,
  pin: string | null = native
) {
  const target = evmAccount(to)
  const transfers = [
    { ...payment(100, sender, target, String(amount)), tx_id: tx },
    ...payouts.map((addr, i) => ({
      ...payment(100, target, addr, to === gateway ? String(amount) : '91'),
      tx_id: tx,
      event_index: i + 3,
    })),
  ]
  const block = {
    block_timestamp: start,
    block_height: 100,
    block_date: day(start),
    native_block_hash: pin,
  }
  const call = {
    block_timestamp: start,
    tx_key: 100 * 1048576,
    dex_source: {
      network: 'bittensor',
      tx_hash: tx,
      block_hash: evm,
      trace_available: false,
      trace: null,
      transaction: { ...slot, to, hash: tx, value: '0x' + value.toString(16) },
      receipt: { ...slot, to, transactionHash: tx, status: '0x1', logs: [] },
    },
  }
  const reader: TrailTransport = {
    endpoint: 'local',
    close: async () => {},
    usage: async () => 1000,
    async graphQueryBatch({ queries }) {
      return {
        structuredContent: {
          facts: {
            network: 'bittensor',
            batch: { billed_units: 0 },
            queries: queries.map(({ id, query }) => ({
              id,
              query,
              ok: true,
              results: query.includes(':Block')
                ? [block]
                : query.includes(':Transaction')
                  ? [call]
                  : transfers,
            })),
          },
        },
      }
    },
  }
  return reader
}
const selection = { network: 'bittensor', tx_hash: '100-2', event_index: 0, edge_index: 0 } as const
async function inspect(...args: Parameters<typeof provider>) {
  const reply = await handleAmlMoneyTrail(selection, provider(...args))
  return evidenceBody.parse(reply.structuredContent.body)
}

it('links a mapped native gateway through both hashes without duplicating a call value', async () => {
  const good = await inspect(gateway, [recipient])
  expect(good.detail.handover).toMatchObject({
    kind: 'gateway',
    native_block_hash: native,
    evm_block_hash: evm,
    evm_tx_hash: tx,
    gross_rao: String(amount),
    payout: 'bittensor:100-2.3.0',
  })
  expect(good.rows.map((r) => [r.tx_id, r.share_raw, r.block_hash])).toEqual([
    ['100-2', String(amount), native],
    ['100-2', null, native],
  ])
  for (const gap of [
    await inspect(gateway, [recipient, other]),
    await inspect(gateway, [recipient], amount * 1000000000n + 1n),
    await inspect(gateway, [recipient], undefined, null),
  ]) {
    expect(gap.detail.handover).toBeUndefined()
    expect(gap.rows).toHaveLength(1)
  }
})
it('keeps returned rao separate and cannot infer a crossing from a router refund', async () => {
  const r = await inspect(router, [sender], amount * 1000000000n + 4n)
  expect(r.detail.handover).toMatchObject({
    kind: 'router',
    gross_rao: String(amount),
    net_rao: String(amount - 91n),
    refund_rao: '91',
  })
  expect(r.detail.handover).not.toHaveProperty('dispatch')
  expect(r.detail.crossing).toBeUndefined()
  expect((await inspect(router, [other])).detail.handover).toBeUndefined()
})

it('finishes only a verified local call within both receipt windows', async () => {
  const window = { start, endExclusive: start + 12000, finalHeight: 100, finalHash: native }
  const reader = {
    ...provider(router, [sender]),
    receiptWindow: window,
    bridgeCoverage: async () => [],
  }
  const slots: Slot[] = []
  expect(
    addProtocolPairs(slots, await protocolContacts('bittensor', reader), reader, sender, 'out')
  ).toBe(true)
  expect(slots).toContainEqual({
    from: sender,
    to: evmAccount(router),
    day: day(start),
    requiredTimes: [],
  })
  const read = async (target: string, payee: string, finalHash = evm) => {
    const reply = await handleAmlMoneyTrail(selection, {
      ...provider(target, [payee]),
      receiptWindow: window,
      embeddedWindow: { ...window, finalHash },
    })
    return { ...reply.structuredContent, body: evidenceBody.parse(reply.structuredContent.body) }
  }
  const local = await read(gateway, recipient)
  expect(local.body.detail).toMatchObject({
    state: 'complete',
    observations: { ...window, allocation: 'unknown' },
    handover: { kind: 'gateway' },
  })
  expect(local.not_read).toEqual([])
  expect(local.next).toMatchObject([{ arguments: { event_index: 3, edge_index: 0 } }])
  for (const partial of [await read(gateway, recipient, native), await read(router, sender)]) {
    expect(partial.body.detail.state).toBe('waiting')
    expect(partial.not_read).not.toEqual([])
    expect(partial.next).toEqual([])
  }
  expect((await inspect(gateway, [recipient])).detail.state).toBe('waiting')
})

it('keeps the same next payment when rendering the sealed case and never follows a refund', async () => {
  for (const [target, to, event] of [
    [gateway, recipient, 3],
    [router, sender, null],
  ] as const) {
    const direct = await handleAmlMoneyTrail(selection, provider(target, [to]))
    let saved: unknown
    const sealed = await runMoneyTrail(
      selection,
      async () => provider(target, [to]),
      async (_id, fn) =>
        fn({
          read: async () => saved,
          write: async (v) => {
            saved = v
          },
        })
    )
    expect(sealed.isError).toBe(false)
    if (event === null) {
      expect(direct.structuredContent.next).toEqual([])
      const detail = evidenceBody.parse(sealed.structuredContent.body).detail
      expect(detail.state).toBe('paused')
      expect(detail.pause_reason).toBe('unavailable')
      expect(detail.incomplete_reason).toBeUndefined()
      expect(sealed.structuredContent.not_read).toMatchObject([
        { part: 'router', code: 'incomplete' },
        { part: 'related wallets', code: 'incomplete' },
      ])
      expect(detail.continuation).toBeTruthy()
      expect(sealed.structuredContent.next).toMatchObject([
        { tool: 'aml_money_trail', arguments: { ...selection, continuation: detail.continuation } },
      ])
    } else {
      expect(sealed.structuredContent.next).toEqual(direct.structuredContent.next)
      expect(sealed.structuredContent.next).toMatchObject([
        { tool: 'aml_money_trail', arguments: { ...selection, event_index: event } },
      ])
    }
  }
})
