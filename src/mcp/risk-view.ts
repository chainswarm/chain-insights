import { isDeepStrictEqual } from 'node:util'
import * as z from 'zod'
import { count, digest, hash, network, text } from './result/risk-v3.js'

export type RiskViewCall = ((
  name: 'risk_view_pin' | 'risk_view_read',
  args: Record<string, unknown>
) => Promise<unknown>) & { available?: () => Promise<boolean> }

const position = z.strictObject({
  network,
  height: count,
  block_hash: hash,
  holders_through_block: count,
  holder_hash: hash,
})
const pinSchema = z.strictObject({
  view: z.strictObject({
    epoch: z.int().positive(),
    snapshot_id: digest,
    graph_ref: digest,
    evidence_revision: digest,
    profile: digest,
    exposure_id: z.union([digest, z.literal('')]),
    reader_bundle: digest,
    cuts: z.array(position).nonempty(),
    covered: z.array(z.strictObject({ network, through: count })).nonempty(),
  }),
  expires_at: count,
  token: text,
})
const response = z.object({ isError: z.literal(false).optional(), structuredContent: z.unknown() })
type Query = { network: string; kind: string; key: string }

export function requireView(condition: unknown): asserts condition {
  if (!condition) throw new Error('Risk view could not be verified.')
}

/** No shared cache. Every member is read under the full, unmodified lease. */
export async function openRiskView(call: RiskViewCall, version: 2 | 3 = 3) {
  const args = version === 2 ? { result_version: 2 } : {}
  const schema = version === 2 ? pinSchema.extend({ result_version: z.literal(2) }) : pinSchema
  const pin = schema.parse(response.parse(await call('risk_view_pin', args)).structuredContent)
  const { view } = pin
  const cuts = new Map(view.cuts.map((c) => [c.network, c]))
  requireView(
    cuts.size === view.cuts.length &&
      view.cuts.every(
        (c) =>
          c.holders_through_block <= c.height &&
          (c.holders_through_block !== c.height || c.holder_hash === c.block_hash)
      ) &&
      view.covered.length === cuts.size &&
      new Set(view.covered.map((c) => c.network)).size === cuts.size &&
      view.covered.every((c) => cuts.has(c.network))
  )
  function check() {
    requireView(pin.expires_at * 1000 > Date.now())
  }
  function cut(name: string) {
    const value = cuts.get(network.parse(name))
    requireView(value)
    return value
  }
  const reads = { batches: 0, queries: 0 }
  const cache = new Map<string, unknown>()
  const keyOf = (q: Query) => JSON.stringify([q.network, q.kind, q.key])
  async function load(queries: Query[]) {
    check()
    const pending = new Map<string, Query>()
    for (const q of queries) {
      cut(q.network)
      if (!cache.has(keyOf(q))) pending.set(keyOf(q), q)
    }
    const requested = [...pending.values()]
    if (!requested.length) return
    reads.batches++
    reads.queries += requested.length
    const reply = response.parse(
      await call('risk_view_read', {
        pin: structuredClone(pin),
        queries: structuredClone(requested),
      })
    )
    const { pin: echo, results } = z
      .strictObject({
        pin: z.unknown(),
        results: z.array(
          z.strictObject({
            network,
            kind: text,
            key: text,
            value: z.unknown(),
          })
        ),
      })
      .parse(reply.structuredContent)
    check()
    requireView(isDeepStrictEqual(echo, pin) && results.length === requested.length)
    results.forEach(({ value, ...identity }, i) => {
      requireView(isDeepStrictEqual(identity, requested[i]) && value != null)
      cache.set(keyOf(identity), value)
    })
  }
  function get<T extends z.ZodType>(network: string, kind: string, key: string, schema: T) {
    return schema.parse(cache.get(keyOf({ network, kind, key })))
  }
  check()
  return { view, cut, load, get, check, reads }
}
