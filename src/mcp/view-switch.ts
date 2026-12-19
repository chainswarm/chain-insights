/**
 * The one switch of the drawn graph view for the graph reads.
 *
 * The view (src/mcp/apps/claude-view.html and the browser window of
 * src/mcp/view-server.ts) still draws the graph server's own reply, not the
 * `chain-insights.result.v2` reply graph_query and graph_query_batch send now.
 * Until the view reads the new reply, graph_query declares no view `_meta`, and
 * neither graph read offers a browser link: a host would draw an empty frame.
 * The kept rows stay readable behind `page.resource` and `page.data_url`.
 *
 * Turn it on in the change that rebuilds the view for result.v2.
 */
export const GRAPH_VIEW_ON = false

/** Whether the graph reads offer the drawn view. A function, so a test can turn it on. */
export function graphViewOn(): boolean {
  return GRAPH_VIEW_ON
}
