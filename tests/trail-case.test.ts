import { hostedMoneyTrail, type HostedSession } from '../src/mcp/hosted-trail.js'
import { encodeAddress } from '@polkadot/util-crypto'
import { mkdtemp, rm, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runMoneyTrail } from '../src/mcp/trail-case.js'
import { TrailStop, type TrailTransport } from '../src/mcp/trail-transport.js'
import { evidenceBody } from '../src/mcp/result/payments.js'
import {
  graph,
  network,
  payment,
  seed,
  tx_hash,
  recipient,
  deposit,
  collector,
  other,
  sender,
} from './trail-fixture.js'

let home: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'trail-pages-'))
  vi.stubEnv('HOME', home)
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(home, { recursive: true })
})

const selection = { network, tx_hash }
function example(providerOverride?: ReturnType<typeof graph>) {
  const transfers = Array.from({ length: 64 }, (_, i) =>
    payment(101 + i * 3600, recipient, deposit, '1')
  )
  const provider = providerOverride ?? graph([seed, ...transfers])
  const calls: string[] = []
  const members: string[] = []
  let posts = 0
  let fail: TrailStop | undefined
  let allowances = [10000]
  let cost = 5
  let reset: number | undefined
  const create = async (): Promise<TrailTransport> => ({
    endpoint: 'local',
    close: async () => {},
    resetAt: () => reset,
    usage: async () => {
      posts++
      return allowances.length > 1 ? allowances.shift()! : allowances[0]
    },
    async graphQueryBatch(input) {
      posts++
      if (fail && calls.length) {
        const error = fail
        fail = undefined
        throw error
      }
      calls.push(...input.queries.map((q) => q.query))
      members.push(...input.queries.map((q) => q.id.replace(/\d+$/, '')))
      const answer = await provider.graphQueryBatch(input)
      const content = answer.structuredContent as { facts: Record<string, unknown> }
      content.facts.batch = { billed_units: input.queries.length * cost }
      return answer
    },
  })
  return {
    posts: () => posts,
    calls,
    members,
    create,
    limit: (first: number, ...later: number[]) => {
      allowances = [first, ...later]
    },
    resetAt: (at: number) => {
      reset = at
    },
    charge: (n: number) => {
      cost = n
    },
    fail: (e: TrailStop) => {
      fail = e
    },
    async view(
      continuation: string,
      view: 'saved' | 'exchanges',
      saved_page?: string,
      budget_units?: number
    ) {
      const result = await runMoneyTrail(
        { ...selection, continuation, view, saved_page, budget_units },
        create
      )
      expect(result.isError).toBe(false)
      return evidenceBody.parse(result.structuredContent.body)
    },
    async read(continuation?: string | null, budget_units?: number) {
      const result = await runMoneyTrail(
        { ...selection, continuation: continuation ?? undefined, budget_units },
        create
      )
      expect(result.isError).toBe(false)
      return evidenceBody.parse(result.structuredContent.body)
    },
  }
}

it('reopens 65 transactions after 49 hours without requests and refuses a different or deleted case', async () => {
  const source = example()
  const first = await source.read()
  const before = source.posts()
  const later = Date.now() + 49 * 3600 * 1000
  vi.spyOn(Date, 'now').mockReturnValue(later)
  const continuation = first.detail.continuation
  const second = await source.read(continuation)
  const third = await source.read(second.detail.continuation)
  expect([first, second, third].map((p) => p.rows.length)).toEqual([32, 32, 1])
  expect(new Set([...first.rows, ...second.rows, ...third.rows].map((r) => r.tx_id)).size).toBe(65)
  expect(third.detail.continuation).toBeNull()
  expect(await source.read(first.detail.first_page)).toEqual(first)
  expect(await source.read(continuation)).toEqual(second)
  expect(third.detail.billed_units).toBe(first.detail.billed_units)
  for (const change of [
    { tx_hash: '99-2' },
    { network: 'ethereum' },
    { continuation: continuation!.replace('.32.', '.31.') },
  ])
    expect(
      (await runMoneyTrail({ ...selection, continuation, ...change }, source.create)).isError
    ).toBe(true)
  await unlink(join(home, '.chain-insights', 'money-trails', first.detail.case_id + '.json'))
  expect((await runMoneyTrail({ ...selection, continuation }, source.create)).isError).toBe(true)
  expect(source.posts()).toBe(before)
  const fresh = await source.read()
  expect(fresh.detail.case_id).not.toBe(first.detail.case_id)
  expect(fresh.rows).toEqual(first.rows)
})

