// No hint of any reply invites a read of every row: a question about every
// row is a count or a sum. Checked on every recorded reply of the 23 tools,
// and on the paging hints of each case: paged and kept, paged and not kept,
// cut by the server, a member past its page.
import { describe, expect, it } from 'vitest'
import { pagingHint } from '../src/mcp/result/graph-wrap.js'
import { fitGraph, fitRecording, rawRecordings, type Json } from './helpers/recorded-replies.js'

const INVITES = /resources\/read|read the rest|page through|read every row|read the resource/i

describe('the hint', () => {
  it('of every recorded reply invites no full read', () => {
    const hints: string[] = []
    for (const rec of rawRecordings()) {
      const fitted = fitRecording(rec)
      if (fitted.ok && typeof fitted.reply.hint === 'string') hints.push(fitted.reply.hint)
    }
    console.log(`hints=${hints.length} inviting=${hints.filter((hint) => INVITES.test(hint)).length}`)
    expect(hints.length).toBeGreaterThan(20)
    expect(hints.filter((hint) => INVITES.test(hint))).toEqual([])
  })

  it.each([
    ['paged and kept', pagingHint({ returned: 200, total: 10_000, truncated: true }, false, true)],
    ['paged, not kept', pagingHint({ returned: 200, total: 10_000, truncated: true }, false, false)],
    ['cut by the server', pagingHint({ returned: 200, total: null, truncated: true }, true, false)],
  ])('when %s, names a count or a sum and invites no full read', (_name, hint) => {
    expect(hint).toMatch(/count or a sum/)
    expect(hint).not.toMatch(INVITES)
  })

  it('of a recorded graph reply paged at 10 rows stays a count or a sum', () => {
    const rec = rawRecordings().find((item) => item.file === 'graph_query/found.robinhood.json')
    if (!rec) throw new Error('no recording')
    const rows = (((rec.reply.structuredContent as Json).facts as Json).query as Json).results as Json[]
    if (rows.length <= 1) return
    const fitted = fitGraph(rec, 'graph_query', 1)
    expect(fitted.ok && fitted.reply.hint).toMatch(/count or a sum/)
    expect(fitted.ok && fitted.reply.hint).not.toMatch(INVITES)
  })
})
