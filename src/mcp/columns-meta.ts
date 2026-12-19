/**
 * Asking the graph server for column meanings. A `graph_query` or
 * `graph_query_batch` call whose MCP `_meta` holds `"chain-insights/columns":
 * true` gets `facts.query.columns` (or `columns` on each batch member): one
 * `{name, meaning, source: "server"}` per column. A call that does not ask
 * gets none, so an older server and a replay answer as before.
 *
 * The server leaves `columns` out of its rows digest (a run key), so a
 * receipt's `rows_sha256` is the same whether the call asked or not.
 */

/** The `_meta` key that asks for column meanings. */
export const COLUMNS_META_KEY = 'chain-insights/columns'

/** The upstream tools that read the graph: each one asks for the meanings. */
export const GRAPH_READ_TOOLS: readonly string[] = ['graph_query', 'graph_query_batch']

/** A call's parameters with the meanings asked for, when the call reads the graph; any other call as it is. */
export function withColumnsMeta<P extends { readonly name: string; readonly _meta?: Record<string, unknown> }>(params: P): P {
  if (!GRAPH_READ_TOOLS.includes(params.name)) return params
  return { ...params, _meta: { ...(params._meta ?? {}), [COLUMNS_META_KEY]: true } }
}

/** A client whose `callTool` takes the call's parameters first, as the MCP SDK client does. */
export interface ColumnsClient {
  callTool: (params: { name: string; arguments?: Record<string, unknown>; _meta?: Record<string, unknown> }, ...rest: never[]) => Promise<unknown>
}

/**
 * Makes every graph read of a client ask for column meanings: the CLI's own
 * graph client, which `cia mcp call` and the CLI's local tools share.
 */
export function installColumnsMeta(client: ColumnsClient): void {
  const original = client.callTool.bind(client)
  client.callTool = ((params, ...rest) => original(withColumnsMeta(params), ...rest)) as ColumnsClient['callTool']
}
