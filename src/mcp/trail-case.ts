import { randomBytes } from 'node:crypto'
import * as z from 'zod'
import {
  AML_MONEY_TRAIL_TOOL as tool,
  handleAmlMoneyTrail,
  moneyTrailRequest,
} from './aml-money-trail.js'
import { transactionPage } from './payment-discovery.js'
import { NotReadSchema } from './result/core.js'
import { answered, failedWith, respond, type ToolReply } from './result/decide.js'
import { evidenceBody, localCursor, type PaymentRow } from './result/payments.js'
import { progressSaved } from './tool-progress.js'
import { checkpointReader, fingerprint, workSchema, type Pause } from './trail-batches.js'
import { withTrailStore } from './trail-store.js'
import { createTrailTransport } from './trail-transport.js'

const identity = {
  version: z.literal(2),
  id: z.string(),
  binding: z.string(),
  started: z.iso.datetime(),
}
const working = z.strictObject({ ...identity, phase: z.literal('working'), work: workSchema })
const sealed = z.strictObject({
  ...identity,
  phase: z.literal('sealed'),
  resolvedBinding: z.string().optional(),
  work: workSchema.pick({ billed: true, budget: true }),
  body: evidenceBody,
  found: z.boolean().nullable(),
  hint: z.string().nullable(),
  not_read: z.array(NotReadSchema),
})
const savedCase = z.discriminatedUnion('phase', [working, sealed])
type Case = z.infer<typeof savedCase>

function progress(record: Case) {
  const { billed, budget } = record.work
  return {
    case_id: record.id,
    first_page: 'v2.' + record.id + '.0',
    collected_at: record.started,
    billed_units: billed,
    ...(budget === undefined
      ? {}
      : { budget_units: budget, over_budget_units: Math.max(0, billed - budget) }),
  }
}

const hints: Record<Pause['reason'], string> = {
  budget: 'Increase the cumulative budget explicitly to continue.',
  allowance: 'Resume when free units are available again.',
  payment_required:
    'The service requested payment. No payment was made. Resume when free access returns.',
  rate_limit: 'Wait for the cooldown before resuming.',
  deadline: 'Resume the saved case to continue with the next batch.',
  unavailable: 'Checked data is incomplete. Resume when the service is available.',
  unknown_bill:
    'The last charge is unknown. Do not retry this case. Check usage before starting a new search.',
}

