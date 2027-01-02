import { coverageFromReply } from './bridge-coverage.js'
import { beginRateWait, toolSignal } from './tool-progress.js'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { lock } from 'proper-lockfile'
import { z } from 'zod'
import { loadConfig } from '../config/index.js'
import { chainInsightsHome } from './cache-location.js'
import { createFreeTrailFetch, resolveGraphMcpEndpoint } from './client.js'
import type { EvidenceReader } from './payment-graph.js'
import type { GraphAnswer } from './token-lookup.js'

export class TrailStop extends Error {
  constructor(
    readonly reason:
      'rate_limit' | 'payment_required' | 'deadline' | 'unknown_bill' | 'unavailable',
    readonly retryAfterSeconds?: number
  ) {
    super(reason)
  }
}

export interface TrailTransport {
  endpoint: string
  bridgeCoverage?: EvidenceReader['bridgeCoverage']
  usage(): Promise<number>
  resetAt?(): number | undefined
  graphQueryBatch: EvidenceReader['graphQueryBatch']
  close(): Promise<void>
}

const units = z.number().int().nonnegative().safe()
const quota = z.object({
  facts: z.object({
    usage: z.object({
      access_mode: z.literal('public_free'),
      remaining_units: units,
      reset_at: z.unknown().optional(),
      free_tier: z
        .object({
          global_full: z.union([z.boolean(), z.string()]).nullish(),
          ip_units_remaining: units.optional(),
          global_units_remaining: units.optional(),
          spent: z.string().nullish(),
        })
        .optional(),
    }),
  }),
})

const schedule = z.object({ sent: z.array(units).max(30), until: units })

/** Reserve before sending. Neither the network nor a cooldown holds the file lock. */
async function pace(deadline: number, cooldown?: number, onWait?: () => void): Promise<number> {
  const dir = chainInsightsHome()
  await mkdir(dir, { recursive: true, mode: 0o700 })
  if (!(await lstat(dir)).isDirectory()) throw new TrailStop('unavailable')
  const file = join(dir, 'money-trail-rate.json')
  for (;;) {
    const release = await lock(file, {
      realpath: false,
      retries: { retries: 10, minTimeout: 10, maxTimeout: 100, randomize: true },
    })
    let wait = 0
    try {
      const state = await readFile(file, 'utf8').then(
        (text) => schedule.parse(JSON.parse(text)),
        (error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
          return { sent: [] as number[], until: 0 }
        }
      )
      const now = Date.now()
      const sent = state.sent.filter((time) => time > now - 60_000)
      const until = Math.max(state.until, cooldown ?? 0)
      if (cooldown === undefined) {
        const ready = Math.max(until, sent.length >= 30 ? sent[0]! + 60_000 : now)
        wait = ready - now
        if (wait && ready >= deadline) throw new TrailStop('rate_limit', Math.ceil(wait / 1000))
        if (now >= deadline) throw new TrailStop('deadline')
        // Reserve through a short dispatch window. A process stalled beyond
        // this window has to reserve again, even if its old slot still counts.
        if (!wait) sent.push(now + 250)
      }
      if (!wait) {
        const tmp = file + '.' + randomUUID()
        await writeFile(tmp, JSON.stringify({ sent, until }), { flag: 'wx', mode: 0o600 })
        await rename(tmp, file)
        return now + 250
      }
    } finally {
      await release()
    }
    onWait?.()
    await sleep(wait, undefined, { signal: toolSignal() })
  }
}

function delay(headers: Headers): number {
  const value = headers.get('retry-after')?.trim() ?? ''
  if (/^\d+$/.test(value) && Number.isSafeInteger(Date.now() + Number(value) * 1000))
    return Number(value)
  const date = value.endsWith(' GMT') ? Date.parse(value) : NaN
  return Number.isFinite(date) ? Math.max(0, Math.ceil((date - Date.now()) / 1000)) : 60
}

