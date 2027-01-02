import { receiptWindow } from './receipt-window.js'
import { coverageSchema } from './bridge-coverage.js'
import { createHash } from 'node:crypto'
import * as z from 'zod'
import { read, type EvidenceReader, type Query } from './payment-graph.js'
import { pauseReason, memberFailure } from './result/payments.js'
import { isRecord } from './row-values.js'
import { TrailStop, type TrailTransport } from './trail-transport.js'
import type { GraphAnswer } from './token-lookup.js'

export const pauseSchema = z.strictObject({
  reason: pauseReason,
  local: z.enum(['router', 'handover', 'bridge coverage']).optional(),
  seconds: z.int().nonnegative().optional(),
  resumeAt: z.int().nonnegative().optional(),
  incomplete: memberFailure.optional(),
})
export const workSchema = z.strictObject({
  billed: z.int().nonnegative(),
  budget: z.int().positive().optional(),
  pending: z.string().optional(),
  pause: pauseSchema.optional(),
  inspecting: z.boolean().optional(),
  inquiry_pause: pauseSchema.optional(),
  timeouts: z.array(z.string()).optional(),
  coverage: coverageSchema.optional(),
  window: receiptWindow.optional(),
  activityDay: z.iso.date().optional(),
  embeddedWindow: receiptWindow.optional(),
  payoutOnly: z.literal(true).optional(),
  checked: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))),
})

export type TrailWork = z.infer<typeof workSchema>
export type Pause = z.infer<typeof pauseSchema>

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

function queryKey(ledger: string, q: Query, work: TrailWork) {
  // A prior empty day is only meaningful against the very same reconciled route.
  if (q.query.includes(':BRIDGE_CROSSING') && q.query.includes('x.message_id ='))
    return fingerprint([ledger, q.query, Boolean(q.needsEcho), work.coverage])
  return fingerprint([ledger, q.query, Boolean(q.needsEcho)])
}

function unchecked(): never {
  throw new Error('Unchecked trail request')
}

// The projection can only ask for exact reads the case has already accepted.
// Apply the same domain checks as a live call, including point-read fallbacks.
export function savedReader(work: TrailWork): EvidenceReader {
  return {
    graphQueryBatch: unchecked,
    receiptWindow: work.window,
    activityDay: work.activityDay,
    payoutOnly: work.payoutOnly,
    embeddedWindow: work.embeddedWindow,
    bridgeCoverage: async () => work.coverage ?? [],
    async checkedRead(queries, ledger, onTimeout) {
      const result = new Map<string, Record<string, unknown>[]>()
      for (const q of queries) {
        const key = queryKey(ledger, q, work)
        if (work.timeouts?.includes(key)) onTimeout?.()
        if (work.checked[key]) result.set(q.id, work.checked[key])
      }
      return result
    },
  }
}

// Keep only known categories. Member error messages can include query text.
function failureKind(answer: GraphAnswer, missing: string[]): Pause['incomplete'] {
  const raw = answer.structuredContent
  const facts = isRecord(raw) ? raw.facts : undefined
  if (isRecord(facts) && Array.isArray(facts.queries)) {
    for (const member of facts.queries) {
      if (!isRecord(member) || !missing.includes(String(member.id)) || member.ok !== false) continue
      const code = typeof member.error === 'string' ? member.error.split(':', 1)[0] : member.code
      switch (code) {
        case 'chain_query_timeout':
          return 'timeout'
        case 'chain_busy':
          return 'busy'
        case 'rate_limit':
        case 'rate_limited':
          return 'rate_limit'
        case 'payment_required':
        case 'free_tier_spent':
          return 'payment_required'
      }
    }
  }
  return 'incomplete'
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
    const resumeAt =
      cause.reason === 'allowance'
        ? transport.resetAt?.()
        : cause.seconds !== undefined
          ? Date.now() + 1000 * cause.seconds
          : undefined
    pause =
      resumeAt !== undefined && Number.isSafeInteger(resumeAt) && resumeAt > 0
        ? { ...cause, resumeAt }
        : cause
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
      key: queryKey(ledger, q, work),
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
        // The transport can reuse its response buffers on the next read.
        // Own the accepted page for the remainder of this revision.
        if (rows) work.checked[key] = structuredClone(rows)
      }
      delete work.pending
      await save()
      if (checked.size !== group.length && !timeout) {
        const missingIds = group.filter(({ q }) => !checked.has(q.id)).map(({ q }) => q.id)
        const incomplete = failureKind(answer!, missingIds)
        if (remainingBudget(work) < minimumUnits) return stop({ reason: 'budget', incomplete })
        if (available < minimumUnits || incomplete === 'payment_required') {
          try {
            available = await transport.usage()
          } catch (error) {
            if (error instanceof TrailStop)
              return stop({ reason: error.reason, seconds: error.retryAfterSeconds, incomplete })
            return stop({ reason: 'unavailable', incomplete })
          }
          if (available < minimumUnits) return stop({ reason: 'allowance', incomplete })
        }
        const reason =
          incomplete === 'rate_limit' || incomplete === 'payment_required'
            ? incomplete
            : 'unavailable'
        return stop({ reason, incomplete })
      }
    }
    const result = new Map<string, Record<string, unknown>[]>()
    for (const { q, key } of keyed) if (work.checked[key]) result.set(q.id, work.checked[key])
    return result
  }
  return {
    reader: {
      checkedRead,
      receiptWindow: work.window,
      activityDay: work.activityDay,
      payoutOnly: work.payoutOnly,
      embeddedWindow: work.embeddedWindow,
      graphQueryBatch: unchecked,
      async bridgeCoverage() {
        if (work.coverage) return work.coverage
        if (!transport.bridgeCoverage) return []
        if (pause) return stop(pause)
        try {
          work.coverage = await transport.bridgeCoverage()
        } catch (error) {
          return stop(
            error instanceof TrailStop
              ? { reason: error.reason, seconds: error.retryAfterSeconds }
              : { reason: 'unavailable' }
          )
        }
        await save()
        return work.coverage
      },
    },
    paused: () => pause,
  }
}
