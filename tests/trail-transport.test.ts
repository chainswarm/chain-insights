import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createTrailTransport } from '../src/mcp/trail-transport.js'

const batch = { network: 'ethereum', queries: [{ id: 'a', query: 'RETURN 1' }] }

beforeEach(async () => {
  vi.stubEnv('HOME', await mkdtemp(join(tmpdir(), 'trail-')))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function provider(graph: () => Response, remaining: unknown = 100) {
  const posts: string[] = []
  vi.stubGlobal('fetch', async (input: Request) => {
    if (input.method !== 'POST') return new Response(null, { status: 405 })
    const { id, method, params } = await input.json()
    posts.push(params?.name ?? method)
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (params?.name === 'graph_query_batch') return graph()
    const result =
      method === 'initialize'
        ? {
            protocolVersion: params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'graph', version: '1' },
          }
        : {
            content: [],
            structuredContent: {
              facts: {
                usage: {
                  access_mode: 'public_free',
                  remaining_units: remaining,
                  reset_at: '2030-01-02T00:00:00Z',
                  free_tier: { ip_units_remaining: 24 },
                },
              },
            },
          }
    return Response.json({ jsonrpc: '2.0', id, result })
  })
  return posts
}

it('opens lazily, uses the smaller allowance and stops on a payment challenge', async () => {
  const posts = provider(() => new Response(null, { status: 402 }))
  const trace = await createTrailTransport()
  expect(posts).toHaveLength(0)
  expect(await trace.usage()).toBe(24)
  expect(trace.resetAt?.()).toBe(Date.UTC(2030,0,2))
  await expect(trace.graphQueryBatch(batch)).rejects.toMatchObject({ reason: 'payment_required' })
  expect(posts).toEqual([
    'initialize',
    'notifications/initialized',
    'usage_status',
    'graph_query_batch',
  ])
  await trace.close()
})

it('shares a cooldown with a new client after one refused retry', async () => {
  let tries = 0
  const posts = provider(
    () =>
      new Response(null, {
        status: 429,
        headers: { 'Retry-After': tries++ ? 'invalid' : '0' },
      })
  )
  const trace = await createTrailTransport()
  await expect(trace.graphQueryBatch(batch)).rejects.toMatchObject({
    reason: 'rate_limit',
    retryAfterSeconds: 60,
  })
  await trace.close()
  const next = await createTrailTransport()
  await expect(next.usage()).rejects.toMatchObject({ reason: 'rate_limit' })
  expect(posts).toHaveLength(4)
  await next.close()
})

it('never resends a submitted batch after losing the reply', async () => {
  const posts = provider(() => {
    throw new Error('connection lost')
  })
  const trace = await createTrailTransport()
  await expect(trace.graphQueryBatch(batch)).rejects.toMatchObject({ reason: 'unknown_bill' })
  expect(posts).toHaveLength(3)
  await trace.close()
})

it('fails closed without a numeric allowance', async () => {
  provider(() => new Response(), null)
  const trace = await createTrailTransport()
  await expect(trace.usage()).rejects.toMatchObject({ reason: 'unavailable' })
  await trace.close()
})

it('counts setup and usage against the same thirty posts', async () => {
  const posts = provider(() => new Response())
  const trace = await createTrailTransport()
  for (let i = 0; i < 28; i++) await trace.usage()
  await expect(trace.graphQueryBatch(batch)).rejects.toMatchObject({ reason: 'rate_limit' })
  expect(posts).toHaveLength(30)
  await trace.close()
})
