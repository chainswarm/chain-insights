/** A single checked path view. Its presence says nothing about earlier intervals. */
import { isDeepStrictEqual } from 'node:util'
import * as z from 'zod'
import { parseNetworkAddress } from './network-address.js'
import { digest, exposurePath } from './result/risk-v3.js'

const text = z
  .string()
  .max(512)
  .regex(/\S/)
  .refine((s) => !/[\p{Cc}]/u.test(s))
const path = exposurePath.extend({
  scam_kind: text,
  band: text,
  trail_id: text,
  path_address: text.refine((s) => parseNetworkAddress('bittensor', s).ok),
  way: text,
})
const snapshot = z.strictObject({
  address: z
    .string()
    .length(48)
    .refine((s) => parseNetworkAddress('bittensor', s).ok),
  block: z.int().positive(),
  evidence_revision: digest,
  profile: digest,
  paths: z.array(path),
})

type Path = z.infer<typeof path>
export function exposurePathKey(p: Path) {
  return JSON.stringify([p.scam_kind, p.trail_id, p.path_address, p.way])
}

export function checkedExposureSnapshot(input: unknown): z.infer<typeof snapshot> | null {
  const view = snapshot.safeParse(input)
  if (!view.success) return null
  const rows = new Map<string, Path>()
  for (const p of view.data.paths) {
    const key = exposurePathKey(p)
    const earlier = rows.get(key)
    if (earlier && !isDeepStrictEqual(earlier, p)) return null
    rows.set(key, p)
  }
  return { ...view.data, paths: [...rows.keys()].sort().map((key) => rows.get(key)!) }
}