export async function runMoneyTrail(
  args: unknown,
  create = createTrailTransport
): Promise<ToolReply> {
  const refuse = (why: string) => respond(tool, args, failedWith('invalid_tx_hash: ' + why))
  const parsed = moneyTrailRequest.safeParse(args)
  if (!parsed.success) return refuse('Check the payment selection, budget and continuation.')
  const { continuation, budget_units, ...selection } = parsed.data
  // Readers use the middle field as their transaction position. Bind the
  // final field to a specific local result, even if another case has identical rows.
  const cursor = continuation?.split('.')
  const root = continuation && localCursor.exec(continuation)
  const id = root ? root[1] : cursor ? cursor[2].slice(0, 32) : randomBytes(16).toString('hex')
  const start = cursor && !root ? Number(cursor[1]) : 0
  function pageToken(record: z.infer<typeof sealed>, offset: number) {
    return 'v1.' + offset + '.' + id + fingerprint([record, offset]).slice(0, 32)
  }
  const invalid = () =>
    refuse('Cannot open this local case. Check the original selection, endpoint and saved file.')
  const report = (values: object, token: string | null) =>
    respond(
      tool,
      args,
      answered({
        network: selection.network,
        ...values,
        truncated: Boolean(token),
        next: token
          ? [
              {
                tool,
                arguments: { ...selection, continuation: token },
                why: 'Continue this local case.',
              },
            ]
          : [],
      })
    )
  function page(record: z.infer<typeof sealed>) {
    const {
      body: { detail, rows },
      found,
      hint,
      not_read,
    } = record
    if (start && continuation !== pageToken(record, start)) return invalid()
    const slice =
      detail.state === 'choose' || !rows.length
        ? start === 0 && { rows, transactions: detail.transactions, more: false }
        : transactionPage(rows, start)
    if (!slice) return invalid()
    const token = slice.more ? pageToken(record, slice.transactions) : null
    const state = token ? 'continue' : detail.state === 'continue' ? 'waiting' : detail.state
    const visible = {
      ...detail,
      ...progress(record),
      state,
      transactions: slice.transactions,
      continuation: token,
    }
    if (token) {
      delete visible.cluster
      delete visible.candidates
    }
    return report({ rows: slice.rows, detail: visible, found, hint, not_read }, token)
  }
  function paused(record: Case, pause: Pause) {
    const meta = progress(record)
    const hint = hints[pause.reason]
    const token = pause.reason === 'unknown_bill' ? null : meta.first_page
    return report(
      {
        rows: [],
        hint,
        not_read: [{ part: 'transfers', code: 'incomplete', reason: hint }],
        detail: {
          ...meta,
          tx_hash: selection.tx_hash?.toLowerCase() ?? null,
          day: selection.day ?? null,
          event_index: selection.event_index ?? null,
          edge_index: selection.edge_index ?? null,
          state: 'paused',
          pause_reason: pause.reason,
          retry_after_seconds: pause.seconds,
          transactions: 0,
          continuation: token,
          scope: 'Partial work only. No final attribution.',
        },
      },
      token
    )
  }
  try {
    // Creating the transport only resolves local configuration. Connection is lazy.
    const transport = await create()
    try {
      const binding = fingerprint([transport.endpoint, selection])
      return await withTrailStore(id, async (store) => {
        const record: Case = cursor
          ? savedCase.parse(await store.read())
          : {
              version: 2,
              id,
              binding,
              started: new Date().toISOString(),
              phase: 'working',
              work: { checked: {}, billed: 0, budget: budget_units },
            }
        if (
          record.id !== id ||
          (record.binding !== binding &&
            (record.phase !== 'sealed' || record.resolvedBinding !== binding))
        )
          return invalid()
        if (record.phase === 'sealed') return page(record)
        if (start) return invalid()
        if (record.work.pending) return paused(record, { reason: 'unknown_bill' })
        if (budget_units !== undefined) record.work.budget = budget_units
        let writeFailed = false
        const save = async () => {
          try {
            await store.write(record)
          } catch (error) {
            writeFailed = true
            throw error
          }
        }
        const checkpoint = checkpointReader(transport, record.work, save)
        let all: { rows: PaymentRow[]; final: object } | undefined
        const reply = await handleAmlMoneyTrail(selection, checkpoint.reader, (rows, final) => {
          all = { rows, final }
        }).catch((error: unknown) => {
          if (!checkpoint.paused()) throw error
        })
        if (writeFailed) return invalid()
        const pause = checkpoint.paused()
        if (pause) {
          await save()
          progressSaved()
          return paused(record, pause)
        }
        if (!reply || record.work.pending) return invalid()
        if (reply.isError) return reply
        const { body, found, hint, not_read } = reply.structuredContent
        const first = evidenceBody.parse(body)
        const { billed, budget } = record.work
        const result = sealed.parse({
          ...record,
          phase: 'sealed',
          // A reader may add the exact coordinates resolved by the first call.
          resolvedBinding:
            first.detail.event_index === null
              ? undefined
              : fingerprint([
                  transport.endpoint,
                  moneyTrailRequest.parse({
                    ...selection,
                    tx_hash: first.detail.tx_hash,
                    event_index: first.detail.event_index,
                    edge_index: first.detail.edge_index,
                  }),
                ]),
          work: { billed, budget },
          found,
          hint,
          not_read,
          body: {
            ...first,
            rows: all?.rows ?? first.rows,
            detail: { ...first.detail, ...all?.final, continuation: null },
          },
        })
        await store.write(result)
        return page(result)
      })
    } finally {
      await transport.close().catch(() => undefined)
    }
  } catch {
    return invalid()
  }
}
