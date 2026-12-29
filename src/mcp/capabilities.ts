import type { InvestigatorConfig } from '../config/schema.js'
import { gammaSelected } from '../gamma/transport.js'
import { applyMcpAuthHeaders, resolveGraphMcpEndpoint } from './client.js'
import { sessionFetch } from './session-context.js'
import { swapLinkShape, type SwapLinkShape } from './layer-routing.js'
import { authKindsOf, type AuthKind } from './auth-kind.js'
import { isOfferedTool } from './result/core.js'

export interface NetworkTopologyLayer {
  enabled: boolean
  coverage?: {
    from_block?: number
    to_block?: number
    from_timestamp?: string
    to_timestamp?: string
    chain_tip_block?: number
    blocks_behind_tip?: number
    /** Lowest height among the raw-data lanes that have started. Above it an empty answer may mean "not indexed yet". */
    complete_through_block?: number
  }
}

export interface NetworkLayerCapability {
  enabled: boolean
  live?: NetworkTopologyLayer
  archive?: NetworkTopologyLayer
  /** The relationships a facts layer serves, when the server lists them. */
  relationships?: string[]
  subnet_reads?: string[]
}

/**
 * A block the server publishes about one layer's limits. The mirror repeats it
 * exactly as it came: the members named below are the ones known today, and
 * any other member the server adds is kept. Read a limit from the block, never
 * from a number written elsewhere.
 */
export type NetworkAdmissionBlock = Record<string, unknown>

/** `USE chain`: the lookups, the ceilings and the slots of the chain layer. */
export interface ChainAdmission extends NetworkAdmissionBlock {
  enabled: boolean
  /** ok, or the reason the layer is off or behind. */
  status?: string
  rules_version?: string
  grammar?: string
  /** The labels of `USE chain`, such as Transaction, Block, Head and Address. */
  lookups?: string[]
  ceiling_seconds?: Record<string, number>
  slots?: number
  past_slots?: number
  slots_per_caller?: number
  calls_per_second_per_caller?: number
  batch_max?: number
  call_gas?: number
  head_ttl_ms?: number
  max_head_age_seconds?: number
  /** How many blocks below the tip a past `Address` read (`at_block`) must be. Read it here, never write it down. */
  at_block_min_depth?: number
}

/** `USE topology`: the shape rules, when the server publishes them. */
export interface TopologyAdmission extends NetworkAdmissionBlock {
  rules_version?: string
  max_hops_per_path?: number
  max_limit?: number
  slots?: number
}

/** `USE facts`: the read contract, when the server publishes it. */
export interface FactsAdmission extends NetworkAdmissionBlock {
  rules_version?: string
  window_days?: number
  max_rows?: number
  max_hops?: number
}

export interface NetworkCapability {
  network: string
  display_name?: string
  status: string
  /** Readiness of the named route. Older endpoints may omit this. */
  state?: 'ready' | 'not_ready'
  default?: boolean
  /** The layers as the server sent them. Absent when the server sent none. */
  layers?: Record<string, NetworkLayerCapability>
  tools: Record<string, string>
  /** The three layer blocks below are repeated exactly as sent, and absent when not sent. */
  chain_admission?: ChainAdmission
  topology_admission?: TopologyAdmission
  facts_admission?: FactsAdmission
  coverage?: {
    from_block?: number
    to_block?: number
    from_timestamp?: string
    to_timestamp?: string
    chain_tip_block?: number
    blocks_behind_tip?: number
    /** Lowest height among the raw-data lanes that have started. Above it an empty answer may mean "not indexed yet". */
    complete_through_block?: number
  }
  freshness?: {
    last_processed_at?: string
    last_successful_sync_at?: string
    max_data_age_seconds?: number
    last_processing_duration_seconds?: number
    /** The chain node's own head block, and how old that reading is. */
    chain_head_block?: number
    chain_head_age_seconds?: number
    warehouse_blocks_behind_head?: number
    graph_blocks_behind_head?: number
  }
  lane_progress?: NetworkLaneProgress[]
  graph_progress?: NetworkGraphProgress
  /**
   * How the accounts of this network prove they own their address: the
   * `auth_kind` values `aml_address_risk` can answer here. Added by
   * withAuthKinds, in the answer of `meta_network_capabilities` only, for a
   * network the proxy knows; absent for any other.
   */
  auth_kinds?: AuthKind[]
}

