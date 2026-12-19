/**
 * The one switch of the drawn graph view for the graph reads.
 *
 * The view (src/mcp/apps/claude-view.html and the browser window of
 * src/mcp/view-server.ts) reads both replies: the `chain-insights.result.v2`
 * reply graph_query and graph_query_batch send, and the graph server's own
 * shape. With the switch on, graph_query declares the view `_meta`, and a graph
 * read offers its browser link in the call result's `_meta` when
 * CIA_LOCAL_RESULTS=on. tests/claude-view-file.test.ts fails a view file that
 * does not read result.v2 or the link's key.
 *
 * This stays the one place to turn the view off: set it to false, and no
 * graph read declares the view or offers a link; the kept rows stay readable
 * behind `page.resource` and `page.data_url`.
 */
export const GRAPH_VIEW_ON = true

/**
 * The key of the browser link in a graph read's call result `_meta`, while the
 * view is on and CIA_LOCAL_RESULTS=on: `http://127.0.0.1:<port>/view?view=<id>`.
 * Never in the reply itself (its schema allows no key past the core), and
 * never on a cursor read.
 */
export const VIEW_URL_META_KEY = 'chain-insights/view_url'

/** Whether the graph reads offer the drawn view. A function, so a test can turn it on. */
export function graphViewOn(): boolean {
  return GRAPH_VIEW_ON
}
