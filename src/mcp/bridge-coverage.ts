import * as z from 'zod'
import { networksFromReply } from './capabilities.js'
import { paymentNetworks, type EvmNetwork } from '../investigation/payments/networks.js'

export const chainIds = { ethereum: '1', robinhood: '4663', bittensor_evm: '964' } as const
const height = z.int().nonnegative()
const instant = z.int().positive().max(253402300799999)
const hash = z.string().regex(/^0x[0-9a-f]{64}$/)
const contract = z.string().regex(/^0x(?!0{40}$)[a-f0-9]{40}$/)
const token = z.object({ contract, decimals: z.int().min(0).max(255) })
const selector = z.string().regex(/^[1-9][0-9]{0,19}$/)
const ccip = z.object({
  origin_selector: selector,
  destination_selector: selector,
  on_ramp: contract,
  off_ramp: contract,
  source_pool: contract,
  destination_pool: contract,
})
const pair = z.object({ input: token, output: token })

// These spans come only from the same internal endpoint as the checked
// receipts. A ready view, writer position or chain head alone is insufficient.
export const spanSchema = z.object({
  chain_id: z.string(),
  counterpart_chain_id: z.string(),
  protocol: z.enum(['ACROSS', 'CCIP']),
  direction: z.enum(['OUTBOUND', 'INBOUND']),
  ccip: ccip.optional(),
  emitter: contract,
  version: z.string().min(1),
  decoder_digest: hash,
  start: instant,
  end_exclusive: instant,
  first: height,
  last: height,
  final_height: height,
  final_hash: hash,
  canonical_logs: height,
  matched_logs: height,
  reconciled: z.literal(true),
  assets: z.array(pair).min(1),
})
export type Span = z.infer<typeof spanSchema>
export const coverageSchema = z.array(spanSchema)
export type Coverage = z.infer<typeof coverageSchema>
const advertised = z.object({
  network: z.string(),
  status: z.literal('live'),
  state: z.enum(['ready', 'not_ready']).optional(),
  layers: z.object({
    chain: z.object({ enabled: z.literal(true) }),
    facts: z.object({
      enabled: z.literal(true),
      bridge_message: z.literal(true),
      relationships: z.array(z.string()),
      bridge_coverage: coverageSchema,
    }),
  }),
})
export function coverageFromReply(reply: unknown): Coverage {
  const entries = networksFromReply(reply)
  const spans: Coverage = []
  if (!entries) return spans
  const routes = entries
    .map((v) => advertised.safeParse(v))
    .flatMap((p) => (p.success ? [p.data] : []))
  for (const network of Object.keys(chainIds) as EvmNetwork[]) {
    const rows = routes.filter((r) => r.network === paymentNetworks[network].graph)
    if (rows.length !== 1) continue
    const [row] = rows
    if (
      row.state === 'not_ready' ||
      (network === 'ethereum' && row.state !== 'ready') ||
      !row.layers.facts.relationships.includes('BRIDGE_CROSSING')
    )
      continue
    for (const s of row.layers.facts.bridge_coverage) {
      if (
        s.chain_id === chainIds[network] &&
        s.chain_id !== s.counterpart_chain_id &&
        s.canonical_logs === s.matched_logs &&
        s.start < s.end_exclusive &&
        s.first <= s.last &&
        s.last <= s.final_height
      )
        spans.push(s)
    }
  }
  return spans
}

export function only<T>(values: readonly T[]) {
  return values.length === 1 ? values[0] : undefined
}

export function spansCover(spans: Span[], start: number, end: number) {
  const ordered = spans
    .filter((s) => s.start < end && s.end_exclusive > start)
    .sort((a, b) => a.start - b.start)
  let previous: Span | undefined
  for (const s of ordered) {
    if (
      previous
        ? previous.end_exclusive !== s.start || previous.last + 1 !== s.first
        : s.start > start
    )
      return false
    previous = s
  }
  return !!previous && previous.end_exclusive >= end
}