it('continues the same search when the server still has units after a batch overrun', async () => {
  const source = example()
  source.limit(5, 10000)
  source.charge(7)
  const result = await source.read()
  expect(result.rows).toEqual((await example().read()).rows)
  expect(new Set(source.calls).size).toBe(source.calls.length)
  expect(result.detail.billed_units).toBe(source.calls.length * 7)
})

it('checks a depleted estimate once and pauses if the balance cannot fund another read', async () => {
  const source = example()
  source.limit(5, 4)
  const result = await source.read()
  expect(result.detail).toMatchObject({ pause_reason: 'allowance', billed_units: 5 })
  expect(source.calls).toHaveLength(1)
  expect(source.posts()).toBe(3)
})

it('keeps checked members across a refusal and a daily reset, including an explicit overrun', async () => {
  const source = example()
  source.limit(5)
  source.charge(7)
  const stopped = await source.read(undefined, 5)
  expect(source.posts()).toBe(2)
  expect(stopped.detail).toMatchObject({
    pause_reason: 'budget',
    billed_units: 7,
    over_budget_units: 2,
  })
  const cursor = stopped.detail.continuation
  const before = source.posts()
  expect((await source.read(cursor)).detail.pause_reason).toBe('budget')
  expect(source.posts()).toBe(before)
  source.limit(0)
  expect((await source.read(cursor, 5000)).detail.pause_reason).toBe('allowance')
  source.limit(5000)
  for (const reason of ['payment_required', 'rate_limit', 'deadline'] as const) {
    source.fail(new TrailStop(reason, 60))
    expect((await source.read(cursor)).detail).toMatchObject({
      pause_reason: reason,
      billed_units: 7,
    })
  }
  const done = await source.read(cursor)
  expect(done.rows).toEqual((await example().read()).rows)
  expect(new Set(source.calls).size).toBe(source.calls.length)
  expect(done.detail.billed_units).toBe(source.calls.length * 7)
})

it('does not send another request after an unresolved bill', async () => {
  const source = example()
  source.fail(new TrailStop('unknown_bill'))
  const blocked = await source.read()
  expect(blocked.detail).toMatchObject({ pause_reason: 'unknown_bill', continuation: null })
  const before = source.posts()
  expect((await source.read(blocked.detail.first_page)).detail.pause_reason).toBe('unknown_bill')
  expect(source.posts()).toBe(before)
})

it('records the bill when a checked transfer conflicts with the reported sender', async () => {
  const source = example()
  const reply = await runMoneyTrail({ ...selection, victim: deposit }, source.create)
  const { detail, rows } = evidenceBody.parse(reply.structuredContent.body)
  expect(rows).toEqual([])
  expect(detail).toMatchObject({
    state: 'unavailable',
    billed_units: source.calls.length * 5,
    case_id: expect.any(String),
  })
  expect(source.calls.length).toBeGreaterThan(0)
})

it('preserves partial successes and a settled receipt timeout, and blocks contradictory bills', async () => {
  const { checkpointReader, billedUnits } = await import('../src/mcp/trail-batches.js')
  const work = { checked: {}, billed: 0 }
  const qs = [
    { id: 'a', query: 'a' },
    { id: 'b', query: 'b' },
  ]
  const calls: string[][] = []
  const start = () =>
    checkpointReader(
      {
        endpoint: 'test',
        close: async () => {},
        graphQueryBatch: async ({ queries, network }) => {
          calls.push(queries.map((q) => q.id))
          return {
            structuredContent: {
              facts: {
                network,
                subject: { network },
                queries: queries.map(({ id }) => ({
                  id,
                  billed_units: 5,
                  results: [],
                  ok: calls.length === 1 ? id === 'a' : id !== 'point',
                  ...(id === 'point' ? { error: 'chain_query_timeout: timed out' } : {}),
                })),
              },
            },
          }
        },
        usage: async () => 100,
      },
      work,
      async () => {}
    )
  await expect(start().reader.checkedRead(qs, 'bittensor')).rejects.toThrow()
  const restored = await start().reader.checkedRead(qs, 'bittensor')
  expect(restored.size).toBe(2)
  const fallback = vi.fn()
  for (let i = 0; i < 2; i++)
    await start().reader.checkedRead([{ id: 'point', query: 'point' }], 'ethereum', fallback)
  expect(fallback).toHaveBeenCalledTimes(2)
  expect(calls).toEqual([['a', 'b'], ['b'], ['point']])
  expect(work.billed).toBe(20)
  for (const bill of [undefined, 0, 6, '7']) {
    const facts = {
      batch: { billed_units: bill },
      queries: [{ id: 'a', billed_units: 7 }, { id: 'b' }],
    }
    expect(billedUnits({ structuredContent: { facts } }, ['a', 'b'])).toBeUndefined()
  }
})

