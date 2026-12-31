import { createHash } from 'node:crypto'
import * as z from 'zod'
import { read, type EvidenceReader } from './payment-graph.js'
import { isRecord } from './row-values.js'
import { TrailStop, type TrailTransport } from './trail-transport.js'
import type { GraphAnswer } from './token-lookup.js'

export const workSchema = z.strictObject({
  billed: z.int().nonnegative(),
  budget: z.int().positive().optional(),
  pending: z.string().optional(),
  timeouts: z.array(z.string()).optional(),
  checked: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))),
})

export type TrailWork = z.infer<typeof workSchema>
export type Pause = { reason: TrailStop['reason'] | 'budget' | 'allowance'; seconds?: number }

export function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

// The minimum is per member. Only the server knows the actual bill after a read.
const minimumUnits = 5

function remainingBudget(work: TrailWork) {
  return work.budget === undefined ? Infinity : work.budget - work.billed
}

export function capacity(work: TrailWork, available: number, requested: number) {
  const remaining = remainingBudget(work)
  if (remaining < minimumUnits) return { reason: 'budget' } as const
  if (!Number.isSafeInteger(available) || available < minimumUnits)
    return { reason: 'allowance' } as const
  return { count: Math.min(requested, Math.floor(Math.min(remaining, available) / minimumUnits)) }
}

function units(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
}

export function billedUnits(answer: GraphAnswer, expected: string[]) {
  const raw = answer.structuredContent
  const facts = isRecord(raw) ? raw.facts : undefined
  if (!isRecord(facts) || !Array.isArray(facts.queries)) return
  const members: unknown[] = facts.queries
  if (
    members.length !== expected.length ||
    !expected.every((id) => members.filter((m) => isRecord(m) && m.id === id).length === 1)
  )
    return
  const total = isRecord(facts.batch) ? facts.batch.billed_units : undefined
  const bills = members.map((m) => (isRecord(m) ? m.billed_units : undefined))
  if (bills.every(units)) {
    const sum = bills.reduce((a, b) => a + b, 0)
    if (units(sum) && (total === undefined || total === sum)) return sum
    return
  }
  if (bills.every((v) => v === undefined) && units(total)) return total
}

// Replay the discovery decisions from checked members. An interrupted group
// only asks the remote reader for the members it has not yet supplied.
export function checkpointReader(
  transport: TrailTransport,
  work: TrailWork,
  save: () => Promise<void>
) {
  let available: number | undefined
  let pause: Pause | undefined = work.pending ? { reason: 'unknown_bill' } : undefined
  function stop(cause: Pause): never {
    pause = cause
    throw new Error('Trail paused')
  }
  const checkedRead: NonNullable<EvidenceReader['checkedRead']> = async (
    queries,
    ledger,
    onTimeout
  ) => {
    if (pause) return stop(pause)
    const keyed = queries.map((q) => ({
      q,
      key: fingerprint([ledger, q.query, Boolean(q.needsEcho)]),
    }))
    for (const { key } of keyed) if (work.timeouts?.includes(key)) onTimeout?.()
    const missing = [
      ...new Map(
        keyed
          .filter((m) => !work.checked[m.key] && !work.timeouts?.includes(m.key))
          .map((m) => [m.key, m])
      ).values(),
    ]
    while (missing.length) {
      // A bill can exhaust our estimate while the server still permits free reads.
      // Check once before the next batch. A low reply goes straight to capacity.
      if (available === undefined || available < minimumUnits) {
        if (remainingBudget(work) < minimumUnits) return stop({ reason: 'budget' })
        try {
          available = await transport.usage()
        } catch (err) {
          return stop(
            err instanceof TrailStop
              ? { reason: err.reason, seconds: err.retryAfterSeconds }
              : { reason: 'unavailable' }
          )
        }
      }
      const decision = capacity(work, available, missing.length)
      if (decision.reason) return stop(decision)
      const group = missing.splice(0, decision.count)
      work.pending = fingerprint(group.map((m) => m.key))
      await save()
      let answer: GraphAnswer | undefined
      let failure: unknown
      let timeout = false
      const checked = await read(
        {
          graphQueryBatch: async (input) => {
            try {
              return (answer = await transport.graphQueryBatch(input))
            } catch (err) {
              failure = err
              throw err
            }
          },
        },
        group.map((m) => m.q),
        ledger,
        () => {
          timeout = Boolean(onTimeout)
          onTimeout?.()
        }
      )
      if (failure instanceof TrailStop && failure.reason !== 'unknown_bill') {
        delete work.pending
        await save()
        return stop({ reason: failure.reason, seconds: failure.retryAfterSeconds })
      }
      const cost =
        answer &&
        billedUnits(
          answer,
          group.map((m) => m.q.id)
        )
      if (cost === undefined || !units(work.billed + cost)) return stop({ reason: 'unknown_bill' })
      if (timeout) (work.timeouts ??= []).push(group[0].key)
      work.billed += cost
      available -= cost
      for (const { key, q } of group) {
        const rows = checked.get(q.id)
        if (rows) work.checked[key] = rows
      }
      delete work.pending
      await save()
      if (checked.size !== group.length && !timeout) return stop({ reason: 'unavailable' })
    }
    const result = new Map<string, Record<string, unknown>[]>()
    for (const { q, key } of keyed) if (work.checked[key]) result.set(q.id, work.checked[key])
    return result
  }
  return {
    reader: {
      checkedRead,
      graphQueryBatch: async () => {
        throw new Error('Unchecked trail request')
      },
    },
    paused: () => pause,
  }
}
