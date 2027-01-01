import { expect, it } from 'vitest'
import { handleAmlMoneyTrail } from '../src/mcp/aml-money-trail.js'
import { evidenceBody } from '../src/mcp/result/payments.js'
import {
  graph,
  network,
  payment,
  seed,
  tx_hash,
  sender,
  recipient,
  deposit,
  collector,
  other,
  start,
  day,
} from './trail-fixture.js'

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
  const read = async () =>
    (await handleAmlMoneyTrail({ network, tx_hash }, reader)).structuredContent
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

it('resolves an embedded hash from a wallet only after checking the exact native position', async () => {
  const hash = '0x' + 'b'.repeat(64)
  const payment = { ...seed, tx_id: hash, tx_key: seed.block_height * 1048576 + 2 }
  const selection = { network, victim: sender, day: day(start) }
  const ask = (pair: typeof payment, point: typeof payment) =>
    handleAmlMoneyTrail(selection, graph([pair], undefined, { [tx_hash]: [point] }))
  const result = await ask(payment, payment)
  expect(evidenceBody.parse(result.structuredContent.body).rows[0]).toMatchObject({
    tx_id: tx_hash,
    evm_tx_hash: hash,
    raw_amount: seed.raw_amount,
  })
  for (const [pair, point] of [
    [{ ...payment, tx_key: payment.tx_key + 1 }, payment],
    [{ ...payment, tx_key: payment.tx_key + 1048576 }, payment],
    [payment, { ...payment, tx_id: '0x' + 'd'.repeat(64) }],
    [payment, { ...payment, raw_amount: '1' }],
    [payment, { ...payment, event_index: 2 }],
  ])
    expect((await ask(pair, point)).isError).toBe(true)
})