it('pages paused observations offline and never lets a stale saved page become a live resume', async () => {
  const source = example()
  const stopped = await source.read(undefined, 125)
  const { first_page: root, saved_page: page } = stopped.detail
  expect(stopped.detail).toMatchObject({
    state: 'paused',
    pause_reason: 'budget',
    checked_reads: 25,
  })
  expect(stopped.rows).toHaveLength(32)
  expect(page).toBeTruthy()
  const before = source.posts()
  const tail = await source.view(root!, 'saved', page!)
  const rows = [...stopped.rows, ...tail.rows]
  expect(rows.length).toBeGreaterThan(32)
  expect(new Set(rows.map((p) => p.proof)).size).toBe(stopped.detail.saved_receipts)
  expect(rows.every((p) => p.share_raw === null && !p.sources && !p.allocation)).toBe(true)
  expect(tail.detail).toMatchObject({ saved_page: null, continuation: null })
  expect(tail.detail.cluster).toBeUndefined()
  for (const change of [
    { saved_page: page },
    { view: 'saved' },
    { view: 'exchanges' },
    { view: 'saved', continuation: root, budget_units: 1 },
    { view: 'saved', continuation: root, saved_page: page!.replace('.1.', '.2.') },
  ])
    expect((await runMoneyTrail({ ...selection, ...change }, source.create)).isError).toBe(true)
  expect(source.posts()).toBe(before)
  const done = await source.read(root, 5000)
  expect(done.rows).toHaveLength(32)
  const sealed = source.posts()
  expect(
    (
      await runMoneyTrail(
        { ...selection, view: 'saved', continuation: root, saved_page: page },
        source.create
      )
    ).isError
  ).toBe(true)
  expect(source.posts()).toBe(sealed)
  expect(source.calls.length).toBe(new Set(source.calls).size)
})

function withSweep(provider: ReturnType<typeof graph>, first: number, last: number, count: number) {
  return example({
    graphQueryBatch: async (args) => {
      const result = await provider.graphQueryBatch(args)
      const { queries } = (
        result.structuredContent as { facts: { queries: { query: string; results: object[] }[] } }
      ).facts
      for (const q of queries)
        if (q.query.includes(':SWEPT'))
          q.results = [
            {
              hot_wallet: collector,
              hot_wallet_role: 'hot_wallet',
              sweep_count: count,
              sweep_asset: 'native',
              sweep_raw: '7',
              first_seen_height: 102,
              last_seen_height: 102,
              first_seen_timestamp: first,
              last_seen_timestamp: last,
            },
          ]
      return result
    },
  })
}

it('retains the specific sweep on an existing transfer only for an unambiguous exchange and time', async () => {
  const sweep = payment(102, deposit, collector, '7')
  const at = sweep.block_timestamp
  const facts = [seed, payment(101, recipient, deposit, '8'), sweep]
  async function check(provider: ReturnType<typeof graph>, count = 1) {
    const source = withSweep(provider, at, at, count)
    const base = await source.read()
    const page = await source.view(base.detail.first_page!, 'exchanges')
    return page.detail.related!.links.find((l) => l.from_address === deposit)!
  }
  expect(await check(graph(facts))).toMatchObject({
    basis: 'transfer',
    sweep_count: 1,
    sweep_receipts: ['bittensor:102-2.0.0'],
  })
  expect((await check(graph(facts), 2)).sweep_receipts).toEqual([])
  const changed = graph(
    facts,
    facts,
    {},
    {
      [collector]: { roles: ['exchange_hot_wallet'], name: 'Another exchange' },
    }
  )
  expect((await check(changed)).sweep_receipts).toEqual([])
})

