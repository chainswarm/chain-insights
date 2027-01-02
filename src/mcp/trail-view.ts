import type { z } from 'zod'
import { handleAmlMoneyTrail, type moneyTrailRequest } from './aml-money-trail.js'
import type { Payment } from './payment-evidence.js'
import { transactionPage } from './payment-discovery.js'
import { evidenceBody, type RelatedEvidence, type PaymentRow } from './result/payments.js'
import { fingerprint, savedReader, type TrailWork } from './trail-batches.js'
import { trailContacts } from './trail-contacts.js'

type Selection = z.infer<typeof moneyTrailRequest>
type Evidence = z.infer<typeof evidenceBody>
type View = {
  rows: PaymentRow[]
  detail: Evidence['detail']
  related?: RelatedEvidence
  history: Payment[]
}
const linkLimit = 32
const extraLimit = 16

export async function savedView(
  selection: Selection,
  work: TrailWork,
  sealed?: Evidence
): Promise<View | undefined> {
  const local = savedReader(work)
  let detail = sealed?.detail
  let rows = sealed?.rows ?? []
  let history: Payment[] = []
  if (!sealed || (!work.payoutOnly && Object.keys(work.checked).length)) {
    // A replay cannot write work, connect to the graph or spend units.
    const replay = await handleAmlMoneyTrail(selection, local, (all, _final, checked) => {
      if (!sealed) rows = all
      history = checked ?? []
    })
    if (!sealed) {
      const parsed = evidenceBody.safeParse(replay.structuredContent.body)
      if (!parsed.success) return
      detail = parsed.data.detail
      if (!rows.length) rows = parsed.data.rows.filter((row) => row.part === 'selected')
    }
  }
  if (!sealed || work.inquiry_pause || work.pending) {
    // A new read can change every allocation. Keep only direct observations.
    rows = rows.map((row) => {
      const observed = { ...row, share_raw: null }
      delete observed.sources
      delete observed.allocation
      // The boundary does not assert an allocation. A paused inspection
      // must not reopen an already observed high-activity recipient.
      if (row.reason !== 'SHARED_ACTIVITY') delete observed.reason
      return observed
    })
  }
  if (!detail) return
  if (work.payoutOnly) return { rows, detail, history }
  const evidence = await trailContacts(
    rows,
    selection.network,
    history,
    local,
    work.inspecting ? local : undefined
  )
  // Inquiry evidence may dispute a previously displayed name. Redact only
  // the projection so original payment cursors keep their exact identity.
  if (evidence?.conflicts.size)
    rows = rows.map((row) => {
      if (!evidence.conflicts.has(row.to_address)) return row
      const copy = { ...row }
      delete copy.exchange
      if (copy.reason === 'EXCHANGE' || copy.reason === 'DEPOSIT_PASSED') delete copy.reason
      return copy
    })
  return { rows, detail, related: evidence?.related ?? detail.related, history }
}

// Saved pages travel only with view=saved. They never authorize a graph call.
// Each independent list can be longer than the others.
export function viewPage(id: string, view: View, start: number, token?: string) {
  const { rows, detail, related } = view
  const tag = (page: number) => 'p1.' + page + '.' + fingerprint([id, rows, related, page])
  const index = token ? Number(token.split('.')[1]) : 0
  if (token && token !== tag(index)) return
  const count = new Set(rows.map((p) => p.tx_id)).size
  const slice =
    detail.state === 'choose'
      ? { rows, transactions: detail.transactions, page: 0, more: false }
      : transactionPage(rows, token ? index : start, Boolean(token))
  if (!slice && (start || (!token && rows.length))) return
  const page = slice?.page ?? index
  const links = related?.links.slice(page * linkLimit, (page + 1) * linkLimit) ?? []
  const extra = related?.extra_receipts.slice(page * extraLimit, (page + 1) * extraLimit) ?? []
  if (token && !slice && !links.length && !extra.length) return
  const more =
    slice?.more ||
    (related &&
      (related.total_links > (page + 1) * linkLimit ||
        related.total_extra_receipts > (page + 1) * extraLimit))
  return {
    rows: slice?.rows ?? [],
    morePayments: slice?.more ?? false,
    transactions: slice?.transactions ?? count,
    saved_page: more ? tag(page + 1) : null,
    saved_transactions: count,
    saved_receipts: rows.length,
    ...(related && { related: { ...related, links, extra_receipts: extra } }),
  }
}
