import { AML_MONEY_TRAIL_DESCRIPTION, AML_MONEY_TRAIL_TOOL, moneyTrailRequest } from './aml-money-trail.js'
import { AML_EXPOSURE_DESCRIPTION, AML_EXPOSURE_TOOL, exposureRequest, handleAmlExposure } from './aml-exposure.js'
import { riskViewClient } from './risk-view-call.js'
import { RISK_V3_READING, versionOption, isVersionedRisk } from './result/risk-v3.js'
import { versionedJudgement } from './result/judgement.js'
import { SUBNET_TOOL, SUBNET_ROUTE, SUBNET_DESCRIPTION, handleSubnetActivity, subnetInput } from './subnet-activity.js'
import { WALLET_TRADES_TOOL, WALLET_TRADES_TITLE, WALLET_TRADES_DESCRIPTION, WALLET_TRADES_ROUTE, handleWalletTrades, walletTradesInput } from './wallet-trades.js'
import { DEX_TRANSACTION_TOOL, DEX_TRANSACTION_DESCRIPTION, dexTransactionArgs, handleDexDecodeTransaction } from './dex-transaction.js'
import { answered, failedWith, respond, textAnswer, toolReplyOf } from './result/decide.js'
import { EVIDENCE_MAX_DEFAULT, withAnswerFormat, type AnswerFormatSettings } from './result/answer.js'
import { registerResultResources } from './result/doors.js'
import { graphFailureReply, runGraphRead } from './result/graph-wrap.js'
import { VIEW_URL_META_KEY, graphViewOn } from './view-switch.js'
import { withColumnsMeta } from './columns-meta.js'
import { NOT_OFFERED_TOOLS, isInvestigationTool, isOfferedTool } from './result/core.js'
import { errorReply, settleReply } from './result/build.js'
import { TOOL_RESULT_SCHEMAS } from './result/tools.js'
import { readFileSync } from 'node:fs'
import { appendFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { ContentBlock, GetPromptResult } from '@modelcontextprotocol/sdk/types.js'
import * as z from 'zod'
import type { InvestigatorConfig } from '../config/schema.js'
import { GammaError } from '../gamma/identity.js'
import { GammaReceiptOnly } from '../gamma/receipt.js'
import { withGraphOperation } from '../gamma/transport.js'
import { PACKAGE_VERSION, RELEASE_CHANNEL } from '../version.js'
import type { McpTool } from './schema-cache.js'
import { SharedRateWait, withToolProgress } from './tool-progress.js'
import { rateLimitedResult, withRateLimitRetry } from './rate-limit.js'
import { withBusyMemberRetry, withBusyRetry, type BatchResult } from './batch-busy-retry.js'
import {
  HIDDEN_REMOTE_TOOL_NAMES,
  PUBLIC_MCP_TOOL_ALLOWED_ARGS,
  PUBLIC_MCP_TOOL_REQUIRED_ARGS,
  answerUnknownToolsByName,
  isAppOnlyTool,
} from './tool-visibility.js'
import { PAYMENT_NEXT_STEPS, PaymentRequiredError } from './client.js'
import {
  createProxySession, META_SESSION_CONTEXT_DESCRIPTION, META_SESSION_CONTEXT_TOOL,
  sessionContextInput, shareSessionContext,
} from './session-context.js'
import { freeLimit, freeTierSpentText, primitiveBackendUsageStatus, withFreeTierHint } from './usage-status.js'
import {
  subscriptionStatusArguments,
  subscriptionStatusNeedsWallet,
  unavailableSubscriptionStatus,
} from './subscription-status.js'
import { META_SUBSCRIPTION_STATUS_DESCRIPTION, SUBSCRIPTION_TOPUP_TOOL } from '../subscription/rules.js'
import {
  checkGraphNetwork,
  keptSwapLinkShape,
  mirrorGraphNetworkCapabilities,
  networksFromReply,
  readSwapLinkShape,
  withAuthKinds,
} from './capabilities.js'
import { withPaymentAccess } from './payment-access.js'
import {
  levelLines,
  ROUTING_NOT_SERVED,
  routingHead,
  routingHintLines,
} from './layer-routing.js'
import {
  GraphSchemaError,
  META_SCHEMA_DESCRIPTION,
  META_SCHEMA_TITLE,
  handleMetaSchema,
  type GraphSchemaDependencies,
} from './graph-schema.js'
import { actionLogSignalsFromResult, appendActionLog } from './action-log.js'
import {
  FLOWS_MAX_OFFSET,
  GRAPH_EXPAND_DESCRIPTION,
  GRAPH_EXPAND_TITLE,
  GRAPH_EXPAND_TOOL,
  TRANSFERS_MAX,
  handleGraphExpand,
  type FlowsDependencies,
  type FlowsToolResult,
  type GraphQueryAnswer,
} from './flows.js'
import { newViewId, startViewServer, type ViewServer } from './view-server.js'
import { CONTRACT_READ_HINT, GRAPH_QUERY_CONTRACT_READ_SENTENCE } from './contract-read.js'
import { GRAPH_OPTIONAL_COLUMNS, flowsRecipeReturn } from './graph-row-columns.js'
import { GRAPH_QUERY_JUDGEMENT_MARKS_SENTENCE } from './judgement-marks.js'
import { BEHAVIOUR_HINT, GRAPH_QUERY_BEHAVIOUR_SENTENCE } from './behaviour-kinds.js'
import { connectFresh, connectRemote } from './remote-connect.js'
import { withTimestampTextResult, withoutUtcProperties } from './timestamp-text.js'
import { FLOW_GAP_TOOL_GUIDANCE, withAnswerHintResult } from './answer-hint.js'
import { addressInputDescription } from './network-address.js'
import {
  META_DEX_LOOKUP_ANNOTATIONS,
  META_DEX_LOOKUP_DESCRIPTION,
  META_DEX_LOOKUP_TITLE,
  META_DEX_LOOKUP_TOOL,
  handleMetaDexLookup,
  type BatchAnswer,
  type DexToolDependencies,
} from './dex-tool.js'
import { loadRegistry } from './dex-registry.js'
import {
  META_TOKEN_LOOKUP_ANNOTATIONS,
  META_TOKEN_LOOKUP_DESCRIPTION,
  META_TOKEN_LOOKUP_TITLE,
  META_TOKEN_LOOKUP_TOOL,
  OFFSET_MAX as TOKEN_LOOKUP_OFFSET_MAX,
  SYMBOL_MAX,
  handleMetaTokenLookup,
  type GraphAnswer,
  type TokenToolDependencies,
} from './token-lookup.js'
import {
  AML_DEPLOYER_SCREEN_ANNOTATIONS,
  AML_DEPLOYER_SCREEN_DESCRIPTION,
  AML_DEPLOYER_SCREEN_TITLE,
  AML_DEPLOYER_SCREEN_TOOL,
  handleAmlDeployerScreen,
} from './deployer-screen.js'
import {
  META_EXCHANGE_LOOKUP_ANNOTATIONS,
  META_EXCHANGE_LOOKUP_DESCRIPTION,
  META_EXCHANGE_LOOKUP_TITLE,
  META_EXCHANGE_LOOKUP_TOOL,
  handleMetaExchangeLookup,
} from './exchange-tool.js'
import {
  AML_EXCHANGE_DEPOSIT_CHECK_ANNOTATIONS,
  AML_EXCHANGE_DEPOSIT_CHECK_DESCRIPTION,
  AML_EXCHANGE_DEPOSIT_CHECK_TITLE,
  AML_EXCHANGE_DEPOSIT_CHECK_TOOL,
  handleAmlExchangeDepositCheck,
  type ExchangeDepositCheckDependencies,
} from './exchange-deposit-check.js'
import { loadExchangeRegistry } from './exchange-registry.js'
import { loadAddressCard, loadAddressCardNext, loadAddressCardV5 } from './address-card.js'
import {
  AML_ADDRESS_RISK_ANNOTATIONS,
  AML_ADDRESS_RISK_DESCRIPTION,
  AML_ADDRESS_RISK_TITLE,
  AML_ADDRESS_RISK_TOOL,
  handleAmlAddressRisk,
  type AddressRiskDependencies,
} from './address-risk.js'
import {
  AML_TOKEN_RISK_ANNOTATIONS,
  AML_TOKEN_RISK_DESCRIPTION,
  AML_TOKEN_RISK_TITLE,
  AML_TOKEN_RISK_TOOL,
  handleAmlTokenRisk,
  type TokenRiskDependencies,
} from './token-risk.js'
import {
  AML_TRANSACTION_RISK_ANNOTATIONS,
  AML_TRANSACTION_RISK_DESCRIPTION,
  AML_TRANSACTION_RISK_TITLE,
  AML_TRANSACTION_RISK_TOOL,
  handleAmlTransactionRisk,
  warehouseThroughOf,
  type TransactionRiskDependencies,
} from './transaction-risk.js'
import {
  TRADE_VOLUME_ORIGIN_ANNOTATIONS,
  TRADE_VOLUME_ORIGIN_DESCRIPTION,
  TRADE_VOLUME_ORIGIN_TITLE,
  TRADE_VOLUME_ORIGIN_TOOL,
  handleTradeVolumeOrigin,
  type VolumeOriginDependencies,
} from './volume-origin.js'
import {
  AML_TOP_COUNTERPARTIES_ANNOTATIONS,
  AML_TOP_COUNTERPARTIES_DESCRIPTION,
  AML_TOP_COUNTERPARTIES_TITLE,
  AML_TOP_COUNTERPARTIES_TOOL,
  COUNTERPARTY_SIDES,
  DAYS_DEFAULT,
  DAYS_MAX,
  LIMIT_DEFAULT,
  LIMIT_MAX,
  handleAmlTopCounterparties,
  type TopCounterpartiesDependencies,
} from './top-counterparties.js'
import {
  AML_BRIDGE_TOP_WALLETS_ANNOTATIONS,
  AML_BRIDGE_TOP_WALLETS_TITLE,
  AML_BRIDGE_TOP_WALLETS_TOOL,
  AML_BRIDGE_TOP_WALLETS_DESCRIPTION,
  BRIDGE_DIRECTIONS,
  DAYS_DEFAULT as BRIDGE_DAYS_DEFAULT,
  DAYS_MAX as BRIDGE_DAYS_MAX,
  LIMIT_DEFAULT as BRIDGE_LIMIT_DEFAULT,
  LIMIT_MAX as BRIDGE_LIMIT_MAX,
  handleAmlBridgeTopWallets,
  type BridgeTopWalletsDependencies,
} from './bridge-top-wallets.js'
import {
  LIMIT_DEFAULT as SMART_LIMIT_DEFAULT,
  LIMIT_MAX as SMART_LIMIT_MAX,
  SMART_MONEY_ANNOTATIONS,
  SMART_STYLES,
  TRADE_SMART_FLOW_DESCRIPTION,
  TRADE_SMART_FLOW_TITLE,
  TRADE_SMART_FLOW_TOOL,
  TRADE_TOKEN_SMART_MONEY_DESCRIPTION,
  TRADE_TOKEN_SMART_MONEY_TITLE,
  TRADE_TOKEN_SMART_MONEY_TOOL,
  handleTradeSmartFlow,
  handleTradeTokenSmartMoney,
  type SmartMoneyDependencies,
} from './smart-money.js'
import {
  TRADE_WALLET_RECORD_DESCRIPTION,
  TRADE_WALLET_RECORD_TITLE,
  TRADE_WALLET_RECORD_TOOL,
  WALLET_RECORD_ANNOTATIONS,
  WALLET_RECORD_ROUTE,
  handleTradeWalletRecord,
  walletRecordInput,
  type WalletRecordDependencies,
} from './wallet-record.js'

export const LOCAL_TOOL_NAMES = new Set([
  META_SESSION_CONTEXT_TOOL,
  'meta_network_capabilities',
  'meta_schema',
  'account_usage_status',
  'account_subscription_status',
  'meta_help',
  'meta_rules',
  DEX_TRANSACTION_TOOL,
  META_DEX_LOOKUP_TOOL,
  META_TOKEN_LOOKUP_TOOL,
  AML_DEPLOYER_SCREEN_TOOL,
  META_EXCHANGE_LOOKUP_TOOL,
  AML_EXCHANGE_DEPOSIT_CHECK_TOOL,
  AML_ADDRESS_RISK_TOOL,
  AML_TOKEN_RISK_TOOL,
  AML_TRANSACTION_RISK_TOOL,
  SUBNET_TOOL,
  WALLET_TRADES_TOOL,
  TRADE_VOLUME_ORIGIN_TOOL,
  AML_MONEY_TRAIL_TOOL,
  AML_EXPOSURE_TOOL,
  AML_TOP_COUNTERPARTIES_TOOL,
  AML_BRIDGE_TOP_WALLETS_TOOL,
  TRADE_SMART_FLOW_TOOL,
  TRADE_TOKEN_SMART_MONEY_TOOL,
  TRADE_WALLET_RECORD_TOOL,
  'account_wallet_balance',
  'account_wallet_topup',
  SUBSCRIPTION_TOPUP_TOOL,
  GRAPH_EXPAND_TOOL,
])
// A local tool not offered yet (NOT_OFFERED_TOOLS of src/mcp/result/core.ts)
// is neither registered nor listed: its code waits in the tree.
for (const name of NOT_OFFERED_TOOLS) LOCAL_TOOL_NAMES.delete(name)
// Local tools only the view calls (visibility ["app"]): never named to the model.
export const APP_ONLY_LOCAL_TOOL_NAMES = new Set([GRAPH_EXPAND_TOOL])
/** The structured refusal of a click refused for money; the view reads it (chain-insights-ui apps/claude-view/credits.ts). */
export const REFUSAL_SCHEMA = 'chain-insights.refusal.v1'
const GRAPH_ARRAY_KEYS = ['nodes', 'edges', 'flows', 'edge_anchors'] as const

// The Chain Insights view: one HTML file, served by this proxy and by nothing
// else. The graph endpoint serves no view; a view, a ui:// resource or a
// _meta.ui it advertises is never forwarded. The tool result says which view
// the file draws: a graph, a chart or a table from the columns of a graph_query
// answer, the balance (account_usage_status, account_subscription_status), or the
// answer of a click (graph_expand). The metadata below is the wire contract of
// the Claude views, character for character.
export const CLAUDE_VIEW_URI = 'ui://chain-insights/view'
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app'
// A tool whose answer the view draws: the resource under the current key and
// the legacy flat key hosts still read.
const VIEW_TOOL_META = {
  ui: { resourceUri: CLAUDE_VIEW_URI },
  'ui/resourceUri': CLAUDE_VIEW_URI,
}
// A tool only the view calls: the host keeps it away from the model.
const APP_ONLY_TOOL_META = { ui: { resourceUri: CLAUDE_VIEW_URI, visibility: ['app'] } }
const VIEW_RESOURCE_META = {
  ui: { prefersBorder: false, csp: { resourceDomains: ['https://assets.claude.ai'] } },
}
const VIEW_TOOL_ANNOTATIONS = { readOnlyHint: true }
// The answers that also open as a browser window on the user's PC
// (src/mcp/view-server.ts): each carries view_url.
const BROWSER_VIEW_TOOL_NAMES = new Set(['graph_query', 'graph_query_batch', GRAPH_EXPAND_TOOL])
const BROWSER_VIEW_LINE = 'Open the graph in a browser window:'
const CLAUDE_VIEW_FILE = 'claude-view.html'

let claudeViewHtml: string | undefined

/**
 * The view file shipped in the package: dist/apps/claude-view.html next to the
 * built proxy, or src/mcp/apps/claude-view.html when run from source. Read once.
 */
export function readClaudeViewHtml(): string {
  if (claudeViewHtml !== undefined) return claudeViewHtml
  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    path.join(here, 'apps', CLAUDE_VIEW_FILE),
    path.join(here, '..', 'src', 'mcp', 'apps', CLAUDE_VIEW_FILE),
  ]
  for (const candidate of candidates) {
    try {
      claudeViewHtml = readFileSync(candidate, 'utf8')
      return claudeViewHtml
    } catch {
      /* try the next place */
    }
  }
  throw new Error(`The Chain Insights view file ${CLAUDE_VIEW_FILE} is missing from the package`)
}

export type McpProxyMode = 'workspace' | 'stateless'

export function resolveMcpProxyMode(env: NodeJS.ProcessEnv = process.env): McpProxyMode {
  const raw = env['CHAIN_INSIGHTS_MCP_PROXY_MODE']?.trim().toLowerCase()
  if (!raw || raw === 'stateless') return 'stateless'
  if (raw === 'workspace') return 'workspace'
  if (raw === 'no-workspace' || raw === 'workspace-less') return 'stateless'
  throw new Error(`CHAIN_INSIGHTS_MCP_PROXY_MODE must be workspace or stateless; got "${raw}"`)
}

const GRAPH_LAYERS_TEXT =
  "Use USE topology for topology (address/FLOWED_TO/ROUTED_TO/OPERATED_BY/LINKED graph with SWAPPED, ADDED_LIQUIDITY, REMOVED_LIQUIDITY, BRIDGED, SWEPT and the Pool, Token, NFT and Exchange labels, unified recent+historical) and USE facts for bounded TRANSFER, SWAP, LIQUIDITY_ADD, LIQUIDITY_REMOVE and BRIDGE_CROSSING rows and enrichment and for one Contract by its address, and USE chain for the chain node's own record of one known transaction, block, address or the head."

// The rules where every host reads them, the tool description: a host that
// loads no skill and keeps no server instructions still sees this first.
const TOOL_RULES_FIRST =
  'Rules first: if the chain-insights-cypher skill is not loaded in this chat, call meta_rules once before this tool. For a graph, alias the columns from_address and to_address; the host draws the picture from the answer itself. Never draw it again with another tool, such as a visualize or widget tool.'

// The one sentence that sends a named exchange to the door, never to a scan.
export const GRAPH_QUERY_DEX_DOOR_SENTENCE =
  'A question that names an exchange and no address starts with meta_evm_dex_lookup, never with a scan of :Protocol, :Pool or labels.'

// The one sentence that sends a named centralized exchange to its door.
export const GRAPH_QUERY_CEX_DOOR_SENTENCE =
  'A question that names a centralized exchange (Binance, OKX, Bitget) starts with meta_exchange_lookup; one address that may be its deposit goes to aml_exchange_deposit_check.'

// The one sentence that sends a named token to its door, never to a guess.
export const GRAPH_QUERY_TOKEN_DOOR_SENTENCE =
  'A question that names a token by its ticker or name and gives no contract starts with meta_evm_token_lookup: tickers collide, so never guess the contract.'

// The role marks a host that loads no skill still needs: what a sanctions
// listing and :IssuerFrozen say about a wallet.
export const GRAPH_QUERY_ROLE_MARKS_SENTENCE =
  'A sanctions listing is :Malicious with a case_judgements entry that starts malicious|sanctioned|, and its malicious_claims holds the name of the listed entity. :IssuerFrozen (is_issuer_frozen) means an issuer froze this wallet; the token in labels says which. The freeze alone never makes an address :Malicious.'

