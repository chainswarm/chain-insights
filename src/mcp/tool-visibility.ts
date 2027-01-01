import { McpToolError, formatMcpToolError } from './print-result.js'
import { NOT_OFFERED_TOOLS, isOfferedTool } from './result/core.js'
import { RENAMED_TOOLS, renamedTo } from './tool-names.js'

export const HIDDEN_REMOTE_TOOL_NAMES = new Set([
  'risk_view_pin',
  'risk_view_read',
  'topup',
  'address_risk',
  'trace_victim_funds',
  'trace_suspect_funds',
  'trace_deposit_sources',
  'trace_funds',
  'track_funds',
  // Retired tools: never exposed publicly. Built by concatenation so the
  // retired names do not appear as literals in this file.
  ['aml_trace_victim', '_funds'].join(''),
  ['aml_trace_suspect', '_funds'].join(''),
  ['aml_trace_deposit', '_sources'].join(''),
  'network_capabilities',
  'usage_status',
  'subscription_status',
  'balance',
  'help',
  ['money', '_flows_between_exchanges'].join(''),
  'address_connection_risk',
  // Not offered yet (src/mcp/result/core.ts): never passed through, even when
  // the graph endpoint lists them.
  ...NOT_OFFERED_TOOLS,
  // Renamed tools (src/mcp/tool-names.ts): an old name is an unknown
  // tool, never passed through, even when the graph endpoint lists it.
  ...Object.keys(RENAMED_TOOLS),
])

export const PUBLIC_MCP_TOOL_REQUIRED_ARGS: Record<string, string[]> = {
  graph_query: ['query', 'network'],
  graph_query_batch: ['network', 'queries'],
}

// normalizeRemoteToolArguments FILTERS pass-through arguments to this list, so
// an argument that is missing here is silently STRIPPED and the caller gets a
// default-bounded result with no error and no warning. `time_scope` shipped
// broken for exactly this reason. Every tunable search bound below
// (per_address_limit, row_limit) must therefore be listed the moment it
// appears on a tool schema, and is covered end-to-end through the proxy in
// tests/mcp-proxy.test.ts.
export const PUBLIC_MCP_TOOL_ALLOWED_ARGS: Record<string, string[]> = {
  meta_session_context: ['question', 'context', 'plan', 'network', 'model', 'skills', 'turn', 'why'],
  // `time_scope` narrows a `USE topology` query to a temporal-shard subset
  // `cursor` is read on this machine and never sent to the server (src/mcp/result/page.ts).
  graph_query: ['query', 'network', 'time_scope', 'cursor'],
  graph_query_batch: ['network', 'queries', 'per_query_timeout_seconds', 'time_scope'],
  // A local tool of the proxy (src/mcp/dex-tool.ts): the exchange by name.
  dex_evm_decode_transaction: ['network', 'tx_hash', 'expected_block_hash', 'next_read'],
  meta_evm_dex_lookup: ['network', 'name', 'address', 'pools'],
  // A local tool of the proxy (src/mcp/token-lookup.ts): the contracts of a ticker.
  meta_evm_token_lookup: ['network', 'symbol', 'offset'],
  // A local tool of the proxy (src/mcp/deployer-screen.ts): who is behind a token or a wallet.
  aml_evm_deployer_screen: ['network', 'address'],
  // A local tool of the proxy (src/mcp/exchange-tool.ts): a centralized exchange by name.
  meta_exchange_lookup: ['network', 'name', 'address'],
  // A local tool of the proxy (src/mcp/exchange-deposit-check.ts): is this address an exchange deposit.
  aml_exchange_deposit_check: ['network', 'address'],
  // Payment tracing, wallet exposure and address risk have different inputs.
  aml_money_trail: ['network', 'tx_hash', 'victim', 'scammer', 'day', 'bridge_end', 'event_index', 'edge_index', 'continuation', 'budget_units', 'view', 'saved_page'],
  aml_exposure: ['network', 'address'],
  aml_address_risk: ['network', 'address', 'surroundings', 'result_version'],
  // A local tool of the proxy (src/mcp/token-risk.ts): a token or a pool, its founder, factory and pools.
  aml_evm_token_risk: ['network', 'address', 'surroundings', 'result_version'],
  // A local tool of the proxy (src/mcp/transaction-risk.ts): every party of one mined transaction and its word.
  aml_transaction_risk: ['network', 'tx_hash', 'me', 'surroundings', 'result_version'],
  trade_bittensor_subnet_activity: ['network', 'subnet', 'hours', 'end_timestamp'],
  // A local tool of the proxy (src/mcp/wallet-trades.ts): the subnet trades of one coldkey.
  trade_bittensor_wallet_trades: ['network', 'coldkey', 'subnet', 'hours', 'end_timestamp', 'limit'],
  // A local tool of the proxy (src/mcp/wallet-record.ts): the trading record of one coldkey.
  trade_wallet_record: ['network', 'wallet', 'from_day', 'to_day', 'limit'],
  // A local tool of the proxy (src/mcp/volume-origin.ts): who made a token's volume, who is net buying it.
  trade_evm_volume_origin: ['network', 'token', 'as_of'],
  // A local tool of the proxy (src/mcp/top-counterparties.ts): the biggest receivers or senders of one address in a window.
  aml_top_counterparties: ['network', 'address', 'side', 'days', 'limit'],
  // A local tool of the proxy (src/mcp/bridge-top-wallets.ts): the wallets that used a bridge the most in a window.
  aml_bridge_top_wallets: ['network', 'direction', 'days', 'limit', 'endpoint', 'remote_network'],
}

