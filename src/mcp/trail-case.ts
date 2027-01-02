import type { Payment } from './payment-evidence.js'
import type { ReceiptWindow } from './receipt-window.js'
import { orderNext } from './router-reader.js'
import { saleNext } from './sale-receipts.js'
import { handoverNext } from './native-handover.js'
import { deliveryNext } from './bridge-reader.js'
import { randomBytes } from 'node:crypto'
import * as z from 'zod'
import {
  AML_MONEY_TRAIL_TOOL as tool,
  handleAmlMoneyTrail,
  moneyTrailRequest,
} from './aml-money-trail.js'
import { trailContacts } from './trail-contacts.js'
import { savedView, viewPage } from './trail-view.js'
import { NotReadSchema } from './result/core.js'
import { answered, failedWith, respond, type ToolReply } from './result/decide.js'
import { evidenceBody, localCursor, type PaymentRow } from './result/payments.js'
import { progressSaved } from './tool-progress.js'
import {
  checkpointReader,
  fingerprint,
  savedReader,
  workSchema,
  type Pause,
  type TrailWork,
} from './trail-batches.js'
import { withTrailStore, type TrailPersistence } from './trail-store.js'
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
  inspection: workSchema.optional(),
  work: workSchema.pick({ billed: true, budget: true }),
  body: evidenceBody,
  found: z.boolean().nullable(),
  hint: z.string().nullable(),
  not_read: z.array(NotReadSchema),
})
const savedCase = z.discriminatedUnion('phase', [working, sealed])
type Case = z.infer<typeof savedCase>

function progress(record: Case, work: TrailWork) {
  const { billed, budget } = work
  return {
    case_id: record.id,
    first_page: 'v2.' + record.id + '.0',
    collected_at: record.started,
    billed_units: billed,
    checked_reads: Object.keys(work.checked).length,
    ...(budget === undefined
      ? {}
      : { budget_units: budget, over_budget_units: Math.max(0, billed - budget) }),
  }
}

