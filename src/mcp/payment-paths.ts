/** A single checked path view. Its presence says nothing about earlier intervals. */
import { isDeepStrictEqual } from 'node:util'
import * as z from 'zod'
import type { PaymentNetwork } from '../investigation/payments/networks.js'
import { parseNetworkAddress } from './network-address.js'
import { digest, exposurePath, network } from './result/risk-v3.js'

const text = z
  .string()
  .max(512)
  .regex(/\S/)
  .refine((s) => !/[\p{Cc}]/u.test(s))
const path = exposurePath.extend({
  scam_kind: text,
  band: text,
  trail_id: text,
  path_address: text,
  steps: z.int().positive(),
  way: text,
})
const snapshot = z.strictObject({
  address: z.string(),
  block: z.int().positive(),
  evidence_revision: digest,
  profile: digest,
  paths: z.array(path),
})

type Path = z.infer<typeof path>
export function exposurePathKey(p: Path) {
  return JSON.stringify([p.scam_kind, p.trail_id, p.path_address, p.way])
}

export function isExposureAddress(ledger: PaymentNetwork, value: string) {
  const parsed = parseNetworkAddress(ledger, value)
  return parsed.ok && parsed.address === value
}

// Older views carry a direction. A JSON list describes the intermediate
// wallets in order, and does not imply the direction of a payment.
function validWay(ledger: PaymentNetwork, p: Path) {
  if (p.way === 'in' || p.way === 'out') return true
  let via: unknown
  try {
    via = JSON.parse(p.way)
  } catch {
    return false
  }
  return (
    Array.isArray(via) &&
    via.length === p.steps - 1 &&
    via.every((value) => typeof value === 'string' && isExposureAddress(ledger, value)) &&
    p.possible_victim === (p.steps === 1 && p.link_payments === 1 && !p.link_two_way)
  )
}

export function checkedExposureSnapshot(
  input: unknown,
  ledger: PaymentNetwork = 'bittensor'
): z.infer<typeof snapshot> | null {
  const view = snapshot.safeParse(input)
  if (!view.success) return null
  if (!network.safeParse(ledger).success || !isExposureAddress(ledger, view.data.address))
    return null
  const rows = new Map<string, Path>()
  for (const p of view.data.paths) {
    if (!isExposureAddress(ledger, p.path_address) || !validWay(ledger, p)) return null
    const key = exposurePathKey(p)
    const earlier = rows.get(key)
    if (earlier && !isDeepStrictEqual(earlier, p)) return null
    rows.set(key, p)
  }
  return { ...view.data, paths: [...rows.keys()].sort().map((key) => rows.get(key)!) }
}
