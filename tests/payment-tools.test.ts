import { describe, expect, it } from 'vitest'
import { encodeAddress } from '@polkadot/util-crypto'
import { handleAmlMoneyTrail, type EvidenceReader } from '../src/mcp/aml-money-trail.js'
import { handleAmlExposure } from '../src/mcp/aml-exposure.js'
import { checkReply } from '../src/mcp/result/tools.js'

const network = 'bittensor'
const address = (n: number) => encodeAddress(new Uint8Array(32).fill(n), 42)
const payer = address(1),
  wallet = address(2),
  next = address(3)
const time = Date.UTC(2025, 0, 1)
const args = { network, tx_hash: '12-1' }
const block = { block_date: '2025-01-01', block_height: 12, block_timestamp: time }
function row(block: number, from: string, to: string, raw = '1000000000') {
  return {
    tx_id: block + '-1',
    block_height: block,
    block_timestamp: time + (block - 12) * 12000,
    event_index: 3,
    edge_index: 0,
    from_address: from,
    to_address: to,
    asset_symbol: 'TAO',
    asset_contract: 'native',
    decimals: 9,
    raw_amount: raw,
  }
}
const seed = row(12, payer, wallet, '9007199254740993')
function reader(
  roots = [seed],
  later = [row(13, wallet, next)],
  flags: Record<string, Record<string, unknown>> = {}
) {
  const calls: string[] = []
  const source: EvidenceReader = {
    graphQueryBatch: async ({ queries }) => ({
      structuredContent: {
        ...flags.reply,
        facts: {
          ...flags.facts,
          network,
          queries: queries.map(({ id, query }) => {
            calls.push(query)
            const outgoing = later.filter((p) =>
              query.includes(`a:Address {address:"${p.from_address}"}`)
            )
            const results = id.startsWith('profile')
              ? [{ address: query.match(/address:"(\w+)"/)?.[1], roles: [] }]
              : query.includes(':Block')
                ? [block]
                : query.includes(':FLOWED_TO')
                  ? [...new Set(outgoing.map((p) => p.to_address))].map((to) => ({
                      from_address: outgoing[0].from_address,
                      to_address: to,
                      first_seen_timestamp: time,
                      last_seen_timestamp: time + 3600000,
                    }))
                  : query.includes('t.tx_id =')
                    ? roots
                    : outgoing.filter((p) =>
                        query.includes(`b:Address {address:"${p.to_address}"}`)
                      )
            return { id, query, ok: true, results, truncated: false, ...flags[id] }
          }),
        },
      },
    }),
  }
  return { source, calls }
}
describe('payment tools', () => {
  it('refuses incomplete selection and unsolicited proof before any read', async () => {
    const { source, calls } = reader()
    for (const flags of [
      { network: 'other' },
      { tx_hash: 'wrong' },
      { edge_index: 0 },
      { event_index: 0 },
      { raw_amount: '1' },
      { continuation: 'bad' },
    ]) {
      expect((await handleAmlMoneyTrail({ ...args, ...flags }, source)).isError).toBe(true)
    }
    expect(calls).toEqual([])
  })
  it('preserves selected raw units, separates later transfers and withholds an unproved share', async () => {
    const { source, calls } = reader()
    const result = await handleAmlMoneyTrail(args, source)
    expect(result.isError).toBe(false)
    expect(result.structuredContent).toMatchObject({
      tool: 'aml_money_trail',
      network,
      body: {
        detail: { state: 'waiting' },
        rows: [
          {
            part: 'selected',
            raw_amount: seed.raw_amount,
            share_raw: seed.raw_amount,
            amount: '9007199.254740993',
          },
          { part: 'observed', share_raw: null },
        ],
      },
    })
    const transfers = calls.filter((query) => query.includes(':TRANSFER'))
    expect(transfers).toHaveLength(2)
    expect(transfers[0]).toContain('WHERE t.tx_id = "12-1" AND t.block_date = "2025-01-01" RETURN ')
    expect(transfers[1]).toContain(
      `(a:Address {address:"${wallet}"})-[t:TRANSFER]->(b:Address {address:"${next}"}) WHERE t.block_date = "2025-01-01" RETURN `
    )
    expect(checkReply('aml_money_trail', result.structuredContent).ok).toBe(true)
  })
  it('separates native payments and EVM token logs in one extrinsic before choosing', async () => {
    const mint = {
      ...seed,
      tx_id: '0x' + '1'.repeat(64),
      asset_contract: '0x' + '2'.repeat(40),
      decimals: 18,
      event_index: 7,
      from_address: '',
      to_address: '0x' + '3'.repeat(40),
    }
    const native = { ...seed, tx_id: mint.tx_id }
    const sibling = { ...native, event_index: 4, to_address: next }
    const input = reader([mint, native, sibling], [])
    const choices = await handleAmlMoneyTrail(args, input.source)
    expect(choices.structuredContent).toMatchObject({
      body: { detail: { state: 'choose' }, rows: [{ event_index: 3 }, { event_index: 4 }] },
    })
    const selected = await handleAmlMoneyTrail(
      { ...args, event_index: 3, edge_index: 0 },
      input.source
    )
    expect(selected.structuredContent).toMatchObject({
      body: {
        rows: [{ part: 'selected', asset: 'TAO', tx_id: seed.tx_id, evm_tx_hash: mint.tx_id }],
      },
    })
    const original = input.calls.find((q) => q.includes('t.tx_id ='))
    expect(original).toContain('"12-1"')
    for (const query of [undefined, original]) {
      const stale = reader([mint, native], [], { payment: { query } })
      const reply = await handleAmlMoneyTrail({ ...args, tx_hash: '12-2' }, stale.source)
      expect(reply.structuredContent).toMatchObject({
        body: { detail: { state: 'unavailable' }, rows: [] },
      })
    }
    for (const roots of [
      [seed, { ...mint, tx_id: seed.tx_id }],
      [native, { ...mint, block_height: 13 }],
      [native, { ...mint, tx_id: '0x' + '4'.repeat(64) }],
      [native, { ...mint, tx_id: seed.tx_id }],
      [native, ...Array.from({ length: 199 }, () => mint)],
    ]) {
      const bad = await handleAmlMoneyTrail(args, reader(roots, []).source)
      expect(bad.structuredContent).toMatchObject({
        body: { detail: { state: 'unavailable' }, rows: [] },
      })
    }
  })
  it('withholds uncertain asset identities on the selected receipt and later pairs', async () => {
    for (const mismatch of [
      { asset_contract: 'unknown' },
      { asset_symbol: 'OTHER' },
      { decimals: 18 },
    ]) {
      const bad = await handleAmlMoneyTrail(args, reader([{ ...seed, ...mismatch }]).source)
      expect(bad.structuredContent).toMatchObject({
        body: { detail: { state: 'unavailable' }, rows: [] },
      })
      const later = { ...row(13, wallet, next), ...mismatch }
      const partial = await handleAmlMoneyTrail(args, reader([seed], [later]).source)
      expect(partial.structuredContent).toMatchObject({
        body: { detail: { state: 'waiting' }, rows: [{ part: 'selected' }] },
        not_read: expect.arrayContaining([expect.objectContaining({ part: 'transfers' })]),
      })
    }
  })
  it('never infers uniqueness from clipped or contradictory facts', async () => {
    const tie = [seed, { ...seed, edge_index: 1 }]
    const choice = await handleAmlMoneyTrail(args, reader(tie).source)
    expect(choice.structuredContent).toMatchObject({
      body: {
        detail: { state: 'choose' },
        rows: [
          { part: 'choice', share_raw: null },
          { part: 'choice', share_raw: null },
        ],
      },
    })
    const exact = await handleAmlMoneyTrail(
      { ...args, event_index: 3, edge_index: 1 },
      reader(tie).source
    )
    expect(exact.structuredContent).toMatchObject({
      body: {
        rows: expect.arrayContaining([
          expect.objectContaining({ part: 'selected', edge_index: 1 }),
        ]),
      },
    })
    for (const roots of [
      [seed, { ...seed, raw_amount: '2' }],
      [{ ...seed, raw_amount: '1.2' }],
      [{ ...seed, tx_id: '12-2' }],
      [],
      Array.from({ length: 200 }, (_, i) => ({ ...seed, event_index: i })),
    ]) {
      const bad = await handleAmlMoneyTrail(args, reader(roots).source)
      expect(JSON.stringify(bad.structuredContent)).not.toContain('"part":"selected"')
    }
  })
  it('keeps contradictory batch and row counts out of receipts and later transfers', async () => {
    const read = (flags: Record<string, Record<string, unknown>>) =>
      handleAmlMoneyTrail(args, reader(undefined, undefined, flags).source)
    const valid = await read({ payment: { count: '1' }, pair0: { count: 1 } })
    expect(valid.structuredContent).toMatchObject({
      body: { rows: [{ part: 'selected' }, { part: 'observed' }] },
    })
    for (const flags of [
      { ok: false },
      { error: 'unsupported' },
      { error_detail: { code: 'unavailable' } },
      { _meta: { query: { refused: true } } },
    ]) {
      for (const where of ['reply', 'facts', 'payment']) {
        const denied = await read({ [where]: flags })
        expect(denied.structuredContent).toMatchObject({
          body: { detail: { state: 'unavailable' }, rows: [] },
        })
      }
    }
    for (const count of [2, '0', 'unreadable', null]) {
      const bad = await read({ payment: { count } })
      expect(bad.structuredContent).toMatchObject({
        body: { detail: { state: 'unavailable' }, rows: [] },
      })
      const partial = await read({ pair0: { count } })
      expect(partial.structuredContent).toMatchObject({
        body: { rows: [{ part: 'selected' }] },
        not_read: expect.arrayContaining([expect.objectContaining({ part: 'transfers' })]),
      })
    }
  })
  it('binds continuation to the selection and observed prefix without trusting a client balance', async () => {
    const later = Array.from({ length: 35 }, (_, i) => row(13 + i, wallet, next))
    const first = await handleAmlMoneyTrail(args, reader([seed], later).source)
    const detail = (first.structuredContent.body as { detail: { continuation: string } }).detail
    expect(typeof detail.continuation).toBe('string')
    const more = { ...args, event_index: 3, edge_index: 0, continuation: detail.continuation }
    const result = await handleAmlMoneyTrail(more, reader([seed], later).source)
    const rows = (result.structuredContent.body as { rows: unknown[] }).rows
    expect(rows).toHaveLength(4)
    expect(rows[0]).toMatchObject({ block_height: 44, part: 'observed' })
    const changed = reader([seed], [{ ...later[0], raw_amount: '5' }, ...later.slice(1)])
    expect((await handleAmlMoneyTrail(more, changed.source)).isError).toBe(true)
  })
  it('does not convert an old counterparty answer into a verified exposure path', async () => {
    const reply = await handleAmlExposure(
      { network, address: wallet },
      {
        addressRisk: async () => ({
          structuredContent: {
            schema: 'chain-insights.result.v2',
            body: { detail: { exposure: [] } },
          },
        }),
      }
    )
    expect(reply.structuredContent).toMatchObject({
      tool: 'aml_exposure',
      network,
      body: { detail: { state: 'unavailable' }, rows: [] },
    })
    expect(reply.structuredContent.not_read).not.toEqual([])
  })
})