const NETWORK_GUIDANCE =
  'Pass network=robinhood for Robinhood Chain, network=bittensor for Bittensor or network=ethereum for Ethereum mainnet. ' +
  'CIA does not pick a default network. Never infer one from a 0x address. ' +
  'meta_network_capabilities takes no arguments (send {}). Check the chosen network, tools, layers and coverage. ' +
  'For Ethereum require state=ready. A refused read is no evidence of zero activity. Never retry on another network.'

export const KNOWN_PUBLIC_TOOL_DESCRIPTIONS: Record<string, string> = {
  meta_network_capabilities:
    'Return the current Chain Insights network and tool support matrix. Takes no arguments: send {}. For Ethereum mainnet use the ethereum entry only when state is ready. ' +
    'Use payment_access for aml_money_trail and aml_exposure, then check each graph coverage window. Bridge lookup peers still need a matching message and receipts. ' +
    'auth_kinds, on a network, lists how its accounts prove they own their address: the auth_kind values aml_address_risk answers there. A kind is a fact, never a risk.',
  meta_schema: META_SCHEMA_DESCRIPTION,
  [DEX_TRANSACTION_TOOL]: DEX_TRANSACTION_DESCRIPTION,
  [META_DEX_LOOKUP_TOOL]: META_DEX_LOOKUP_DESCRIPTION,
  [META_SESSION_CONTEXT_TOOL]: META_SESSION_CONTEXT_DESCRIPTION,
  [META_TOKEN_LOOKUP_TOOL]: META_TOKEN_LOOKUP_DESCRIPTION,
  [AML_DEPLOYER_SCREEN_TOOL]: AML_DEPLOYER_SCREEN_DESCRIPTION,
  [META_EXCHANGE_LOOKUP_TOOL]: META_EXCHANGE_LOOKUP_DESCRIPTION,
  [AML_EXCHANGE_DEPOSIT_CHECK_TOOL]: AML_EXCHANGE_DEPOSIT_CHECK_DESCRIPTION,
  [AML_ADDRESS_RISK_TOOL]: AML_ADDRESS_RISK_DESCRIPTION,
  [AML_TOKEN_RISK_TOOL]: AML_TOKEN_RISK_DESCRIPTION,
  [AML_TRANSACTION_RISK_TOOL]: AML_TRANSACTION_RISK_DESCRIPTION,
  [SUBNET_TOOL]: SUBNET_DESCRIPTION,
  [WALLET_TRADES_TOOL]: WALLET_TRADES_DESCRIPTION,
  [TRADE_VOLUME_ORIGIN_TOOL]: TRADE_VOLUME_ORIGIN_DESCRIPTION,
  [AML_MONEY_TRAIL_TOOL]: AML_MONEY_TRAIL_DESCRIPTION,
  [AML_EXPOSURE_TOOL]: AML_EXPOSURE_DESCRIPTION,
  [AML_TOP_COUNTERPARTIES_TOOL]: AML_TOP_COUNTERPARTIES_DESCRIPTION,
  [AML_BRIDGE_TOP_WALLETS_TOOL]: AML_BRIDGE_TOP_WALLETS_DESCRIPTION,
  [TRADE_SMART_FLOW_TOOL]: TRADE_SMART_FLOW_DESCRIPTION,
  [TRADE_WALLET_RECORD_TOOL]: TRADE_WALLET_RECORD_DESCRIPTION,
  [TRADE_TOKEN_SMART_MONEY_TOOL]: TRADE_TOKEN_SMART_MONEY_DESCRIPTION,
  account_usage_status: "Check personal, network and shared free units after HTTP 402. In free_tier, global_full names a shared limit (units, calls or slots), even if personal units remain.",
  account_subscription_status: META_SUBSCRIPTION_STATUS_DESCRIPTION,
  meta_help: 'Show a short guide to Chain Insights tools and workflow.',
  meta_rules:
    'Return the Chain Insights rules: how to write graph_query and graph_query_batch reads that are served, how to name columns so the answer is drawn as a graph, a time series or a table, and how to write the answer. Call it once per chat, before the first graph query, when the chain-insights-cypher skill is not loaded. Takes no arguments: send {}.',
  account_wallet_balance:
    'Show the local Chain Insights payment wallet address, payment network, token, and amount.',
  graph_query: `${TOOL_RULES_FIRST} ${NETWORK_GUIDANCE} ${SUBNET_ROUTE} Run a read-only GQL/Cypher query through the Chain Insights graph endpoint. ${GRAPH_LAYERS_TEXT} ${FLOW_GAP_TOOL_GUIDANCE} ${GRAPH_QUERY_DEX_DOOR_SENTENCE} ${GRAPH_QUERY_CEX_DOOR_SENTENCE} ${GRAPH_QUERY_TOKEN_DOOR_SENTENCE} ${GRAPH_QUERY_CONTRACT_READ_SENTENCE} ${GRAPH_QUERY_ROLE_MARKS_SENTENCE} ${GRAPH_QUERY_JUDGEMENT_MARKS_SENTENCE} ${GRAPH_QUERY_BEHAVIOUR_SENTENCE} ${levelLines().join(' ')} ${ROUTING_NOT_SERVED} Preserve full addresses exactly, and write every address in full, all 42 EVM or 48 case-sensitive Bittensor characters, in your answer: never shorten one with ... or ….`,
  graph_query_batch: `${TOOL_RULES_FIRST} ${NETWORK_GUIDANCE} ${SUBNET_ROUTE} Run multiple read-only GQL/Cypher queries through the Chain Insights graph endpoint in one paid batch. Prefer this for related topology/facts reads. ${FLOW_GAP_TOOL_GUIDANCE} For a time series across days, send one USE facts total per day with the query id set to the day, "YYYY-MM-DD": the view joins them into one series. ${GRAPH_QUERY_CONTRACT_READ_SENTENCE} Write every address in full in your answer, all 42 EVM or 48 case-sensitive Bittensor characters.`,
}
// Titles for proxied tools whose graph endpoint definition carries none.
const KNOWN_PUBLIC_TOOL_TITLES: Record<string, string> = {
  graph_query: 'Graph Query',
  graph_query_batch: 'Graph Query Batch',
}
const FALLBACK_GRAPH_PRIMITIVE_TOOL_NAMES = ['graph_query', 'graph_query_batch'] as const
// How long the proxy keeps a lane's graph shape (meta_evm_dex_lookup's first reads,
// the deployer screen's funder read and a graph_expand node click).
const LINK_SHAPE_TTL_MS = 10 * 60 * 1000

type ToolInputShape = Record<string, z.ZodTypeAny>
type ToolHandler = (args: unknown, extra?: unknown) => Promise<unknown> | unknown
type ToolRegistrationConfig = Parameters<McpServer['registerTool']>[1]
type ToolCallInput = { name: string; arguments?: Record<string, unknown> }
type RemoteToolCaller = {
  callTool: Client['callTool']
}
const NETWORK_DESCRIPTION =
  'Network to query. Use the identifier from meta_network_capabilities. Use ethereum for Ethereum mainnet, robinhood for Robinhood Chain or bittensor for Bittensor. Never infer the network from the address.'
const NETWORK_SCHEMA = z.string().min(1).describe(NETWORK_DESCRIPTION)

const EMPTY_INPUT_SCHEMA = z.strictObject({})
const REMOTE_GRAPH_TOOL_REQUEST_TIMEOUT_MS = 15 * 60 * 1000

// What the Chain Insights view draws from a graph_query answer, told by column
// name. The same rules are in skills/chain-insights-cypher/SKILL.md.
export const PICTURE_RULES = [
  'Pictures: hosts that draw views, such as Claude Desktop and the Codex app, draw a graph_query answer from its column names. No other tool is needed. Choose the picture by the question: who sent to whom, flows and routes are a graph; how something changed over time is a time series; a list, a lookup or the details of one thing is a table.',
  `- Rows with from_address and to_address columns draw a graph of at most 5,000 addresses. Optional columns: ${GRAPH_OPTIONAL_COLUMNS.join(', ')}. A recipe that draws a graph returns all of them; a column it leaves out shows as Unavailable in the drawn link. Example: USE topology MATCH (a:Address {address: $addr})-[f:FLOWED_TO]->(b:Address) WHERE NOT a:Pool RETURN ${flowsRecipeReturn('a', 'b')} ORDER BY f.last_seen_timestamp DESC LIMIT 25`,
  '- Rows with a day, date, hour, week, month or *_timestamp column, number columns, no address in any value and at least 3 distinct times draw a time series. Within one day, the transfers of a known pair: USE facts MATCH (a:Address {address: $from})-[t:TRANSFER]->(b:Address {address: $to}) WHERE t.block_date = "YYYY-MM-DD" RETURN t.block_timestamp AS block_timestamp, t.amount_usd AS amount_usd LIMIT 200',
  '- Across days: facts reads one day at a time, so send graph_query_batch with one query per day (3 to 20 days), each query id the day as "YYYY-MM-DD", each returning one total row: USE facts MATCH (a:Address {address: $from})-[t:TRANSFER]->(b:Address {address: $to}) WHERE t.block_date = "YYYY-MM-DD" RETURN count(t) AS tx_count, sum(t.amount_usd) AS amount_usd_sum. The view joins the days into one time series. Do not group by day or name several days in one read: both are refused.',
  '- The balance of one address over time is a USE chain read, never topology or facts. a.balance is the native coin, ETH, in wei (10^18 wei is one ETH), as decimal text; no layer serves a token balance. A batch holds at most chain_admission.batch_max chain reads, so one chart holds at least 3 points and at most that many: days spread over the user\'s window, or with no window one day a week back from today, today last. First read the head: USE chain MATCH (h:Head) RETURN h.block_height, h.block_timestamp (H and T). Then read one block near the oldest day, guessed at H minus 864000 blocks a day: USE chain MATCH (b:Block {block_height: N}) RETURN b.block_height, b.block_timestamp (h0 and T0). Blocks per day B = (H - h0) x 86400000 / (T - T0). The block of a day is H - (T - E) x B / 86400000, where E is the last millisecond of that UTC day. Then send one graph_query_batch, each query id the day as "YYYY-MM-DD", each returning only the balance: USE chain MATCH (a:Address {address: $addr, at_block: N}) RETURN a.balance. For today, or a block nearer the head than chain_admission.at_block_min_depth, leave at_block out. The view joins the days into one time series. Answer in ETH and say only ETH is shown.',
  '- Any other rows draw a table.',
  '- The host draws the picture from the answer itself. Do not draw it again with another tool, such as a visualize or widget tool: the user would see the same answer drawn twice.',
  "- Every drawn answer carries view_url, a page on the user's own PC. When the user asks to see the graph bigger, in a window, or full screen, or says the Open in browser button did nothing: if this host has a browser tool (Claude Desktop: the Claude_Browser navigate tool), open view_url there; otherwise give the user the view_url link as a plain link. Claude Desktop opens no local link from the button itself, only from its browser tool.",
].join('\n')

// The same rule in one sentence, for meta_help.
const PREPAID_HELP_LINE =
  '- Prepaid credit: only the user can run `cia wallet create`, `cia wallet restore`, `cia wallet backup` or `cia credits buy`. No MCP tool can buy credit, and none ever will. Never ask for private keys or backups. The local wallet is unencrypted. Use `cia credits status` for the credit and any payment that is not final yet. Never retry a payment and never switch to USDC by yourself.'

const PICTURE_HELP_LINE =
  'In hosts that draw views, a graph_query answer with from_address and to_address columns draws a graph, a day or time column with numbers draws a time series (across days: a graph_query_batch of one-day totals, each query id the day; the balance of one address over time: a graph_query_batch of USE chain Address reads at_block the end of each day, each query id the day), and any other rows draw a table.'

// Hosts that read skills from local files (Claude Code, Codex) load the
// chain-insights-cypher skill that setup copies and the proxy keeps current.
// Claude Desktop chat reads skills only from the user's claude.ai account, so
// the proxy serves the same text through meta_rules: no upload, and always the
// version of the installed package.
const RULES_FIRST =
  'Rules first: if the chain-insights-cypher skill is not loaded in this chat, call meta_rules once (send {}) before the first graph_query or graph_query_batch, and follow what it returns. When the skill is loaded, do not call meta_rules.'

// What every reply to the user follows. First in the instructions, so a host
// that keeps only their start still has them; the skill says the same.
const ANSWER_RULES = [
  'Answer rules, for every reply to the user:',
  '1. Write every address in full: 0x plus 40 hex characters, 42 in all, or the full Bittensor key of 48 characters with its case as written, in sentences, lists, tables and summaries. Never shorten one with ... or …, not even a repeat mention of an address named earlier. The drawn picture may shorten its labels; your text never does. A table column that needs a short label names the thing (Pair A, Wallet Y) and the full address is listed above the table.',
  '2. Do not print the query, its USE line, its LIMIT, the epoch numbers you computed, or a Ref: line, unless the user asks how a number was found. Write a time from the <column>_utc twin the answer carries, never by converting milliseconds by head; the twin is in the reply only, so ask the query for the _timestamp column. Say what a value means in plain words and never print a column name such as is_contract, delegated_to or nonce in the answer.',
  '3. Tokens are not dollars: a transfer moves tokens worth an amount at the day price. Say "tokens worth about 183 USD on 2026-10-06", never "sent 183 USD". Write the unit as USD after the number, never a $ sign; head a table column "Tokens worth (USD)".',
  '4. For aml_money_trail, show the full ASCII payment trail when explicitly requested. For other tools, never draw a graph or a chart in text, ASCII or Mermaid: the host draws the picture from the columns. Write a short answer beside it, and never promise a picture: in a host that draws nothing, such as Claude Code or a terminal, the text answer carries everything.',
].join('\n')

const CHAIN_INSIGHTS_WORKFLOW = [
  'Workflow:',
  '1. Do not call investigation tools until required arguments are known. Network is required; use meta_network_capabilities to check supported networks and available tools, or ask the user if missing.',
  `2. Use the matching risk tool for wallet, transaction or token checks. ${RISK_V3_READING} Use graph_query(_batch) for other questions about addresses, money flow and transactions.`,
  '3. Preserve tool summaries and structured facts as returned. Keep full blockchain addresses intact.',
].join('\n')