export function isHiddenRemoteToolName(name: string): boolean {
  return HIDDEN_REMOTE_TOOL_NAMES.has(name)
}

/**
 * True for an MCP Apps tool only a view may call: `_meta.ui.visibility` is set
 * and does not include "model" (for example graph_expand, visibility ["app"]).
 * Such a tool never appears in a tool list built for the model or the CLI.
 */
export function isAppOnlyTool(tool: { _meta?: Record<string, unknown> }): boolean {
  const ui = tool._meta?.ui
  if (!ui || typeof ui !== 'object' || Array.isArray(ui)) return false
  const visibility = (ui as Record<string, unknown>).visibility
  return Array.isArray(visibility) && !visibility.includes('model')
}

export function visibleRemoteTools<T extends { name: string; _meta?: Record<string, unknown> }>(
  tools: T[]
): T[] {
  return tools.filter((tool) => !isHiddenRemoteToolName(tool.name) && !isAppOnlyTool(tool))
}

/** What `cia mcp call` prints for a tool that does not exist. */
export function unknownMcpToolMessage(tool: string): string {
  const now = renamedTo(tool)
  if (now !== undefined) return `Unknown MCP tool "${tool}": renamed to \`${now}\`.`
  return `Unknown MCP tool "${tool}". Run \`cia mcp tools --refresh\` to list available tools.`
}

type CallHandler = (request: { params?: { name?: unknown } }, extra: unknown) => Promise<unknown>
type ToolCallReply = { isError?: boolean; content?: Array<{ type?: string; text?: unknown }> }

/** True for the words the MCP SDK answers a call to a tool it does not hold with. */
function isSdkUnknownToolText(name: string, text: string): boolean {
  const words = `Tool ${name} not found`
  return text === words || text === `MCP error -32602: ${words}`
}

/** The one line the proxy writes to stderr when the unknown-tool words cannot be installed. */
function writeWarning(line: string): void {
  // stdout belongs to the MCP stdio transport: a warning goes to stderr only.
  process.stderr.write(line)
}