describe('checked wallet snapshots', () => {
  it('orders equivalent proofs once, rejects conflicts, and distinguishes no paths from missing evidence', async () => {
    const { checkedExposureSnapshot } = await import('../src/mcp/payment-tools.js')
    const first = {
      scam_kind: 'scam',
      band: 'high',
      score: 0.72,
      steps: 2,
      trail_id: 'one',
      path_address: next,
      way: 'in',
      link_payments: 1,
      link_two_way: false,
      possible_victim: true,
    }
    const second = { ...first, trail_id: 'two' }
    const sample = {
      address: wallet,
      block: 25,
      evidence_revision: 'c'.repeat(64),
      profile: 'a'.repeat(64),
      paths: [second, first, first],
    }
    expect(checkedExposureSnapshot(sample)?.paths).toEqual([first, second])
    expect(checkedExposureSnapshot({ ...sample, paths: [] })).toEqual({ ...sample, paths: [] })
    for (const change of [
      { block: 0 },
      { profile: '' },
      { paths: [first, { ...first, band: 'low' }] },
      { paths: [{ ...first, score: 9 }] },
      { paths: [{ ...first, path_address: 'not-an-account' }] },
      { paths: [{ ...first, band: '\n' }] },
    ])
      expect(checkedExposureSnapshot({ ...sample, ...change })).toBeNull()
  })
})

