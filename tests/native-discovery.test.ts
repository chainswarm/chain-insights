import { expect, it } from 'vitest'
import { encodeAddress } from '@polkadot/util-crypto'
import { handleAmlMoneyTrail, type EvidenceReader } from '../src/mcp/aml-money-trail.js'
import { evidenceBody } from '../src/mcp/result/payments.js'

const network = 'bittensor'
const [sender, recipient, deposit, collector, other] = [1, 2, 3, 4, 5].map((n) =>
  encodeAddress(new Uint8Array(32).fill(n), 42)
)
const start = Date.UTC(2025, 0, 1, 23, 59, 50)
const payment = (block: number, from: string, to: string, raw: string) => ({
  block_height: block,
  block_timestamp: start + (block - 100) * 12000,
  tx_id: block + '-2',
  event_index: 0,
  edge_index: 0,
  asset_contract: 'native',
  asset_symbol: 'TAO',
  decimals: 9,
  from_address: from,
  to_address: to,
  raw_amount: raw,
})
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
function graph(
  receipts: ReturnType<typeof payment>[],
  topology = receipts,
  points: Record<string, ReturnType<typeof payment>[]> = {}
): EvidenceReader {
  function profile(address: string) {
    const role =
      address === deposit
        ? 'exchange_deposit'
        : address === collector
          ? 'exchange_hot_wallet'
          : null
    return { address, roles: role ? [role] : [], name: role ? 'Market' : null }
  }
  function lookup(query: string) {
    const [address, to] = [...query.matchAll(/address:"(\w+)"/g)].map((m) => m[1])
    if (query.includes(':Head'))
      return [{ block_height: 1200000, block_timestamp: start + 1199900 * 12000 }]
    if (query.includes(':Block'))
      return [{ block_height: 100, block_timestamp: start, block_date: day(start) }]
    if (query.includes(':FLOWED_TO')) {
      const outgoing = query.includes(']->(b:')
      const pairs = new Map<string, number[]>()
      for (const row of topology) {
        const { from_address: f, to_address: t, block_timestamp: at } = row
        if (address !== (outgoing ? f : t)) continue
        const peer = outgoing ? t : f
        pairs.set(peer, [...(pairs.get(peer) ?? []), at])
      }
      return [...pairs].map(([peer, times]) => ({
        ...profile(peer),
        anchor: address,
        tx_count: times.length,
        peer,
        first_seen_timestamp: Math.min(...times),
        last_seen_timestamp: Math.max(...times),
      }))
    }
    const tx = query.match(/t\.tx_id = "([^"]+)"/)?.[1]
    if (tx && points[tx]) return points[tx]
    if (query.includes(':TRANSFER'))
      return receipts.filter(
        (r) =>
          query.includes('"' + day(r.block_timestamp) + '"') &&
          (address
            ? r.from_address === address && r.to_address === to
            : query.includes('"' + r.tx_id + '"'))
      )
    return [profile(address)]
  }
  return {
    graphQueryBatch: async ({ queries }) => ({
      structuredContent: {
        facts: {
          network,
          queries: queries.map(({ id, query }) => ({
            id,
            query,
            ok: true,
            results: lookup(query),
          })),
        },
      },
    }),
  }
}
const seed = payment(100, sender, recipient, '9007199254740993')
const tx_hash = '100-2'
it('resolves either role, checks earlier credits across midnight and keeps deposit and sweep amounts separate', async () => {
  const reader = graph([
    seed,
    payment(90, other, deposit, '7'),
    payment(101, recipient, deposit, '15'),
    payment(102, deposit, collector, '18'),
  ])
  for (const selection of [{ tx_hash }, { victim: sender }, { scammer: recipient }]) {
    const result = await handleAmlMoneyTrail({ network, ...selection }, reader)
    const body = evidenceBody.parse(result.structuredContent.body)
    expect(body.detail).toMatchObject({ tx_hash, mode: 'native-trail', state: 'waiting' })
    expect(body.rows.map((r) => [r.share_raw, r.reason, r.exchange])).toEqual([
      [seed.raw_amount, undefined, undefined],
      ['15', 'DEPOSIT_PASSED', 'Market'],
      ['11', 'EXCHANGE', 'Market'],
    ])
    expect(result.structuredContent.through_block).toBeNull()
  }
  expect((await handleAmlMoneyTrail({ network, tx_hash, victim: recipient }, reader)).isError).toBe(
    true
  )
  const embedded = { ...seed, tx_id: '0x' + 'a'.repeat(64) }
  const send = payment(101, recipient, deposit, '15')
  for (const pair of [
    embedded,
    { ...embedded, raw_amount: '1' },
    { ...embedded, edge_index: 1 },
    { ...embedded, tx_id: '0x' + 'b'.repeat(64) },
  ]) {
    const replies = graph([pair, send], undefined, { [tx_hash]: [embedded] })
    const result = await handleAmlMoneyTrail({ network, tx_hash }, replies)
    const rows = evidenceBody.parse(result.structuredContent.body).rows
    expect(rows[0]).toMatchObject({ tx_id: tx_hash, evm_tx_hash: embedded.tx_id })
    expect(rows[1].share_raw).toBe(pair === embedded ? '15' : null)
  }
})
it('resumes whole transactions and rejects a changed history, including a change beyond the first page', async () => {
  const facts = [
    seed,
    ...Array.from({ length: 34 }, (_, i) => payment(101 + i, recipient, deposit, '2')),
  ]
  const archive = (revision: string) => {
    const reader = graph(facts)
    reader.rootHistory = async (owner, through) => ({
      network,
      owner,
      through,
      complete: true,
      revision,
      changes: [],
    })
    return reader
  }
  const reply = await handleAmlMoneyTrail({ network, tx_hash }, archive('one'))
  const first = evidenceBody.parse(reply.structuredContent.body)
  expect(first.rows.length).toBe(32)
  const next = {
    network,
    tx_hash,
    event_index: 0,
    edge_index: 0,
    continuation: first.detail.continuation,
  }
  expect((await handleAmlMoneyTrail(next, archive('two'))).isError).toBe(true)
  const offline = await handleAmlMoneyTrail(next, {
    async graphQueryBatch() {
      throw new Error('offline')
    },
  })
  expect(offline.structuredContent).toMatchObject({
    body: { detail: { state: 'unavailable' }, rows: [] },
  })
  const last = await handleAmlMoneyTrail(next, archive('one'))
  expect(evidenceBody.parse(last.structuredContent.body).rows.length).toBe(3)
  facts[34].raw_amount = '5'
  expect((await handleAmlMoneyTrail(next, archive('one'))).isError).toBe(true)
})