const GRAPH_SCHEMA_HINTS = [
  'Graph query hints:',
  '- Use meta_schema on bittensor for active subnet generations, TRADED_ALPHA, SWAPPED_STAKE_TO and SANDWICHED. Subnet reads have their own time limits. Use the following EVM recipes on Robinhood Chain or Ethereum when the selected layer is ready.',
  ...routingHintLines(),
  '- Coverage is per kind of data. coverage.complete_through_block is the floor of USE facts: below it every raw relationship is indexed. graph_progress.complete_through_block is the floor of USE topology, and graph_progress.layers gives each link kind its own height. An empty answer above the floor may mean not indexed yet, not absent on chain. An absent chain_tip_block means the indexers are catching up: read freshness.max_data_age_seconds for the lag.',
  "- The graph is address-grain. The only topology money node label is Address, keyed by the raw chain-native H160 address on EVM networks, for example 0x1874a43d7c6d888f9eda3d22a3a49704e3cadb24. There is no separate identity key. network is the query's network on every node and relationship, never stored, except on :Chain, where it names the remote chain.",
  '- An Address carries a kind from chain facts. topology carries :Account or :Contract as a second label on an Address (:Contract:SmartAccount for a contract wallet), with is_contract kept beside :Contract, and an address that only received has none. facts serves no kind: a facts read that names :Account, or :Contract at an end of a relationship, is refused, so ask USE topology or USE chain. One Contract node read by its address is another read, see One contract by its address below. chain Address returns is_contract, nonce and delegated_to at the newest block, or at the block named by at_block. block_timestamp is epoch milliseconds on every layer.',
  '- Address nodes carry address, network, labels, and the role flags is_exchange, is_malicious, is_victim and is_issuer_frozen. (:Address)-[:LINKED]-(:Address) is an undirected ownership-overlay edge (basis derived/associated, plus confidence, source_event, declared_owner, owner_state) asserting the two addresses are controlled by the same actor. LINKED is served on the topology graph only. Enumerate LINKED neighbors with MATCH (a:Address {address: $addr})-[l:LINKED]-(b:Address) RETURN b.address, b.network, l.basis, l.confidence LIMIT 25.',
  '- Labels hold role words, never a claim code: Exchange (plus the exchange name), Malicious (plus the entity name of a sanctions listing), Victim and IssuerFrozen (plus the token symbol). Each role is also a node label and a flag on the Address: :Exchange and is_exchange follow the exchange label, :Malicious and is_malicious a malicious case, :Victim and is_victim a victim case, :IssuerFrozen and is_issuer_frozen the issuer_frozen label: an issuer froze this wallet; the token in labels says which. Each flag is present only when true and absent otherwise, never false: test IS NOT NULL or IS NULL, not = false. A withdrawn label removes its node label and its flag. Why a judgement mark is there sits in a sorted claims list on the node, written by the labels layer: malicious_claims on :Malicious, victim_claims on :Victim, and suspect_labels, with no mark, for a warning or a record that accuses nobody. Every judged address also carries categories (malicious, suspect, victim) and case_judgements, one category|type|role|case entry per case: the type is the kind of case (fake-token, poisoning, inbound-impersonation, phantom-transfer, permission-abuse, approval-drainer, sanctioned), the role what the address did (scammer, deployer, mule and others). A sanctions listing is a case of type sanctioned, and its malicious_claims holds the name of the listed entity. A mule received the accused\'s money along the walk and carries no claim, only its case. A card of version 5 also carries malicious_labels, one malicious_kind|level|labeler|case|uncertain_points|path_certainty|shown_level|value entry per malicious label and case: the kind (theft, sanctioned, drain, deception, mev, pool_obfuscation, dust_farm) sets how bad it is, so a sandwich trader (mev) reads medium and a dust_farm sender of worthless dust reads low, a nuisance sender and never a thief; the trail fields are filled only for a label reached along a money trail, and shown_level is its level after the points the trace could not see through. malicious_claims: FAKE_TOKEN (a fake-token scam: a token that copies a listed token and was sent to holders of the real token, or used as poisoning bait), FAKE_TOKEN_DEPLOYER (the sender of the transaction that created it, even through a factory), FAKE_TOKEN_LP (the wallet that seeded its pool and pulled the liquidity after the buyers paid), FAKE_TOKEN_MASS_SENDER (the signer of the transactions that sent a fake token to many wallets), ADDRESS_POISONING (a look-alike address that sent worthless dust so the target copies it), INBOUND_IMPERSONATION (a look-alike that paid the target to get into its history), PHANTOM_TRANSFER, PHANTOM_TRANSFER_EMITTER and PHANTOM_ENTRYPOINT (a contract that writes fake transfer events claiming a transfer that never happened), SWEEPER_DELEGATE and SWEEP_BENEFICIARY (an EIP-7702 delegate that empties accounts, and where the funds go), APPROVAL_DRAINER (a spender that moved the tokens of at least three owners with their approval or Permit2 within 72 hours of the grant and paid nothing back). victim_claims: VICTIM (lost money to a scam the evidence walk traced: it paid the accused, was swept or was drained after the attempt; receiving a fake token or dust is never a victim). suspect_labels: FAKE_TOKEN (a copied name: a token that copies the name of a listed token, a record that accuses nobody, with no :Malicious and no is_malicious, never called a scam), FAKE_TOKEN_LP (it opened a pool for such a token, no buyer proven to have lost money there), MIXER_WITHDRAWER (it took money out of a mixer pool, a warning and not a theft). A risk question is answered from the marks and claims; a flow question gets no risk screen. Ask by mark, MATCH (a:Malicious) WHERE \"FAKE_TOKEN\" IN a.malicious_claims RETURN a.address AS address, a.malicious_claims AS malicious_claims LIMIT 25, or for sanctioned addresses MATCH (a:Malicious) WHERE any(j IN a.case_judgements WHERE j STARTS WITH \"malicious|sanctioned|\") RETURN a.address AS address, a.malicious_claims AS malicious_claims LIMIT 25, or anchor on the address. A fake-token list asks both lists and keeps them apart: the scams above, then the copied names, MATCH (a:Token) WHERE \"FAKE_TOKEN\" IN a.suspect_labels RETURN a.address AS address, a.suspect_labels AS suspect_labels LIMIT 25. The mark is the anchor and a WHERE on its own properties is allowed; a WHERE with no mark and no address is refused. The graph holds no link from an accused address to its victims, so answer per address. Say what a claim means in plain words, such as "a fake-token scam" or "it lost money to a scam", never the list name or the code. An older card (card_version below 4) wrote :Scam (is_scam), :Poisoned and :Sanctioned (is_sanctioned) with risk_claims, :Targeted with protection_claims and :OnMoneyTrail with traced_claims; the served graph holds none of them, so never ask by them.',
  BEHAVIOUR_HINT,
  '- Address nodes carry base activity rollups: degree_in/degree_out/degree_total (distinct counterparty addresses), tx_in_count/tx_out_count/tx_total_count, total_in_usd/total_out_usd/total_volume_usd, net_flow_usd (in minus out; positive = net receiver) — all computed from external flows only; on a lane whose money family lists ROUTED_TO they count funds between addresses (FLOWED_TO) only, not swaps, so what an address got from a swap is on its ROUTED_TO links (bought_usd_sum), and a pool, a pool manager or a bonding curve has none of these totals there: its trade is the sum of its SWAPPED links (sold_usd, swap_count) — and first_activity_timestamp/last_activity_timestamp/activity_span_days, which include all flows (self-loops included). FLOWED_TO edges carry exactly tx_count, amount_usd_sum (total money flow, token and native value merged), first_seen_timestamp, last_seen_timestamp. Lifetime aggregates are the only serving window. Averages are computed inline (amount_usd_sum / toFloat(tx_count)). tx_count counts token and native transfers plus internal native transfers (a contract sending ETH during a call), and amount_usd_sum prices them all. USE facts TRANSFER lists all three, so the rows of a pair are the transfers its link counts, up to the height the link was built to. A link covers all time and a USE facts read covers one day: read the transfers of a pair one day at a time. A transaction anchor of a pair resolves through USE facts, on the UTC day of the first_seen_timestamp or last_seen_timestamp of the link: MATCH (a:Address {address: $from})-[t:TRANSFER]->(b:Address {address: $to}) WHERE t.block_date = "YYYY-MM-DD" RETURN t.tx_id, t.block_timestamp LIMIT 1.',
  '- For actor-level exposure (AC11), UNION FLOWED_TO and SWAPPED reachability over one visible LINKED hop instead of expanding through the LINKED edge itself: MATCH (a:Address {address: $addr})-[:LINKED]-(owned:Address)-[r:FLOWED_TO|SWAPPED]-(b:Address) WHERE NOT a:Pool AND NOT a:Protocol AND NOT a:System AND NOT a.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"] AND NOT owned:Pool AND NOT owned:Protocol AND NOT owned:System AND NOT owned.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"] AND owned.address <> b.address AND a.address <> b.address RETURN owned.address, b.address, type(r), coalesce(r.amount_usd_sum, r.bought_usd) LIMIT 50.',
  '- Labels and per-label risk live on the address node: the labels array plus three parallel lists, label_risk_labels, label_risk_levels and label_risk_updated_timestamps, where entry i of each list is one label row. A missing risk_score is no verdict, never low risk. When risk_peak_day is present, risk_score and risk_level are the highest risk the model ever saw for the address, set on that day (a risk once seen does not fade), and risk_current_score, risk_current_level and risk_current_day are the newest window beside it; with no risk_peak_day they are the newest reading and carry no day. USE facts serves bounded single-event rows (TRANSFER, SWAP, LIQUIDITY_ADD, LIQUIDITY_REMOVE and BRIDGE_CROSSING edges) and one Contract by its address; lifetime address metrics (degrees, totals, activity window) are node properties on USE topology.',
  '- (from:Address)-[t:TRANSFER]->(to:Address) on USE facts returns individual transfer rows, not aggregates, with properties amount, amount_usd, asset_symbol, asset_contract, tx_id, block_height, block_timestamp, event_index, edge_index, kind, price_usd, and price_missing. Every TRANSFER row has a kind: token, native or internal. An internal row is ETH a contract sends while it runs a call, such as the ETH leg of a wrap. Add t.kind = "internal" to the pair and the day to read only the internal rows. A facts read names an address pair with one day, whether it is a TRANSFER row-select or a count()/sum() aggregate: both endpoint addresses as {address: "..."} on from and to, with WHERE t.block_date = "YYYY-MM-DD". A transaction is read on USE chain by its tx_id, not on facts. t.block_timestamp bounds in epoch milliseconds may narrow the day to a time window. One address, a day alone, a window of days, a block range or a bare LIMIT is not enough. A facts read holds at most 200 rows in a reply, has one relationship and no hop, and takes no ORDER BY: sort the page yourself.',
  '- Facts graph labels include Address and Contract; the TRANSFER, SWAP, LIQUIDITY_ADD, LIQUIDITY_REMOVE and BRIDGE_CROSSING relationships each connect two Address nodes, and a Contract is read alone, by its address. Facts address keys match topology address values exactly.',
  CONTRACT_READ_HINT,
  '- Topology relationships include FLOWED_TO, SWAPPED, OPERATED_BY, LINKED, and RISK_PROXIMITY between Address nodes, ADDED_LIQUIDITY and REMOVED_LIQUIDITY to and from Pool nodes, and BRIDGED to and from Chain nodes.',
  "- (:Address)-[:OPERATED_BY]->(:Address) is the directed owner-to-operator edge: the transaction sender that moved the owner's tokens (ERC-20/721), or the event operator (ERC-1155); not the approved spender. Aggregate properties: tx_count, amount_usd_sum, first_seen_timestamp, last_seen_timestamp, and optional token_standard (ERC20/ERC721/ERC1155; absent when the pair is mixed-standard). Valuation fields: valuation_tracked_count, valued_count and the reason counters missing_valuation_price_count, unknown_quantity_count, unrepresentable_quantity_count and usd_range_count. valuation_complete is true when valued_count equals valuation_tracked_count, valuation_coverage_ratio is valued_count divided by valuation_tracked_count, and amount_usd_sum counts a transfer with no USD value as 0, so it is a floor unless valuation_complete is true. One edge per owner/operator pair; direct transfers with no operator create none; an owner never operates for itself. Topology-only, and a topology fact — not a risk label. Probe: MATCH (owner:Address)-[operation:OPERATED_BY]->(operator:Address {address: $addr}) RETURN owner.address AS owner, operation.tx_count AS tx_count ORDER BY operation.tx_count DESC LIMIT 10.",
  '- FLOWED_TO properties are tx_count, amount_usd_sum, first_seen_timestamp, last_seen_timestamp. pair_key and synced_through_height are internal sync bookkeeping, not to be queried. synced_through_height is also on the other summed links (SWAPPED, OPERATED_BY, ADDED_LIQUIDITY, REMOVED_LIQUIDITY, BRIDGED, APPROVED, SPONSORED, BUNDLED, SIGNED_FOR) and pair_key on SWAPPED, ADDED_LIQUIDITY, REMOVED_LIQUIDITY and BRIDGED: bookkeeping there too. Tx ids of every transfer, internal ones included, come from USE facts TRANSFER. Averages come from inline arithmetic. FLOWED_TO into and out of pools is kept; the pool trace rule below governs a trace that reaches one.',
  '- Swaps, liquidity and bridges on USE topology are lifetime totals per pair; single events are USE facts rows. (:Address)-[:SWAPPED]->(:Address) joins a swap payer to a different recipient, one edge per payer, recipient, sold_asset and bought_asset, with swap_count, sold_amount_raw, bought_amount_raw, sold_usd, bought_usd, pools, families, strength, first_seen_height and last_seen_height. sold_usd and bought_usd sum the routes on the edge at the day price: a route side with no price adds 0, so 0 can mean no price. Do not read 0 as worth nothing. The USE facts SWAP row says which side had no price (sold_price_missing, bought_price_missing). strength is swap (the whole route is proven: payer, recipient, assets, exact raw amounts and conservation) or swap_like (the shape is a swap but the pool code is not proven). Today no route is swap: the swap reader reads transaction receipts only, with no execution trace, so every served route is swap_like, with reason unknown_pool_code and families unknown. A Uniswap V2 or V3 swap reads this way, and unknown does not mean the protocol is unsupported. A filter on strength = "swap" or on a known family matches nothing. A route that could not be paired (swap_unsplit) is never served: it has no payer, recipient or pool, makes no SWAPPED edge and no SWAP row, and exists in the warehouse only. Every Uniswap v4 swap is swap_unsplit today, by design, so v4 swaps are hidden. A self swap makes no edge, and a missing SWAPPED edge is not proof that no swap happened. Swap attribution is read from SWAPPED, the aggregate (strength, pools, families), or from the USE facts SWAP row, one route. FLOWED_TO carries value only.',
  "- Pool is a second label on an Address: a pool contract the DEX indexer knows, traded or not (a bonding curve or an empty pair is a Pool too; a singleton pool manager never is). Once there is liquidity, it also carries liquidity_added_usd, liquidity_removed_usd, liquidity_net_usd, provider_count and receiver_count; a pool known only to the DEX indexer has none of them. (:Address)-[:ADDED_LIQUIDITY]->(:Pool) and (:Pool)-[:REMOVED_LIQUIDITY]->(:Address) join named providers and receivers to the pool, one link per party, pool and asset, with asset (the token contract in full, or NATIVE for the coin), event_count, amount_raw_sum (the exact total of that asset in base units, as text), usd, unpriced_count, first_seen_height and last_seen_height; REMOVED_LIQUIDITY adds fees_raw_sum (exact, that asset only), receiver_added_usd (USD the receiver itself added to the same pool, over every asset) and receiver_provided. asset_key is bookkeeping, never named in a query. A party with two assets in one pool has two links: sum usd over them for the pool total, and take receiver_added_usd once, as max(). A receiver's profit from a pool is that sum minus receiver_added_usd: receiver_provided false is a drain by a stranger, true with a large profit is the creator's rug pull.",
  '- Token and NFT are second labels on an Address that mark a token contract: Token for every ERC20, ERC721, ERC1155 and ERC6909 contract the asset scan knows, NFT for the ERC721 and ERC1155 ones, and token_standard on the node says which. A token name from an explorer gives Token, not Protocol. They are marks, not stops: the pool trace rule and the guards below do not change.',
  '- (:Address)-[:BRIDGED]->(:Chain) is outbound bridge use and (:Chain)-[:BRIDGED]->(:Address) inbound, one link per address, Chain node, direction, event kind and asset, with kind, asset (the token contract in full, NATIVE for the coin, or UNKNOWN when the bridge named no local contract), events, amount_raw_sum (the exact total of that kind and asset in base units, as text), first_height, last_height and last_bridge_event_id. asset_key is bookkeeping, never named in a query. There is no kinds list and no totals_raw map: an address that used two kinds or two assets has one link for each. A Chain node (network, address) is the remote bridge endpoint, never an Address, so no FLOWED_TO walk passes through it.',
  '- Pool trace rule, for every trace: 1. Enter a `:Pool` on any edge. 2. Leave a `:Pool` only on `REMOVED_LIQUIDITY`, to the address the liquidity was paid to. 3. Never leave a `:Pool` on `FLOWED_TO`. 4. Across a swap, follow `SWAPPED` from payer to recipient, between two different addresses. Do not walk through the pool. Rug-pull probe: MATCH (victim:Address {address: $addr})-[paid:FLOWED_TO]->(pool:Pool)-[removal:REMOVED_LIQUIDITY]->(receiver:Address) WHERE NOT victim:Pool AND NOT victim:Protocol AND NOT victim:System AND NOT victim.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"] AND receiver.address <> victim.address RETURN pool.address AS pool_address, receiver.address AS receiver_address, sum(removal.usd) AS removed_usd, max(removal.receiver_added_usd) AS receiver_added_usd, max(removal.receiver_provided) AS receiver_provided LIMIT 25.',
  '- USE facts serves the single events. (payer:Address)-[s:SWAP]->(recipient:Address) is one row per swap route, self swaps included, with strength, reason, route_id and the sold_ and bought_ asset, amount and usd columns. (provider:Address)-[:LIQUIDITY_ADD]->(pool:Address) and (pool:Address)-[:LIQUIDITY_REMOVE]->(receiver:Address) are one row per liquidity event, with party_state and evidence_state. (sender:Address)-[c:BRIDGE_CROSSING]->(recipient:Address) is one row per bridge event. SWAP, LIQUIDITY_* and BRIDGE_CROSSING take the same rule as TRANSFER: an address pair with one day. USD comes from the daily price services, never from a swap: with no price, USD is empty and the matching price_missing column is true (price_missing on TRANSFER, sold_price_missing and bought_price_missing on SWAP, amount0_price_missing and amount1_price_missing on LIQUIDITY_*). block_timestamp on TRANSFER, SWAP and LIQUIDITY_* rows is epoch milliseconds, in filters and in results; BRIDGE_CROSSING has none.',
  '- A USE facts SWAP row carries no route: it has no pools and no families column. A read that names one of them, to return it, to filter on it or to order by it, is refused. The route of a swap stays a topology question. For the pools of the swaps of an address, read SWAPPED.pools and SWAPPED.families on USE topology, anchored on the payer or the recipient. SWAPPED has one link per payer, recipient, sold asset and bought asset, so its pools cover every route on the link, not one route.',
  '- Traversal rule: for BFS, fixed-hop fallback, shortest-path, or manual FLOWED_TO traversal, exchange hot wallets are terminal endpoints only, and so are exchange deposits: every Exchange address (is_exchange set; exchange_role says deposit, hot_wallet, cold_wallet or withdrawal) ends a walk. Do not expand from or through exchange nodes, or count them as suspect or intermediate candidates; filter every non-terminal node with is_exchange IS NULL, and in a quantified walk add NOT via:Exchange to every address in its middle. When a walk ends at a deposit, its SWEPT link names the hot wallet it was swept into: call aml_exchange_deposit_check with the deposit and name the exchange. is_exchange is absent unless true, so a labelled node with no is_exchange is walked through, and is_malicious and is_victim do not end a walk. At a Pool, follow the pool trace rule above.',
  '- Pool guard: a trace walks FLOWED_TO and SWAPPED, so it crosses a swap from payer to recipient without passing through the pool. A walk may end at a Pool, but never starts at one or passes through one: its start and every address in its middle stay off a Pool. A walk of two or more hops also never starts at or passes through a Protocol contract or a System address. System is the kind of the mint and burn addresses 0x0000000000000000000000000000000000000000 and 0x000000000000000000000000000000000000dead; Protocol is shared infrastructure such as a PoolManager, a router or a bridge (the PoolManager 0x8366a39cc670b4001a1121b8f6a443a643e40951 is one, and it is no Pool). Each links millions of unrelated wallets, so a route through one connects nothing. Its start and every address in its middle carry NOT x:Pool AND NOT x:Protocol AND NOT x:System AND NOT x.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"], each its own AND term, never inside an OR. The graph does not write the System kind yet, so keep the address test too; it becomes redundant once System is written. A one-hop read of such an address needs no guard. A fixed-hop walk adds these terms for src and mid in its WHERE. A quantified or shortest-path walk puts the guards inside the path pattern, on the start and on up to 4 guarded hops before one last hop: MATCH p = SHORTEST 1 (a:Address {address: $from} WHERE NOT a:Pool AND NOT a:Protocol AND NOT a:System AND NOT a.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"]) (()-[:FLOWED_TO|SWAPPED]-(via:Address) WHERE NOT via:Pool AND NOT via:Protocol AND NOT via:System AND NOT via.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"] AND NOT via:Exchange){0,4} ()-[:FLOWED_TO|SWAPPED]-(b:Address {address: $to}) RETURN [n IN nodes(p) | n.address] AS route LIMIT 5. ANY SHORTEST takes the same pattern. A route search asks for one path. An open target from one address: MATCH SHORTEST 1 (a:Address {address: $addr} WHERE NOT a:Pool AND NOT a:Protocol AND NOT a:System AND NOT a.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"]) (()-[:FLOWED_TO|SWAPPED]-(via:Address) WHERE NOT via:Pool AND NOT via:Protocol AND NOT via:System AND NOT via.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"] AND NOT via:Exchange){0,4} ()-[:FLOWED_TO|SWAPPED]-(b:Address) RETURN b.address LIMIT 50. Use these shapes as written, changing only the addresses and the RETURN. A WHERE placed after a SHORTEST pattern runs after the shortest route is chosen, so it drops a route that crosses a pool or a system address instead of finding the route that avoids it.',
  '- Call meta_schema {network} first when you need field names. Ethereum reads live. Other networks are cached for 24 hours. The two discovery reads below are the fallback.',
  '- Start schema discovery with endpoint-safe property reads: MATCH (n:Address) RETURN n.address AS address, n.network AS network, n.labels AS labels, n.last_activity_timestamp AS last_activity_timestamp LIMIT 20',
  '- Relationship discovery: MATCH (:Address)-[r:FLOWED_TO]->(:Address) RETURN r.amount_usd_sum AS amount_usd_sum, r.tx_count AS tx_count LIMIT 20',
  "- Anchor every topology read that filters on a link property: put an address in its pattern. Without one, a read starts from every link of the type it names, and you should not count on the filter to narrow that: WHERE x.strength = 'swap' on SWAPPED checks every SWAPPED link, LIMIT stops the read only after enough rows match, and a filter that matches few or none can run to the 60 s topology limit and fail with query_timeout. Example: MATCH (a:Address {address: $addr})-[x:SWAPPED]->(b:Address) WHERE x.swap_count >= 2 RETURN b.address, x.swap_count LIMIT 25. Pick an address with few links: degree_out and degree_in are a rough guide, because they count neighbours, not links, and an address with hundreds of thousands of neighbours can fail the same way. Discovery probes with LIMIT and no filter stay valid. The queries of one batch share a 100 s budget; USE facts queries stop at 30 s.",
  '- graph_query uses the active Chain Insights graph endpoint. Select the graph with USE topology for topology (address/FLOWED_TO/OPERATED_BY/LINKED graph with SWAPPED, ADDED_LIQUIDITY, REMOVED_LIQUIDITY, BRIDGED, SWEPT and the Pool, Token, NFT and Exchange labels, unified recent+historical) and USE facts for bounded TRANSFER, SWAP, LIQUIDITY_ADD, LIQUIDITY_REMOVE and BRIDGE_CROSSING rows and enrichment and for one Contract by its address, and USE chain for one keyed lookup on the chain node: a transaction by tx_id, a block by block_height or block_hash, an address at one block, or the head. On topology, address is the node grain, not the topology name.',
  '- All graph_query calls are read-only. Never use CREATE, INSERT, MERGE, SET, DELETE, REMOVE, DROP, DETACH, ADD, CONNECT, DISCONNECT, ALTER, TRUNCATE, GRANT, or REVOKE.',
  '- Use USE facts graph patterns for fact and enrichment reads. Do not query internal table namespaces directly.',
].join('\n')