/** One writer lane's committed height. null: the lane has not started. */
export interface NetworkLaneProgress {
  lane: string
  height: number | null
}

/**
 * How far each block layer of the topology graph reaches, and how far the
 * money family reaches (`complete_through_block`). `families` is absent on a
 * server that does not group its layers into families.
 */
export interface NetworkGraphProgress {
  complete_through_block: number
  layers: { layer: string; position: number }[]
  families?: NetworkGraphFamily[]
}

/**
 * One layer family as the server reports it. A block family carries the block
 * it is complete through and its lag behind the head (null on a server that
 * knows no head). `annotations` follows runs, not blocks: both numbers are null
 * and `fresh` says whether its last run is current.
 */
export interface NetworkGraphFamily {
  name: string
  complete_through_block: number | null
  blocks_behind_head: number | null
  fresh?: boolean
  layers: string[]
  /** The link types the family serves, when the server lists them. */
  link_types?: string[]
  /** The level of each levelled link type of the family, when the server reports it. */
  link_levels?: Record<string, number>
}

export interface NetworkCapabilitiesDocument {
  schema: 'chain-insights.network-capabilities.v1'
  networks: NetworkCapability[]
}

const AVAILABLE_TOOLS_PER_LINE = 3

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// A tool not offered yet (NOT_OFFERED_TOOLS of src/mcp/result/core.ts) is
// dropped, even when the server marks it available: the proxy does not serve it.
function advertisedTools(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {}
  const tools: Record<string, string> = {}
  for (const [name, status] of Object.entries(raw)) {
    if (name.trim() !== '' && typeof status === 'string' && isOfferedTool(name)) tools[name] = status
  }
  return tools
}

function advertisedLaneProgress(raw: unknown): NetworkLaneProgress[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const lanes: NetworkLaneProgress[] = []
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.lane !== 'string' || entry.lane.trim() === '') continue
    if (typeof entry.height === 'number') lanes.push({ lane: entry.lane, height: entry.height })
    else if (entry.height === null) lanes.push({ lane: entry.lane, height: null })
  }
  return lanes
}

function isNumberOrNull(value: unknown): value is number | null {
  return value === null || typeof value === 'number'
}

/** One family entry, or null when any member has the wrong shape. */
function advertisedGraphFamily(entry: unknown): NetworkGraphFamily | null {
  if (!isRecord(entry) || typeof entry.name !== 'string' || entry.name.trim() === '') return null
  if (!isNumberOrNull(entry.complete_through_block)) return null
  const behind = entry.blocks_behind_head === undefined ? null : entry.blocks_behind_head
  if (!isNumberOrNull(behind)) return null
  if (entry.fresh !== undefined && typeof entry.fresh !== 'boolean') return null
  if (!Array.isArray(entry.layers) || !entry.layers.every((layer) => typeof layer === 'string'))
    return null
  const linkTypes =
    Array.isArray(entry.link_types) && entry.link_types.every((type) => typeof type === 'string')
      ? [...(entry.link_types as string[])]
      : undefined
  const linkLevels = isRecord(entry.link_levels)
    ? Object.fromEntries(
        Object.entries(entry.link_levels).filter(
          (pair): pair is [string, number] => typeof pair[1] === 'number'
        )
      )
    : undefined
  return {
    name: entry.name,
    complete_through_block: entry.complete_through_block,
    blocks_behind_head: behind,
    ...(typeof entry.fresh === 'boolean' ? { fresh: entry.fresh } : {}),
    layers: [...(entry.layers as string[])],
    ...(linkTypes ? { link_types: linkTypes } : {}),
    ...(linkLevels ? { link_levels: linkLevels } : {}),
  }
}

/** The families list, whole or not at all: one entry with a bad shape drops it. */
function advertisedGraphFamilies(raw: unknown): NetworkGraphFamily[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const families: NetworkGraphFamily[] = []
  for (const entry of raw) {
    const family = advertisedGraphFamily(entry)
    if (family === null) return undefined
    families.push(family)
  }
  return families
}