it('counts only checked results when recording examples', async () => {
  const { rawOutcome } = await import('../src/mcp/result/raw-outcome.js')
  const found = await handleAmlMoneyTrail(args, reader().source)
  expect(rawOutcome('aml_money_trail', found).case).toBe('found')
  const pending = await handleAmlExposure(
    { network, address: wallet },
    { addressRisk: async () => ({ structuredContent: {} }) }
  )
  expect(rawOutcome('aml_exposure', pending).case).toBe('failed')
  expect(
    rawOutcome('aml_exposure', {
      structuredContent: { body: { rows: [], detail: { state: 'ready' } } },
    }).case
  ).toBe('empty')
})

it('separates a checked first transfer from a subsequent debit in one extrinsic', async () => {
  const debit = { ...row(12, wallet, next), event_index: 4 }
  const { source } = reader([seed, debit], [])
  const answer = await handleAmlMoneyTrail({ ...args, event_index: 3, edge_index: 0 }, source)
  expect(answer.structuredContent).toMatchObject({
    body: {
      detail: { state: 'waiting', transactions: 1 },
      rows: [
        { part: 'selected', event_index: 3, share_raw: seed.raw_amount },
        { part: 'observed', event_index: 4, share_raw: null, hops: 1 },
      ],
    },
  })
})

