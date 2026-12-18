import {
  checkpointSchema,
  countsSchema,
  firstFault,
  type Checkpoint,
  type CheckResult,
  type CountNumbers,
  type Digest,
} from './types.js'

export type ReadCheckpoint =
  | { kind: 'missing' }
  | { kind: 'not_readable'; reason: string }
  | { kind: 'read'; value: Checkpoint }
export type CheckInput = {
  checkpoint: ReadCheckpoint
  treeDigest: Digest
  freshCounts: CountNumbers
}
export function parseCheckpoint(text: string | null): ReadCheckpoint {
  if (text === null) return { kind: 'missing' }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return { kind: 'not_readable', reason: 'invalid JSON' }
  }
  const parsed = checkpointSchema.safeParse(data)
  return parsed.success
    ? { kind: 'read', value: parsed.data }
    : { kind: 'not_readable', reason: firstFault(parsed.error) }
}
export function decideCheck({ checkpoint, treeDigest, freshCounts }: CheckInput): CheckResult {
  if (checkpoint.kind === 'missing') return { kind: 'no_checkpoint' }
  if (checkpoint.kind === 'not_readable') return checkpoint
  const { digest, counts, steps } = checkpoint.value
  if (digest !== treeDigest) return { kind: 'older_than_tree' }
  for (const count of countsSchema.keyof().options) {
    if (counts[count] !== freshCounts[count]) return { kind: 'counts_not_fresh', count }
  }
  return {
    kind: 'fresh',
    steps_done: Object.values(steps).filter((step) => step.state === 'done').length,
  }
}
export function lineOf(result: CheckResult): string {
  switch (result.kind) {
    case 'no_checkpoint':
      return 'no checkpoint: run the release checklist'
    case 'not_readable':
      return 'checkpoint is not readable: ' + result.reason
    case 'older_than_tree':
      return 'checkpoint is older than the tree'
    case 'counts_not_fresh':
      return 'checkpoint counts are not the fresh count: ' + result.count
    case 'fresh':
      return `checkpoint=fresh steps_done=${result.steps_done}/6`
  }
}