const hints: Record<Pause['reason'], string> = {
  budget: 'Increase the cumulative budget explicitly to continue.',
  allowance: 'Resume when free units are available again.',
  not_recorded:
    'This older case has no saved pause reason. Inspect it offline or check usage before resuming.',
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
  create = createTrailTransport,
  persistence: TrailPersistence<Case> = withTrailStore,
  window?: ReceiptWindow,
  embeddedWindow?: ReceiptWindow,
  payoutOnly?: true,
  activityDay?: string
): Promise<ToolReply> {
  const refuse = (why: string) => respond(tool, args, failedWith('invalid_tx_hash: ' + why))
  const parsed = moneyTrailRequest.safeParse(args)
  if (!parsed.success) return refuse('Check the payment selection, budget and continuation.')
  const { continuation, budget_units, view, saved_page, ...selection } = parsed.data
  if (payoutOnly && (!window || view === 'exchanges'))
    return refuse('A payout check cannot inspect contacts.')
  if (
    (view && (!continuation || !localCursor.test(continuation))) ||
    (saved_page && view !== 'saved') ||
    (view === 'saved' && budget_units !== undefined)
  )
    return refuse(
      'Use the original selection and first_page. A saved page takes view=saved and no budget.'
    )
  // Readers use the middle field as their transaction position. Bind the
  // final field to a specific local result, even if another case has identical rows.
  const cursor = continuation?.split('.')
  const root = continuation && localCursor.exec(continuation)
  const id = root ? root[1] : cursor ? cursor[2].slice(0, 32) : randomBytes(16).toString('hex')
  const start = cursor && !root ? Number(cursor[1]) : 0
  function pageToken(record: z.infer<typeof sealed>, offset: number) {
    // The full pre-inspection document is immutable, including its initial bill.
    // Adding exchange checks must not break an existing payment page.
    const { inspection: _inspection, ...original } = record
    return 'v1.' + offset + '.' + id + fingerprint([original, offset]).slice(0, 32)
  }
  const invalid = () =>
    refuse('Cannot open this local case. Check the original selection, endpoint and saved file.')
  async function render(record: Case, work: TrailWork) {
    const complete = record.phase === 'sealed'
    if (start && (!complete || continuation !== pageToken(record, start))) return invalid()
    const projection = await savedView(selection, work, complete ? record.body : undefined)
    if (!projection) return invalid()
    const slice = viewPage(id, projection, start, saved_page)
    if (!slice) return invalid()
    const { rows, morePayments, ...page } = slice
    const meta = progress(record, work)
    const inspecting = Boolean(work.inquiry_pause)
    const pause: Pause | undefined = work.pending
      ? { reason: 'unknown_bill' }
      : (work.inquiry_pause ?? (complete ? undefined : (work.pause ?? { reason: 'not_recorded' })))
    const blocked = pause?.reason === 'unknown_bill'
    const localOnly = view === 'saved'
    const token =
      blocked || localOnly
        ? null
        : pause
          ? meta.first_page
          : complete && morePayments
            ? pageToken(record, page.transactions)
            : null
    const next = []
    if (page.saved_page && (localOnly || !token || pause)) {
      next.push({
        tool,
        arguments: {
          ...selection,
          continuation: meta.first_page,
          view: 'saved',
          saved_page: page.saved_page,
        },
        why: 'Read the next saved page without spending units.',
      })
    }
    if (token)
      next.push({
        tool,
        arguments: { ...selection, continuation: token, ...(inspecting && { view: 'exchanges' }) },
        why: pause ? hints[pause.reason] : 'Read the next local payment page.',
      })
    if (complete && !localOnly && !pause && !token && !page.saved_page && !inspecting) {
      next.push(...deliveryNext(projection.detail.crossing, selection.bridge_end))
      next.push(...orderNext(projection.detail.router_order, selection.bridge_end))
      next.push(...handoverNext(projection.detail.handover, projection.rows))
      next.push(...saleNext(projection.detail.sale, projection.rows, selection.bridge_end))
    }
    const visible = {
      ...projection.detail,
      ...meta,
      ...page,
      state: pause
        ? 'paused'
        : page.saved_page
          ? 'continue'
          : projection.detail.state === 'continue' &&
              projection.detail.observations &&
              complete &&
              !record.not_read.length
            ? 'complete'
            : projection.detail.state === 'continue'
              ? 'waiting'
              : projection.detail.state,
      continuation: token,
      ...(pause && {
        pause_reason: pause.reason,
        retry_after_seconds:
          pause.resumeAt !== undefined
            ? Math.max(0, Math.ceil((pause.resumeAt - Date.now()) / 1000))
            : pause.seconds,
        resume_at: pause.resumeAt,
        incomplete_reason: pause.incomplete,
        inspecting_exchanges: inspecting,
        scope:
          inspecting && complete
            ? 'Exchange checks paused. The earlier payment pages are preserved.'
            : 'Partial observations only. No final attribution. A contact does not prove common ownership.',
      }),
    }
    if (pause || page.saved_page) {
      delete visible.cluster
      delete visible.candidates
    }
    const gaps = complete ? [...record.not_read] : []
    if (pause)
      gaps.push({
        part: pause.local ?? (inspecting ? 'exchange contacts' : 'transfers'),
        code: 'incomplete',
        reason: hints[pause.reason],
      })
    const related = page.related
    if (
      related &&
      (related.shared_follow_up?.some((review) => review.outcome === 'incomplete') ||
        related.links_without_receipts ||
        related.clipped_directions ||
        related.unchecked_wallets ||
        (work.window && (related.omitted_wallets || related.missing_directions)) ||
        related.receipt_days_missing ||
        related.receipt_days_omitted ||
        related.incomplete_sweeps ||
        related.conflicts)
    ) {
      gaps.push({
        part: 'related wallets',
        code: 'incomplete',
        reason:
          'Some directions or receipts remain unchecked. A graph link alone has no verified amount.',
      })
    }
    if (gaps.length && visible.state === 'complete') visible.state = 'waiting'
    const hint = pause ? hints[pause.reason] : complete ? record.hint : null
    return respond(
      tool,
      args,
      answered({
        network: selection.network,
        rows,
        detail: visible,
        found: complete ? record.found : page.saved_receipts ? true : null,
        hint,
        not_read: gaps,
        truncated: Boolean(token || page.saved_page),
        next,
      })
    )
  }
  try {
    // Creating the transport only resolves local configuration. Connection is lazy.
    const transport = await create()
    try {
      const binding = fingerprint([transport.endpoint, selection])
      return await persistence(id, async (store) => {
        const record: Case = cursor
          ? savedCase.parse(await store.read())
          : {
              version: 2,
              id,
              binding,
              started: new Date().toISOString(),
              phase: 'working',
              work: {
                checked: {},
                billed: 0,
                budget: budget_units,
                window,
                embeddedWindow,
                activityDay,
                payoutOnly,
              },
            }
        if (
          record.id !== id ||
          (record.binding !== binding &&
            (record.phase !== 'sealed' || record.resolvedBinding !== binding))
        )
          return invalid()
        // Old sealed cases have only the original payment pages and bill.
        const work: TrailWork =
          record.phase === 'working'
            ? record.work
            : (record.inspection ?? { ...record.work, checked: {} })
        if (
          payoutOnly !== work.payoutOnly ||
          activityDay !== work.activityDay ||
          fingerprint([window, embeddedWindow]) !== fingerprint([work.window, work.embeddedWindow])
        )
          return invalid()
        if (start && record.phase !== 'sealed') return invalid()
        if (view === 'saved' || work.pending || (record.phase === 'sealed' && view !== 'exchanges'))
          return render(record, work)
        if (budget_units !== undefined) work.budget = budget_units
        let writeFailed = false
        const save = async () => {
          try {
            await store.write(record)
          } catch (error) {
            writeFailed = true
            throw error
          }
        }
        if (!view && record.phase === 'working' && work.pause) delete work.coverage
        const checkpoint = checkpointReader(transport, work, save)
        async function inspect(rows: PaymentRow[], history: Payment[]) {
          work.inspecting = true
          await trailContacts(
            rows,
            selection.network,
            history,
            savedReader(work),
            checkpoint.reader
          ).catch((error: unknown) => {
            if (!checkpoint.paused()) throw error
          })
        }
        if (view === 'exchanges') {
          const baseline = await savedView(
            selection,
            work,
            record.phase === 'sealed' ? record.body : undefined
          )
          if (!baseline?.rows.some((p) => p.part === 'selected'))
            return refuse('Resolve a single checked payment before checking related wallets.')
          if (record.phase === 'sealed') record.inspection = work
          await inspect(baseline.rows, baseline.history)
          if (writeFailed) return invalid()
          work.inquiry_pause = checkpoint.paused()
          await save()
          if (work.inquiry_pause) progressSaved()
          return render(record, work)
        }
        if (record.phase === 'sealed') return invalid()
        delete work.inquiry_pause
        let all: { rows: PaymentRow[]; final: object; history: Payment[] } | undefined
        const reply = await handleAmlMoneyTrail(
          selection,
          checkpoint.reader,
          (rows, final, history = []) => {
            all = { rows, final, history }
          }
        ).catch((error: unknown) => {
          if (!checkpoint.paused()) throw error
        })
        if (writeFailed) return invalid()
        const pause = checkpoint.paused()
        if (pause) {
          work.pause = pause
          await save()
          progressSaved()
          return render(record, work)
        }
        if (!reply || record.work.pending) return invalid()
        if (reply.isError) return reply
        const { body, found, hint, not_read } = reply.structuredContent
        const first = evidenceBody.parse(body)
        // A missing span may be reconciled later. Keep the checked receipts,
        // re-read coverage on resume and never turn open work into a sealed gap.
        const crossing = first.detail.crossing
        const gap = sealed.shape.not_read
          .parse(not_read)
          .find((g) => g.part === 'router' || g.part === 'handover')
        if ((crossing?.result.state === 'open' && crossing.result.reason === 'coverage') || gap) {
          work.pause = {
            reason: 'unavailable',
            local: gap ? (gap.part === 'router' ? 'router' : 'handover') : 'bridge coverage',
          }
          await save()
          return render(record, work)
        }
        // A dated receipt case includes contacts. Resolve them before
        // returning the first page, preserving the same budget and journal.
        if (
          window &&
          !payoutOnly &&
          first.detail.observations &&
          all?.rows.some((r) => r.part === 'selected')
        ) {
          await inspect(all.rows, all.history)
          if (writeFailed) return invalid()
          if (checkpoint.paused()) {
            work.inquiry_pause = checkpoint.paused()
            await save()
            progressSaved()
            return render(record, work)
          }
        }
        const { billed, budget } = work
        delete work.pause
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
          inspection: work,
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
        return render(result, work)
      })
    } finally {
      await transport.close().catch(() => undefined)
    }
  } catch {
    return invalid()
  }
}