it('links the spent lots to their own receipts across a merge and a second payment', async () => {
  const reader = graph([
    seed,
    payment(101, recipient, deposit, '5'),
    payment(102, recipient, other, '7'),
    payment(103, other, deposit, '7'),
    payment(104, deposit, collector, '6'),
    payment(105, deposit, collector, '6'),
  ])
  const result = await handleAmlMoneyTrail({ network, tx_hash }, reader)
  const { rows } = evidenceBody.parse(result.structuredContent.body)
  expect(rows[4].sources?.map((s) => [s.tx_id, s.share_raw])).toEqual([
    ['101-2', '5'],
    ['103-2', '1'],
  ])
  expect(rows[5]).toMatchObject({ after: { tx_id: '103-2' }, hops: 3, share_raw: '6' })
})

it('offers both observed receipts and narrows by role and day without choosing a clipped search', async () => {
  const next = payment(101, sender, other, '9')
  const ask = (data: object, reader = graph([seed, next])) =>
    handleAmlMoneyTrail({ network, victim: sender, ...data }, reader)
  const choices = evidenceBody.parse((await ask({})).structuredContent.body)
  expect(choices.detail.state).toBe('choose')
  expect(choices.rows.map((r) => r.tx_id)).toEqual(['100-2', '101-2'])
  const chosen = await ask({ scammer: recipient, day: day(start) })
  expect(evidenceBody.parse(chosen.structuredContent.body).detail.tx_hash).toBe(tx_hash)
  const sameDay = payment(99, sender, recipient, '2')
  for (const only of [seed, sameDay]) {
    const incomplete = graph([only], [sameDay, seed])
    expect((await ask({ day: day(start) }, incomplete)).isError).toBe(true)
    expect((await ask({}, incomplete)).isError).toBe(true)
  }
  const clipped = graph([
    seed,
    ...Array.from({ length: 100 }, (_, i) => payment(101 + i, sender, other, '2')),
  ])
  expect((await ask({}, clipped)).isError).toBe(true)
})