function advertisedGraphProgress(raw: unknown): NetworkGraphProgress | undefined {
  if (!isRecord(raw) || typeof raw.complete_through_block !== 'number') return undefined
  if (!Array.isArray(raw.layers)) return undefined
  const layers: NetworkGraphProgress['layers'] = []
  for (const entry of raw.layers) {
    if (!isRecord(entry) || typeof entry.layer !== 'string' || typeof entry.position !== 'number')
      continue
    layers.push({ layer: entry.layer, position: entry.position })
  }
  const progress: NetworkGraphProgress = {
    complete_through_block: raw.complete_through_block,
    layers,
  }
  const families = advertisedGraphFamilies(raw.families)
  if (families) progress.families = families
  return progress
}

function advertisedNetwork(raw: unknown): NetworkCapability | null {
  if (!isRecord(raw) || typeof raw.network !== 'string' || raw.network.trim() === '') {
    return null
  }
  const network = raw.network.trim()
  if (network.toLowerCase() === 'ethereum' && raw.network !== 'ethereum') return null
  const capability: NetworkCapability = {
    network,
    display_name:
      typeof raw.display_name === 'string' && raw.display_name.trim() !== ''
        ? raw.display_name
        : network,
    status: typeof raw.status === 'string' && raw.status.trim() !== ''
      ? raw.status
      : network === 'ethereum' ? 'unknown' : 'live',
    ...(raw.state === 'ready' || raw.state === 'not_ready' ? { state: raw.state } : {}),
    tools: advertisedTools(raw.tools),
  }
  // The layer blocks are the server's own words about its limits. They pass
  // through exactly as sent: nothing is added, no default is invented and no
  // member is dropped. A block the server did not send stays absent.
  if (isRecord(raw.layers)) capability.layers = raw.layers as NetworkCapability['layers']
  if (isRecord(raw.chain_admission)) {
    capability.chain_admission = raw.chain_admission as unknown as ChainAdmission
  }
  if (isRecord(raw.topology_admission)) {
    capability.topology_admission = raw.topology_admission as TopologyAdmission
  }
  if (isRecord(raw.facts_admission)) {
    capability.facts_admission = raw.facts_admission as FactsAdmission
  }
  if (raw.default === true) capability.default = true
  if (raw.default === false) capability.default = false
  if (isRecord(raw.coverage)) capability.coverage = raw.coverage as NetworkCapability['coverage']
  if (isRecord(raw.freshness))
    capability.freshness = raw.freshness as NetworkCapability['freshness']
  const laneProgress = advertisedLaneProgress(raw.lane_progress)
  if (laneProgress) capability.lane_progress = laneProgress
  const graphProgress = advertisedGraphProgress(raw.graph_progress)
  if (graphProgress) capability.graph_progress = graphProgress
  return capability
}

/** Repeat GraphRAG's network list. CIA does not add, drop, or invent names. */
export function mirrorGraphNetworkCapabilities(document: {
  networks: unknown[]
}): NetworkCapabilitiesDocument {
  return {
    schema: 'chain-insights.network-capabilities.v1',
    networks: document.networks
      .map((network) => advertisedNetwork(network))
      .filter((network): network is NetworkCapability => network !== null),
  }
}

/**
 * The answer of `meta_network_capabilities`: the mirrored list, with
 * `auth_kinds` on each network the proxy knows (src/mcp/auth-kind.ts). It adds
 * no network, and nothing to a network it does not know. `cia network --json`
 * stays the server's reply and never comes through here.
 */
export function withAuthKinds(document: NetworkCapabilitiesDocument): NetworkCapabilitiesDocument {
  return {
    ...document,
    networks: document.networks.map((network) => {
      const authKinds = authKindsOf(network.network)
      return authKinds ? { ...network, auth_kinds: authKinds } : network
    }),
  }
}

function publicNetworkCapabilities(
  document: NetworkCapabilitiesDocument
): NetworkCapabilitiesDocument {
  return mirrorGraphNetworkCapabilities(document)
}

