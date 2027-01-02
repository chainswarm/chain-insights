import * as z from 'zod'
import { receiptWindow } from './receipt-window.js'
import { moneyTrailRequest } from './aml-money-trail.js'
import { fingerprint } from './trail-batches.js'
import { runMoneyTrail } from './trail-case.js'
import type { TrailWork } from './trail-batches.js'
import type { TrailTransport } from './trail-transport.js'

// The authenticated host supplies this context separately from tool arguments.
// Its store must authorize a branch and compare revisions atomically on every write.
const id = z.string().min(1).max(256)
const scope = z.strictObject({
  owner: id,
  caseId: id,
  branch: id,
  parent: id.nullable(),
  direction: z.literal('forward'),
  cutoff: z.iso.datetime(),
  budget: z.int().positive(),
  window: receiptWindow,
  activityDay: z.iso.date().optional(),
  embeddedWindow: receiptWindow.optional(),
  payoutOnly: z.literal(true).optional(),
})
const checkpoint = z.strictObject({
  version: z.literal(1),
  binding: z.string().regex(/^[0-9a-f]{64}$/),
  revision: z.int().positive(),
  id: z.string().regex(/^[0-9a-f]{32}$/),
  record: z.unknown(),
})
type Checkpoint = z.infer<typeof checkpoint>
export type HostedBranch = z.infer<typeof scope>
export type HostedSession = {
  scope: HostedBranch
  revision: number
  load(): Promise<unknown>
  replace(expected: number, next: Checkpoint): Promise<boolean>
  connect(): Promise<TrailTransport>
}

// A batch checkpoint must preserve the state before and after the call.
// Checked graph pages are append-only. Share their immutable copies only
// within this invocation, and keep each bill, pause and cursor detached.
function snapshotWriter() {
  type Rows = TrailWork['checked'][string]
  const pages = new WeakMap<Rows, Rows>()
  function lock(value: unknown) {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return
    Object.freeze(value)
    for (const child of Object.values(value)) lock(child)
  }
  return ({ checked, ...state }: TrailWork): TrailWork => {
    const saved: TrailWork['checked'] = {}
    for (const [key, rows] of Object.entries(checked)) {
      let copy = pages.get(rows)
      if (!copy) {
        copy = structuredClone(rows)
        lock(copy)
        pages.set(rows, copy)
      }
      saved[key] = copy
    }
    return { ...structuredClone(state), checked: saved }
  }
}

export async function hostedMoneyTrail(args: unknown, session: HostedSession) {
  const branch = scope.parse(session.scope)
  const { continuation, view, saved_page, budget_units, ...selection } =
    moneyTrailRequest.parse(args)
  const stale = (): never => {
    throw new Error('Cannot open this payment revision.')
  }
  if (
    [branch.window, branch.embeddedWindow].some(
      (w) => w && (w.start >= w.endExclusive || w.endExclusive > Date.parse(branch.cutoff))
    ) ||
    (branch.embeddedWindow && selection.network !== 'bittensor') ||
    (branch.payoutOnly &&
      (!branch.parent ||
        (selection.network !== 'ethereum' && selection.network !== 'robinhood') ||
        !selection.tx_hash ||
        !selection.event_index ||
        selection.edge_index !== 2 ||
        selection.victim ||
        selection.scammer ||
        selection.day ||
        view === 'exchanges')) ||
    budget_units !== undefined ||
    (selection.bridge_end && selection.bridge_end !== branch.cutoff)
  )
    return stale()
  if (selection.network !== 'bittensor') selection.bridge_end = branch.cutoff
  const binding = fingerprint([branch, selection])
  const requested = z.int().nonnegative().parse(session.revision)
  let current: Checkpoint | undefined
  const snapshot = await session.load()
  if (snapshot !== undefined) {
    const checked = checkpoint.safeParse(snapshot)
    if (
      !checked.success ||
      checked.data.binding !== binding ||
      checked.data.revision !== requested ||
      !continuation
    )
      return stale()
    current = checked.data
    const parts = continuation.split('.')
    if ((parts[0] === 'v2' ? parts[1] : parts[2]?.slice(0, 32)) !== current.id) return stale()
  } else if (requested !== 0 || continuation || view || saved_page) return stale()

  const snapshotWork = snapshotWriter()
  const reply = await runMoneyTrail(
    {
      ...selection,
      continuation,
      view,
      saved_page,
      ...(view !== 'saved' && { budget_units: branch.budget }),
    },
    () => session.connect(),
    async (id, action) => {
      if (current && current.id !== id) return stale()
      return action({
        async read() {
          return structuredClone(current?.record)
        },
        async write(record) {
          if (view === 'saved') return stale()
          const prior = current?.revision ?? 0
          const next: Checkpoint = {
            version: 1,
            binding,
            revision: prior + 1,
            id,
            record:
              record.phase === 'working'
                ? { ...record, work: snapshotWork(record.work) }
                : structuredClone(record),
          }
          if (!(await session.replace(prior, next))) return stale()
          current = next
        },
      })
    },
    branch.window,
    branch.embeddedWindow,
    branch.payoutOnly,
    branch.activityDay
  )
  if (reply.isError || !current) return stale()
  return { revision: current.revision, reply }
}