it('uses verified Root principal only from a matching archive and never from pool trades', async () => {
  const stake = (block: number, side: 'stake' | 'unstake', raw: string) => ({
    netuid: 0 as const,
    owner: recipient,
    hotkey: other,
    side,
    raw,
    block,
    time: start + (block - 100) * 12000,
    event: 1,
    position: 1,
  })
  const locked = stake(101, 'stake', '9')
  const returned = stake(102, 'unstake', '11')
  const reader = graph([
    payment(100, sender, recipient, '9'),
    payment(103, recipient, collector, '11'),
  ])
  const read = async () => (await handleAmlMoneyTrail({ network, tx_hash }, reader)).structuredContent
  const plain = await read()
  expect(evidenceBody.parse(plain.body).rows[1].share_raw).toBeNull()
  expect(plain.not_read).toContainEqual(
    expect.objectContaining({ reason: expect.stringContaining('Transfer-only') })
  )
  const valid = {
    network,
    complete: true,
    owner: recipient,
    revision: 'one',
    through: 1200000,
    changes: [returned, locked],
  } as const
  reader.rootHistory = async function (owner) {
    if (this !== reader) throw new Error('Unbound archive')
    return owner === recipient ? valid : { ...valid, owner, changes: [] }
  }
  const described = await read()
  expect(evidenceBody.parse(described.body).rows[1].share_raw).toBe('9')
  expect(described.not_read).toContainEqual(
    expect.objectContaining({ reason: expect.stringContaining('supplied Root history') })
  )
  reader.rootHistory = async (owner) => ({
    ...valid,
    owner,
    changes: owner === recipient ? [locked] : [],
  })
  const held = await read()
  expect(evidenceBody.parse(held.body).rows[1].share_raw).toBeNull()
  expect(held.not_read).toContainEqual(
    expect.objectContaining({ reason: expect.stringContaining('supplied Root history') })
  )
  for (const mismatch of [
    { through: 99 },
    { complete: false },
    { owner: other },
    { changes: [locked, returned, returned] },
    { changes: [locked, { ...returned, owner: other }] },
    {
      changes: [
        { ...locked, time: start - 2000 },
        { ...returned, time: start - 1000 },
      ],
    },
    { changes: [{ ...locked, block: 100, position: 3 }, returned] },
  ]) {
    reader.rootHistory = async (owner) =>
      owner === recipient ? { ...valid, ...mismatch } : { ...valid, owner, changes: [] }
    const incomplete = await read()
    expect(evidenceBody.parse(incomplete.body).rows[1].share_raw).toBeNull()
    expect(incomplete.not_read).toContainEqual(
      expect.objectContaining({ reason: expect.stringContaining('Root history is incomplete') })
    )
  }
})

it('keeps the intervening payments of a sparse pair across 77 days and resumes whole pages', async () => {
  const transfers = Array.from({ length: 154 }, (_, i) =>
    payment(101 + i * 3600, recipient, deposit, '1')
  )
  const reader = graph([seed, ...transfers])
  let continuation: string | null = null
  let total = 0n
  do {
    const result = await handleAmlMoneyTrail(
      {
        network,
        tx_hash,
        event_index: 0,
        edge_index: 0,
        ...(continuation ? { continuation } : {}),
      },
      reader
    )
    const page = evidenceBody.parse(result.structuredContent.body)
    for (const r of page.rows) if (r.part === 'observed') total += BigInt(r.share_raw!)
    continuation = page.detail.continuation
  } while (continuation)
  expect(total).toBe(154n)
})