function metadataNetworksUrl(endpoint: string): URL {
  const url = new URL(endpoint)
  url.pathname = '/metadata/networks'
  url.search = ''
  url.hash = ''
  return url
}

export async function fetchNetworkCapabilities(
  config: Pick<InvestigatorConfig, 'graphMcpAuthToken' | 'graphMcpMode' | 'graphMcpEndpoint'>
): Promise<NetworkCapabilitiesDocument> {
  const endpoint = resolveGraphMcpEndpoint(config)
  const request = metadataNetworksUrl(endpoint)
  const headers = new Headers()
  const token = config.graphMcpAuthToken?.trim()
  if (token && !(await gammaSelected())) {
    applyMcpAuthHeaders(headers, token)
  }
  let response: Response
  try {
    const send = sessionFetch(fetch)
    response = await send(request, { headers })
  } catch (err) {
    throw new Error(`network capabilities unavailable at ${request}: ${(err as Error).message}`)
  }
  if (!response.ok) {
    throw new Error(`network capabilities unavailable at ${request}: HTTP ${response.status}`)
  }
  const parsed = (await response.json()) as NetworkCapabilitiesDocument
  if (
    parsed.schema !== 'chain-insights.network-capabilities.v1' ||
    !Array.isArray(parsed.networks)
  ) {
    throw new Error('network capabilities response has unsupported schema')
  }
  return publicNetworkCapabilities(parsed)
}

// A route can be listed as live while its stores are warming up. Ethereum
// requires explicit readiness. Existing networks also work on older endpoints.
export function networkReady(network: NetworkCapability): boolean {
  return network.network === 'ethereum'
    ? network.state === 'ready' && network.status === 'live'
    : network.state !== 'not_ready'
}

function availableTools(network: NetworkCapability): string[] {
  if (!networkReady(network)) return []
  const tools = Object.entries(network.tools ?? {})
    .filter(([name, status]) => status === 'available' && isOfferedTool(name))
    .map(([name]) => name)
  return tools.sort()
}

function availableToolLines(network: NetworkCapability): string[] {
  const tools = availableTools(network)
  if (tools.length === 0) return ['none']
  const lines: string[] = []
  for (let index = 0; index < tools.length; index += AVAILABLE_TOOLS_PER_LINE) {
    lines.push(tools.slice(index, index + AVAILABLE_TOOLS_PER_LINE).join(', '))
  }
  return lines
}

function shortDate(value?: string): string {
  if (!value) return ''
  return value.slice(0, 10)
}

function datasetLabel(network: NetworkCapability): string {
  const coverage = network.coverage
  if (!coverage) return 'unknown'
  const blockRange =
    coverage.from_block !== undefined && coverage.to_block !== undefined
      ? `${coverage.from_block}..${coverage.to_block}`
      : 'blocks unknown'
  const dateRange =
    coverage.from_timestamp && coverage.to_timestamp
      ? `${shortDate(coverage.from_timestamp)}..${shortDate(coverage.to_timestamp)}`
      : ''
  if (blockRange === 'blocks unknown' && dateRange === '') return 'unknown'
  if (blockRange === 'blocks unknown') return dateRange
  if (dateRange === '') return blockRange
  return `${blockRange} / ${dateRange}`
}

function displayName(network: NetworkCapability): string {
  return network.display_name || network.network
}

function statusLabel(network: NetworkCapability): string {
  if (!networkReady(network)) return 'not_ready'
  return network.default ? `${network.status} (default)` : network.status
}

function formatTable(headers: string[], rows: string[][], minimumWidths: number[]): string {
  const widths = headers.map((header, index) =>
    Math.max(
      minimumWidths[index] ?? 0,
      header.length,
      ...rows.map((row) => row[index]?.length ?? 0)
    )
  )
  const row = (values: string[]) =>
    values.map((value, index) => value.padEnd(widths[index]!)).join('  ')
  return [row(headers), widths.map((width) => '-'.repeat(width)).join('  '), ...rows.map(row)].join(
    '\n'
  )
}