it('checks a topology-only counterparty for its deposit and keeps a separate exchange inflow and sweep', async () => {
  const inflow = payment(93, collector, recipient, '90')
  const linkOnly = payment(94, other, recipient, '10')
  const paid = payment(95, other, deposit, '8')
  const unrelated = payment(102, collector, sender, '12')
  const facts = [seed, inflow, paid, unrelated]
  const provider = graph(facts, [...facts, linkOnly])
  const source = withSweep(provider, paid.block_timestamp, seed.block_timestamp, 2)
  const before = await source.read()
  expect(before.rows.map((r) => r.tx_id)).toEqual([tx_hash])
  const known = before.detail.related!
  expect(known.links).toContainEqual(
    expect.objectContaining({ from_address: other, to_address: recipient, receipts: 0 })
  )
  expect(known.links).toContainEqual(
    expect.objectContaining({
      from_address: collector,
      to_address: recipient,
      from_exchange: { role: 'hot_wallet', name: 'Market' },
      receipts: 1,
    })
  )
  expect(known.extra_receipts.map((r) => r.tx_id)).toEqual([inflow.tx_id])
  const root = before.detail.first_page!
  const checked = await source.view(root, 'exchanges')
  const more = checked.detail.related!
  expect(checked.rows).toEqual(before.rows)
  expect(more.links).toContainEqual(
    expect.objectContaining({
      from_address: other,
      to_address: deposit,
      to_exchange: { role: 'deposit', name: 'Market' },
      receipts: 1,
    })
  )
  expect(more.links).toContainEqual(
    expect.objectContaining({ from_address: deposit, to_address: collector, sweep_count: 2 })
  )
  expect(more.extra_receipts.map((r) => [r.tx_id, r.raw_amount])).toEqual([
    [inflow.tx_id, '90'],
    [paid.tx_id, '8'],
  ])
  expect(more.extra_receipts.every((r) => !('share_raw' in r))).toBe(true)
  expect(more.links.some((l) => l.from_address === collector && l.to_address === sender)).toBe(
    false
  )
  const calls = source.posts()
  expect((await source.view(root, 'saved')).detail.related).toEqual(more)
  expect((await source.view(root, 'exchanges')).detail.related).toEqual(more)
  expect(source.posts()).toBe(calls)
})

it('preserves a sealed payment cursor through inquiry charges and locks both views on an unresolved bill', async () => {
  const source = example()
  const first = await source.read()
  const root = first.detail.first_page!
  const second = await source.read(first.detail.continuation)
  const reviewed = await source.view(root, 'exchanges')
  expect(reviewed.detail.billed_units!).toBeGreaterThan(first.detail.billed_units!)
  const after = await source.read(first.detail.continuation)
  expect(after.rows).toEqual(second.rows)
  expect(after.detail.billed_units).toEqual(reviewed.detail.billed_units)
  expect(after.detail.continuation).toBe(second.detail.continuation)

  const interrupted = example()
  const original = await interrupted.read()
  interrupted.fail(new TrailStop('unknown_bill'))
  const paused = await interrupted.view(original.detail.first_page!, 'exchanges')
  const before = interrupted.posts()
  for (const reply of [
    paused,
    await interrupted.read(original.detail.first_page),
    await interrupted.view(original.detail.first_page!, 'saved'),
    await interrupted.view(original.detail.first_page!, 'exchanges'),
  ])
    expect(reply.detail).toMatchObject({
      state: 'paused',
      pause_reason: 'unknown_bill',
      continuation: null,
    })
  expect(interrupted.posts()).toBe(before)
})

