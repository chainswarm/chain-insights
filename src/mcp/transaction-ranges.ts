import { isDeepStrictEqual } from 'node:util'
import { pairLimit } from './payment-graph.js'

type Row = Record<string, unknown>
export type EventRange = { start: number; end: number }
type Read = (range: EventRange) => Promise<Row[] | undefined>
const endExclusive = 2 ** 31

// An event can have more than one edge. Split between event indexes and
// re-read both sides. A full single event cannot prove its own completeness.
export async function expandTransaction(
  sample: Row[],
  read: Read,
  valid: (row: Row) => boolean
): Promise<Row[] | undefined> {
  const identity = (r: Row) => JSON.stringify([r.kind, r.event_index, r.edge_index])
  async function visit(rows: Row[], start: number, end: number): Promise<Row[] | undefined> {
    const seen = new Set<string>()
    const indexes: number[] = []
    for (const row of rows) {
      const index = row.event_index
      if (
        typeof index !== 'number' ||
        !Number.isSafeInteger(index) ||
        index < start ||
        index >= end ||
        !valid(row) ||
        typeof row.edge_index !== 'number' ||
        !Number.isSafeInteger(row.edge_index) ||
        row.edge_index < 0 ||
        seen.has(identity(row))
      )
        return
      seen.add(identity(row))
      indexes.push(index)
    }
    if (rows.length < pairLimit) return rows
    if (rows.length !== pairLimit) return
    const distinct = [...new Set(indexes)].sort((a, b) => a - b)
    if (distinct.length < 2) return
    const middle = distinct[Math.floor(distinct.length / 2)]
    const result: Row[] = []
    for (const range of [
      { start, end: middle },
      { start: middle, end },
    ]) {
      const page = await read(range)
      if (!page) return
      const checked = await visit(page, range.start, range.end)
      if (!checked) return
      result.push(...checked)
    }
    const current = new Map(result.map((r) => [identity(r), r]))
    if (!rows.every((r) => isDeepStrictEqual(r, current.get(identity(r))))) return
    return result
  }
  return visit(sample, 0, endExclusive)
}