it('requires a checked ordinary sender for both same-transaction and later transfers without a head', async () => {
  const debit = { ...row(12, wallet, next), event_index: 4 }
  for (const results of [
    [],
    [{ address: wallet, roles: ['exchange_hot_wallet'] }],
    [{ address: wallet, roles: ['service'] }],
  ]) {
    const { source } = reader([seed, debit], [row(13, wallet, next)], { profile0: { results } })
    const answer = await handleAmlMoneyTrail({ ...args, event_index: 3, edge_index: 0 }, source)
    expect(answer.structuredContent).toMatchObject({
      body: { rows: [{ part: 'selected', to_address: wallet }] },
    })
    expect(JSON.stringify(answer.structuredContent.body)).not.toContain(next)
  }
})

it('rejects a conflicting batch or member subject even with matching transfer columns', async () => {
  for (const member of [false, true]) {
    const { source } = reader()
    const result = await handleAmlMoneyTrail(args, {
      graphQueryBatch: async (q) => {
        const data = await source.graphQueryBatch(q)
        const { facts } = data.structuredContent as {
          facts: { queries: Array<Record<string, unknown>> }
        }
        Object.assign(member ? facts.queries[0] : facts, { subject: { network: 'ethereum' } })
        return data
      },
    })
    expect(result.structuredContent).toMatchObject({
      body: { detail: { state: 'unavailable' }, rows: [] },
    })
  }
})

it('keeps the chronological witness within three hops even if later links reach a wallet earlier in discovery', async () => {
  const mid = address(4),
    end = address(5),
    far = address(6)
  const { source } = reader(
    [seed],
    [
      row(13, wallet, next),
      row(14, next, mid),
      row(15, mid, end),
      row(16, end, far),
      row(17, wallet, end),
    ]
  )
  const { structuredContent } = await handleAmlMoneyTrail(args, source)
  const body = structuredContent.body as { rows: { hops: number }[] }
  expect(body.rows.map((r) => r.hops)).toEqual([0, 1, 2, 3, 1])
  expect(structuredContent.not_read).toContainEqual(expect.objectContaining({ part: 'transfers' }))
})