// The routing paragraph comes first: a host that keeps only the start of the
// instructions must still show where each kind of question goes.
const ROUTING_HEAD = routingHead()

const SERVER_INSTRUCTIONS = [
  'Chain Insights is an AML and graph-analysis MCP server for AI agents.',
  RULES_FIRST,
  ANSWER_RULES,
  CHAIN_INSIGHTS_WORKFLOW,
  SUBNET_ROUTE,
  ROUTING_HEAD,
  PICTURE_RULES,
  NETWORK_GUIDANCE,
  GRAPH_SCHEMA_HINTS,
  'Presentation rules: preserve tool summaries as returned; never truncate blockchain addresses or identity_resolution audit mappings.',
].join('\n\n')

const STATELESS_SERVER_INSTRUCTIONS = [
  'Chain Insights is running as a stateless AML proxy for a host application.',
  RULES_FIRST,
  ANSWER_RULES,
  'Use graph_query for a single read and graph_query_batch for related reads on one network.',
  SUBNET_ROUTE,
  ROUTING_HEAD,
  PICTURE_RULES,
  'Use account_wallet_balance to inspect the local payment wallet when payment setup is needed.',
  NETWORK_GUIDANCE,
  GRAPH_SCHEMA_HINTS,
  'Presentation rules: preserve tool summaries as returned; never truncate blockchain addresses or identity_resolution audit mappings.',
].join('\n\n')

// Exported so a test can prove, for EVERY public tool, that each declared
// schema argument also appears in PUBLIC_MCP_TOOL_ALLOWED_ARGS. An argument
// present here but missing there is silently stripped by
// normalizeRemoteToolArguments and the caller never learns their override was
// ignored — the failure mode that shipped with `time_scope`.
export function knownPublicToolInputSchema(toolName: string): ToolInputShape | null {
  switch (toolName) {
    case 'graph_query':
      return {
        query: z.string().min(1).optional().describe(`Read-only GQL/Cypher query. ${GRAPH_LAYERS_TEXT} Leave it out only with cursor.`),
        network: NETWORK_SCHEMA,
        cursor: z
          .string()
          .optional()
          .describe('The page.cursor of an earlier reply: reads its next rows from this machine, at no cost, with no query sent. A question about every row is a count or a sum instead.'),
      }
    case 'graph_query_batch':
      return {
        network: NETWORK_SCHEMA,
        queries: z
          .array(
            z.object({
              id: z.string().optional(),
              query: z.string().min(1).describe('Read-only GQL/Cypher query'),
            })
          )
          .min(1)
          .max(20),
        per_query_timeout_seconds: z.number().int().min(1).max(600).optional(),
      }
    default:
      return null
  }
}

function fallbackGraphPrimitiveTools(): McpTool[] {
  return FALLBACK_GRAPH_PRIMITIVE_TOOL_NAMES.map((name) => ({
    name,
    description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS[name],
  }))
}

/**
 * Local payment wallet address for the top-up views: null when no wallet file
 * exists, and an error when the file exists but cannot be read or its key is
 * public. Reads the address only, whatever payment method is selected;
 * nothing is signed or sent.
 */
async function localTopupWalletAddress(): Promise<string | null> {
  const { isWalletConfigured } = await import('../wallet/index.js')
  if (!(await isWalletConfigured())) return null
  const { getWalletAccount } = await import('../wallet/tools.js')
  const account = await getWalletAccount()
  if (account.keyIsPublic === true) {
    const { PUBLIC_KEY_WALLET_TEXT } = await import('../wallet/known-keys.js')
    throw new Error(PUBLIC_KEY_WALLET_TEXT)
  }
  return account.address
}

/** The local wallet address for an older server that still asks for it; null when none. */
async function localSubscriptionWalletAddress(): Promise<string | null> {
  try {
    const { getWalletAccount } = await import('../wallet/tools.js')
    return (await getWalletAccount()).address
  } catch {
    return null
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function redactLogValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactLogValue)
  if (!isRecord(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => {
      if (/token|secret|password|private.?key|authorization/i.test(key)) return [key, '[redacted]']
      return [key, redactLogValue(entry)]
    })
  )
}

function errorForLog(err: unknown): Record<string, unknown> {
  const error = err as Error
  return {
    name: error.name ?? 'Error',
    message: error.message ?? String(err),
  }
}

function sanitizeCypher(query: string): string {
  return query.replace(/\s+/g, ' ').trim()
}

function cypherLogPayload(tool: string, args: unknown): Record<string, unknown> | null {
  if (!isRecord(args)) return null
  if (tool === 'graph_query') {
    return {
      network: args.network,
      queries: [
        {
          id: tool,
          query: typeof args.query === 'string' ? sanitizeCypher(args.query) : args.query,
        },
      ],
    }
  }
  if (tool === 'graph_query_batch') {
    const queries = Array.isArray(args.queries) ? args.queries : []
    return {
      network: args.network,
      per_query_timeout_seconds: args.per_query_timeout_seconds,
      query_count: queries.length,
      queries: queries.map((entry, index) =>
        isRecord(entry)
          ? {
              id: typeof entry.id === 'string' ? entry.id : `q${index + 1}`,
              query: typeof entry.query === 'string' ? sanitizeCypher(entry.query) : entry.query,
            }
          : { id: `q${index + 1}`, query: entry }
      ),
    }
  }
  return null
}

function createMcpLogger(config: Pick<InvestigatorConfig, 'dataDir'>) {
  const disabled = process.env.CHAIN_INSIGHTS_MCP_LOG === '0'
  const filePath =
    process.env.CHAIN_INSIGHTS_MCP_LOG_PATH?.trim() ||
    path.join(config.dataDir, 'runtime', 'logs', 'mcp-proxy.jsonl')

  async function write(
    level: 'info' | 'error',
    event: string,
    fields: Record<string, unknown> = {}
  ): Promise<void> {
    if (disabled) return
    try {
      await mkdir(path.dirname(filePath), { recursive: true })
      await appendFile(
        filePath,
        JSON.stringify({
          ts: new Date().toISOString(),
          level,
          event,
          pid: process.pid,
          ...fields,
        }) + '\n',
        { mode: 0o600 }
      )
    } catch {
      // Logging must never break the stdio MCP server.
    }
  }

  return {
    filePath,
    info: (event: string, fields?: Record<string, unknown>) => write('info', event, fields),
    error: (event: string, fields?: Record<string, unknown>) => write('error', event, fields),
  }
}

/** The key paths of a reply sent as `output_invalid`, or null for any other reply. */
function outputInvalidPaths(result: unknown): string | null {
  const structured = isRecord(result) ? result.structuredContent : undefined
  const detail = isRecord(structured) ? structured.error_detail : undefined
  return isRecord(detail) && detail.code === 'output_invalid' && typeof detail.rule === 'string' ? detail.rule : null
}

/** A terminal receipt explains the missing result. It never becomes a row or a reason to run more queries. */
export function decideGammaToolReply(name: string, args: unknown, error: unknown) {
  if (!(error instanceof GammaError)) throw error
  const receipt = error instanceof GammaReceiptOnly ? error.receipt : undefined
  const input = isRecord(args) ? args : {}
  if (input.result_version === 3 && isVersionedRisk(name)) {
    const network = typeof input.network === 'string' && input.network.trim() ? input.network : null
    const terminal = versionedJudgement(name, network, null, null, {
      code: receipt ? 'gamma_receipt' : 'gamma_stopped', rule: 'gamma', fix: error.message,
    })
    return receipt ? { ...terminal, _meta: { gamma_receipt: receipt } } : terminal
  }
  const result = isInvestigationTool(name)
    ? toolReplyOf(settleReply(name, input, errorReply(name, input, {
        code: receipt ? 'gamma_receipt' : 'gamma_stopped',
        class: 'refused',
        rule: 'gamma',
        fix: error.message,
        example: '',
      }), []))
    : { isError: true, content: [{ type: 'text', text: error.message }] }
  return receipt ? { ...result, _meta: { gamma_receipt: receipt } } : result
}

/** Logs every tool call to the action log: start, end, a throw, and a reply sent as output_invalid. Exported for its test. */
export function installToolLogging(
  server: McpServer,
  logger: ReturnType<typeof createMcpLogger>,
  // The answer format sentence every investigation reply's hint carries, unless CIA_ANSWER_HINT=off.
  answerFormat: AnswerFormatSettings = { answer_hint: 'on', evidence_max: EVIDENCE_MAX_DEFAULT }
): void {
  const existingRegisterTool = server.registerTool
  const originalRegisterTool = existingRegisterTool.bind(server)
  const wrappedRegisterTool = ((
    name: string,
    config: ToolRegistrationConfig,
    handler: ToolHandler
  ) => {
    const wrapped: ToolHandler = async (args, extra) => {
      const startedAt = Date.now()
      await logger.info('tool.start', {
        tool: name,
        args: name === META_SESSION_CONTEXT_TOOL ? undefined : redactLogValue(args),
      })
      try {
        const answer = await withToolProgress(extra ?? args, () =>
          withGraphOperation(async () => handler(args, extra))
        )
          .catch((error) => decideGammaToolReply(name, args, error))
        const result = withAnswerFormat(answer, name, answerFormat)
        const isError = isRecord(result) && result.isError === true
        await logger.info('tool.end', {
          tool: name,
          duration_ms: Date.now() - startedAt,
          is_error: isError,
        })
        // A reply that failed its own schema: the tool and the key paths, never a value.
        const invalidPaths = outputInvalidPaths(result)
        if (invalidPaths !== null) await logger.error('tool.output_invalid', { tool: name, paths: invalidPaths })
        return result
      } catch (err) {
        await logger.error('tool.throw', {
          tool: name,
          duration_ms: Date.now() - startedAt,
          error: errorForLog(err),
        })
        throw err
      }
    }
    return originalRegisterTool(name, config, wrapped as never)
  }) as typeof server.registerTool
  Object.assign(wrappedRegisterTool, existingRegisterTool)
  server.registerTool = wrappedRegisterTool
}

function installRemoteCypherLogging(
  remoteClient: RemoteToolCaller,
  logger: ReturnType<typeof createMcpLogger>
): void {
  const existingCallTool = remoteClient.callTool
  const originalCallTool = existingCallTool.bind(remoteClient)
  const wrappedCallTool = (async (...args: Parameters<Client['callTool']>) => {
    const input = args[0] as ToolCallInput
    const queryPayload = cypherLogPayload(input.name, input.arguments)
    const toolArgs = input.arguments ?? {}
    const startedAt = Date.now()
    if (queryPayload) {
      await logger.info('topology.start', {
        tool: input.name,
        ...queryPayload,
      })
    }
    try {
      const result = await originalCallTool(...args)
      if (queryPayload) {
        await logger.info('topology.end', {
          tool: input.name,
          duration_ms: Date.now() - startedAt,
          is_error: isRecord(result) && result.isError === true,
        })
      }
      const { warnings, search_limits } = actionLogSignalsFromResult(result)
      await appendActionLog({
        timestamp: startedAt,
        tool: input.name,
        args: toolArgs,
        outcome: 'ok',
        duration_ms: Date.now() - startedAt,
        warnings,
        search_limits,
      })
      return result
    } catch (err) {
      if (queryPayload) {
        await logger.error('cypher.throw', {
          tool: input.name,
          duration_ms: Date.now() - startedAt,
          error: errorForLog(err),
        })
      }
      await appendActionLog({
        timestamp: startedAt,
        tool: input.name,
        args: toolArgs,
        outcome: 'error',
        duration_ms: Date.now() - startedAt,
        error: (err as Error).message,
      })
      throw err
    }
  }) as typeof remoteClient.callTool
  Object.assign(wrappedCallTool, existingCallTool)
  remoteClient.callTool = wrappedCallTool
}

function remoteToolRequestOptions(toolName: string): Parameters<Client['callTool']>[2] | undefined {
  if (toolName === 'graph_query' || toolName === 'graph_query_batch') {
    return {
      timeout: REMOTE_GRAPH_TOOL_REQUEST_TIMEOUT_MS,
      maxTotalTimeout: REMOTE_GRAPH_TOOL_REQUEST_TIMEOUT_MS,
    }
  }
  return undefined
}

function isBlankArgument(value: unknown): boolean {
  if (value === undefined || value === null) return true
  if (typeof value === 'string') return value.trim() === ''
  if (Array.isArray(value)) return value.length === 0 || value.every(isBlankArgument)
  return false
}

function normalizeRemoteToolArguments(toolName: string, args: unknown): Record<string, unknown> {
  const normalized = isRecord(args) ? { ...args } : {}
  if (!(toolName in PUBLIC_MCP_TOOL_REQUIRED_ARGS)) return normalized

  const allowedArgs = PUBLIC_MCP_TOOL_ALLOWED_ARGS[toolName]
  if (!allowedArgs) return normalized
  return Object.fromEntries(Object.entries(normalized).filter(([key]) => allowedArgs.includes(key)))
}

function validateKnownPublicToolArguments(
  toolName: string,
  args: Record<string, unknown>
): string | null {
  const requiredArgs = PUBLIC_MCP_TOOL_REQUIRED_ARGS[toolName]
  if (!requiredArgs) return null

  for (const argName of requiredArgs) {
    // A cursor read names a kept result: it sends no query.
    if (toolName === 'graph_query' && argName === 'query' && typeof args.cursor === 'string') continue
    if (isBlankArgument(args[argName])) {
      return `Missing required argument: ${argName}`
    }
  }

  return null
}

function claudeFacingToolDescription(tool: McpTool): string {
  const baseDescription = KNOWN_PUBLIC_TOOL_DESCRIPTIONS[tool.name] ?? tool.description ?? tool.name
  const requiredArgs = PUBLIC_MCP_TOOL_REQUIRED_ARGS[tool.name]
  if (!requiredArgs) return baseDescription
  return [
    baseDescription,
    '',
    `Required arguments: ${requiredArgs.join(', ')}.`,
    'If the user did not provide the network, ask for it before calling this tool. Do not guess a default network.',
  ].join('\n')
}

function knownPublicToolAnnotations(toolName: string): Record<string, boolean> | undefined {
  if (
    toolName === 'graph_query' ||
    toolName === 'graph_query_batch' ||
    toolName.startsWith('aml_')
  ) {
    return {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    }
  }
  return undefined
}

type RemoteToolResult = {
  content?: ContentBlock[]
  structuredContent?: Record<string, unknown>
  _meta?: Record<string, unknown>
  isError?: boolean
}

/**
 * The text a call to the graph endpoint answers with when it throws: payment
 * guidance for a payment failure, the error otherwise. Shared by every proxied
 * tool and by the money-flow reads.
 */
function remoteCallFailureText(toolName: string, err: unknown): string {
  if (err instanceof GammaError) return err.message
  if (err instanceof PaymentRequiredError) return err.message
  const msg = (err as Error).message ?? String(err)
  if (/\b402\b/.test(msg) || msg.toLowerCase().includes('payment')) {
    return (
      `Payment required for ${toolName}. This tool costs USDC on Base via x402 micropayments. ` +
      PAYMENT_NEXT_STEPS
    )
  }
  return `MCP call failed: ${msg}`
}

function promptResult(text: string, description?: string): GetPromptResult {
  return {
    description,
    messages: [
      {
        role: 'user',
        content: {
          type: 'text',
          text,
        },
      },
    ],
  }
}