it('stops at a missing profile, keeps a settled member and explains a depleted partial batch', async () => {
  const data = graph([seed, payment(101, recipient, other, '50')])
  let fail = true
  const source = example({
    graphQueryBatch: async (args) => {
      const result = await data.graphQueryBatch(args)
      const { queries } = (
        result.structuredContent as {
          facts: { queries: { id: string; ok: boolean; error?: string; results: object[] }[] }
        }
      ).facts
      for (const q of queries)
        if (q.id === 'profile0' && fail) {
          fail = false
          q.results = []
          q.ok = false
          q.error = 'chain_busy: private response text'
        }
      return result
    },
  })
  const now = Date.now()
  const time = vi.spyOn(Date, 'now').mockReturnValue(now)
  source.resetAt(now + 60000)
  source.limit(30, 0)
  const paused = await source.read()
  expect(paused.detail).toMatchObject({ resume_at: now + 60000, retry_after_seconds: 60 })
  time.mockReturnValue(now + 25000)
  const saved = await source.view(paused.detail.first_page!, 'saved')
  expect(saved.detail.retry_after_seconds).toBe(35)
  time.mockRestore()
  expect(paused.detail).toMatchObject({
    pause_reason: 'allowance',
    incomplete_reason: 'busy',
    checked_reads: 5,
    billed_units: 30,
    related: { wallets: 2 },
  })
  expect(paused.rows.map((r) => r.tx_id)).toEqual([tx_hash])
  expect(JSON.stringify(paused)).not.toContain('private response text')
  expect(JSON.stringify(paused)).not.toContain(other)
  source.limit(1000)
  const done = await source.read(paused.detail.first_page)
  expect(done.rows.map((r) => r.tx_id)).toEqual([tx_hash, '101-2'])
  expect(
    source.calls.filter((q) => q.includes(':FLOWED_TO') && q.includes(recipient))
  ).toHaveLength(2)
  expect(done.detail.billed_units).toBe(source.calls.length * 5)
})

it('pages independent contact receipts after the last forward row and reports omitted wallets', async () => {
  const upstream = Array.from({ length: 42 }, (_, i) =>
    payment(30 + i, encodeAddress(new Uint8Array(32).fill(i + 10), 42), recipient, String(i + 1))
  )
  const source = example(graph([seed, ...upstream]))
  const first = await source.read()
  const posts = source.posts()
  const root = first.detail.first_page!
  const second = await source.view(root, 'saved', first.detail.saved_page!)
  const last = await source.view(root, 'saved', second.detail.saved_page!)
  const pages = [first, second, last]
  expect(pages.map((p) => p.rows.length)).toEqual([1, 0, 0])
  expect(pages.map((p) => p.detail.related!.links.length)).toEqual([32, 11, 0])
  expect(pages.map((p) => p.detail.related!.extra_receipts.length)).toEqual([16, 16, 10])
  expect(last.detail.saved_page).toBeNull()
  expect(
    new Set(pages.flatMap((p) => p.detail.related!.extra_receipts.map((r) => r.proof))).size
  ).toBe(42)
  expect(source.posts()).toBe(posts)
  const review = await source.view(root, 'exchanges')
  expect(review.detail.related).toMatchObject({
    wallets: 44,
    omitted_wallets: 2,
    inspection_requested: true,
  })
})

it('counts skipped peers, dates and sweep anchors against independent request counts', async () => {
  const depositors = Array.from({ length: 61 }, (_, i) =>
    encodeAddress(new Uint8Array(32).fill(i + 10), 42)
  )
  const profiles = Object.fromEntries(
    depositors.map((a) => [a, { roles: ['exchange_deposit'], name: 'Market' }])
  )
  const inputs = depositors.flatMap((a, i) => [
    payment(110 + i, a, other, '1'),
    payment(8000 + i, a, other, '2'),
  ])
  const source = example(
    graph([seed, payment(95, other, recipient, '4'), ...inputs], undefined, {}, profiles)
  )
  const base = await source.read()
  const before = source.members.length
  const review = await source.view(base.detail.first_page!, 'exchanges')
  const work = source.members.slice(before)
  const count = (kind: string) => work.filter((k) => k === kind).length
  expect([count('profile'), count('contact'), count('pair'), count('sweep')]).toEqual([
    1, 2, 80, 40,
  ])
  const checked = review.detail.related!
  expect(checked).toMatchObject({
    exchange_links: 60,
    clipped_directions: 1,
    unchecked_wallets: 1,
    receipt_days_missing: 0,
    receipt_days_omitted: 40,
    incomplete_sweeps: 20,
    total_extra_receipts: 81,
    links_without_receipts: 20,
  })
  expect(checked.exchange_links * 2 - count('pair')).toBe(checked.receipt_days_omitted)
  expect(checked.exchange_links - count('sweep')).toBe(checked.incomplete_sweeps)
  expect(new Set(source.calls).size).toBe(source.calls.length)
})