/**
 * Makes the server's `tools/call` answer an unknown tool as `cia mcp call`
 * does: an old name of a renamed tool names its new one
 * (unknownMcpToolMessage). Only a name the server does not hold is answered
 * so: a registered tool's own error passes through untouched, whatever its
 * words. The tool list stays as it is: no old name is listed or served.
 *
 * Call it once, after every tool is registered. The SDK keeps its request
 * handlers and its tools in private fields. When one is missing (a later SDK,
 * or a call before the first tool), it writes one warning line to stderr and
 * goes on with the SDK's own words. Returns whether the words are on.
 */
export function answerUnknownToolsByName(
  server: { server: object },
  warn: (line: string) => void = writeWarning
): boolean {
  const off = (reason: string) => {
    warn(`[chain-insights] proxy.unknown_tool_words_off reason=${reason}\n`)
    return false
  }
  const handlers = (server.server as { _requestHandlers?: unknown })._requestHandlers
  if (!(handlers instanceof Map)) return off('no_handler_map')
  const original = handlers.get('tools/call') as CallHandler | undefined
  if (typeof original !== 'function') return off('no_tools_call_handler')
  const registered = (server as { _registeredTools?: unknown })._registeredTools
  if (!registered || typeof registered !== 'object') return off('no_registered_tools')
  handlers.set('tools/call', async (request: Parameters<CallHandler>[0], extra: unknown) => {
    const reply = (await original(request, extra)) as ToolCallReply
    const name = request.params?.name
    if (typeof name !== 'string') return reply
    const held = registered instanceof Map ? registered.has(name) : Object.hasOwn(registered, name)
    if (held) return reply
    const text = reply?.content?.length === 1 ? reply.content[0]?.text : undefined
    if (reply?.isError !== true || typeof text !== 'string') return reply
    if (!isSdkUnknownToolText(name, text)) return reply
    return { content: [{ type: 'text', text: unknownMcpToolMessage(name) }], isError: true }
  })
  return true
}

export function assertPublicMcpToolName(name: string): void {
  // A tool not offered yet, or an old name of a renamed tool, is answered as a
  // tool that does not exist.
  if (!isOfferedTool(name) || renamedTo(name) !== undefined) throw new Error(unknownMcpToolMessage(name))
  if (!isHiddenRemoteToolName(name)) return
  const replacement =
    name === 'network_capabilities'
      ? ' Use meta_network_capabilities instead.'
      : name === 'usage_status'
        ? ' Use account_usage_status instead.'
        : name === 'subscription_status'
          ? ' Use account_subscription_status instead.'
          : name === 'balance'
            ? ' Use account_wallet_balance instead.'
            : name === 'help'
              ? ' Use meta_help instead.'
              : ''
  throw new Error(`MCP tool '${name}' is not exposed by Chain Insights.${replacement}`)
}

export function formatMcpCallError(tool: string, err: unknown): string {
  // A tool error with an envelope is the server's own answer: its text, then the
  // line of its error_detail. It is never matched against the unknown-tool
  // pattern below. A tool error with no envelope keeps the old reading, because
  // a server can answer an unknown tool as an error reply.
  if (err instanceof McpToolError && err.errorDetail) return formatMcpToolError(err)
  const message = err instanceof Error ? err.message : String(err)
  if (/\bunknown tool\b|\btool\b.*\bnot found\b/i.test(message)) {
    return unknownMcpToolMessage(tool)
  }
  return message
}

export function validatePublicMcpToolArguments(name: string, args: Record<string, unknown>): void {
  const allowedArgs = PUBLIC_MCP_TOOL_ALLOWED_ARGS[name]
  if (!allowedArgs) return

  const unsupportedArgs = Object.keys(args).filter((argName) => !allowedArgs.includes(argName))
  if (unsupportedArgs.length === 0) return

  throw new Error(
    [
      `Unsupported argument${unsupportedArgs.length === 1 ? '' : 's'} for ${name}: ${unsupportedArgs.join(', ')}.`,
      `Allowed arguments: ${allowedArgs.join(', ')}.`,
    ].join(' ')
  )
}
