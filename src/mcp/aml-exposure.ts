import * as z from 'zod'
import type { GraphAnswer } from './token-lookup.js'
import { checkedExposureSnapshot, isExposureAddress } from './payment-paths.js'
import { addressInputDescription, parseNetworkAddress } from './network-address.js'
import { answered, failedWith, respond, type ToolReply } from './result/decide.js'
import { network as paymentNetwork, payment, riskSchema } from './result/risk-v3.js'
import { riskWordRank } from './risk-word.js'

export const AML_EXPOSURE_TOOL = 'aml_exposure'
export const AML_EXPOSURE_DESCRIPTION =
  'Check one address for exposure paths on Bittensor or the selected EVM network. The separate examples are dated direct counterparties flagged medium or higher. Preserve the limits. Report the checked block and any gaps. When the path view is updating, omit old paths. A path alone cannot establish guilt or victim status. In any answer, never call an address safe.'
export const exposureRequest = z.strictObject({
  network: paymentNetwork,
  address: z.string().describe(addressInputDescription()),
})
export interface ExposureReader {
  addressRisk(
    request: z.infer<typeof exposureRequest> & { result_version: 3 }
  ): Promise<GraphAnswer>
}

// The risk view screens a bounded sample. Only dated, flagged examples
// can be displayed. An empty example list cannot establish no contacts.
function utcStamp(value: string | null) {
  if (!value || !/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d{1,3})?(?: UTC|Z)$/.test(value))
    return NaN
  const iso = value.replace(' UTC', 'Z').replace(' ', 'T')
  const ms = Date.parse(iso)
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === iso.slice(0, 19)
    ? ms
    : NaN
}
export const exposureContact = payment
  .omit({ tokens_worth_usd: true })
  .extend({
    address: z
      .string()
      .refine((value) => paymentNetwork.options.some((net) => isExposureAddress(net, value))),
    first_seen_utc: z.string(),
    last_seen_utc: z.string(),
  })
  .refine((p) => utcStamp(p.first_seen_utc) <= utcStamp(p.last_seen_utc))
const pinnedAnswer = riskSchema('aml_address_risk')

// Only the path view can establish a path. Version 2 has direct contacts
// and uses the same word for a different measurement.
export function exposureReport(request: z.infer<typeof exposureRequest>, answer: GraphAnswer) {
  const { network, address } = request
  const decoded = pinnedAnswer.safeParse(answer.structuredContent)
  const result = decoded.success && !answer.isError ? decoded.data : null
  const subject = result?.body
  const matches =
    result &&
    result.network === network &&
    result.found === true &&
    subject &&
    'exposure' in subject &&
    subject.subject.id === address &&
    result.through_block !== null &&
    result.through_block > 0 &&
    subject.counterparties.flagged === subject.counterparties.partners.length &&
    subject.counterparties.flagged <= subject.counterparties.checked &&
    subject.counterparties.partners.every(
      (p) =>
        isExposureAddress(network, p.address) &&
        riskWordRank(p.risk_word) >= riskWordRank('medium') &&
        (subject.senders_read || p.direction !== 'sent_to_subject')
    ) &&
    !result.page.truncated &&
    result.page.cursor === null &&
    (result.page.total === null || result.page.total === result.page.returned) &&
    result.not_read.length === 0
  const body = matches ? subject : null
  const paths = body?.exposure
  const ready =
    paths?.state === 'ready' && paths.evidence_revision === body?.evidence_revision
      ? checkedExposureSnapshot(
          {
            address,
            block: result?.through_block,
            profile: paths.profile,
            evidence_revision: paths.evidence_revision,
            paths: paths.paths,
          },
          network
        )
      : null
  const state = ready ? 'ready' : paths?.state === 'updating' ? 'updating' : 'unavailable'
  const contacts = body?.counterparties
  const rows = ready?.paths ?? []
  const partners =
    contacts?.partners
      .map(({ address, direction, tx_count, first_seen_utc, last_seen_utc }) => ({
        address,
        direction,
        tx_count,
        first_seen_utc,
        last_seen_utc,
      }))
      .filter((p) => exposureContact.safeParse(p).success) ?? []
  return {
    network,
    found: body ? true : null,
    through_block: body ? result?.through_block : null,
    rows,
    sections: contacts ? [{ name: 'direct_counterparties', rows: partners, sums: {} }] : [],
    detail: {
      address,
      state,
      profile: ready?.profile ?? null,
      evidence_revision: ready?.evidence_revision ?? null,
      contacts_checked: contacts?.checked ?? null,
      contacts_omitted: contacts?.left_out ?? null,
      contacts_flagged: contacts?.flagged ?? null,
      contacts_undated: contacts ? contacts.partners.length - partners.length : null,
      senders_read: body?.senders_read ?? null,
      contact_limits: contacts?.limits ?? [],
    },
    not_read: ready
      ? []
      : [
          {
            part: 'exposure',
            code: state,
            reason:
              state === 'updating'
                ? 'The path view is updating. Current paths are unknown.'
                : 'A matching version 3 path view at a checked block was unavailable. The path count is unknown.',
          },
        ],
    hint: 'Paths are leads. Only flagged direct contacts rated medium or higher with both dates are shown. Report the sample limits. Contacts do not change personal risk. Never call an address safe.',
  }
}

export async function handleAmlExposure(args: unknown, reader: ExposureReader): Promise<ToolReply> {
  const parsed = exposureRequest.safeParse(args)
  if (!parsed.success)
    return respond(
      AML_EXPOSURE_TOOL,
      args,
      failedWith('invalid_address: Specify a network and one full address for that network.')
    )
  const { network, address } = parsed.data
  const account = parseNetworkAddress(network, address)
  if (!account.ok || address.trim() !== address)
    return respond(
      AML_EXPOSURE_TOOL,
      args,
      failedWith('invalid_address: Use one full address for the requested network.')
    )
  const request = { network, address: account.address }
  let answer: GraphAnswer
  try {
    answer = await reader.addressRisk({ ...request, result_version: 3 })
  } catch {
    answer = { isError: true }
  }
  return respond(AML_EXPOSURE_TOOL, request, answered(exposureReport(request, answer)))
}
