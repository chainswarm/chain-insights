// The view file the proxy ships (src/mcp/apps/claude-view.html) is built in
// Chain Insights UI and refreshed by scripts/refresh-claude-view.mjs. It must
// read the reply the graph tools send now and the link's _meta key, so a stale
// view file fails here before it draws an empty frame in a host.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MEANINGS, RESULT_SCHEMA } from '../src/mcp/result/core.js'
import { VIEW_URL_META_KEY } from '../src/mcp/view-switch.js'

/** The Chain Insights UI commit the shipped view is built from, and its size in bytes. */
const VIEW_COMMIT = '98970a3d58210f50cb291a29c82aaa76b7ffc8a0'
const VIEW_BYTES = 596_845

const view = readFileSync(join(import.meta.dirname, '..', 'src', 'mcp', 'apps', 'claude-view.html'), 'utf8')

describe('the shipped view file', () => {
  it('names the commit it was built from on its first line: the pinned one, at its pinned size', () => {
    expect(view.split('\n')[0]).toMatch(/^<!-- Chain Insights UI [0-9a-f]{40} \(npm run build:claude-view\);/)
    // The view that takes a browser link only from its own view server. A refresh changes both pins.
    expect(view.split('\n')[0]).toContain(`Chain Insights UI ${VIEW_COMMIT} `)
    expect(Buffer.byteLength(view, 'utf8')).toBe(VIEW_BYTES)
  })

  it('reads chain-insights.result.v2 and the link key chain-insights/view_url', () => {
    expect(RESULT_SCHEMA).toBe('chain-insights.result.v2')
    expect(view).toContain(RESULT_SCHEMA)
    expect(VIEW_URL_META_KEY).toBe('chain-insights/view_url')
    expect(view).toContain(VIEW_URL_META_KEY)
  })

  it("holds what only the v2 reader holds: the reply's not_read and the column meanings it draws by", () => {
    // The built file is minified, so no function name survives; these words do, and the v1 view held none of them.
    expect(view).toContain('not_read')
    expect(view).toContain('error_detail')
    for (const meaning of MEANINGS.filter((word) => word !== 'unknown')) expect(view, meaning).toContain(`"${meaning}"`)
  })
})
