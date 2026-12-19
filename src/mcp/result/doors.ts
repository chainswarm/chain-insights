/**
 * The doors of the kept results, on the session the host already has:
 *
 *   cia://result/{id}       the rows of a kept result (chain-insights.result-rows.v1)
 *   cia://result/{id}/raw   the graph server's text of a kept graph read, unchanged
 *
 * The same rows are served over HTTP on 127.0.0.1 by the view server
 * (`GET /api/result/<id>`) when `CIA_LOCAL_RESULTS=on`. A dead id answers
 * `unknown result`. Nothing leaves the process.
 */

import { ResourceTemplate, type McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { RESULT_ID_PATTERN, rawText, rowsDocument, type ResultStore } from './store.js'

export const UNKNOWN_RESULT = 'unknown result'

function idOf(value: string | string[] | undefined): string {
  const id = Array.isArray(value) ? (value[0] ?? '') : (value ?? '')
  return RESULT_ID_PATTERN.test(id) ? id : ''
}

/** The rows document of one kept result, or the refusal of a dead id. */
export function rowsOf(store: ResultStore, id: string): { readonly found: true; readonly json: string } | { readonly found: false } {
  const entry = store.get(id)
  const document = entry ? rowsDocument(entry) : null
  return document === null ? { found: false } : { found: true, json: JSON.stringify(document) }
}

/** The raw server text of one kept graph read, or the refusal of a dead id. */
export function rawOf(store: ResultStore, id: string): { readonly found: true; readonly text: string } | { readonly found: false } {
  const raw = store.get(id)?.raw
  return raw ? { found: true, text: rawText(raw) } : { found: false }
}

/** Registers the two resource doors on the proxy's MCP server. */
export function registerResultResources(server: McpServer, store: ResultStore): void {
  server.registerResource(
    'Kept result rows',
    new ResourceTemplate('cia://result/{id}', { list: undefined }),
    {
      title: 'Kept result rows',
      description: 'Every row of a result kept on this machine, as JSON. Read it only when the host itself needs every row.',
      mimeType: 'application/json',
    },
    async (uri, variables) => {
      const rows = rowsOf(store, idOf(variables.id))
      if (!rows.found) throw new Error(`${UNKNOWN_RESULT}: ${uri.href}`)
      return { contents: [{ uri: uri.href, mimeType: 'application/json', text: rows.json }] }
    }
  )
  server.registerResource(
    'Kept raw graph reply',
    new ResourceTemplate('cia://result/{id}/raw', { list: undefined }),
    {
      title: 'Kept raw graph reply',
      description: "The graph server's own text of a kept graph read, unchanged: its SHA-256 is the reply's page.raw_sha256.",
      mimeType: 'text/plain',
    },
    async (uri, variables) => {
      const raw = rawOf(store, idOf(variables.id))
      if (!raw.found) throw new Error(`${UNKNOWN_RESULT}: ${uri.href}`)
      return { contents: [{ uri: uri.href, mimeType: 'text/plain', text: raw.text }] }
    }
  )
}
