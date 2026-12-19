// Each bound of the result.v2 schemas, from both sides: one value just inside
// and one just outside. The table is complete: a test walks the schemas and
// fails when a bound has no row, or a row names no bound.
import { describe, expect, it } from 'vitest'
import { schemaBounds } from './helpers/schema-bounds.js'

const SHA = 'a'.repeat(64)
const CURSOR = `c1.AbCdEfGhIjKlMnOp.200.${'0'.repeat(16)}`

/** `<schema>.<path>#<check>`: [a value just inside, a value just outside]. */
const BOUNDS: Record<string, readonly [unknown, unknown]> = {
  'NotReadSchema.part#min_length': ['r', ''],
  'NotReadSchema.code#pattern': ['cut_by_server', 'Cut'],
  'NotReadSchema.reason#min_length': ['r', ''],
  'NextSchema.why#min_length': ['w', ''],
  'PageSchema.returned#int': [2, 2.5],
  'PageSchema.returned#min': [0, -1],
  'PageSchema.total#int': [2, 2.5],
  'PageSchema.total#min': [0, -1],
  'PageSchema.cursor#pattern': [CURSOR, '15'],
  'PageSchema.raw_sha256#pattern': [SHA, 'A'.repeat(64)],
  'ErrorDetailSchema.code#pattern': ['invalid_argument', 'Invalid'],
  'UsageSchema.billed_units#min': [0, -1],
  'UsageSchema.elapsed_ms#min': [0, -0.5],
  'ExchangeRoleWordSchema.value#min_length': ['d', ''],
  'SubjectSchema.id#min_length': ['0', ''],
  'TradeWindowSchema.from_block#int': [7, 7.5],
  'TradeWindowSchema.from_block#min': [0, -1],
  'TradeWindowSchema.to_block#int': [7, 7.5],
  'TradeWindowSchema.to_block#min': [0, -1],
  'SectionSchema.name#min_length': ['s', ''],
  'coreShape.through_block#int': [4_180_233, 4_180_233.5],
  'coreShape.through_block#min': [0, -1],
  'coreShape.next#max_length': [[], Array(6).fill({ tool: 'graph_query', arguments: {}, why: 'w' })],
}

describe('every schema bound refuses the value just outside it', () => {
  const bounds = schemaBounds()

  it('has one row per bound the schemas hold, and no row for a bound they do not', () => {
    const ids = bounds.map((bound) => bound.id)
    console.log(`schema_bounds=${ids.length}`)
    expect(ids.filter((id) => !(id in BOUNDS))).toEqual([])
    expect(Object.keys(BOUNDS).filter((id) => !ids.includes(id))).toEqual([])
  })

  it.each(Object.entries(BOUNDS))('%s', (id, [inside, outside]) => {
    const bound = bounds.find((item) => item.id === id)
    expect(bound, id).toBeDefined()
    expect(bound!.node.safeParse(inside).success).toBe(true)
    expect(bound!.node.safeParse(outside).success).toBe(false)
  })
})