it('keeps the incoming proof and suppresses unchecked customers and incompatible exchange claims', async () => {
  const debit = { ...payment(100, recipient, other, '3'), event_index: 1 }
  for (const profile of [
    null,
    { roles: ['exchange_deposit', 'exchange_hot_wallet'], name: 'Disputed' },
    { roles: ['service'] },
  ]) {
    const source = example(graph([seed, debit], undefined, {}, { [recipient]: profile }))
    const request = { ...selection, event_index: 0, edge_index: 0 }
    const answer = await runMoneyTrail(request, source.create)
    const result = evidenceBody.parse(answer.structuredContent.body)
    const exchange = await runMoneyTrail(
      { ...request, continuation: result.detail.first_page, view: 'exchanges' },
      source.create
    )
    for (const body of [result, evidenceBody.parse(exchange.structuredContent.body)]) {
      expect(body.rows.map((p) => p.proof)).toEqual(['bittensor:100-2.0.0'])
      expect(JSON.stringify(body)).not.toContain(other)
      expect(JSON.stringify(body)).not.toContain('Disputed')
      expect(body.detail.related!.links[0].to_service).toBe(
        profile?.roles.includes('service') ? 'service' : undefined
      )
      expect(body.detail.related).toMatchObject({
        wallets: 2,
        exchange_links: 0,
        conflicts: profile?.name ? 1 : 0,
      })
    }
  }
  const dated = example(
    graph([seed], [{ ...seed, block_timestamp: seed.block_timestamp + 86400000 }])
  )
  const result = await dated.read()
  expect(result.rows.map((p) => p.proof)).toEqual(['bittensor:100-2.0.0'])
  expect(result.detail.related).toMatchObject({
    links: [{ basis: 'flow', receipts: 0 }],
    conflicts: 1,
    links_without_receipts: 1,
  })
})

it('retains the middle day of a contact and stops at a hot wallet without treating it as a deposit', async () => {
  const unrelated = encodeAddress(new Uint8Array(32).fill(98), 42)
  const extra = [
    payment(110, other, recipient, '1'),
    payment(8000, other, recipient, '2'),
    payment(17000, other, recipient, '3'),
  ]
  const source = example(
    graph([
      seed,
      ...extra,
      payment(102, recipient, collector, '9'),
      payment(103, collector, unrelated, '9'),
    ])
  )
  const base = await source.read()
  expect(base.rows.map((r) => r.tx_id)).toEqual([tx_hash, '102-2'])
  const review = await source.view(base.detail.first_page!, 'exchanges')
  const related = review.detail.related!
  expect(related.extra_receipts.map((r) => r.raw_amount)).toEqual(['1', '2', '3'])
  expect(JSON.stringify(review)).not.toContain(unrelated)
  const hot = related.links.find((l) => l.to_address === collector)!
  expect(hot.to_exchange).toEqual({ role: 'hot_wallet', name: 'Market' })
  expect(hot.sweep_count).toBeUndefined()
  expect(related.incomplete_sweeps).toBe(0)
})