export function formatNetworkOverview(document: NetworkCapabilitiesDocument): string {
  if (document.networks.length === 0) return 'No supported networks advertised.'
  const rows = document.networks.map((network) => [
    network.network,
    displayName(network),
    statusLabel(network),
    datasetLabel(network),
  ])
  const table = formatTable(['Identifier', 'Network', 'Status', 'Dataset'], rows, [0, 0, 0, 0])
  return table + '\n\nDetails: cia network <name>'
}

export function formatNetworkCapabilities(document: NetworkCapabilitiesDocument): string {
  if (document.networks.length === 0) return 'No supported networks advertised.'
  const networkRows = document.networks.flatMap((network) => {
    const toolLines = availableToolLines(network)
    return toolLines.map((toolLine, index) => [
      index === 0 ? displayName(network) : '',
      index === 0 ? datasetLabel(network) : '',
      toolLine,
    ])
  })
  return formatTable(['Network', 'Dataset', 'Chain Insights tools'], networkRows, [14, 38, 64])
}

export function findNetworkCapability(
  document: NetworkCapabilitiesDocument,
  name: string
): NetworkCapability | undefined {
  const normalizedName = name.trim().toLowerCase()
  if (!normalizedName) return undefined
  // A display name must never redirect an explicit network identifier.
  const exact = document.networks.filter((entry) => entry.network.toLowerCase() === normalizedName)
  if (exact.length > 0) return exact.length === 1 ? exact[0] : undefined
  if (['ethereum', 'robinhood', 'bittensor'].includes(normalizedName)) return undefined
  return document.networks.find((entry) => entry.display_name?.trim().toLowerCase() === normalizedName)
}

export function networksFromReply(value: unknown): unknown[] | undefined {
  if (!isRecord(value) || value.isError === true) return undefined
  const structured = value.structuredContent
  const facts = isRecord(structured) ? structured.facts : undefined
  const capabilities = isRecord(facts) ? facts.capabilities : undefined
  return isRecord(capabilities) && Array.isArray(capabilities.networks)
    ? capabilities.networks
    : undefined
}

/** Check the selected endpoint before sending a billable Ethereum read.
 * The server checks the query's actual source and range on every execution. */
export async function checkGraphNetwork(
  client: { callTool(request: { name: string; arguments: Record<string, unknown> }): Promise<unknown> },
  tool: 'graph_query' | 'graph_query_batch',
  network: unknown
): Promise<void> {
  if (typeof network !== 'string' || network.trim().toLowerCase() !== 'ethereum') return
  const answer = await client.callTool({ name: 'network_capabilities', arguments: {} })
  const networks = networksFromReply(answer)
  if (!networks) throw new Error('Network capabilities failed: cannot verify the Ethereum route.')
  const route = findNetworkCapability(mirrorGraphNetworkCapabilities({ networks }), 'ethereum')
  if (network !== 'ethereum' || route?.network !== 'ethereum' || !networkReady(route) || route.tools[tool] !== 'available') {
    throw new Error(`invalid_network: Check the live networks with meta_network_capabilities before using ${tool} with network=ethereum.`)
  }
}

/** Only writers present in the reply appear, in this order. */
const FOLLOW_LANES = [
  ['core_transfers_internal_follow', 'traces'],
  ['core_dex_follow', 'dex'],
  ['core_bridge_follow', 'bridge'],
  ['core_smart_account_follow', 'smart accounts'],
] as const

type LaneNames = readonly (readonly [string, string])[]
const KNOWN_LANES: LaneNames = [['core_transfers_source_head', 'receipts'], ...FOLLOW_LANES]
const BITTENSOR_LANES: LaneNames = [
  ['core_transfers_source_head', 'native receipts'],
  ['evm_core_transfers_source_head', 'EVM receipts'],
  ...FOLLOW_LANES,
]

/** The evidence worker's lane. It has its own table and never joins Indexing. */
const EVIDENCE_LANE = 'evidence_sync'

/** The plain name a lane prints as. An unknown lane prints as sent. */
export function laneDisplayName(lane: string): string {
  if (lane === EVIDENCE_LANE) return 'evidence'
  return KNOWN_LANES.find(([name]) => name === lane)?.[1] ?? lane
}