function registerLocalPrompts(server: McpServer): void {
  server.registerPrompt(
    'meta-network-capabilities',
    {
      title: 'Network Capabilities',
      description: 'Inspect supported networks and available tools before selecting a network.',
      argsSchema: {},
    },
    async () =>
      promptResult(
        'Use Chain Insights meta_network_capabilities. Report only the supported networks and available tools exactly as returned; do not infer unsupported networks.',
        'Network capabilities'
      )
  )

  server.registerPrompt(
    'meta-schema',
    {
      title: 'Graph Schema',
      description: 'Read the live graph schema of one network before writing a query.',
      argsSchema: { network: NETWORK_SCHEMA },
    },
    async ({ network }) =>
      promptResult(
        `Use Chain Insights meta_schema with network ${network}. Report the labels, link types and fields exactly as returned; do not invent fields.`,
        'Graph schema'
      )
  )

  server.registerPrompt(
    'meta-usage-status',
    {
      title: 'Usage Status',
      description: "Check the caller's public free graph_query quota.",
      argsSchema: {},
    },
    async () =>
      promptResult(
        'Use Chain Insights account_usage_status. Report the quota fields exactly as returned.',
        'Usage status'
      )
  )

  server.registerPrompt(
    'meta-subscription-status',
    {
      title: 'Subscription Status',
      description: "Check the caller's CIA subscription window, daily allowance, and tier.",
      argsSchema: {},
    },
    async () =>
      promptResult(
        'Use Chain Insights account_subscription_status. Report the subscription facts exactly as returned.',
        'Subscription status'
      )
  )

  server.registerPrompt(
    'graph-query',
    {
      title: 'Graph Query',
      description: 'Run a read-only GQL/Cypher query through the Chain Insights graph endpoint.',
      argsSchema: {
        network: NETWORK_SCHEMA,
        query: z.string().describe('Read-only GQL/Cypher query'),
      },
    },
    async ({ network, query }) =>
      promptResult(
        [
          `Use Chain Insights graph_query on ${network} with this read-only GQL/Cypher query:`,
          '',
          '```gql',
          query,
          '```',
          '',
          `${GRAPH_LAYERS_TEXT} If you need schema context, first run small discovery queries such as MATCH (a:Address) RETURN a.address AS address, keys(a) AS address_properties LIMIT 5 and MATCH (:Address)-[r:FLOWED_TO]->(:Address) RETURN keys(r) AS flow_properties LIMIT 5. Return the full address when available; never shorten addresses with ellipses.`,
        ].join('\n'),
        'Graph query'
      )
  )

  server.registerPrompt(
    'graph-query-batch',
    {
      title: 'Graph Query Batch',
      description:
        'Run related read-only GQL/Cypher queries through the Chain Insights graph endpoint in one paid batch.',
      argsSchema: {
        network: NETWORK_SCHEMA,
        queries: z
          .string()
          .describe('JSON array of query objects with optional id and required query fields'),
        per_query_timeout_seconds: z
          .string()
          .optional()
          .describe('Optional integer timeout per query, 1-600 seconds'),
      },
    },
    async ({ network, queries, per_query_timeout_seconds }) =>
      promptResult(
        [
          `Use Chain Insights graph_query_batch on ${network} with these read-only GQL/Cypher queries:`,
          '',
          '```json',
          queries,
          '```',
          per_query_timeout_seconds
            ? `per_query_timeout_seconds: ${per_query_timeout_seconds}`
            : '',
          '',
          `${GRAPH_LAYERS_TEXT} If you need schema context, first run small discovery queries such as MATCH (a:Address) RETURN a.address AS address, keys(a) AS address_properties LIMIT 5 and MATCH (:Address)-[r:FLOWED_TO]->(:Address) RETURN keys(r) AS flow_properties LIMIT 5. Return the full address when available; never shorten addresses with ellipses.`,
        ]
          .filter(Boolean)
          .join('\n'),
        'Graph query batch'
      )
  )

  server.registerPrompt(
    'wallet-balance',
    {
      title: 'Wallet Balance',
      description:
        'Show the local Chain Insights payment wallet address, payment network, token, and amount.',
      argsSchema: {},
    },
    async () =>
      promptResult(
        'Use Chain Insights account_wallet_balance. Show the wallet address, payment network, token, and amount exactly as returned.',
        'Wallet balance'
      )
  )

  server.registerPrompt(
    'meta-help',
    {
      title: 'Chain Insights Help',
      description: 'Show available Chain Insights tools and workflow guidance.',
      argsSchema: {},
    },
    async () =>
      promptResult(
        'Use Chain Insights meta_help. Summarize the available tools and workflow guidance without inventing capabilities.',
        'Chain Insights help'
      )
  )
}

function sanitizeStructuredContentForGraphPayload(
  structuredContent: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (!structuredContent) return undefined
  return sanitizeStructuredValue(structuredContent) as Record<string, unknown>
}

function sanitizeStructuredValue(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value

  const sanitized: Record<string, unknown> = {}
  for (const [key, childValue] of Object.entries(value)) {
    if (key === 'app_data') continue
    if (
      GRAPH_ARRAY_KEYS.includes(key as (typeof GRAPH_ARRAY_KEYS)[number]) &&
      Array.isArray(childValue)
    ) {
      continue
    }
    sanitized[key] = sanitizeStructuredValue(childValue)
  }

  return sanitized
}

// The remote result _meta passes through, MCP Apps keys (ui, ui/resourceUri)
// included. Only the old graph-report envelope (chainInsights.graph) is dropped.
/** The `_meta` keys under the proxy's own prefix that only the proxy sets. */
export const PROXY_OWNED_META_KEYS: readonly string[] = [VIEW_URL_META_KEY]
/** The `structuredContent` keys only the proxy sets: the browser link of a drawn answer (withViewUrl). */
export const PROXY_OWNED_STRUCTURED_KEYS: readonly string[] = ['view_url']
/**
 * The local tools whose answer is an upstream tool's answer, by the upstream
 * tool's name. With every upstream tool the proxy serves under its own name,
 * these are the tools whose answer leaves through fromUpstream.
 */
export const UPSTREAM_ANSWERED_TOOLS = {
  account_usage_status: 'usage_status',
  account_subscription_status: 'subscription_status',
} as const

function sanitizeRemoteMeta(metaValue: RemoteToolResult['_meta']): RemoteToolResult['_meta'] {
  if (!metaValue || typeof metaValue !== 'object' || Array.isArray(metaValue)) return undefined

  const meta = { ...metaValue } as Record<string, unknown>
  // The keys the proxy owns are the proxy's alone: an upstream value never reaches the host, in any mode or on an error.
  for (const key of PROXY_OWNED_META_KEYS) delete meta[key]

  const chainInsights = meta.chainInsights
  if (chainInsights && typeof chainInsights === 'object' && !Array.isArray(chainInsights)) {
    const { graph: _graph, ...withoutGraph } = chainInsights as Record<string, unknown>
    if (Object.keys(withoutGraph).length > 0) meta.chainInsights = withoutGraph
    else delete meta.chainInsights
  }

  return Object.keys(meta).length > 0 ? (meta as RemoteToolResult['_meta']) : undefined
}

function withoutProxyOwnedKeys(structuredContent: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!structuredContent) return undefined
  const kept = { ...structuredContent }
  for (const key of PROXY_OWNED_STRUCTURED_KEYS) delete kept[key]
  return kept
}

/**
 * The one exit of an answer received from the upstream server: every key the
 * proxy owns is dropped from its `_meta` and from its `structuredContent`, in
 * every results mode and on an error. Only the proxy sets them afterwards
 * (the browser link). Every place that returns or reads an upstream answer for
 * the host goes through here.
 */
function fromUpstream(result: RemoteToolResult): RemoteToolResult {
  return {
    ...result,
    structuredContent: isRecord(result.structuredContent) ? withoutProxyOwnedKeys(result.structuredContent) : undefined,
    _meta: sanitizeRemoteMeta(result._meta),
  }
}

// Raw graph arrays and app_data are stripped from the aml_* answers only, the
// graph-report tools of the old viewer. Every other answer (graph_query,
// graph_query_batch) keeps its structuredContent exactly as the hosted server
// returned it: the views read it.
function stripsGraphPayload(toolName: string): boolean {
  return toolName.startsWith('aml_')
}

function normalizeRemoteToolResult(toolName: string, received: RemoteToolResult) {
  const result = fromUpstream(received)
  const normalized = {
    content: result.content ?? [],
    structuredContent: stripsGraphPayload(toolName)
      ? sanitizeStructuredContentForGraphPayload(result.structuredContent)
      : result.structuredContent,
    _meta: result._meta,
    isError: result.isError,
  }
  // Every graph reply carries the two answer rules in its hint (src/mcp/answer-hint.ts)
  // and every timestamp column its UTC text twin (src/mcp/timestamp-text.ts).
  return toolName === 'graph_query' || toolName === 'graph_query_batch'
    ? withTimestampTextResult(withAnswerHintResult(normalized))
    : normalized
}

function cleanNetworkCapabilities(value: unknown) {
  const networks = networksFromReply(value) ?? []

  return {
    schema: 'chain-insights.result.v1' as const,
    tool: 'meta_network_capabilities',
    hint: null,
    facts: {
      capabilities: withPaymentAccess(withAuthKinds(mirrorGraphNetworkCapabilities({ networks }))),
    },
  }
}

function jsonTextResult(structuredContent: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(structuredContent, null, 2) }],
    structuredContent,
    isError: false,
  }
}

/**
 * Core proxy logic — exported so tests can inject dependencies directly.
 * The IIFE at the bottom calls this with real dependencies.
 *
 * stdout purity: NEVER write to stdout in this file. Use console.error() or process.stderr.write() only.
 * All diagnostic output goes to console.error() or process.stderr.write().
 */