it('checks the arrival date and the next day on a longer exchange link after a pause', async () => {
  const arrival = payment(7300, recipient, other, '9')
  const earlier = payment(99, other, collector, '3')
  const sameDay = payment(7299, other, collector, '2')
  const afterMidnight = payment(7301, other, collector, '7')
  const last = payment(14800, other, collector, '4')
  const provider = graph([seed, arrival, earlier, sameDay, afterMidnight, last])
  let paused = false
  const source = example({
    graphQueryBatch: async (args) => {
      if (!paused && args.queries.some((q) => q.id === 'profile0' && q.query.includes(other))) {
        paused = true
        throw new TrailStop('rate_limit', 1)
      }
      return provider.graphQueryBatch(args)
    },
  })
  const before = await source.read()
  expect(before.detail.pause_reason).toBe('rate_limit')
  expect(before.rows.map((r) => r.tx_id)).toEqual([tx_hash, arrival.tx_id])
  const root = before.detail.first_page!
  const checked = await source.view(root, 'exchanges')
  const related = checked.detail.related!
  expect(checked.rows).toEqual(before.rows)
  expect(related.extra_receipts.map((r) => r.tx_id)).toEqual(
    [earlier, sameDay, afterMidnight, last].map((r) => r.tx_id)
  )
  expect(related.links).toContainEqual(
    expect.objectContaining({
      from_address: other,
      to_address: collector,
      to_exchange: { role: 'hot_wallet', name: 'Market' },
      receipts: 4,
    })
  )
  const dates = source.calls.filter(
    (q) => q.includes(':TRANSFER') && q.includes(other) && q.includes(collector)
  )
  expect(dates.map((q) => q.match(/block_date = "([^"]+)"/)?.[1]).sort()).toEqual([
    '2025-01-01',
    '2025-01-02',
    '2025-01-03',
    '2025-01-04',
  ])
  expect(related.receipt_days_missing).toBe(0)
  const posts = source.posts()
  expect((await source.view(root, 'saved')).detail.related).toEqual(related)
  expect((await source.view(root, 'exchanges')).detail.related).toEqual(related)
  expect(source.posts()).toBe(posts)
})

it('does not present a partial inquiry as complete or retry its checked directions', async () => {
  const inflow = payment(99, other, recipient, '21')
  const depositPayment = payment(102, other, deposit, '18')
  const provider = graph([seed, inflow, depositPayment])
  const source = example(provider)
  const base = await source.read()
  const root = base.detail.first_page!
  const pause = await source.view(root, 'exchanges', undefined, base.detail.billed_units! + 10)
  expect(pause.detail).toMatchObject({
    state: 'paused',
    pause_reason: 'budget',
    inspecting_exchanges: true,
    related: { unchecked_wallets: 1 },
  })
  expect(pause.rows.every((row) => row.share_raw === null && !row.allocation && !row.sources)).toBe(
    true
  )
  const posts = source.posts()
  const saved = await source.view(root, 'saved')
  expect(saved.detail.related).toEqual(pause.detail.related)
  expect(posts).toBe(source.posts())
  const done = await source.view(root, 'exchanges', undefined, 2000)
  expect(done.detail.related?.extra_receipts.map((p) => p.tx_id)).toEqual([
    inflow.tx_id,
    depositPayment.tx_id,
  ])
  expect(done.detail.related?.unchecked_wallets).toBe(0)
  expect(done.detail.billed_units).toBe(source.calls.length * 5)
  expect(new Set(source.calls).size).toBe(source.calls.length)
})

