import { z } from 'zod'
import { GammaError } from './identity.js'

const receiptFields = z.object({
  request_id: z.uuidv4(),
  status: z.enum(['charged', 'released', 'declined']),
  route: z.enum(['free', 'subscription', 'gamma-prepaid', 'selecting']),
  units: z
    .string()
    .regex(/^(0|[1-9]\d{0,9})$/)
    .transform(Number)
    .pipe(z.int().max(1_000_000_000)),
  charged_usd: z.string().regex(/^(0|[1-9]\d{0,5})\.\d{2}$/),
})

export type GammaReceipt = Readonly<z.infer<typeof receiptFields>>
type ReceiptDecision = { kind: 'none' } | { kind: 'current' | 'replay'; receipt: GammaReceipt }

/** Inspect only bounded fields of the authenticated response. A receipt can never supply query rows. */
export function decideReceipt(
  request: { kind: 'control' | 'call' | 'receipt-only'; id: string },
  headers: Headers
): ReceiptDecision {
  const marker = headers.get('X-CIA-Gamma-Replay')
  const fields = {
    request_id: headers.get('Idempotency-Key'),
    status: headers.get('X-CIA-Gamma-Status'),
    route: headers.get('X-CIA-Gamma-Route'),
    units: headers.get('X-CIA-Gamma-Units'),
    charged_usd: headers.get('X-CIA-Gamma-Charged-USD'),
  }
  // Nonbillable MCP traffic can have no receipt at all.
  if (
    request.kind !== 'receipt-only' &&
    marker === null &&
    fields.status === null &&
    fields.route === null &&
    fields.units === null &&
    fields.charged_usd === null
  )
    return { kind: 'none' }

  const invalid = new GammaError(
    'Cannot read the charge of this query. Check your credit with `cia credits status`. Do not run the query again.'
  )
  const read = receiptFields.safeParse(fields)
  if (
    !read.success ||
    read.data.request_id !== request.id ||
    request.kind === 'control' ||
    (marker !== null && marker !== 'true') ||
    (request.kind === 'receipt-only' && marker !== 'true')
  )
    throw invalid

  const receipt = read.data
  // Only a prepaid query consumes credit. A minute's earlier charge may already cover these units.
  const cents = Number(receipt.charged_usd.replace('.', ''))
  if (
    (receipt.status !== 'charged' && receipt.units !== 0) ||
    (receipt.status === 'charged' && receipt.route === 'selecting') ||
    (receipt.route !== 'gamma-prepaid' && cents !== 0) ||
    cents > Math.ceil(receipt.units / 100)
  )
    throw invalid
  return { kind: marker === 'true' ? 'replay' : 'current', receipt }
}

export function formatReceipt(receipt: GammaReceipt, format: 'text' | 'json' = 'text'): string {
  if (format === 'json') return JSON.stringify({ gamma_receipt: receipt })
  const word = { charged: 'charged', released: 'not charged', declined: 'refused' }[receipt.status]
  return `Request ${receipt.request_id}: ${word}, $${receipt.charged_usd} of prepaid credit`
}

/** After a charged prepaid query, one line on stderr. Free and subscription queries print nothing. */
export function chargeLine(receipt: GammaReceipt): string | null {
  return receipt.route === 'gamma-prepaid' && receipt.status === 'charged' && receipt.charged_usd !== '0.00'
    ? 'Prepaid credit used: $' + receipt.charged_usd
    : null
}

/** A terminal replay stops the whole investigation, even when the SDK wraps an exception. */
export class GammaReceiptOnly extends GammaError {
  constructor(readonly receipt: GammaReceipt) {
    super(formatReceipt(receipt) + '. Only the charge is known. Do not run the query again.')
  }
}