export async function createTrailTransport(): Promise<TrailTransport> {
  const deadline = Date.now() + 45_000
  const config = await loadConfig()
  const endpoint = resolveGraphMcpEndpoint(config)
  const client = new Client({ name: 'chain-insights-money-trail', version: '1.0' })
  let allowanceReset: number | undefined
  let connected = false
  let busy = false
  let submitted = false
  let refusal: TrailStop | undefined

  function remaining() {
    const time = deadline - Date.now()
    if (time <= 0) throw new TrailStop('deadline')
    return time
  }

  async function connect() {
    const url = new URL(endpoint)
    const send = await createFreeTrailFetch(config, async (input, init) => {
      const request = new Request(input, init)
      const post = request.method === 'POST'
      const graph =
        post &&
        z
          .object({ params: z.object({ name: z.literal('graph_query_batch') }) })
          .safeParse(await request.clone().json()).success
      let endWait: ReturnType<typeof beginRateWait> | undefined
      try {
        for (;;) {
          const dispatchBy = post
            ? await pace(deadline, undefined, () => {
                endWait ??= beginRateWait()
              })
            : deadline
          const signal = AbortSignal.any([request.signal, AbortSignal.timeout(remaining())])
          signal.throwIfAborted()
          toolSignal()?.throwIfAborted()
          if (Date.now() > dispatchBy) continue
          endWait?.(true)
          endWait = undefined
          if (graph) submitted = true
          const response = await fetch(request, { signal, redirect: 'error' })
          if (graph && (response.status === 402 || response.status === 429)) submitted = false
          return response
        }
      } finally {
        endWait?.(false)
      }
    })
    const guarded: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      if (request.url !== url.href) throw new TrailStop('unavailable')
      if (request.method !== 'POST') return send(request)
      try {
        for (let attempt = 0; ; attempt++) {
          const response = await send(request.clone())
          if (response.status !== 429 && response.status !== 402) return response
          void response.body?.cancel().catch(() => undefined)
          if (response.status === 402) throw new TrailStop('payment_required')
          const seconds = delay(response.headers)
          const until = Date.now() + seconds * 1000
          await pace(deadline, until)
          if (attempt || until >= deadline) throw new TrailStop('rate_limit', seconds)
        }
      } catch (error) {
        if (error instanceof TrailStop) refusal = error
        throw error
      }
    }
    await client.connect(new StreamableHTTPClientTransport(url, { fetch: guarded }), {
      timeout: remaining(),
    })
    connected = true
  }

  async function call(name: string, args: Record<string, unknown>): Promise<GraphAnswer> {
    if (busy) throw new TrailStop('unavailable')
    busy = true
    refusal = undefined
    submitted = false
    try {
      if (!connected) await connect()
      const result = await client.callTool({ name, arguments: args }, undefined, {
        timeout: remaining(),
      })
      if (!Array.isArray(result.content)) throw new TrailStop('unavailable')
      return result as GraphAnswer
    } catch (error) {
      if (submitted) throw new TrailStop('unknown_bill')
      if (refusal) throw refusal
      if (error instanceof TrailStop) throw error
      throw new TrailStop(Date.now() >= deadline ? 'deadline' : 'unavailable')
    } finally {
      busy = false
    }
  }

  return {
    endpoint,
    resetAt: () => allowanceReset,
    async usage() {
      const reply = await call('usage_status', {})
      const parsed = quota.safeParse(reply.structuredContent)
      if (reply.isError || !parsed.success) throw new TrailStop('unavailable')
      const { remaining_units: left, free_tier: tier, reset_at } = parsed.data.facts.usage
      const reset = z.iso.datetime({ offset: true }).safeParse(reset_at)
      allowanceReset = reset.success ? Date.parse(reset.data) : undefined
      if (tier?.global_full || tier?.spent === 'ip') return 0
      return Math.min(left, tier?.ip_units_remaining ?? left, tier?.global_units_remaining ?? left)
    },
    async bridgeCoverage() {
      return coverageFromReply(await call('network_capabilities', {}))
    },
    graphQueryBatch: (args) => call('graph_query_batch', args),
    close: () => client.close(),
  }
}