it('resumes only the bound hosted revision and reads saved pages without graph calls', async () => {
  const source = example(graph([seed]))
  let state: unknown
  let revision = 0
  const checkpoints: { pending?: string; billed: number; checked: Record<string, object[]> }[] = []
  const session: HostedSession = {
    scope: {
      owner: 'first',
      caseId: 'case',
      branch: 'root',
      parent: null,
      direction: 'forward',
      cutoff: '2025-02-01T00:00:00Z',
      window: {
        start: seed.block_timestamp - 12000,
        endExclusive: seed.block_timestamp + 12000,
        finalHeight: 105,
        finalHash: '0x' + 'b'.repeat(64),
      },
      budget: 5000,
    },
    revision,
    load: async () => state,
    connect: source.create,
    async replace(prior, next) {
      if (revision !== prior) return false
      const { phase, work } = next.record as { phase: string; work: (typeof checkpoints)[number] }
      if (phase === 'working') checkpoints.push(work)
      revision = next.revision
      state = next
      return true
    },
  }
  const first = await hostedMoneyTrail(selection, session)
  const pending = checkpoints.find((w) => w.pending && Object.keys(w.checked).length)!
  const after = checkpoints[checkpoints.indexOf(pending) + 1]
  expect(pending.pending).toBeTruthy()
  expect(after.pending).toBeUndefined()
  expect(after.billed).toBeGreaterThan(pending.billed)
  expect(after.checked).not.toBe(pending.checked)
  expect(Object.keys(after.checked).length).toBeGreaterThan(Object.keys(pending.checked).length)
  const key = Object.keys(pending.checked).find((k) => pending.checked[k].length > 0)!
  expect(after.checked[key]).toBe(pending.checked[key])
  expect(Object.isFrozen(after.checked[key])).toBe(true)
  expect(Object.isFrozen(after.checked[key][0])).toBe(true)
  expect(() => Object.assign(after.checked[key][0], { block_height: 1 })).toThrow()
  const initial = evidenceBody.parse(first.reply.structuredContent.body)
  expect(first.revision).toBe(revision)
  expect(initial.rows[0].tx_id).toBe(tx_hash)
  const args = { ...selection, view: 'saved', continuation: initial.detail.first_page }
  const calls = source.posts()
  await expect(hostedMoneyTrail(args, session)).rejects.toThrow()
  session.revision = revision
  for (const changed of [
    { owner: 'other' },
    { parent: 'foreign' },
    { caseId: 'other' },
    { cutoff: '2025-03-01T00:00:00Z' },
    { budget: 9000 },
    { branch: 'sibling' },
  ]) {
    await expect(
      hostedMoneyTrail(args, { ...session, scope: { ...session.scope, ...changed } })
    ).rejects.toThrow()
  }
  const page = await hostedMoneyTrail(args, session)
  expect(evidenceBody.parse(page.reply.structuredContent.body).rows).toEqual(initial.rows)
  expect(page.revision).toBe(first.revision)
  expect(source.posts()).toBe(calls)
  const inquiry = await hostedMoneyTrail({ ...args, view: 'exchanges' }, session)
  expect(inquiry.revision).toBeGreaterThan(first.revision)
  await expect(hostedMoneyTrail(args, session)).rejects.toThrow()
})

it('binds a receipt window to a host and never assigns a FIFO share to a later payment', async () => {
  const within = payment(101, recipient, other, '125')
  const outside = payment(102, recipient, other, '151')
  const source = example(graph([seed, within, outside]))
  let state: unknown
  let revision = 0
  const window = {
    start: seed.block_timestamp - 12000,
    endExclusive: outside.block_timestamp,
    finalHeight: 101,
    finalHash: '0x' + 'b'.repeat(64),
  }
  const session: HostedSession = {
    scope: {
      owner: 'owner',
      caseId: 'case',
      branch: 'root',
      parent: null,
      direction: 'forward',
      budget: 5000,
      window,
      cutoff: new Date(window.endExclusive).toISOString(),
    },
    load: async () => state,
    revision,
    connect: source.create,
    async replace(prior, next) {
      if (prior !== revision) return false
      revision = next.revision
      state = next
      return true
    },
  }
  const first = await hostedMoneyTrail(selection, session)
  session.revision = revision
  const initial = evidenceBody.parse(first.reply.structuredContent.body)
  const args = { ...selection, view: 'exchanges', continuation: initial.detail.first_page }
  const checked = await hostedMoneyTrail(args, session)
  session.revision = revision
  const paid = evidenceBody.parse(checked.reply.structuredContent.body)
  expect(paid.rows.map((r) => r.raw_amount)).toEqual([seed.raw_amount, within.raw_amount])
  expect(paid.rows[1]).toMatchObject({ part: 'observed', share_raw: null })
  expect(paid.rows[1].allocation).toBeUndefined()
  expect(paid.detail.observations).toEqual({
    ...window,
    allocation: 'unknown',
    opening_balances: 'unknown',
    staking: 'unknown',
    fees: 'unknown',
  })
  expect(checked.reply.structuredContent.not_read).toEqual([])
  expect(paid.detail.state).toBe('complete')
  const reads = source.posts()
  const saved = await hostedMoneyTrail({ ...args, view: 'saved' }, session)
  expect(evidenceBody.parse(saved.reply.structuredContent.body)).toEqual(paid)
  const changed = { ...session.scope, window: { ...window, finalHeight: 102 } }
  await expect(
    hostedMoneyTrail({ ...args, view: 'saved' }, { ...session, scope: changed })
  ).rejects.toThrow()
  expect(source.posts()).toBe(reads)
})
