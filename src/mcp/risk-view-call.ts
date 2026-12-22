import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { RiskViewCall } from './risk-view.js'

/** How long "this server has no view" is remembered. Asking counts against the caller's request limit. */
const NOT_OFFERED_MS = 5 * 60_000

/** Negotiate before the first read. A partial advertisement cannot select legacy tools. */
export function riskViewClient(
  connect: () => Promise<Pick<Client, 'listTools' | 'callTool'>>,
  now: () => number = Date.now
): RiskViewCall {
  let askAgainAt = 0
  const call: RiskViewCall = async (name, args) =>
    (await connect()).callTool({ name, arguments: args })
  call.available = async () => {
    if (now() < askAgainAt) return false
    const client = await connect()
    const seen = new Set<string>()
    const names = new Set<string>()
    let cursor: string | undefined
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined)
      for (const tool of page.tools) names.add(tool.name)
      cursor = page.nextCursor
      if (cursor !== undefined) {
        if (!cursor || seen.has(cursor) || seen.size === 100) throw Error('Incomplete tool list.')
        seen.add(cursor)
      }
    } while (cursor)
    if (names.has('risk_view_pin') && names.has('risk_view_read')) return true
    if (
      names.has('risk_view_pin') ||
      names.has('risk_view_read') ||
      !names.has('graph_query_batch')
    )
      throw Error('Incomplete risk view.')
    askAgainAt = now() + NOT_OFFERED_MS
    return false
  }
  return call
}
