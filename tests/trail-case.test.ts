import { mkdtemp, rm, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runMoneyTrail } from '../src/mcp/trail-case.js'
import { TrailStop, type TrailTransport } from '../src/mcp/trail-transport.js'
import { evidenceBody } from '../src/mcp/result/payments.js'
import { graph, network, payment, seed, tx_hash, recipient, deposit } from './trail-fixture.js'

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
function example() {
  const transfers = Array.from({ length: 64 }, (_, i) =>
    payment(101 + i * 3600, recipient, deposit, '1')
  )
  const provider = graph([seed, ...transfers])
  const calls: string[] = []
  let posts = 0
  let fail: TrailStop | undefined
  let allowances = [10000]
  let cost = 5
  const create = async (): Promise<TrailTransport> => ({
    endpoint: 'local',
    close: async () => {},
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
      const answer = await provider.graphQueryBatch(input)
      const content = answer.structuredContent as { facts: Record<string, unknown> }
      content.facts.batch = { billed_units: input.queries.length * cost }
      return answer
    },
  })
  return {
    posts: () => posts,
    calls,
    create,
    limit: (first: number, ...later: number[]) => {
      allowances = [first, ...later]
    },
    charge: (n: number) => {
      cost = n
    },
    fail: (e: TrailStop) => {
      fail = e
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