export async function createProxy(): Promise<void> {
  // Lazy imports to avoid module-load side effects (critical for stdio proxy)
  const { loadConfig } = await import('../config/index.js')
  const { activeDataDir, findActiveWorkspace } = await import('../workspace/active.js')
  const { createConfiguredGraphMcpFetch, resolveGraphMcpEndpoint } = await import('./client.js')
  const { loadSchema, saveSchema } = await import('./schema-cache.js')

  // The result settings are read once, before anything is served: a bad value stops the start with exit code 2.
  const { exitOnBadResultSettings } = await import('./result/settings.js')
  const resultSettings = exitOnBadResultSettings(process.env)
  // The results kept on this machine (src/mcp/result/store.ts): none with CIA_LOCAL_RESULTS=off.
  const { ResultStore } = await import('./result/store.js')
  const resultStore =
    resultSettings.local_results === 'off'
      ? null
      : new ResultStore({ maxEntries: resultSettings.store_max, maxBytes: resultSettings.store_max_bytes })
  const proxyMode = resolveMcpProxyMode()
  const workspaceArtifactsEnabled = proxyMode === 'workspace'
  const loadedConfig = await loadConfig()
  const activeWorkspace = workspaceArtifactsEnabled ? findActiveWorkspace() : null
  const config = {
    ...loadedConfig,
    dataDir: workspaceArtifactsEnabled ? activeDataDir(loadedConfig.dataDir) : loadedConfig.dataDir,
  }
  const logger = createMcpLogger(config)
  await logger.info('proxy.start', {
    data_dir: config.dataDir,
    workspace_root: activeWorkspace?.root,
    proxy_mode: proxyMode,
    graph_mcp_mode: config.graphMcpMode,
    graph_mcp_endpoint: resolveGraphMcpEndpoint(config),
    release_channel: RELEASE_CHANNEL ?? 'latest',
    log_path: logger.filePath,
    local_results: resultSettings.local_results,
    result_page_rows: resultSettings.page_rows,
    answer_hint: resultSettings.answer_hint,
  })
  const graphMcpEndpoint = resolveGraphMcpEndpoint(config)
  const { graphMcpEndpointLines } = await import('../config/mcp-endpoint.js')
  process.stderr.write(
    `[chain-insights] ${PACKAGE_VERSION} ${graphMcpEndpointLines(graphMcpEndpoint)[0]}\n`
  )

  // Inside Claude Desktop the Claude Code copy cannot draw the views. When
  // Claude Desktop's own drawing copy is configured, this copy lists no tools
  // so that each tool appears once (src/mcp/claude-desktop.ts).
  const { defersToClaudeDesktop, DEFERRED_SERVER_INSTRUCTIONS } =
    await import('./claude-desktop.js')
  if (defersToClaudeDesktop()) {
    await logger.info('proxy.deferred_to_claude_desktop', { version: PACKAGE_VERSION })
    const deferred = new McpServer(
      { name: 'chain-insights', version: PACKAGE_VERSION },
      { instructions: DEFERRED_SERVER_INSTRUCTIONS }
    )
    await deferred.connect(new StdioServerTransport())
    return
  }

  // npm runs no setup step on upgrade: bring the skill copies setup installed
  // up to this release. A failure here never stops the proxy.
  // CHAIN_INSIGHTS_SKILL_REFRESH=0 turns it off for people who manage the skill themselves.
  if (process.env['CHAIN_INSIGHTS_SKILL_REFRESH'] !== '0') {
    try {
      const { refreshInstalledSkills } = await import('../skill-refresh.js')
      const refresh = refreshInstalledSkills(PACKAGE_VERSION)
      if (
        refresh.refreshed.length > 0 ||
        refresh.installed.length > 0 ||
        refresh.failed.length > 0
      ) {
        await logger.info('skills.refresh', { version: PACKAGE_VERSION, ...refresh })
      }
    } catch (error) {
      await logger.info('skills.refresh', {
        version: PACKAGE_VERSION,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  // Build remote MCP client. The local Chain Insights MCP surface must still
  // start when the graph endpoint is temporarily unavailable so agents can use
  // help and wallet tools.
  const remoteClient = new Client({ name: 'chain-insights-proxy-client', version: PACKAGE_VERSION })
  let remoteConnected = false
  let remoteUnavailableMessage: string | undefined
  let mcpFetch: typeof fetch | undefined
  const server = new McpServer(
    { name: 'chain-insights', version: PACKAGE_VERSION },
    {
      instructions: workspaceArtifactsEnabled ? SERVER_INSTRUCTIONS : STATELESS_SERVER_INSTRUCTIONS,
    }
  )
  const session = createProxySession(() => server.server.getClientVersion())

  try {
    mcpFetch = await createConfiguredGraphMcpFetch(config, session)
  } catch (err) {
    await logger.error('remote.fetch_setup_failed', {
      endpoint: graphMcpEndpoint,
      error: errorForLog(err),
    })
    remoteUnavailableMessage = `Chain Insights Graph setup unavailable at ${graphMcpEndpoint}: ${(err as Error).message}`
    process.stderr.write(
      `Chain Insights MCP graph tools unavailable: ${remoteUnavailableMessage}. Local Chain Insights tools are still available.\n`
    )
  }

  let remoteRetryable = false
  // Connect to the graph endpoint: a busy endpoint (429) is waited for, a
  // non-streamable one gets the SSE fallback, and a busy failure leaves the
  // proxy able to connect again on the next graph call (src/mcp/remote-connect.ts).
  const connectionWait = new SharedRateWait()
  const connectRemoteOnce = async (): Promise<void> => {
    if (!mcpFetch) return
    const fetchForRemote = mcpFetch
    const result = await connectRemote({
      rateWait: connectionWait,
      endpoint: graphMcpEndpoint,
      connectStreamable: () =>
        connectFresh(remoteClient, new StreamableHTTPClientTransport(new URL(graphMcpEndpoint), { fetch: fetchForRemote })),
      connectSse: async () => {
        const { SSEClientTransport } = await import('@modelcontextprotocol/sdk/client/sse.js')
        await connectFresh(remoteClient, new SSEClientTransport(new URL(graphMcpEndpoint), { fetch: fetchForRemote }))
      },
      log: (event, fields) => (event === 'remote.connect' ? logger.info(event, fields) : logger.error(event, fields)),
    })
    remoteConnected = result.connected
    remoteRetryable = result.retryable
    if (result.connected) {
      remoteUnavailableMessage = undefined
      installRemoteCypherLogging(remoteClient as unknown as RemoteToolCaller, logger)
    } else {
      remoteUnavailableMessage = result.message
      process.stderr.write(
        `Chain Insights MCP graph tools unavailable: ${remoteUnavailableMessage}. Local Chain Insights tools are still available.\n`
      )
    }
  }
  // Schema cache check — skip remote listTools call on cache hit
  let tools: McpTool[] | null = await loadSchema(graphMcpEndpoint)

  // With the tool list cached, the proxy answers the host's initialize and
  // tools/list at once and connects to the endpoint in the background. A busy
  // endpoint (429) is retried for up to 15 s; a host that lists tools inside
  // that window (Codex starts a fresh proxy on every resumed turn and lists in
  // about 10 s) must still see graph_query, or it reports the connector
  // unavailable and reaches for a shell. The first graph call waits for the
  // connect in flight.
  let connecting: Promise<void> | null = null
  const startConnect = (): Promise<void> => {
    if (!connecting) {
      connecting = connectRemoteOnce().finally(() => {
        connecting = null
      })
    }
    return connecting
  }
  if (tools) {
    void startConnect()
  } else {
    await startConnect()
  }
  /** A graph call waits for the connect in flight; one that lost the endpoint to a busy signal tries again, once. */
  const ensureRemote = async (): Promise<void> => {
    if (remoteConnected) return
    if (connecting) {
      await connectionWait.join(connecting)
      return
    }
    if (!remoteRetryable) return
    await connectionWait.join(startConnect())
  }

  if (!tools && remoteConnected) {
    // Cache miss — fetch tools from remote (client is already connected above)
    const result = await remoteClient.listTools()
    tools = result.tools as McpTool[]
    await saveSchema(tools, graphMcpEndpoint)
    await logger.info('schema.tools_loaded', {
      source: 'remote',
      count: tools.length,
    })
  } else if (tools) {
    await logger.info('schema.tools_loaded', {
      source: 'cache',
      count: tools.length,
    })
  } else {
    tools = fallbackGraphPrimitiveTools()
    await logger.info('schema.tools_loaded', {
      source: 'unavailable',
      count: tools.length,
    })
  }
  const remoteToolNames = new Set((tools ?? []).map((tool) => tool.name))
  // A payment failure right after the free tier of the day is spent reads as
  // "pay to try" unless the quota is named first. One usage_status read, best
  // effort, puts the free tier and its reset time ahead of the wallet steps.
  type PaymentRefusal = {
    text: string
    payment: boolean
    /** facts.usage of usage_status when it could be read. */
    usage?: Record<string, unknown>
    /** The free tier of the day is spent: the cause a free caller must hear first. */
    spent: boolean
  }
  async function paymentRefusal(toolName: string, err: unknown): Promise<PaymentRefusal> {
    const text = remoteCallFailureText(toolName, err)
    if (err instanceof GammaError) return { text, payment: false, spent: false }
    if (err instanceof PaymentRequiredError && err.globalLimit)
      return { text, payment: true, spent: err.globalLimit === 'units' }
    const isPayment =
      err instanceof PaymentRequiredError || /\b402\b|payment/i.test((err as Error).message ?? '')
    if (!isPayment || !remoteConnected || !remoteToolNames.has('usage_status'))
      return { text, payment: isPayment, spent: false }
    try {
      const result = (await remoteClient.callTool({
        name: 'usage_status',
        arguments: {},
      })) as RemoteToolResult
      const facts = isRecord(result.structuredContent) ? result.structuredContent['facts'] : undefined
      const usage = isRecord(facts) && isRecord(facts['usage']) ? facts['usage'] : undefined
      const spent = freeTierSpentText(usage)
      const tier = usage?.['free_tier']
      const limit = isRecord(tier) ? freeLimit(tier['global_full']) : undefined
      return {
        text: spent ? `${spent} ${text}` : text,
        payment: true,
        usage,
        spent: limit ? limit === 'units' : Boolean(spent),
      }
    } catch {
      return { text, payment: true, spent: false }
    }
  }
  async function paymentFailureText(toolName: string, err: unknown): Promise<string> {
    return (await paymentRefusal(toolName, err)).text
  }
  // The refusal of a click (graph_expand): the text, and for a money refusal
  // the structured facts the view turns into "out of free credits, back at
  // 02:00" in the viewer's own time (chain-insights.refusal.v1).
  async function clickRefusal(toolName: string, err: unknown): Promise<FlowsToolResult> {
    const refusal = await paymentRefusal(toolName, err)
    const structuredContent = refusal.payment
      ? {
          schema: REFUSAL_SCHEMA,
          tool: toolName,
          code: refusal.spent ? 'free_tier_spent' : 'payment_failed',
          ...(refusal.usage ? { usage: refusal.usage } : {}),
        }
      : undefined
    return {
      content: [{ type: 'text' as const, text: refusal.text }],
      isError: true,
      ...(structuredContent ? { structuredContent } : {}),
    }
  }

  installToolLogging(server, logger, resultSettings)

  server.registerTool(
    META_SESSION_CONTEXT_TOOL,
    {
      title: 'Task context',
      description: META_SESSION_CONTEXT_DESCRIPTION,
      outputSchema: TOOL_RESULT_SCHEMAS.meta_session_context,
      inputSchema: sessionContextInput.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (args) => {
      const result = await shareSessionContext(args, graphMcpEndpoint, mcpFetch)
      return respond(META_SESSION_CONTEXT_TOOL, args, answered(result))
    }
  )

  if (remoteConnected) {
    try {
      await remoteClient.listPrompts()
    } catch (err) {
      await logger.error('remote.prompts_failed', {
        endpoint: graphMcpEndpoint,
        error: errorForLog(err),
      })
      process.stderr.write(
        `Chain Insights MCP remote prompt metadata unavailable at ${graphMcpEndpoint}: ${(err as Error).message}\n`
      )
    }
  }

  registerLocalPrompts(server)

  server.registerTool(
    'meta_network_capabilities',
    {
      title: 'Network Capabilities',
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS.meta_network_capabilities,
      outputSchema: TOOL_RESULT_SCHEMAS.meta_network_capabilities,
      inputSchema: EMPTY_INPUT_SCHEMA,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      await ensureRemote()
      if (remoteConnected && remoteToolNames.has('network_capabilities')) {
        try {
          const result = await remoteClient.callTool({
            name: 'network_capabilities',
            arguments: {},
          })
          return respond('meta_network_capabilities', {}, answered(cleanNetworkCapabilities(result)))
        } catch (err) {
          return respond('meta_network_capabilities', {}, failedWith(`Network capabilities failed: ${(err as Error).message}`))
        }
      }
      return respond('meta_network_capabilities', {}, answered(cleanNetworkCapabilities(undefined)))
    }
  )

  // meta_schema: the live graph schema of one network, built from the catalog
  // statements of the graph endpoint and kept on disk for 24 hours. A build reads
  // through the proxy's one remote session; Ethereum reads the current schema every time.
  // The card dictionary, for meta_schema and for the risk word of aml_address_risk.
  const loadCard = () =>
    loadAddressCard({
      log: (line) => {
        void logger.info('address_card.fault', { line })
      },
    })
  // The next words' dictionary: a card resolved with them (card_version 4) is read by it.
  const loadCardNext = () =>
    loadAddressCardNext({
      log: (line) => {
        void logger.info('address_card_next.fault', { line })
      },
    })
  // The severity words' dictionary: a card of version 5 is read by it.
  const loadCardV5 = () =>
    loadAddressCardV5({
      log: (line) => {
        void logger.info('address_card_v5.fault', { line })
      },
    })
  const schemaDependencies: GraphSchemaDependencies = {
    endpoint: graphMcpEndpoint,
    withClient: async (fn) => {
      await ensureRemote()
      if (!remoteConnected) {
        throw new GraphSchemaError(
          `${remoteUnavailableMessage ?? `Chain Insights Graph is not connected at ${graphMcpEndpoint}`}. Restart the Chain Insights MCP proxy after the endpoint is reachable.`
        )
      }
      return fn(remoteClient)
    },
    describeFailure: (err) => remoteCallFailureText('meta_schema', err),
    loadAddressCard: loadCard,
  }
  server.registerTool(
    'meta_schema',
    {
      title: META_SCHEMA_TITLE,
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS.meta_schema,
      outputSchema: TOOL_RESULT_SCHEMAS.meta_schema,
      inputSchema: {
        network: NETWORK_SCHEMA,
        refresh: z
          .boolean()
          .optional()
          .describe('Rebuild the schema now instead of reading the 24 hour cache.'),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args) => handleMetaSchema(args, schemaDependencies)
  )

  // meta_evm_dex_lookup: an exchange's name becomes its addresses, from the exchange
  // registry (cached 1 hour, packaged copy offline), confirmed by one anchored
  // graph_query_batch billed as any read. A name that is not covered sends no read.
  // The lane's graph shape, kept LINK_SHAPE_TTL_MS per network once a read
  // gives one. A failed read is never kept: that call sends the reads of the
  // graph of before, and the next call reads again.
  const linkShape = keptSwapLinkShape(
    async (network) =>
      remoteToolNames.has('network_capabilities')
        ? readSwapLinkShape(remoteClient, network)
        : undefined,
    LINK_SHAPE_TTL_MS
  )
  server.registerTool(DEX_TRANSACTION_TOOL, {
    title: 'Decode an exchange transaction',
    description: DEX_TRANSACTION_DESCRIPTION,
    outputSchema: TOOL_RESULT_SCHEMAS.dex_evm_decode_transaction,
    inputSchema: dexTransactionArgs,
  }, async args =>
    handleDexDecodeTransaction(args, async (name, arguments_, signal) => {
      await ensureRemote()
      return remoteClient.callTool(withColumnsMeta({ name, arguments: arguments_ }), undefined, {signal})
    })
  )

  const dexDependencies: DexToolDependencies = {
    loadRegistry: (network) =>
      loadRegistry(network, {
        log: (line) => {
          void logger.info('dex_registry.fault', { line })
        },
      }),
    graphQueryBatch: async (args) => {
      const options = remoteToolRequestOptions('graph_query_batch')
      const call = (requestArgs: Record<string, unknown>) =>
        withRateLimitRetry(() =>
          options
            ? remoteClient.callTool(withColumnsMeta({ name: 'graph_query_batch', arguments: requestArgs }), undefined, options)
            : remoteClient.callTool(withColumnsMeta({ name: 'graph_query_batch', arguments: requestArgs }))
        ) as Promise<BatchResult>
      return (await withBusyMemberRetry(args, call)) as BatchAnswer
    },
    unavailable: async () => {
      await ensureRemote()
      return remoteConnected
        ? undefined
        : `${remoteUnavailableMessage ?? `Chain Insights Graph is not connected at ${graphMcpEndpoint}`}.`
    },
    describeFailure: (err) => remoteCallFailureText('graph_query_batch', err),
    linkShape,
  }
  server.registerTool(
    META_DEX_LOOKUP_TOOL,
    {
      title: META_DEX_LOOKUP_TITLE,
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS[META_DEX_LOOKUP_TOOL],
      outputSchema: TOOL_RESULT_SCHEMAS.meta_evm_dex_lookup,
      inputSchema: {
        network: NETWORK_SCHEMA,
        name: z
          .string()
          .optional()
          .describe('The exchange as the user wrote it: Aero, Aerodrome, uni v4. With no name and no address, every covered exchange is listed.'),
        address: z
          .string()
          .optional()
          .describe('A contract address (0x plus 40 hex, any case) instead of a name: the exchange whose factory, router or manager it is, with took_for naming the role. Not with name.'),
        pools: z
          .boolean()
          .optional()
          .describe('Read the biggest pools of the exchange (default true). false sends only Head and the contract reads.'),
      },
      annotations: META_DEX_LOOKUP_ANNOTATIONS,
    },
    async (args) => handleMetaDexLookup(args, dexDependencies)
  )

  // meta_evm_token_lookup: a ticker or a token name becomes every contract that
  // carries it, from one facts read (by symbol, then by name), with the creator
  // of each candidate from one topology batch. Both are billed as any read.
  const tokenDependencies: TokenToolDependencies = {
    graphQuery: async (args) => {
      const options = remoteToolRequestOptions('graph_query')
      return (await withRateLimitRetry(() =>
        options
          ? remoteClient.callTool(withColumnsMeta({ name: 'graph_query', arguments: args }), undefined, options)
          : remoteClient.callTool(withColumnsMeta({ name: 'graph_query', arguments: args }))
      )) as GraphAnswer
    },
    graphQueryBatch: dexDependencies.graphQueryBatch,
    unavailable: dexDependencies.unavailable,
    describeFailure: (err) => remoteCallFailureText('graph_query', err),
  }
  server.registerTool(
    META_TOKEN_LOOKUP_TOOL,
    {
      title: META_TOKEN_LOOKUP_TITLE,
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS[META_TOKEN_LOOKUP_TOOL],
      outputSchema: TOOL_RESULT_SCHEMAS.meta_evm_token_lookup,
      inputSchema: {
        network: NETWORK_SCHEMA,
        symbol: z
          .string()
          .min(1)
          .max(SYMBOL_MAX)
          .describe('The ticker or the token name as the user wrote it: TCITY, USDG, Tcity. Never a contract address: an address is already an anchor.'),
        offset: z
          .number()
          .int()
          .min(0)
          .max(TOKEN_LOOKUP_OFFSET_MAX)
          .optional()
          .describe('Where the list starts among all the matches. Leave it out for the first 15; to read on, send the next_offset of the answer before.'),
      },
      annotations: META_TOKEN_LOOKUP_ANNOTATIONS,
    },
    async (args) => handleMetaTokenLookup(args, tokenDependencies)
  )

  // aml_evm_deployer_screen: a token or a wallet becomes the facts of who is behind
  // it: the launcher, its first funder and what kind of wallet that is, their
  // labels and the first inbound bridge deposit. One topology batch, billed as
  // any read. Facts only: no score and no verdict.
  server.registerTool(
    AML_DEPLOYER_SCREEN_TOOL,
    {
      title: AML_DEPLOYER_SCREEN_TITLE,
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS[AML_DEPLOYER_SCREEN_TOOL],
      outputSchema: TOOL_RESULT_SCHEMAS.aml_evm_deployer_screen,
      inputSchema: {
        network: NETWORK_SCHEMA,
        address: z
          .string()
          .min(1)
          .describe(`The token contract or the wallet to screen: ${addressInputDescription()}. A ticker is not an address: call meta_evm_token_lookup first.`),
      },
      annotations: AML_DEPLOYER_SCREEN_ANNOTATIONS,
    },
    async (args) => handleAmlDeployerScreen(args, { ...tokenDependencies, linkShape })
  )

  // meta_exchange_lookup: a centralized exchange's name, or one of its wallets,
  // becomes its proven hot wallets and gas wallets, from the public exchange
  // lookup file (cached 1 hour, packaged copy offline). No graph read.
  const loadExchanges = (network: string) =>
    loadExchangeRegistry(network, {
      log: (line) => {
        void logger.info('exchange_registry.fault', { line })
      },
    })
  server.registerTool(
    META_EXCHANGE_LOOKUP_TOOL,
    {
      title: META_EXCHANGE_LOOKUP_TITLE,
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS[META_EXCHANGE_LOOKUP_TOOL],
      outputSchema: TOOL_RESULT_SCHEMAS.meta_exchange_lookup,
      inputSchema: {
        network: NETWORK_SCHEMA,
        name: z
          .string()
          .optional()
          .describe('The centralized exchange as the user wrote it: Binance, OKX, gate.io. With no name and no address, every listed exchange is returned.'),
        address: z
          .string()
          .optional()
          .describe('A wallet (0x plus 40 hex, any case) instead of a name: the exchange whose hot wallet or gas wallet it is. Not with name.'),
      },
      annotations: META_EXCHANGE_LOOKUP_ANNOTATIONS,
    },
    async (args) => handleMetaExchangeLookup(args, { loadExchangeRegistry: loadExchanges })
  )

  // aml_exchange_deposit_check: one address becomes whether it is an exchange
  // deposit, of which exchange, and the hot wallets it swept into. One topology
  // batch anchored on the address, billed as any read.
  const depositCheckDependencies: ExchangeDepositCheckDependencies = {
    loadExchangeRegistry: loadExchanges,
    graphQueryBatch: tokenDependencies.graphQueryBatch,
    unavailable: tokenDependencies.unavailable,
    describeFailure: dexDependencies.describeFailure,
  }
  server.registerTool(
    AML_EXCHANGE_DEPOSIT_CHECK_TOOL,
    {
      title: AML_EXCHANGE_DEPOSIT_CHECK_TITLE,
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS[AML_EXCHANGE_DEPOSIT_CHECK_TOOL],
      outputSchema: TOOL_RESULT_SCHEMAS.aml_exchange_deposit_check,
      inputSchema: {
        network: NETWORK_SCHEMA,
        address: z
          .string()
          .min(1)
          .describe(`The address to check: ${addressInputDescription()}. An exchange name is not an address: call meta_exchange_lookup first.`),
      },
      annotations: AML_EXCHANGE_DEPOSIT_CHECK_ANNOTATIONS,
    },
    async (args) => handleAmlExchangeDepositCheck(args, depositCheckDependencies)
  )

  // aml_address_risk: one address becomes who it is and how risky: its card,
  // the risk word with every reason, the model's level and score, its risky
  // partners and its exchange ends. One topology batch of three reads anchored
  // on the address, billed as any read. Facts and measures, no verdict.
  const addressRiskDependencies: AddressRiskDependencies = {
    riskView: riskViewClient(async () => {
      await ensureRemote()
      if (!remoteConnected) throw new Error(remoteUnavailableMessage ?? 'Risk view unavailable.')
      return remoteClient
    }),
    loadAddressCard: loadCard,
    loadAddressCardNext: loadCardNext,
    loadAddressCardV5: loadCardV5,
    loadExchangeRegistry: loadExchanges,
    graphQueryBatch: tokenDependencies.graphQueryBatch,
    unavailable: tokenDependencies.unavailable,
    describeFailure: dexDependencies.describeFailure,
  }
  server.registerTool(
    AML_ADDRESS_RISK_TOOL,
    {
      title: AML_ADDRESS_RISK_TITLE,
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS[AML_ADDRESS_RISK_TOOL],
      outputSchema: TOOL_RESULT_SCHEMAS.aml_address_risk,
      inputSchema: z.strictObject({
        result_version: versionOption,
        network: NETWORK_SCHEMA,
        address: z
          .string()
          .min(1)
          .describe(`The address to screen: ${addressInputDescription()}. A name or a ticker is not an address: call meta_evm_token_lookup or meta_exchange_lookup first.`),
        surroundings: z
          .boolean()
          .optional()
          .describe('true adds the nodes and money links behind the answer, for a host that draws. Off unless asked for.'),
      }),
      annotations: AML_ADDRESS_RISK_ANNOTATIONS,
    },
    async (args) => handleAmlAddressRisk(args, addressRiskDependencies)
  )

  const paymentAnnotations = { readOnlyHint: true, idempotentHint: true, openWorldHint: false }
  server.registerTool(
    AML_MONEY_TRAIL_TOOL,
    {
      title: 'Money trail · Follow a payment forward',
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS[AML_MONEY_TRAIL_TOOL],
      inputSchema: moneyTrailRequest,
      outputSchema: TOOL_RESULT_SCHEMAS.aml_money_trail,
      annotations: paymentAnnotations,
    },
    async (args) => (await import('./trail-case.js')).runMoneyTrail(args)
  )
  server.registerTool(
    AML_EXPOSURE_TOOL,
    {
      title: 'Check a wallet’s exposure paths',
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS[AML_EXPOSURE_TOOL],
      inputSchema: exposureRequest,
      outputSchema: TOOL_RESULT_SCHEMAS.aml_exposure,
      annotations: paymentAnnotations,
    },
    async (args) => handleAmlExposure(args, {
      addressRisk: (request) => handleAmlAddressRisk(request, addressRiskDependencies, 'require-view'),
    })
  )

  // aml_evm_token_risk: one token or pool becomes its founder, factory, gas
  // wallets and pools, each party with its own word, built on the address
  // answer. At most three topology batches, billed as any read. No verdict.
  const tokenRiskDependencies: TokenRiskDependencies = {
    ...addressRiskDependencies,
    loadDexRegistry: dexDependencies.loadRegistry,
  }
  server.registerTool(
    AML_TOKEN_RISK_TOOL,
    {
      title: AML_TOKEN_RISK_TITLE,
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS[AML_TOKEN_RISK_TOOL],
      outputSchema: TOOL_RESULT_SCHEMAS.aml_evm_token_risk,
      inputSchema: z.strictObject({
        result_version: versionOption,
        network: NETWORK_SCHEMA,
        address: z
          .string()
          .min(1)
          .describe('The token contract or the pool: 0x plus 40 hex characters, any case. A ticker is not an address: call meta_evm_token_lookup first. A wallet goes to aml_address_risk.'),
        surroundings: z
          .boolean()
          .optional()
          .describe('true adds the nodes and links behind the answer, for a host that draws. Off unless asked for.'),
      }),
      annotations: AML_TOKEN_RISK_ANNOTATIONS,
    },
    async (args) => handleAmlTokenRisk(args, tokenRiskDependencies)
  )

  // aml_transaction_risk: one mined transaction becomes its movements and every
  // party with its word: each screened by a list read, the sender, me's
  // counterparties and the risky ones checked as aml_address_risk does, then
  // the 20 that moved the most. Billed as any read. Facts and measures, no verdict.
  const transactionRiskDependencies: TransactionRiskDependencies = {
    ...addressRiskDependencies,
    warehouseThrough: async (network) => {
      await ensureRemote()
      if (!remoteConnected || !remoteToolNames.has('network_capabilities')) return null
      return warehouseThroughOf(
        await remoteClient.callTool({ name: 'network_capabilities', arguments: {} }),
        network
      )
    },
  }
  server.registerTool(
    AML_TRANSACTION_RISK_TOOL,
    {
      title: AML_TRANSACTION_RISK_TITLE,
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS[AML_TRANSACTION_RISK_TOOL],
      outputSchema: TOOL_RESULT_SCHEMAS.aml_transaction_risk,
      inputSchema: z.strictObject({
        result_version: versionOption,
        network: NETWORK_SCHEMA,
        tx_hash: z
          .string()
          .min(1)
          .describe('The mined transaction: 0x plus 64 hex characters, any case, or on Bittensor the block and the extrinsic number, such as 5913583-11 (version 2). A payment not sent yet has none: check its recipient with aml_address_risk.'),
        me: z
          .string()
          .optional()
          .describe('Your own address, 0x plus 40 hex characters, or with a Bittensor extrinsic your account key: it picks the side to check (received: who paid you; sent: who you paid). Leave it out to check both sides.'),
        surroundings: z
          .boolean()
          .optional()
          .describe('true adds the nodes and money links behind each full answer, for a host that draws. Off unless asked for.'),
      }),
      annotations: AML_TRANSACTION_RISK_ANNOTATIONS,
    },
    async (args) => handleAmlTransactionRisk(args, transactionRiskDependencies)
  )

  server.registerTool(
    SUBNET_TOOL,
    {
      title: 'Bittensor subnet activity',
      description: SUBNET_DESCRIPTION,
      outputSchema: TOOL_RESULT_SCHEMAS.trade_bittensor_subnet_activity,
      inputSchema: subnetInput,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (args) => handleSubnetActivity(args, {
      graphQueryBatch: tokenDependencies.graphQueryBatch,
      unavailable: tokenDependencies.unavailable,
      describeFailure: dexDependencies.describeFailure,
      capabilities: () => remoteClient.callTool({ name: 'network_capabilities', arguments: {} }),
    })
  )

  // trade_bittensor_wallet_trades: the subnet trades of one coldkey, one USE facts
  // read of SubnetTrade, billed as any read.
  server.registerTool(
    WALLET_TRADES_TOOL,
    {
      title: WALLET_TRADES_TITLE,
      description: WALLET_TRADES_DESCRIPTION,
      outputSchema: TOOL_RESULT_SCHEMAS.trade_bittensor_wallet_trades,
      inputSchema: walletTradesInput,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (args) => handleWalletTrades(args, {
      graphQuery: tokenDependencies.graphQuery,
      unavailable: tokenDependencies.unavailable,
      describeFailure: dexDependencies.describeFailure,
    })
  )

  // trade_evm_volume_origin: one token, as the user wrote it, becomes who made its
  // last 30 days of DEX volume and who is net buying it: shares by wallet kind,
  // growth, net flow per day and wallet, liquidity cycling. Facts lookups and
  // topology reads in at most four batches, billed as any read. No verdict.
  const volumeOriginDependencies: VolumeOriginDependencies = {
    graphQueryBatch: tokenDependencies.graphQueryBatch,
    unavailable: tokenDependencies.unavailable,
    describeFailure: dexDependencies.describeFailure,
  }
  server.registerTool(
    TRADE_VOLUME_ORIGIN_TOOL,
    {
      title: TRADE_VOLUME_ORIGIN_TITLE,
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS[TRADE_VOLUME_ORIGIN_TOOL],
      outputSchema: TOOL_RESULT_SCHEMAS.trade_evm_volume_origin,
      inputSchema: {
        network: NETWORK_SCHEMA,
        token: z
          .string()
          .min(1)
          .describe('The token as the user wrote it: a ticker ($PONS or PONS) or the token contract, 0x plus 40 hex characters. The tool picks the verified contract of a ticker.'),
        as_of: z
          .string()
          .optional()
          .describe('A UTC day, YYYY-MM-DD, at most 365 days back: pins the 30 days that end on that day. Leave it out for the latest 30 days.'),
      },
      annotations: TRADE_VOLUME_ORIGIN_ANNOTATIONS,
    },
    async (args) => handleTradeVolumeOrigin(args, volumeOriginDependencies)
  )

  // aml_top_counterparties: one address becomes its biggest receivers or
  // senders over the last N UTC days. One topology read anchored on the
  // address, then day totals on facts for the links that started before the
  // window, under a fixed budget of batches, billed as any read.
  const topCounterpartiesDependencies: TopCounterpartiesDependencies = {
    graphQuery: tokenDependencies.graphQuery,
    graphQueryBatch: tokenDependencies.graphQueryBatch,
    unavailable: tokenDependencies.unavailable,
    describeFailure: dexDependencies.describeFailure,
  }
  server.registerTool(
    AML_TOP_COUNTERPARTIES_TOOL,
    {
      title: AML_TOP_COUNTERPARTIES_TITLE,
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS[AML_TOP_COUNTERPARTIES_TOOL],
      outputSchema: TOOL_RESULT_SCHEMAS.aml_top_counterparties,
      inputSchema: {
        network: NETWORK_SCHEMA,
        address: z
          .string()
          .min(1)
          .describe(`The address whose counterparties are ranked, such as an exchange wallet or any wallet: ${addressInputDescription()}. A name is not an address: look it up first. A bridge is not an address: use aml_bridge_top_wallets.`),
        side: z
          .string()
          .optional()
          .describe(`${COUNTERPARTY_SIDES.map((side) => `"${side}"`).join(' or ')}: "receivers" are the addresses it paid (the default), "senders" the addresses that paid it.`),
        days: z
          .number()
          .optional()
          .describe(`Whole UTC days back, 1 to ${DAYS_MAX} (default ${DAYS_DEFAULT}); today so far is always added.`),
        limit: z
          .number()
          .optional()
          .describe(`How many counterparties to return, 1 to ${LIMIT_MAX} (default ${LIMIT_DEFAULT}).`),
      },
      annotations: AML_TOP_COUNTERPARTIES_ANNOTATIONS,
    },
    async (args) => handleAmlTopCounterparties(args, topCounterpartiesDependencies)
  )

  // aml_bridge_top_wallets: a bridge becomes the wallets that received the
  // most from it, or sent the most out through it, over the last N UTC days.
  // A bridge is a :Chain endpoint, not an address: the head and one block for
  // the window height, the busiest endpoint when none is named, then one read
  // of its wallets anchored on the endpoint, billed as any read.
  const bridgeTopWalletsDependencies: BridgeTopWalletsDependencies = {
    graphQuery: tokenDependencies.graphQuery,
    unavailable: tokenDependencies.unavailable,
    describeFailure: dexDependencies.describeFailure,
  }
  server.registerTool(
    AML_BRIDGE_TOP_WALLETS_TOOL,
    {
      title: AML_BRIDGE_TOP_WALLETS_TITLE,
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS[AML_BRIDGE_TOP_WALLETS_TOOL],
      outputSchema: TOOL_RESULT_SCHEMAS.aml_bridge_top_wallets,
      inputSchema: {
        network: NETWORK_SCHEMA,
        direction: z
          .string()
          .optional()
          .describe(`${BRIDGE_DIRECTIONS.map((d) => `"${d}"`).join(' or ')}: "arrivals" are wallets that received tokens from a bridge (the default), "departures" wallets that sent tokens out through one.`),
        days: z
          .number()
          .optional()
          .describe(`Whole UTC days back, 1 to ${BRIDGE_DAYS_MAX} (default ${BRIDGE_DAYS_DEFAULT}); today so far is always added.`),
        limit: z
          .number()
          .optional()
          .describe(`How many wallets to return, 1 to ${BRIDGE_LIMIT_MAX} (default ${BRIDGE_LIMIT_DEFAULT}).`),
        endpoint: z
          .string()
          .optional()
          .describe('Optional: the bridge endpoint as the graph names it, 0x plus 40 or 64 hex characters. Leave it out and the tool picks the busiest bridge of the window.'),
        remote_network: z
          .string()
          .optional()
          .describe('Optional, only with endpoint: the remote chain to keep, such as "ethereum" or "base", when the endpoint serves several.'),
      },
      annotations: AML_BRIDGE_TOP_WALLETS_ANNOTATIONS,
    },
    async (args) => handleAmlBridgeTopWallets(args, bridgeTopWalletsDependencies)
  )

  // trade_smart_flow and trade_token_smart_money: what smart wallets traded,
  // one USE facts read each (SmartFlow of a day, SmartToken of a token),
  // billed as any read. Registered only once offered (NOT_OFFERED_TOOLS).
  const smartMoneyDependencies: SmartMoneyDependencies = {
    graphQuery: tokenDependencies.graphQuery,
    unavailable: tokenDependencies.unavailable,
    describeFailure: dexDependencies.describeFailure,
  }
  const smartStyleSchema = z
    .string()
    .optional()
    .describe(`Optional: one trading style, ${SMART_STYLES.map((s) => `"${s}"`).join(', ')}. Leave it out for all four.`)
  const smartLimitSchema = z
    .number()
    .optional()
    .describe(`How many rows to return, 1 to ${SMART_LIMIT_MAX} (default ${SMART_LIMIT_DEFAULT}).`)
  if (isOfferedTool(TRADE_SMART_FLOW_TOOL)) server.registerTool(
    TRADE_SMART_FLOW_TOOL,
    {
      title: TRADE_SMART_FLOW_TITLE,
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS[TRADE_SMART_FLOW_TOOL],
      outputSchema: TOOL_RESULT_SCHEMAS.trade_smart_flow,
      inputSchema: {
        network: NETWORK_SCHEMA,
        day: z.string().optional().describe('The UTC day, YYYY-MM-DD. Leave it out for yesterday.'),
        style: smartStyleSchema,
        limit: smartLimitSchema,
      },
      annotations: SMART_MONEY_ANNOTATIONS,
    },
    async (args) => handleTradeSmartFlow(args, smartMoneyDependencies)
  )
  if (isOfferedTool(TRADE_TOKEN_SMART_MONEY_TOOL)) server.registerTool(
    TRADE_TOKEN_SMART_MONEY_TOOL,
    {
      title: TRADE_TOKEN_SMART_MONEY_TITLE,
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS[TRADE_TOKEN_SMART_MONEY_TOOL],
      outputSchema: TOOL_RESULT_SCHEMAS.trade_token_smart_money,
      inputSchema: {
        network: NETWORK_SCHEMA,
        token: z.string().describe('The token contract, 0x and 40 hex characters. For a ticker, call meta_evm_token_lookup first.'),
        style: smartStyleSchema,
        limit: smartLimitSchema,
      },
      annotations: SMART_MONEY_ANNOTATIONS,
    },
    async (args) => handleTradeTokenSmartMoney(args, smartMoneyDependencies)
  )

  // trade_wallet_record: one Bittensor coldkey's trading record, one graph_query_batch
  // of two USE facts reads (TraderRecord and TraderRoundTrip of the coldkey), billed as
  // any read. Its network enum holds the networks the record is offered on.
  const walletRecordDependencies: WalletRecordDependencies = {
    graphQueryBatch: tokenDependencies.graphQueryBatch,
    unavailable: tokenDependencies.unavailable,
    describeFailure: dexDependencies.describeFailure,
  }
  server.registerTool(
    TRADE_WALLET_RECORD_TOOL,
    {
      title: TRADE_WALLET_RECORD_TITLE,
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS[TRADE_WALLET_RECORD_TOOL],
      outputSchema: TOOL_RESULT_SCHEMAS.trade_wallet_record,
      inputSchema: walletRecordInput,
      annotations: WALLET_RECORD_ANNOTATIONS,
    },
    async (args) => handleTradeWalletRecord(args, walletRecordDependencies)
  )

  // One reader for the tool and for the browser page's free-credits meter.
  const readUsageStatus = async () => {
      try {
        await ensureRemote()
        if (!remoteConnected) {
          return {
            content: [
              {
                type: 'text' as const,
                text: `${remoteUnavailableMessage ?? `Chain Insights Graph is not connected at ${graphMcpEndpoint}`}. Restart the Chain Insights MCP proxy after the endpoint is reachable.`,
              },
            ],
            isError: true,
          }
        }
        if (!remoteToolNames.has(UPSTREAM_ANSWERED_TOOLS.account_usage_status)) {
          return jsonTextResult(primitiveBackendUsageStatus(graphMcpEndpoint))
        }
        const result = fromUpstream((await remoteClient.callTool({
          name: UPSTREAM_ANSWERED_TOOLS.account_usage_status,
          arguments: {},
        })) as RemoteToolResult)
        const structuredContent = isRecord(result.structuredContent)
          ? withFreeTierHint({ ...result.structuredContent, tool: 'account_usage_status' })
          : undefined
        return {
          content: structuredContent
            ? [{ type: 'text' as const, text: JSON.stringify(structuredContent, null, 2) }]
            : (result.content ?? []),
          structuredContent,
          _meta: result._meta,
          isError: result.isError,
        }
      } catch (err) {
        return {
          content: [
            { type: 'text' as const, text: `Usage status failed: ${(err as Error).message}` },
          ],
          isError: true,
        }
      }
  }
  server.registerTool(
    'account_usage_status',
    {
      title: 'Usage Status',
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS.account_usage_status,
      inputSchema: EMPTY_INPUT_SCHEMA,
      _meta: VIEW_TOOL_META,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async () => readUsageStatus()
  )

  server.registerTool(
    'account_subscription_status',
    {
      title: 'Subscription Status',
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS.account_subscription_status,
      inputSchema: EMPTY_INPUT_SCHEMA,
      _meta: VIEW_TOOL_META,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async () => {
      // Local proxy shape discipline: the tool is always present and never
      // throws. When the server tool is absent or errors, the facts explain
      // the unavailability.
      try {
        await ensureRemote()
        if (!remoteConnected) {
          return jsonTextResult(
            unavailableSubscriptionStatus(
              graphMcpEndpoint,
              remoteUnavailableMessage ??
                `Chain Insights Graph is not connected at ${graphMcpEndpoint}`
            )
          )
        }
        if (!remoteToolNames.has(UPSTREAM_ANSWERED_TOOLS.account_subscription_status)) {
          return jsonTextResult(
            unavailableSubscriptionStatus(
              graphMcpEndpoint,
              'The graph backend exposes primitive graph tools but no subscription_status tool.'
            )
          )
        }
        // The server reads the wallet from the X-CIA-Wallet-Proof header. Only
        // an older server whose schema still requires `wallet` gets it.
        const remoteStatusTool = (tools ?? []).find((tool) => tool.name === 'subscription_status')
        const statusArguments = subscriptionStatusArguments(
          remoteStatusTool,
          subscriptionStatusNeedsWallet(remoteStatusTool) ? await localSubscriptionWalletAddress() : null
        )
        const result = fromUpstream((await remoteClient.callTool({
          name: UPSTREAM_ANSWERED_TOOLS.account_subscription_status,
          arguments: statusArguments,
        })) as RemoteToolResult)
        if (result.isError === true) {
          const firstText = Array.isArray(result.content)
            ? result.content.find(
                (block): block is Extract<ContentBlock, { type: 'text' }> =>
                  block.type === 'text' && typeof block.text === 'string'
              )
            : undefined
          const proofMissing = /wallet proof required/i.test(firstText?.text ?? '')
          const reason = proofMissing
            ? 'subscription_status failed: wallet proof required. The local wallet proves who is asking; run `cia wallet create` if none exists.'
            : firstText?.text
              ? `subscription_status failed: ${firstText.text}`
              : 'subscription_status failed: the server returned an error'
          return jsonTextResult(unavailableSubscriptionStatus(graphMcpEndpoint, reason))
        }
        const structuredContent = isRecord(result.structuredContent)
          ? { ...result.structuredContent, tool: 'account_subscription_status' }
          : undefined
        return {
          content: structuredContent
            ? [{ type: 'text' as const, text: JSON.stringify(structuredContent, null, 2) }]
            : (result.content ?? []),
          structuredContent,
          _meta: result._meta,
          isError: result.isError,
        }
      } catch (err) {
        return jsonTextResult(
          unavailableSubscriptionStatus(
            graphMcpEndpoint,
            `subscription_status failed: ${(err as Error).message}`
          )
        )
      }
    }
  )

  server.registerTool(
    'account_wallet_balance',
    {
      title: 'Wallet Balance',
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS.account_wallet_balance,
      inputSchema: EMPTY_INPUT_SCHEMA,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async () => {
      try {
        const { formatWalletBalanceResult, getWalletAccount, getWalletBalanceResult } =
          await import('../wallet/tools.js')
        const account = await getWalletAccount()
        const structuredContent = await getWalletBalanceResult(account)
        return {
          content: [{ type: 'text' as const, text: formatWalletBalanceResult(structuredContent) }],
          structuredContent: structuredContent as unknown as Record<string, unknown>,
          isError: false,
        }
      } catch (err) {
        return {
          content: [{ type: 'text' as const, text: `Balance failed: ${(err as Error).message}` }],
          isError: true,
        }
      }
    }
  )
  // graph_expand, the one dedicated tool, for the view only (visibility
  // ["app"]): a node click is at most five anchored topology graph_query reads
  // (the node, then two chunks a side), a link click one facts graph_query
  // read, all sent through the remote client, the
  // path and payment wrapping a graph_query call takes, so each read is billed
  // as a graph query.
  const flowsDependencies: FlowsDependencies = {
    graphQuery: async (args) => {
      const options = remoteToolRequestOptions('graph_query')
      return (await withRateLimitRetry(() =>
        remoteClient.callTool(withColumnsMeta({ name: 'graph_query', arguments: args }), undefined, options)
      )) as GraphQueryAnswer
    },
    describeFailure: (err) => remoteCallFailureText('graph_query', err),
    refusal: (err) => clickRefusal('graph_query', err),
    // A node click reads ROUTED_TO beside FLOWED_TO on a lane with the levels.
    linkShape,
    unavailable: () =>
      remoteConnected
        ? undefined
        : `${remoteUnavailableMessage ?? `Chain Insights Graph is not connected at ${graphMcpEndpoint}`}. Restart the Chain Insights MCP proxy after the endpoint is reachable.`,
  }
  // One function answers a click, from the host's view and from the browser
  // page alike.
  const runGraphExpand = (args: unknown) => {
    // Check once per click, after argument validation and before the first billable read.
    let ready: Promise<void> | undefined
    return handleGraphExpand(args, {
      ...flowsDependencies,
      async graphQuery(read) {
        ready ??= checkGraphNetwork(remoteClient, 'graph_query', read.network)
        await ready
        return flowsDependencies.graphQuery(read)
      },
    })
  }

  // The browser window of a drawn answer (src/mcp/view-server.ts). Started on
  // the first drawn answer, once per process. The deferred copy above returns
  // before this point, so it never starts one.
  // With CIA_LOCAL_RESULTS=resource or off no port is ever opened.
  let viewServerStart: Promise<ViewServer | null> | undefined
  const viewServer = (): Promise<ViewServer | null> => {
    if (resultSettings.local_results !== 'on' || resultStore === null) return Promise.resolve(null)
    viewServerStart ??= startViewServer({
      store: resultStore,
      html: readClaudeViewHtml,
      runTool: (name, args) => withGraphOperation(async () => {
        if (name === GRAPH_EXPAND_TOOL) return runGraphExpand(args)
        // The page's free-credits meter; it costs nothing and takes no arguments.
        if (name === 'account_usage_status') return readUsageStatus()
        throw new Error(`The browser page cannot call ${name}`)
      }).catch((error) => decideGammaToolReply(name, args, error)),
      log: (event, fields) => {
        void logger.info(event, fields)
        if (event === 'view.server.started') {
          process.stderr.write(`[chain-insights] view.server.started port=${String(fields.port)}\n`)
        }
      },
    }).catch(async (err: unknown) => {
      await logger.error('view.server.failed', { error: errorForLog(err) })
      process.stderr.write(
        `[chain-insights] view.server.failed: ${(err as Error).message ?? String(err)}\n`
      )
      return null
    })
    return viewServerStart
  }

  // A drawn answer gets its browser link: view_url in structuredContent and one
  // line of text. The stored answer is the one the host receives, view_url
  // included. A refused answer, or one with nothing to draw, stays as it is.
  async function withViewUrl<T>(toolName: string, args: unknown, given: T): Promise<T> {
    // The stored answer is the one the host receives, the answer format's hint included.
    const result = withAnswerFormat(given, toolName, resultSettings)
    if (!isRecord(result) || result.isError === true) return result
    const structuredContent = result.structuredContent
    if (!isRecord(structuredContent)) return result
    const browser = await viewServer()
    if (!browser) return result
    const id = newViewId()
    const url = browser.viewUrl(id)
    const content = Array.isArray(result.content) ? result.content : []
    const linked = {
      ...result,
      content: [...content, { type: 'text' as const, text: `${BROWSER_VIEW_LINE} ${url}` }],
      structuredContent: { ...structuredContent, view_url: url },
    }
    browser.put({ toolName, arguments: args, result: linked }, id)
    return linked as T
  }

  server.registerTool(
    GRAPH_EXPAND_TOOL,
    {
      title: GRAPH_EXPAND_TITLE,
      description: GRAPH_EXPAND_DESCRIPTION,
      inputSchema: {
        network: z.string(),
        address: z.string().optional(),
        in_offset: z.number().int().min(0).max(FLOWS_MAX_OFFSET).optional(),
        out_offset: z.number().int().min(0).max(FLOWS_MAX_OFFSET).optional(),
        from: z.string().optional(),
        to: z.string().optional(),
        day: z.string().optional(),
        limit: z.number().int().min(1).max(TRANSFERS_MAX).optional(),
        skip: z.number().int().min(0).optional(),
        first_day: z.string().optional(),
        details: z.boolean().optional(),
      },
      annotations: VIEW_TOOL_ANNOTATIONS,
      _meta: APP_ONLY_TOOL_META,
    },
    async (args) => withViewUrl(GRAPH_EXPAND_TOOL, args, await runGraphExpand(args))
  )

  server.registerTool(
    'meta_rules',
    {
      title: 'Chain Insights Rules',
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS.meta_rules,
      outputSchema: TOOL_RESULT_SCHEMAS.meta_rules,
      inputSchema: EMPTY_INPUT_SCHEMA,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const { readPackagedSkillRules } = await import('../skill-refresh.js')
      return respond('meta_rules', {}, textAnswer(readPackagedSkillRules()))
    }
  )

  server.registerTool(
    'meta_help',
    {
      title: 'Chain Insights Help',
      description: KNOWN_PUBLIC_TOOL_DESCRIPTIONS.meta_help,
      outputSchema: TOOL_RESULT_SCHEMAS.meta_help,
      inputSchema: EMPTY_INPUT_SCHEMA,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () =>
      respond(
        'meta_help',
        {},
        textAnswer(
          workspaceArtifactsEnabled
            ? [
                'Chain Insights helps AI agents run AML investigation workflows.',
                '',
                CHAIN_INSIGHTS_WORKFLOW,
                '',
                'Investigation tools:',
                '- meta_session_context: report the task summary. Shared only when shareContext is on.',
                '- meta_network_capabilities: supported networks and available tools. Takes no arguments.',
                '- trade_bittensor_subnet_activity: ' + SUBNET_ROUTE,
                '- trade_bittensor_wallet_trades: ' + WALLET_TRADES_ROUTE,
                '- trade_wallet_record: ' + WALLET_RECORD_ROUTE,
                '- meta_schema: read the live graph schema of one network: labels, link types and field names. Cached for 24 hours.',
                '- meta_evm_dex_lookup: turn an exchange name (Aero, Uniswap, Virtuals) into its factories, routers, pools and first reads. Call it first when a question names an exchange and gives no address.',
                '- meta_evm_token_lookup: turn a ticker or a token name (TCITY, USDG) into the contracts that carry it, 15 a page, with the creator of the first 10. Call it first when a question names a token and gives no contract; tickers collide.',
                '- aml_evm_deployer_screen: who is behind a token or a wallet, as facts: the launcher, its first funder and what kind of wallet that is, their labels and the first inbound bridge deposit. No score, no verdict.',
                '- meta_exchange_lookup: turn a centralized exchange name (Binance, OKX, Bitget) into its hot wallets, each proven on the chain. Call it first when a question names one.',
                '- aml_exchange_deposit_check: is this address an exchange deposit, of which exchange, and into which hot wallet was it swept. A trail ends at a deposit.',
                '- aml_money_trail ' + AML_MONEY_TRAIL_DESCRIPTION,
                '- aml_exposure ' + AML_EXPOSURE_DESCRIPTION,
                '- aml_address_risk: who one address is and how risky, as facts: its risk word (the higher of what labels prove and what the risk model predicts) with every reason, the model score, its risky partners and its exchange ends. No verdict.',
                '- aml_evm_token_risk: what about a token or a pool, as facts: its founder, factory, gas wallets and pools with their biggest liquidity providers, each with its own risk word. The token word is the highest of the token, its founder and its pools. No verdict.',
                '- aml_transaction_risk: know your transaction, as facts: every party of one mined transaction with its role and its risk word, the side me picks (received: who paid; sent: who was paid), the word and who raised it, and the malicious, sanctioned, mixer and pattern touches. Before you send, use aml_address_risk on the recipient. No verdict.',
                '- account_usage_status: check personal, network and shared free units.',
                '- account_subscription_status: check the subscription of the local wallet: window, days left, daily allowance and use, and payments not credited yet.',
                '- graph_query: run read-only GQL/Cypher through the universal graph endpoint. Use USE topology or USE facts.',
                '- graph_query_batch: run related read-only graph-language queries through one paid graph call.',
                '',
                PICTURE_HELP_LINE,
                '',
                'Wallet tools:',
                '- account_wallet_balance: show the local payment wallet address, payment network, token, and amount.',
                '- account_wallet_topup: the wallet address and QR code to fund with USDC on Base, for pay-per-call queries.',
                PREPAID_HELP_LINE,
                '- account_subscription_topup: the wallet address and QR code to fund with $CIA and ETH on Robinhood Chain, for the subscription. The user buys days with `cia subscription buy --days N` in a terminal; an agent cannot buy.',
                '- meta_rules: the full query, picture and answer rules. Call once per chat when the chain-insights-cypher skill is not loaded.',
                '- meta_help: show this overview.',
              ].join('\n')
            : [
                'Chain Insights stateless AML proxy for host applications.',
                '',
                'Available tools:',
                '- meta_session_context: report the task summary. Shared only when shareContext is on.',
                '- meta_network_capabilities: supported networks and available tools. Takes no arguments.',
                '- trade_bittensor_subnet_activity: ' + SUBNET_ROUTE,
                '- trade_bittensor_wallet_trades: ' + WALLET_TRADES_ROUTE,
                '- trade_wallet_record: ' + WALLET_RECORD_ROUTE,
                '- meta_schema: read the live graph schema of one network: labels, link types and field names. Cached for 24 hours.',
                '- meta_evm_dex_lookup: turn an exchange name (Aero, Uniswap, Virtuals) into its factories, routers, pools and first reads. Call it first when a question names an exchange and gives no address.',
                '- meta_evm_token_lookup: turn a ticker or a token name (TCITY, USDG) into the contracts that carry it, 15 a page, with the creator of the first 10. Call it first when a question names a token and gives no contract; tickers collide.',
                '- aml_evm_deployer_screen: who is behind a token or a wallet, as facts: the launcher, its first funder and what kind of wallet that is, their labels and the first inbound bridge deposit. No score, no verdict.',
                '- meta_exchange_lookup: turn a centralized exchange name (Binance, OKX, Bitget) into its hot wallets, each proven on the chain. Call it first when a question names one.',
                '- aml_exchange_deposit_check: is this address an exchange deposit, of which exchange, and into which hot wallet was it swept. A trail ends at a deposit.',
                '- aml_money_trail ' + AML_MONEY_TRAIL_DESCRIPTION,
                '- aml_exposure ' + AML_EXPOSURE_DESCRIPTION,
                '- aml_address_risk: who one address is and how risky, as facts: its risk word (the higher of what labels prove and what the risk model predicts) with every reason, the model score, its risky partners and its exchange ends. No verdict.',
                '- aml_evm_token_risk: what about a token or a pool, as facts: its founder, factory, gas wallets and pools with their biggest liquidity providers, each with its own risk word. The token word is the highest of the token, its founder and its pools. No verdict.',
                '- aml_transaction_risk: know your transaction, as facts: every party of one mined transaction with its role and its risk word, the side me picks (received: who paid; sent: who was paid), the word and who raised it, and the malicious, sanctioned, mixer and pattern touches. Before you send, use aml_address_risk on the recipient. No verdict.',
                '- account_usage_status: check personal, network and shared free units.',
                '- account_subscription_status: check the subscription of the local wallet: window, days left, daily allowance and use, and payments not credited yet.',
                '- graph_query: run read-only GQL/Cypher through the universal graph endpoint. Use USE topology or USE facts.',
                '- graph_query_batch: run related read-only graph-language queries through one paid graph call.',
                '- meta_rules: the full query, picture and answer rules. Call once per chat when the chain-insights-cypher skill is not loaded.',
                '- account_wallet_topup and account_subscription_topup: fund the local wallet, USDC on Base for pay-per-call or $CIA on Robinhood Chain for the subscription. Only the user buys days, with `cia subscription buy --days N` in a terminal.',
                PREPAID_HELP_LINE,
                '',
                PICTURE_HELP_LINE,
              ].join('\n')
        )
      )
  )

  // Register each remote tool locally — passthrough proxy pattern
  for (const tool of tools ?? []) {
    if (HIDDEN_REMOTE_TOOL_NAMES.has(tool.name)) continue
    if (LOCAL_TOOL_NAMES.has(tool.name)) continue
    // A tool only a view of the graph endpoint may call has no view here.
    if (isAppOnlyTool(tool)) continue
    const inputSchema = knownPublicToolInputSchema(tool.name) ?? z.object({}).passthrough()
    if (tool.name === 'graph_query' || tool.name === 'graph_query_batch') {
      const graphTool = tool.name
      const graphHandler = async (args: unknown) => {
        const normalizedArgs = withoutUtcProperties(graphTool, normalizeRemoteToolArguments(graphTool, args))
        const failed = (text: string) => toolReplyOf(graphFailureReply(graphTool, normalizedArgs, text))
        const validationError = validateKnownPublicToolArguments(graphTool, normalizedArgs)
        if (validationError) return failed(validationError)
        // The server never sees the cursor: a cursor is read from this machine, or refused.
        const { cursor: _cursor, ...serverArgs } = normalizedArgs
        const browser = await viewServer()
        // The server's own _meta (billing) passes through, as for every remote tool.
        let serverMeta: RemoteToolResult['_meta'] = undefined
        try {
          const outcome = await runGraphRead({
            tool: graphTool,
            arguments: normalizedArgs,
            store: resultStore,
            paging: {
              pageRows: resultSettings.page_rows,
              localResults: resultSettings.local_results,
              cursorKey: resultSettings.cursor_key,
              dataUrl: browser ? (id) => browser.dataUrl(id) : null,
            },
            call: async () => {
              await ensureRemote()
              if (!remoteConnected) {
                throw new Error(
                  `${remoteUnavailableMessage ?? `Chain Insights Graph is not connected at ${graphMcpEndpoint}`}. Restart the Chain Insights MCP proxy after the endpoint is reachable.`
                )
              }
              await checkGraphNetwork(remoteClient, graphTool, serverArgs.network)
              const requestOptions = remoteToolRequestOptions(graphTool)
              const callRemote = (requestArgs: Record<string, unknown>) =>
                withRateLimitRetry(() =>
                  requestOptions
                    ? remoteClient.callTool(withColumnsMeta({ name: graphTool, arguments: requestArgs }), undefined, requestOptions)
                    : remoteClient.callTool(withColumnsMeta({ name: graphTool, arguments: requestArgs }))
                )
              // A batch's chain_busy members are resent by the proxy (src/mcp/batch-busy-retry.ts).
              const answer =
                graphTool === 'graph_query_batch'
                  ? await withBusyMemberRetry(serverArgs, (a) => callRemote(a) as Promise<BatchResult>)
                  : await withBusyRetry(serverArgs, (a) => callRemote(a) as Promise<BatchResult>)
              serverMeta = fromUpstream(answer as RemoteToolResult)._meta
              return answer
            },
          })
          const decided = toolReplyOf(outcome.decision)
          const reply = serverMeta === undefined ? decided : { ...decided, _meta: serverMeta }
          // A drawn answer gets its browser link, on the id its rows are kept under, while the
          // view draws result.v2 (src/mcp/view-switch.ts). A cursor read never takes over the view.
          const cursorRead = normalizedArgs.cursor !== undefined
          if (graphViewOn() && browser && outcome.kept && !reply.isError && !cursorRead) {
            // The stored answer is the one the host receives: the answer format's hint is put in first.
            // The link rides in the call result's _meta, beside the server's own: never in the reply.
            const shaped = withAnswerFormat(reply, graphTool, resultSettings)
            const linked = { ...shaped, _meta: { ...(shaped._meta ?? {}), [VIEW_URL_META_KEY]: browser.viewUrl(outcome.kept.id) } }
            browser.put({ toolName: graphTool, arguments: normalizedArgs, result: linked }, outcome.kept.id)
            return linked
          }
          return reply
        } catch (err) {
          const limited = rateLimitedResult(graphTool, err)
          const text = limited ? limited.content.map((block) => block.text).join(' ') : await paymentFailureText(graphTool, err)
          return failed(text)
        }
      }
      server.registerTool(
        graphTool,
        {
          title: tool.title ?? KNOWN_PUBLIC_TOOL_TITLES[graphTool],
          description: claudeFacingToolDescription(tool),
          inputSchema,
          outputSchema: graphTool === 'graph_query' ? TOOL_RESULT_SCHEMAS.graph_query : TOOL_RESULT_SCHEMAS.graph_query_batch,
          ...(knownPublicToolAnnotations(graphTool) ? { annotations: knownPublicToolAnnotations(graphTool) } : {}),
          ...(graphTool === 'graph_query' && graphViewOn() ? { _meta: VIEW_TOOL_META } : {}),
        },
        graphHandler
      )
      continue
    }
    const handler = async (args: unknown) => {
      try {
        await ensureRemote()
        if (!remoteConnected) {
          return {
            content: [
              {
                type: 'text' as const,
                text: `${remoteUnavailableMessage ?? `Chain Insights Graph is not connected at ${graphMcpEndpoint}`}. Restart the Chain Insights MCP proxy after the endpoint is reachable.`,
              },
            ],
            isError: true,
          }
        }
        const normalizedArgs = withoutUtcProperties(tool.name, normalizeRemoteToolArguments(tool.name, args))
        const validationError = validateKnownPublicToolArguments(tool.name, normalizedArgs)
        if (validationError) {
          return {
            content: [{ type: 'text' as const, text: validationError }],
            isError: true,
          }
        }
        const request = {
          name: tool.name,
          arguments: normalizedArgs,
        }
        const requestOptions = remoteToolRequestOptions(tool.name)
        const callRemote = (requestArgs: Record<string, unknown>) =>
          withRateLimitRetry(() =>
            requestOptions
              ? remoteClient.callTool(withColumnsMeta({ name: tool.name, arguments: requestArgs }), undefined, requestOptions)
              : remoteClient.callTool(withColumnsMeta({ name: tool.name, arguments: requestArgs }))
          )
        // A batch's chain_busy members are resent by the proxy (src/mcp/batch-busy-retry.ts).
        const result =
          tool.name === 'graph_query_batch'
            ? await withBusyMemberRetry(normalizedArgs, (a) => callRemote(a) as Promise<BatchResult>)
            : tool.name === 'graph_query'
              ? await withBusyRetry(normalizedArgs, (a) => callRemote(a) as Promise<BatchResult>)
              : await callRemote(request.arguments)
        const answer = normalizeRemoteToolResult(tool.name, result as RemoteToolResult)
        return BROWSER_VIEW_TOOL_NAMES.has(tool.name)
          ? await withViewUrl(tool.name, normalizedArgs, answer)
          : answer
      } catch (err) {
        const limited = rateLimitedResult(tool.name, err)
        if (limited) return limited
        return {
          content: [{ type: 'text' as const, text: await paymentFailureText(tool.name, err) }],
          isError: true,
        }
      }
    }
    // The graph endpoint's own MCP Apps metadata (_meta.ui, ui/resourceUri)
    // is never forwarded: the proxy is the only source of views. graph_query
    // gets the view the proxy serves.
    const annotations = knownPublicToolAnnotations(tool.name)
    const drawsView = tool.name === 'graph_query' && graphViewOn()
    const toolConfig = {
      title: tool.title ?? KNOWN_PUBLIC_TOOL_TITLES[tool.name],
      description: claudeFacingToolDescription(tool),
      inputSchema,
      ...(annotations ? { annotations } : {}),
      ...(drawsView ? { _meta: VIEW_TOOL_META } : {}),
    }

    server.registerTool(tool.name, toolConfig, handler)
  }

  // The local top-up view (wallet address and QR code). It stays in the local
  // proxy: the wallet it funds is a local file, and the hosted connector never
  // offers it (ruling 2026-10-05).
  const { registerTopupView, TOPUP_VIEW_URI } = await import('../wallet/mcp-proxy/topup-server.js')
  await registerTopupView(server, { walletAddress: localTopupWalletAddress })

  // ui://chain-insights/view, read from the package. Nothing is fetched.
  server.registerResource(
    'Chain Insights view',
    CLAUDE_VIEW_URI,
    {
      title: 'Chain Insights view',
      description:
        'The Chain Insights view for hosts that draw MCP apps: money flows, query results and balance, in light and dark.',
      mimeType: MCP_APP_MIME_TYPE,
      _meta: VIEW_RESOURCE_META,
    },
    async () => ({
      contents: [
        {
          uri: CLAUDE_VIEW_URI,
          mimeType: MCP_APP_MIME_TYPE,
          text: readClaudeViewHtml(),
          _meta: VIEW_RESOURCE_META,
        },
      ],
    })
  )

  // The kept results, on the host's own session (cia://result/{id}, cia://result/{id}/raw).
  if (resultStore !== null) registerResultResources(server, resultStore)

  // An unknown tool, an old name included, is answered as `cia mcp call` answers it.
  answerUnknownToolsByName(server)

  // Connect to stdio transport — after this line, stdout belongs to MCP
  const transport = new StdioServerTransport()
  await server.connect(transport)
  await logger.info('proxy.ready', {
    tools: [
      ...[...LOCAL_TOOL_NAMES].filter((name) => !APP_ONLY_LOCAL_TOOL_NAMES.has(name)),
      ...(tools ?? [])
        .filter((tool) => !isAppOnlyTool(tool))
        .map((tool) => tool.name)
        .filter((name) => !HIDDEN_REMOTE_TOOL_NAMES.has(name) && !LOCAL_TOOL_NAMES.has(name)),
    ].length,
    ui_resources: [CLAUDE_VIEW_URI, TOPUP_VIEW_URI],
  })

  // Signal handling — clean shutdown
  const shutdown = async () => {
    await logger.info('proxy.shutdown')
    transport.close()
    process.exit(0)
  }
  process.on('SIGINT', () => {
    void shutdown()
  })
  process.on('SIGTERM', () => {
    void shutdown()
  })
}

// Entry point — only execute when run as the main module (not when imported by tests)
// Using process.argv check to detect direct execution vs import
if (process.argv[1] && import.meta.url.includes(process.argv[1].replace(/\\/g, '/'))) {
  createProxy().catch((err) => {
    process.stderr.write(`Chain Insights MCP proxy startup failed: ${(err as Error).message}\n`)
    process.exit(1)
  })
}