/** A graph layer prints as sent: it is the link kind a query names. */
export function layerDisplayName(layer: string): string {
  return layer
}

/** A family prints by its plain name: `smart_accounts` prints as "smart accounts". */
export function familyDisplayName(family: string): string {
  return family.replace(/_/g, ' ')
}

/** 87642448 -> "87,642,448", the same on every machine (no locale). */
export function groupThousands(value: number): string {
  const sign = value < 0 ? '-' : ''
  const digits = String(Math.trunc(Math.abs(value)))
  return sign + digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/** One row of a progress table. `behind` is absent with no head or no height. */
interface ProgressRow {
  label: string
  height: number | null
  /** Text printed in the height column instead of a number. */
  note?: string
  behind?: number
}

const DETAIL_LABEL_WIDTH = 18
const TABLE_LABEL_WIDTH = 30
const HEIGHT_MIN_WIDTH = 10
const LAG_HEADER = 'behind head'

function progressRows(
  entries: { label: string; height: number | null }[],
  head: number | undefined
): ProgressRow[] {
  return entries.map(({ label, height }) => ({
    label,
    height,
    ...(height === null ? { note: 'not started' } : {}),
    ...(height !== null && head !== undefined ? { behind: Math.max(0, head - height) } : {}),
  }))
}

function notReportedRow(label: string): ProgressRow {
  return { label, height: null, note: 'not reported' }
}

/**
 * The family rows, in the order the server sends them. A block family's lag is
 * the server's `blocks_behind_head` when available. On Bittensor that value
 * can refer to a warehouse ahead of the node. Count from the displayed
 * blockchain head for every table there. Annotations have no height or lag.
 */
function familyRows(
  families: NetworkGraphFamily[],
  head: number | undefined,
  network: string
): ProgressRow[] {
  return families.map((family) => {
    const label = familyDisplayName(family.name)
    const height = family.complete_through_block
    if (height === null) {
      const note = family.fresh === undefined ? 'not started' : family.fresh ? 'fresh' : 'walking'
      return { label, height: null, note }
    }
    if (head === undefined) return { label, height }
    const nodeLag = Math.max(0, head - height)
    const behind = network === 'bittensor' ? nodeLag : family.blocks_behind_head ?? nodeLag
    return { label, height, behind }
  })
}

function formatProgressTables(
  tables: { title: string; rows: ProgressRow[] }[],
  withLag: boolean
): string[] {
  const allRows = tables.flatMap((table) => table.rows)
  const labelWidth = Math.max(
    TABLE_LABEL_WIDTH,
    ...allRows.map((row) => row.label.length + 4),
    ...tables.map((table) => table.title.length + 2)
  )
  const heightWidth = Math.max(
    HEIGHT_MIN_WIDTH,
    ...allRows.map((row) => (row.height === null ? 0 : groupThousands(row.height).length))
  )
  const lagWidth = Math.max(
    LAG_HEADER.length,
    ...allRows.map((row) => (row.behind === undefined ? 0 : groupThousands(row.behind).length))
  )
  const lines: string[] = []
  for (const table of tables) {
    if (lines.length > 0) lines.push('')
    const header = table.title.padEnd(labelWidth) + 'height'
    lines.push(withLag ? header.padEnd(labelWidth + heightWidth + 2) + LAG_HEADER : header)
    for (const row of table.rows) {
      let line = `  ${row.label}`.padEnd(labelWidth)
      if (row.height === null) {
        line += row.note ?? ''
      } else {
        line += groupThousands(row.height).padStart(heightWidth)
        if (withLag && row.behind !== undefined) {
          line += '  ' + groupThousands(row.behind).padStart(lagWidth)
        }
      }
      lines.push(line.trimEnd())
    }
  }
  return lines
}

/**
 * `cia network <name>`: how far this network is indexed. The chain node's head
 * comes first; every row reads against it. Known lanes print by plain name,
 * unknown lanes as sent after them, the layer families by plain name in the
 * server's order, graph layers as sent, and evidence in its own table. Heights
 * are right-aligned, so a shorter height lines up by its last digit.
 * `--json` never comes through here.
 */
export function formatNetworkCapability(network: NetworkCapability): string {
  const headBlock = network.freshness?.chain_head_block
  const head = typeof headBlock === 'number' ? headBlock : undefined
  const detail: [string, string][] = [
    ['Network', displayName(network)],
    ['Identifier', network.network],
    ['Status', statusLabel(network)],
  ]
  if (head !== undefined) {
    const age = network.freshness?.chain_head_age_seconds
    const ageText = typeof age === 'number' ? `  (${groupThousands(age)} s old)` : ''
    detail.push(['Blockchain head', `${groupThousands(head)}${ageText}`])
  }

  const lanes = network.lane_progress ?? []
  const names = network.network === 'bittensor' ? BITTENSOR_LANES : KNOWN_LANES
  const known = names.flatMap(([name, label]) =>
    lanes.filter((lane) => lane.lane === name).map((lane) => ({ label, height: lane.height }))
  )
  const unknown = lanes
    .filter(
      (lane) => lane.lane !== EVIDENCE_LANE && !names.some(([name]) => name === lane.lane)
    )
    .map((lane) => ({ label: laneDisplayName(lane.lane), height: lane.height }))
  const indexing = [...known, ...unknown]
  const layers = (network.graph_progress?.layers ?? []).map((layer) => ({
    label: layerDisplayName(layer.layer),
    height: layer.position,
  }))
  const evidence = lanes
    .filter((lane) => lane.lane === EVIDENCE_LANE)
    .map((lane) => ({ label: laneDisplayName(lane.lane), height: lane.height }))

  const families = network.graph_progress?.families

  const tables = [
    {
      title: 'Indexing',
      rows: indexing.length > 0 ? progressRows(indexing, head) : [notReportedRow('indexing')],
    },
    // Absent on a server that sends no families: the table is left out, so the
    // screen of such a server stays as it was.
    ...(families ? [{ title: 'Families', rows: familyRows(families, head, network.network) }] : []),
    {
      title: 'Graph',
      rows: layers.length > 0 ? progressRows(layers, head) : [notReportedRow('graph')],
    },
    {
      title: 'Evidence',
      rows: evidence.length > 0 ? progressRows(evidence, head) : [notReportedRow('evidence')],
    },
  ]

  return [
    ...detail.map(([label, value]) => `${label.padEnd(DETAIL_LABEL_WIDTH)}${value}`),
    '',
    ...formatProgressTables(tables, head !== undefined),
  ].join('\n')
}

/**
 * The shape of a lane's swap links, read from its `network_capabilities` reply:
 * `levels` when its money family lists ROUTED_TO, else `route`. A call that
 * fails, or a reply that lists no such network, gives no shape (undefined): the
 * caller uses `route` for that one call and asks again on the next.
 */
export async function readSwapLinkShape(
  client: { callTool: (request: { name: string; arguments: Record<string, unknown> }) => Promise<unknown> },
  network: string
): Promise<SwapLinkShape | undefined> {
  try {
    const answer = await client.callTool({ name: 'network_capabilities', arguments: {} })
    const networks = networksFromReply(answer) ?? []
    const capability = findNetworkCapability(mirrorGraphNetworkCapabilities({ networks }), network)
    if (!capability) return undefined
    return swapLinkShape(capability.graph_progress?.families)
  } catch {
    return undefined
  }
}

/**
 * A lane's shape, kept `ttlMs` per network once a read gives one. A read that
 * gives none is never kept: that call answers `route`, the next reads again.
 */
export function keptSwapLinkShape(
  read: (network: string) => Promise<SwapLinkShape | undefined>,
  ttlMs: number,
  now: () => number = Date.now
): (network: string) => Promise<SwapLinkShape> {
  const kept = new Map<string, { shape: SwapLinkShape; at: number }>()
  return async (network) => {
    const entry = kept.get(network)
    if (entry && now() - entry.at < ttlMs) return entry.shape
    const shape = await read(network)
    if (shape === undefined) return 'route'
    kept.set(network, { shape, at: now() })
    return shape
  }
}
