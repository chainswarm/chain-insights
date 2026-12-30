import * as z from 'zod'
import type { GraphAnswer } from './token-lookup.js'
import { checkedExposureSnapshot } from './payment-paths.js'
import { parseNetworkAddress } from './network-address.js'
import { answered, failedWith, respond, type ToolReply } from './result/decide.js'
import { riskSchema } from './result/risk-v3.js'

export const AML_EXPOSURE_TOOL = 'aml_exposure'
export const AML_EXPOSURE_DESCRIPTION =
  'Check one Bittensor address for exposure paths. Direct counterparties are separate. Report the checked block and any gaps. When the path view is updating, omit old paths. A path alone cannot establish guilt or victim status. In any answer, never call an address safe.'
export const exposureRequest = z.strictObject({
  network: z.literal('bittensor'),
  address: z.string().length(48).describe('Full Bittensor account key, with the original case.'),
})
export interface ExposureReader {
  addressRisk(
    request: z.infer<typeof exposureRequest> & { result_version: 3 }
  ): Promise<GraphAnswer>
}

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
    !result.page.truncated &&
    result.not_read.length === 0
  const body = matches ? subject : null
  const paths = body?.exposure
  const ready =
    paths?.state === 'ready' && paths.evidence_revision === body?.evidence_revision
      ? checkedExposureSnapshot({
          address,
          block: result?.through_block,
          profile: paths.profile,
          evidence_revision: paths.evidence_revision,
          paths: paths.paths,
        })
      : null
  const state = ready ? 'ready' : paths?.state === 'updating' ? 'updating' : 'unavailable'
  const contacts = body?.counterparties
  const rows = ready?.paths ?? []
  const partners =
    contacts?.partners.map(({ address, direction, tx_count, first_seen_utc, last_seen_utc }) => ({
      address,
      direction,
      tx_count,
      first_seen_utc,
      last_seen_utc,
    })) ?? []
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
    hint: 'Paths are leads. Direct contacts are separate and do not change the personal risk assessment. Never call an address safe.',
  }
}

export async function handleAmlExposure(args: unknown, reader: ExposureReader): Promise<ToolReply> {
  const parsed = exposureRequest.safeParse(args)
  if (!parsed.success || !parseNetworkAddress('bittensor', parsed.data.address).ok)
    return respond(
      AML_EXPOSURE_TOOL,
      args,
      failedWith('invalid_address: Use network bittensor and one full Bittensor account key.')
    )
  const request = parsed.data
  let answer: GraphAnswer
  try {
    answer = await reader.addressRisk({ ...request, result_version: 3 })
  } catch {
    answer = { isError: true }
  }
  return respond(AML_EXPOSURE_TOOL, request, answered(exposureReport(request, answer)))
}
