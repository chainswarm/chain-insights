// The store's byte cap bounds what the heap really holds. 50 graph answers of
// 10,000 rows each are kept under the default cap (CIA_RESULT_STORE_MAX_BYTES,
// 128 MiB), and the heap they hold, measured after a full collection, stays
// under that cap.
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { keepGraphDraft, readGraphReply } from '../src/mcp/result/graph-wrap.js'
import { RESULT_SETTING_DEFAULTS } from '../src/mcp/result/settings.js'
import { ResultStore } from '../src/mcp/result/store.js'

setFlagsFromString('--expose_gc')
const gc = runInNewContext('gc') as () => void

function heapAfterGc(): number {
  for (let i = 0; i < 3; i += 1) gc()
  return process.memoryUsage().heapUsed
}

/** One graph answer of 10,000 rows, as the server sends it: rows in structuredContent and the same JSON as text. */
function serverAnswer(seed: number) {
  const results = Array.from({ length: 10_000 }, (_, index) => ({
    from_address: `0x${(seed * 100_000 + index).toString(16).padStart(40, '0')}`,
    to_address: `0x${(seed * 100_000 + index + 1).toString(16).padStart(40, 'a')}`,
    amount_usd: index * 1.25 + seed,
    last_seen_timestamp: 1_790_000_000_000 + index * 1000 + seed,
  }))
  const structured = { schema: 'chain-insights.result.v1', tool: 'graph_query', facts: { query: { results, count: results.length } } }
  return { content: [{ type: 'text', text: JSON.stringify(structured) }], structuredContent: structured }
}

describe('the store holds what its byte cap says', () => {
  it('50 answers of 10,000 rows: the heap the kept entries hold stays under the default cap', () => {
    const cap = RESULT_SETTING_DEFAULTS.store_max_bytes
    const store = new ResultStore({ maxEntries: RESULT_SETTING_DEFAULTS.store_max, maxBytes: cap })
    const before = heapAfterGc()
    for (let seed = 0; seed < 50; seed += 1) {
      const draft = readGraphReply('graph_query', { network: 'robinhood', query: 'q' }, serverAnswer(seed))
      keepGraphDraft(store, draft, 200)
    }
    const held = heapAfterGc() - before
    const mib = (bytes: number) => (bytes / 1_048_576).toFixed(1)
    console.log(`kept=${store.size} counted_mib=${mib(store.heldBytes)} heap_growth_mib=${mib(held)} cap_mib=${mib(cap)}`)
    expect(store.size).toBeGreaterThan(0)
    expect(store.heldBytes).toBeLessThanOrEqual(cap)
    expect(held).toBeLessThanOrEqual(cap)
  }, 120_000)
})
