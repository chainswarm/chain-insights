import { toEventSelector } from 'viem'
import { describe, expect, it } from 'vitest'
import { createEvmPayments } from '../src/mcp/evm-payments.js'

const tx = '0x' + 'a'.repeat(64)
const from = '0x' + '1'.repeat(40)
const to = '0x' + '2'.repeat(40)
const token = '0x' + '3'.repeat(40)
const slot = { blockHash: '0x' + 'b'.repeat(64), blockNumber: '0x10', transactionIndex: '0x3' }
const time = Date.UTC(2026, 1, 1)
const raw = '900719925474099300001'
const topic = (a: string) => '0x' + a.slice(2).padStart(64, '0')
const log = {
  ...slot,
  transactionHash: tx,
  logIndex: '0x1',
  removed: false,
  address: token,
  topics: [toEventSelector('Transfer(address,address,uint256)'), topic(from), topic(to)],
  data: '0x' + BigInt(raw).toString(16).padStart(64, '0'),
}
const base = {
  tx_id: tx,
  from_address: from,
  to_address: to,
  block_timestamp: time,
  block_height: 16,
  edge_index: 0,
  event_index: 1,
}
const fact = {
  ...base,
  kind: 'token',
  token_standard: 'ERC20',
  token_id: '',
  asset_contract: token,
  raw_amount: raw,
  decimals: 6,
  asset_symbol: 'ETH',
  evidence_state: 'RAW_CAPTURED_V1',
}
const call = { type: 'CALL', from: to, to: from, value: '0x10' }
const internal = {
  ...base,
  kind: 'internal',
  from_address: to,
  to_address: from,
  raw_amount: null,
  decimals: null,
}
const receipt = { ...slot, transactionHash: tx, from, to, status: '0x1', logs: [log] }
const source = {
  network: 'robinhood',
  tx_hash: tx,
  block_hash: slot.blockHash,
  transaction: { ...slot, hash: tx, from, to, value: '0x8' },
  receipt,
  trace_available: true,
  trace: {
    type: 'CALL',
    from,
    to,
    value: '0x8',
    calls: [call, { ...call, error: 'execution reverted', calls: [call] }, call],
  },
}
function adapter(
  changes: Record<string, unknown> = {},
  facts: Record<string, unknown>[] = [fact, internal],
  clipped = false
) {
  const block = {
    dex_source: { ...source, ...changes },
    tx_key: 16 * 1048576 + 3,
    block_timestamp: time,
  }
  return createEvmPayments('robinhood', {
    graphQueryBatch: async ({ queries }) => ({
      structuredContent: {
        facts: {
          subject: { network: 'robinhood' },
          queries: queries.map(({ id, query }) => ({
            id,
            ok: true,
            results: query.startsWith('USE chain') ? [block] : facts,
            truncated: clipped,
          })),
        },
      },
    }),
  })
}

describe('EVM receipt verification', () => {
  it('retrieves only verified logs after a point timeout, and never retries a refused query', async () => {
    for (const timeout of [true, false]) {
      const queriesRead: string[] = []
      const reader = createEvmPayments('bittensor_evm', {
        graphQueryBatch: async ({ queries, network }) => {
          expect(network).toBe('bittensor')
          const [{ id, query }] = queries
          queriesRead.push(query)
          const data =
            queriesRead.length === 1
              ? {
                  ok: false,
                  results: [],
                  error: timeout ? 'chain_query_timeout: point' : 'coverage_unavailable: refused',
                }
              : {
                  ok: true,
                  results:
                    id === 'payment'
                      ? [fact]
                      : [
                          {
                            tx_id: tx,
                            tx_index: 3,
                            tx_key: 16 * 1048576 + 3,
                            block_height: 16,
                            block_hash: slot.blockHash,
                            block_timestamp: time,
                            status: 'success',
                            network,
                            transfer_evidence: {
                              transfers: [
                                {
                                  log_index: 1,
                                  asset: token,
                                  from_address: from,
                                  to_address: to,
                                  raw_amount: raw,
                                },
                              ],
                            },
                          },
                        ],
                }
          return {
            structuredContent: { facts: { subject: { network }, queries: [{ id, ...data }] } },
          }
        },
      })
      const result = await reader.transaction(tx)
      if (!timeout) {
        expect(result).toBeUndefined()
        expect(queriesRead).toHaveLength(1)
        continue
      }
      expect(queriesRead[1]).toContain('t.transfer_evidence')
      expect(queriesRead[1]).not.toMatch(/t\.(?:dex_source|value)/)
      expect(result).toMatchObject([
        {
          key: ['bittensor_evm', tx, 1, 0],
          raw,
          asset: { contract: token, decimals: 6 },
          incomplete: true,
          ambiguous: true,
        },
      ])
    }
  })
  it('counts value once, separates log and call coordinates, and skips a reverted subtree', async () => {
    const payments = await adapter().transaction(tx)
    expect(
      payments?.map((p) => [p.key.slice(2), p.raw, p.asset.contract, p.asset.decimals])
    ).toEqual([
      [[0, 1], '8', 'native', 18],
      [[1, 2], '16', 'native', 18],
      [[4, 2], '16', 'native', 18],
      [[1, 0], raw, token, 6],
    ])
    expect(payments?.[0]).toMatchObject({
      position: 3,
      block: 16,
      version: slot.blockHash,
      proof: `robinhood:${tx}.0.1@${slot.blockHash}`,
    })
  })

  it('reopens the full pair once per hash with exact internal amounts and rejects stale discovery', async () => {
    const reader = adapter()
    const rows = await reader.pair([internal, internal], to, from, '2026-02-01')
    expect(rows?.map((p) => [p.key[2], p.raw])).toEqual([
      [1, '16'],
      [4, '16'],
    ])
    expect(
      await reader.pair([internal, { ...internal, block_height: 15 }], to, from, '2026-02-01')
    ).toBeUndefined()
    expect(await reader.pair([internal], to, from, '2026-02-02')).toBeUndefined()
  })

  it('rejects mismatched, clipped and duplicate proof and distinguishes a failed receipt', async () => {
    for (const changes of [
      { network: 'ethereum' },
      { receipt: { ...receipt, status: null } },
      { receipt: { ...receipt, transactionIndex: '0x1' } },
      { receipt: { ...receipt, logs: [log, log] } },
      { receipt: { ...receipt, logs: [{ ...log, transactionHash: slot.blockHash }] } },
    ]) {
      expect(await adapter(changes).transaction(tx)).toBeUndefined()
    }
    expect(await adapter({}, [fact, fact]).transaction(tx)).toBeUndefined()
    expect(await adapter({}, [], true).transaction(tx)).toBeUndefined()
    expect(
      await adapter({ receipt: { ...receipt, status: '0x0', logs: [] } }).transaction(tx)
    ).toEqual([])
  })

  it('excludes approvals and NFTs and flags a missing trace or unknown sibling amount scale', async () => {
    const approval = { ...log, topics: [slot.blockHash, topic(from), topic(to)] }
    const nft = { ...log, logIndex: '0x2', topics: [...log.topics, topic(token)], data: '0x' }
    const missing = { trace_available: false, trace: null }
    const root = await adapter(
      { ...missing, receipt: { ...receipt, logs: [approval, nft] } },
      []
    ).transaction(tx)
    expect(root).toMatchObject([{ kind: 'native', incomplete: true }])
    const unknown = await adapter(missing, [{ ...fact, decimals: null }]).transaction(tx)
    expect(unknown).toMatchObject([{ kind: 'native', incomplete: true, ambiguous: true }])
  })
})
