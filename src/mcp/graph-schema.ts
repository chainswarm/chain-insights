/**
 * meta_schema: the live graph schema of one network, read from the graph
 * endpoint. Ethereum bypasses the 24-hour disk cache.
 *
 * The graph serves four read-only catalog statements on `USE topology` through
 * the ordinary graph_query tool: `CALL db.labels()`, `CALL db.relationshipTypes()`,
 * `CALL db.propertyKeys()` and `SHOW INDEXES`. They name the labels, the link
 * types, every property key and the indexes. They do not say which keys belong to
 * which kind, so the main kinds are sampled with the two probe forms the server
 * admits (`keys(a)` on addresses, `keys(r)` on a link). The facts relationships
 * and the chain lookups come from the network's published capabilities.
 *
 * One build is one MCP session and runs its reads one after another: the public
 * endpoint allows about 30 requests a minute for each IP address, and opening a
 * session costs three of them. A read that fails leaves its section empty and
 * adds a note. It never fails the tool.
 */

import { withColumnsMeta } from './columns-meta.js'
import {
  findNetworkCapability,
  mirrorGraphNetworkCapabilities,
  networkReady,
  networksFromReply,
} from './capabilities.js'
import type { NetworkCapability } from './capabilities.js'
import {
  ADDRESS_CARD_RULE,
  addressCardSection,
  formatAddressCardLines,
  type AddressCardSection,
  type LoadedAddressCard,
} from './address-card.js'
import { BEHAVIOUR_SCHEMA_NOTE } from './behaviour-kinds.js'
import { PaymentRequiredError } from './client.js'
import { assertGraphOpen } from '../gamma/transport.js'
import { CONTRACT_READ_PROPERTIES } from './contract-read.js'
import { refusalText, type GraphQueryAnswer } from './flows.js'
import { loadGraphSchemaCache, saveGraphSchemaCache } from './graph-schema-cache.js'
import { levelLines, swapLinkShape } from './layer-routing.js'
import { graphSubjectMatches } from './result/core.js'
import { answered, failedWith, respond, type ToolOutcome, type ToolReply } from './result/decide.js'

export const GRAPH_SCHEMA_ID = 'chain-insights.graph-schema.v1' as const
export const GRAPH_SCHEMA_SOURCE = 'live catalog' as const
export const META_SCHEMA_TITLE = 'Graph schema'
export const META_SCHEMA_DESCRIPTION =
  'Read the live graph schema before querying field names. Get labels, link types, fields, indexes, USE facts relationships, TRANSFER columns, Contract properties and USE chain lookups. ' +
  'For Bittensor, see subnet reads and link directions. Ethereum reads live. Other networks are cached for 24 hours. Pass refresh=true to rebuild. ' +
  `Includes each address card property, question and values. ${ADDRESS_CARD_RULE}`

/** Fields of an address come from this many sampled nodes, and of a link from this many sampled links. */
export const ADDRESS_SAMPLE_LIMIT = 20
export const LINK_SAMPLE_LIMIT = 5

/** The link types an agent queries. Each is sampled only when the graph lists it. */
export const SAMPLED_LINK_TYPES = [
  'FLOWED_TO',
  'ROUTED_TO',
  'OPERATED_BY',
  'LINKED',
  'SWAPPED',
  'BRIDGED',
  'ADDED_LIQUIDITY',
  'REMOVED_LIQUIDITY',
  'SWEPT',
] as const

const SUBNET_LINKS = [
  'TRADED_ALPHA', 'SWAPPED_STAKE_TO', 'TRANSFERRED_STAKE_TO', 'STAKED_TO',
  'UNSTAKED_FROM', 'OWNS_HOTKEY', 'OWNS_SUBNET', 'SANDWICHED',
  'ADDED_SUBNET_LIQUIDITY', 'REMOVED_SUBNET_LIQUIDITY',
]

const SUBNET_COLUMNS: Record<string, string[]> = {
  summary: ['open', 'high', 'low', 'close', 'buy_tao', 'sell_tao', 'buys', 'sells', 'first_timestamp', 'last_timestamp'],
  trades: ['block_height', 'block_timestamp', 'extrinsic_index', 'event_index', 'coldkey', 'hotkey', 'side', 'tao', 'alpha', 'destination_netuid'],
  wallets: ['coldkey', 'buy_tao', 'sell_tao', 'buys', 'sells'],
  sandwiches: ['block_height', 'block_timestamp', 'actor', 'shape', 'victims', 'victim_tao', 'profit_tao', 'front_extrinsic_index', 'back_extrinsic_index'],
}

/**
 * The values of `exchange_role` on an `:Exchange` address: which wallet of its
 * exchange the address is. The labels layer sets it from the exchange label's
 * subtype; `SWEPT` (layer `cex_sweeps`) runs from a `deposit` to the
 * `hot_wallet` it swept into.
 */
export const EXCHANGE_ROLES = ['deposit', 'hot_wallet', 'cold_wallet', 'withdrawal'] as const

/** The node property keys that carry the exchange role, new name first. */
// The cex_role half is deleted once both lanes are re-indexed with exchange_role.
export const EXCHANGE_ROLE_KEYS = ['exchange_role', 'cex_role'] as const

/**
 * The Cypher expression that reads the exchange role of the node `variable` on
 * both lanes: `coalesce(<v>.exchange_role, <v>.cex_role)`.
 */
// The cex_role half is deleted once both lanes are re-indexed with exchange_role.
export function exchangeRoleRead(variable: string): string {
  return `coalesce(${variable}.exchange_role, ${variable}.cex_role)`
}

/** The note a schema carries when the graph serves `SWEPT` or `exchange_role`. */
export const EXCHANGE_SCHEMA_NOTE =
  `exchange_role on an :Exchange address says which wallet of its exchange it is: ${EXCHANGE_ROLES.join(', ')}. ` +
  `A lane not yet re-indexed still carries it as cex_role; read ${exchangeRoleRead('a')}. ` +
  'SWEPT runs from an exchange deposit to the hot wallet it swept into; a trail that reaches it ends there. ' +
  'inferred_exchange_role (deposit or hot_wallet) is the exchange model\'s guess, with its ml:exchange-roles:<model>:<basis> entry in inferred_sources: never a label, never a SWEPT link, and always said as inferred by that model.'

// The TRANSFER columns the cypher skill lists, in its order. tests/graph-schema.test.ts
// holds this list to the skill and to the columns the graph server maps on TRANSFER
// (tests/fixtures/facts-columns.json).
export const FACTS_TRANSFER_COLUMNS = [
  'tx_id',
  'block_date',
  'block_height',
  'block_timestamp',
  'event_index',
  'edge_index',
  'kind',
  'asset_contract',
  'asset_symbol',
  'amount',
  'amount_usd',
  'price_usd',
  'price_missing',
  'token_id',
  'token_standard',
  'operator_address',
  'raw_amount',
  'decimals',
] as const

// `CALL db.schema.visualization()` is not read. It bills about 427 units where
// the four statements below bill 13 to 133 each, and it adds only which labels a
// link type joins, which the cypher skill and the served hints already say.
const CATALOG_READS = {
  labels: { label: 'labels', query: 'USE topology CALL db.labels()' },
  linkTypes: { label: 'link types', query: 'USE topology CALL db.relationshipTypes()' },
  propertyKeys: { label: 'property keys', query: 'USE topology CALL db.propertyKeys()' },
  indexes: { label: 'indexes', query: 'USE topology SHOW INDEXES' },
} as const

export function addressSampleQuery(): string {
  return `USE topology MATCH (a:Address) RETURN keys(a) AS keys LIMIT ${ADDRESS_SAMPLE_LIMIT}`
}

export function linkSampleQuery(linkType: string): string {
  return `USE topology MATCH ()-[r:${linkType}]->() RETURN keys(r) AS keys LIMIT ${LINK_SAMPLE_LIMIT}`
}

export interface GraphSchemaIndex {
  name: string
  entity: 'node' | 'link'
  /** The labels of a node index, the link types of a link index. */
  types: string[]
  properties: string[]
  state: string
}

export interface GraphSchemaDocument {
  schema: typeof GRAPH_SCHEMA_ID
  network: string
  built_at: string
  source: typeof GRAPH_SCHEMA_SOURCE
  cached: boolean
  /** Units the reads of the build billed, summed from the replies. A cached document keeps the units of its build. */
  billed_units: number
  layers: {
    topology: {
      labels: string[]
      link_types: string[]
      property_keys: string[]
      indexes: GraphSchemaIndex[]
      samples: Record<string, string[]>
    }
    /** `contract_properties` is what `MATCH (c:Contract {address})` returns; a schema cached before it has none. */
    facts: { relationships: string[]; transfer_columns: string[]; contract_properties?: string[]; subnet_reads?: Record<string, string[]> }
    chain: { lookups: string[] }
  }
  /** `levels` when the lane serves ROUTED_TO; absent on the graph of before. */
  swap_links?: 'levels'
  /**
   * The address card dictionary, from registry/address-card.json. Added to each
   * answer, never cached with the schema: the file has its own one-hour cache.
   */
  address_card?: AddressCardSection
  notes: string[]
  /**
   * The reads the build could not make, each by its part and its cause:
   * `network_capabilities` when the network itself could not be checked.
   * Absent on a document built before it was kept.
   */
  not_read?: Array<{ part: string; reason: string }>
}

/** A refusal with its own words for the caller: a bad argument, an unserved network, an endpoint that is down. */
export class GraphSchemaError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GraphSchemaError'
  }
}

export interface GraphSchemaClient {
  callTool(request: { name: string; arguments: Record<string, unknown> }): Promise<unknown>
}

type Row = Record<string, unknown>

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort()
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string' && entry !== '')
    : []
}

const NETWORK_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/

/**
 * The network as a lower-case identifier. It becomes part of a file name and of
 * every query, so only an identifier passes.
 */
export function normalizeSchemaNetwork(raw: unknown): string {
  const network = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (!network) {
    throw new GraphSchemaError(
      'invalid_network: network is required. Pass the identifier of a served network, for example robinhood.'
    )
  }
  if (!NETWORK_PATTERN.test(network)) {
    throw new GraphSchemaError(
      `invalid_network: "${String(raw).trim()}" is not a network identifier. Pass the identifier of a served network, for example robinhood.`
    )
  }
  return network
}

// ─── Reading ──────────────────────────────────────────────────────────────────

function queryBlock(structured: unknown): Row | null {
  const facts = isRecord(structured) ? structured.facts : undefined
  const query = isRecord(facts) ? facts.query : undefined
  return isRecord(query) ? query : null
}

/** The `facts.query` block of one graph_query reply, from structuredContent or from the JSON text. */
function answerQuery(answer: GraphQueryAnswer): Row | null {
  const fromStructured = queryBlock(answer.structuredContent)
  if (fromStructured) return fromStructured
  for (const block of answer.content ?? []) {
    if (block.type !== 'text' || typeof block.text !== 'string') continue
    try {
      const parsed = queryBlock(JSON.parse(block.text))
      if (parsed) return parsed
    } catch {
      /* not JSON: try the next block */
    }
  }
  return null
}

// A failure after which every later read would fail the same way: the endpoint
// limits requests, or it asks for payment. The build stops sending reads.
type Halt = 'rate_limit' | 'payment'

function haltOfError(err: unknown): Halt | undefined {
  if (err instanceof PaymentRequiredError) return 'payment'
  const code = isRecord(err) ? err.code : undefined
  const message = err instanceof Error ? err.message : String(err)
  if (code === 429 || /\b429\b|too many requests|rate.?limit/i.test(message)) return 'rate_limit'
  if (/\b402\b|payment required/i.test(message)) return 'payment'
  return undefined
}

function haltOfAnswer(answer: GraphQueryAnswer): Halt | undefined {
  const detail = isRecord(answer.structuredContent)
    ? answer.structuredContent.error_detail
    : undefined
  return isRecord(detail) && detail.class === 'capacity' ? 'rate_limit' : undefined
}

export interface BuildOptions {
  client: GraphSchemaClient
  /** A normalized network identifier. */
  network: string
  now?: () => Date
  /** A wait between two reads, in milliseconds. One build needs none: it stays under the rate limit. */
  pauseMs?: number
  sleep?: (ms: number) => Promise<void>
}

export interface BuildResult {
  document: GraphSchemaDocument
  /** False when a read failed: the document has a section missing. */
  complete: boolean
}

function describeIndex(row: Row): GraphSchemaIndex | null {
  const name = typeof row.name === 'string' ? row.name : ''
  const entity =
    row.entityType === 'NODE' ? 'node' : row.entityType === 'RELATIONSHIP' ? 'link' : null
  const properties = stringList(row.properties)
  // A lookup index names no label and no property: it tells an agent nothing.
  if (!name || !entity || properties.length === 0) return null
  return {
    name,
    entity,
    types: stringList(row.labelsOrTypes),
    properties,
    state: typeof row.state === 'string' && row.state ? row.state : 'unknown',
  }
}

export async function buildGraphSchema(options: BuildOptions): Promise<BuildResult> {
  const { client } = options
  const now = options.now ?? (() => new Date())
  const pauseMs = options.pauseMs ?? 0
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)))

  const problems: string[] = []
  const unread: Array<{ part: string; reason: string }> = []
  const remarks: string[] = []
  let billed = 0
  let calls = 0
  let halted = false

  async function pace(): Promise<void> {
    if (calls > 0 && pauseMs > 0) await sleep(pauseMs)
    calls += 1
  }

  function fail(label: string, reason: string, halt?: Halt): null {
    problems.push(`${label} could not be read: ${reason}`)
    unread.push({ part: label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''), reason })
    if (halt && !halted) {
      halted = true
      if (halt === 'payment') {
        problems.push(
          'The endpoint asks for payment, so the reads after it were not sent. Fix the payment setup, then call again with refresh=true.'
        )
      } else {
        // The endpoint says how long to wait: "retry after 23 seconds".
        const wait = /retry after (\d+) seconds?/i.exec(reason)?.[1]
        problems.push(
          `The endpoint is limiting requests, so the reads after it were not sent. Call again after ${wait ? `${wait} seconds` : 'a minute'} with refresh=true.`
        )
      }
    }
    return null
  }

  async function graphRead(network: string, label: string, query: string): Promise<Row[] | null> {
    if (halted) return null
    await pace()
    let answer: GraphQueryAnswer
    try {
      answer = (await client.callTool(withColumnsMeta({
        name: 'graph_query',
        arguments: { network, query },
      }))) as GraphQueryAnswer
    } catch (err) {
      assertGraphOpen(err)
      return fail(label, err instanceof Error ? err.message : String(err), haltOfError(err))
    }
    const block = answerQuery(answer ?? {})
    // What the read cost: billed_units, or the units of its rows on a server that states no bill.
    const cost = block?.billed_units ?? block?.billable_units
    if (typeof cost === 'number') billed += cost
    if (answer?.isError === true) {
      return fail(label, refusalText(answer), haltOfAnswer(answer))
    }
    if (!graphSubjectMatches(network, answer?.structuredContent)) {
      return fail(label, 'the reply does not verify the requested network')
    }
    if (!block || !Array.isArray(block.results)) {
      return fail(label, 'the reply holds no rows')
    }
    return block.results.filter(isRecord)
  }

  // ── The network: capabilities first, so an unserved name costs no graph read.
  let network = options.network
  let capability: NetworkCapability | undefined
  await pace()
  try {
    const answer = (await client.callTool({
      name: 'network_capabilities',
      arguments: {},
    })) as GraphQueryAnswer
    if (answer?.isError === true) {
      fail('network capabilities', refusalText(answer), haltOfAnswer(answer))
    } else {
      const networks = networksFromReply(answer)
      if (!networks) {
        fail('network capabilities', 'the reply lists no networks')
      } else {
        const document = mirrorGraphNetworkCapabilities({ networks })
        capability = findNetworkCapability(document, options.network)
        if (!capability) {
          const served = document.networks.map((entry) => entry.network).join(', ')
          throw new GraphSchemaError(
            `network_not_served: "${options.network}" is not a network this endpoint serves. Served networks: ${served || 'none'}.`
          )
        }
        network = capability.network
      }
    }
  } catch (err) {
    assertGraphOpen(err)
    if (err instanceof GraphSchemaError) throw err
    fail('network capabilities', err instanceof Error ? err.message : String(err), haltOfError(err))
  }

  if (network === 'ethereum' && (!capability || capability.tools.graph_query !== 'available')) {
    throw new GraphSchemaError('Network capabilities failed: cannot verify the Ethereum route.')
  }
  if (capability && !networkReady(capability)) {
    throw new GraphSchemaError(`invalid_network: Check the live networks with meta_network_capabilities before reading the schema for ${network}.`)
  }

  // ── Topology: the catalog, then a sample of the main kinds.
  const topology: GraphSchemaDocument['layers']['topology'] = {
    labels: [],
    link_types: [],
    property_keys: [],
    indexes: [],
    samples: {},
  }
  // The original catalogues predate layer flags. Ethereum is opt-in per layer.
  const topologyOff = network === 'ethereum'
    ? capability?.layers?.topology?.enabled !== true
    : capability?.layers?.topology?.enabled === false
  if (topologyOff) {
    remarks.push('The topology layer is off on this network.')
  } else {
    const labels = await graphRead(network, CATALOG_READS.labels.label, CATALOG_READS.labels.query)
    if (labels) topology.labels = sortedUnique(labels.flatMap((row) => stringList([row.label])))

    const linkTypes = await graphRead(
      network,
      CATALOG_READS.linkTypes.label,
      CATALOG_READS.linkTypes.query
    )
    if (linkTypes) {
      topology.link_types = sortedUnique(
        linkTypes.flatMap((row) => stringList([row.relationshipType]))
      )
    }

    const keys = await graphRead(
      network,
      CATALOG_READS.propertyKeys.label,
      CATALOG_READS.propertyKeys.query
    )
    if (keys) {
      topology.property_keys = sortedUnique(keys.flatMap((row) => stringList([row.propertyKey])))
    }

    const indexes = await graphRead(
      network,
      CATALOG_READS.indexes.label,
      CATALOG_READS.indexes.query
    )
    if (indexes) {
      topology.indexes = indexes
        .map(describeIndex)
        .filter((index): index is GraphSchemaIndex => index !== null)
        .sort((a, b) => a.name.localeCompare(b.name))
    }

    // An address is sampled unless the label list was read and has no Address.
    const labelsRead = labels !== null
    if (!labelsRead || topology.labels.includes('Address')) {
      const rows = await graphRead(network, 'the Address sample', addressSampleQuery())
      if (rows) topology.samples['Address'] = unionOfKeys(rows)
    }

    const types = network === 'bittensor' ? ['FLOWED_TO', ...SUBNET_LINKS] : [...SAMPLED_LINK_TYPES]
    const sampled = types.filter((type) => topology.link_types.includes(type))
    if (linkTypes === null && !halted) {
      problems.push('The link samples were skipped: the link types are unknown.')
    }
    for (const type of sampled) {
      const rows = await graphRead(network, `the ${type} sample`, linkSampleQuery(type))
      if (rows) topology.samples[type] = unionOfKeys(rows)
    }

    const unsampled = topology.link_types.filter(
      (type) => !sampled.includes(type)
    )
    if (unsampled.length > 0) {
      remarks.push(
        `Link types with no sample: ${unsampled.join(', ')}. Read the keys of one with USE topology MATCH ()-[r:<TYPE>]->() RETURN keys(r) AS keys LIMIT ${LINK_SAMPLE_LIMIT}.`
      )
    }
  }

  // ── Facts and chain: what the network publishes.
  const facts: GraphSchemaDocument['layers']['facts'] = { relationships: [], transfer_columns: [] }
  const chain: GraphSchemaDocument['layers']['chain'] = { lookups: [] }
  if (capability) {
    if (network === 'ethereum' ? capability.layers?.facts?.enabled !== true : capability.layers?.facts?.enabled === false) {
      remarks.push('The facts layer is off on this network.')
    } else {
      facts.relationships = stringList(capability.layers?.facts?.relationships)
      if (facts.relationships.includes('TRANSFER')) {
        facts.transfer_columns = [...FACTS_TRANSFER_COLUMNS]
      }
      if (network !== 'bittensor') {
        facts.contract_properties = [...CONTRACT_READ_PROPERTIES]
      } else {
        const reads = stringList(capability.layers?.facts?.subnet_reads)
        if (reads.length) {
          facts.subnet_reads = Object.fromEntries(reads.map(read => [read, SUBNET_COLUMNS[read] ?? []]))
          remarks.push(
            'Subnet reads take one registered pool and an inclusive start and exclusive end in epoch milliseconds, up to 168 hours. ' +
            'Prices are execution TAO per alpha. Use the summary for totals. Wallets rank by absolute net TAO. ' +
            'Example for one registration: USE facts MATCH (s:Subnet {address: "subnet:90@8618670"}) WHERE s.block_timestamp >= 1797073200000 AND s.block_timestamp < 1797159600000 RETURN s.summary AS summary LIMIT 1.'
          )
        }
      }
    }
    const admission = capability.chain_admission
    if (network === 'ethereum'
      ? capability.layers?.chain?.enabled !== true || admission?.enabled !== true
      : admission?.enabled === false) {
      remarks.push(`The chain layer is off (status ${admission?.status ?? 'unknown'}).`)
    } else {
      chain.lookups = stringList(admission?.lookups)
    }
  }

  if (network === 'bittensor' && topology.labels.includes('Subnet')) {
    remarks.push(
      'Start with trade_bittensor_subnet_activity. Resolve the current registration with USE topology MATCH (s:Subnet) WHERE s.netuid = 90 AND s.removed_height IS NULL RETURN s.address, s.name LIMIT 2. ' +
      'TRADED_ALPHA runs from coldkey to registered subnet for both sides. SWAPPED_STAKE_TO runs from source subnet to destination subnet. ' +
      'OWNS_SUBNET and OWNS_HOTKEY point from the owner to the subnet and hotkey. SANDWICHED points from actor to affected wallet across subnets. ' +
      'These are aggregate links. Never take lifetime totals as window totals. ' +
      'For the trades of one coldkey in a window, use trade_bittensor_wallet_trades; for its trading record, trade_wallet_record.'
    )
  }
  const words = [...topology.property_keys, ...Object.values(topology.samples).flat()]
  if (words.includes('synced_through_height') || words.includes('pair_key')) {
    remarks.push(
      'synced_through_height and pair_key are sync bookkeeping: never filter or sort on them.'
    )
  }
  if (
    topology.link_types.includes('SWEPT') ||
    EXCHANGE_ROLE_KEYS.some((key) => topology.property_keys.includes(key))
  ) {
    remarks.push(EXCHANGE_SCHEMA_NOTE)
  }
  if (topology.property_keys.includes('behaviour_kind')) remarks.push(BEHAVIOUR_SCHEMA_NOTE)
  // The lane's graph shape: its money family lists ROUTED_TO, or the catalog
  // does. The graph of before gets no remark, so its schema reads as in 0.81.0.
  const levels =
    swapLinkShape(capability?.graph_progress?.families) === 'levels' ||
    topology.link_types.includes('ROUTED_TO')
  if (levels) remarks.push(levelLines().join(' '))
  remarks.push('Fields come from a sample of the live graph. A rare field may be missing.')

  return {
    complete: problems.length === 0,
    document: {
      schema: GRAPH_SCHEMA_ID,
      network,
      built_at: now().toISOString(),
      source: GRAPH_SCHEMA_SOURCE,
      cached: false,
      billed_units: billed,
      layers: { topology, facts, chain },
      ...(levels ? { swap_links: 'levels' as const } : {}),
      notes: [...problems, ...remarks],
      ...(unread.length > 0 ? { not_read: unread } : {}),
    },
  }
}

function unionOfKeys(rows: Row[]): string[] {
  return sortedUnique(rows.flatMap((row) => stringList(row.keys)))
}

// ─── Reading from the cache, or building ──────────────────────────────────────

export interface GetGraphSchemaOptions {
  /** As the caller wrote it: normalized here. */
  network: unknown
  refresh?: boolean
  endpoint: string
  /**
   * Runs `fn` with one connected client. It is called once for a build and not at
   * all on legacy cache hits. Ethereum always reads live layer permissions.
   */
  withClient: <T>(fn: (client: GraphSchemaClient) => Promise<T>) => Promise<T>
  now?: () => Date
  pauseMs?: number
  sleep?: (ms: number) => Promise<void>
}

// Builds in flight, by endpoint and network: two callers that ask for one
// schema at once share one build and pay for it once.
const building = new Map<string, Promise<GraphSchemaDocument>>()

export async function getGraphSchema(options: GetGraphSchemaOptions): Promise<GraphSchemaDocument> {
  const network = normalizeSchemaNetwork(options.network)
  const now = options.now ?? (() => new Date())
  // The endpoint may withdraw a layer while keeping its transaction lookup live.
  if (network !== 'ethereum' && options.refresh !== true) {
    const cached = await loadGraphSchemaCache(network, options.endpoint, now())
    if (cached && cached.network === network) return cached
  }
  const key = `${options.endpoint}\n${network}`
  const running = building.get(key)
  if (running) return running
  const build = (async () => {
    const { document, complete } = await options.withClient((client) =>
      buildGraphSchema({
        client,
        network,
        now,
        ...(options.pauseMs === undefined ? {} : { pauseMs: options.pauseMs }),
        ...(options.sleep ? { sleep: options.sleep } : {}),
      })
    )
    if (network === 'ethereum') return document
    try {
      await saveGraphSchemaCache(network, document, options.endpoint, complete, now())
    } catch (err) {
      document.notes.push(
        `The schema could not be saved to the cache: ${err instanceof Error ? err.message : String(err)}`
      )
    }
    return document
  })()
  building.set(key, build)
  try {
    return await build
  } finally {
    building.delete(key)
  }
}

// ─── Text ─────────────────────────────────────────────────────────────────────

function listLine(title: string, values: string[], empty = 'none read'): string {
  return `${title}: ${values.length > 0 ? values.join(', ') : empty}`
}

/** The schema as the model and the terminal read it. */
export function formatGraphSchemaText(document: GraphSchemaDocument): string {
  const { topology, facts, chain } = document.layers
  const origin = document.cached
    ? 'from the cache, kept 24 hours; refresh=true rebuilds it'
    : `read now for ${document.billed_units} billed units${document.network === 'ethereum' ? '' : ' and cached for 24 hours'}`
  const lines = [
    `Graph schema, network ${document.network}`,
    `Source: ${document.source}, built ${document.built_at} (${origin})`,
    '',
    'USE topology',
    listLine('Labels', topology.labels),
    listLine('Link types', topology.link_types),
    listLine(`Property keys (${topology.property_keys.length})`, topology.property_keys),
  ]
  lines.push(topology.indexes.length > 0 ? 'Indexes:' : 'Indexes: none read')
  for (const index of topology.indexes) {
    lines.push(
      `- ${index.entity} ${index.types.join('|')}(${index.properties.join(', ')}) ${index.state}`
    )
  }
  const sampled = Object.entries(topology.samples)
  lines.push(sampled.length > 0 ? 'Fields, from a sample:' : 'Fields, from a sample: none read')
  for (const [kind, fields] of sampled) lines.push(`- ${kind}: ${fields.join(', ')}`)
  lines.push(
    '',
    'USE facts',
    listLine('Relationships', facts.relationships),
    listLine('TRANSFER columns', facts.transfer_columns),
    ...Object.entries(facts.subnet_reads ?? {}).map(([read, fields]) => listLine(`Subnet ${read}`, fields)),
    ...(facts.contract_properties?.length
      ? [listLine('Contract properties, one contract by its address', facts.contract_properties)]
      : []),
    '',
    'USE chain',
    listLine('Lookups', chain.lookups)
  )
  if (document.address_card) lines.push('', ...formatAddressCardLines(document.address_card))
  if (document.notes.length > 0) {
    lines.push('', 'Notes:', ...document.notes.map((note) => `- ${note}`))
  }
  return lines.join('\n')
}

// ─── The address card ─────────────────────────────────────────────────────────

/**
 * The schema with the address card dictionary beside it. The card is read on
 * every answer through its own cache; a card that cannot be read leaves a note
 * and never fails the schema.
 */
export async function withAddressCard(
  document: GraphSchemaDocument,
  load: () => Promise<LoadedAddressCard | null>
): Promise<GraphSchemaDocument> {
  try {
    const loaded = await load()
    if (!loaded) return document
    return { ...document, address_card: addressCardSection(loaded) }
  } catch (err) {
    return {
      ...document,
      notes: [
        ...document.notes,
        `The address card dictionary could not be read: ${err instanceof Error ? err.message : String(err)}`,
      ],
    }
  }
}

// ─── The MCP tool ─────────────────────────────────────────────────────────────

export interface GraphSchemaDependencies {
  endpoint: string
  withClient: GetGraphSchemaOptions['withClient']
  /** The text of a failure that is not a GraphSchemaError: payment required, transport. */
  describeFailure: (err: unknown) => string
  /** Reads registry/address-card.json (src/mcp/address-card.ts). Without it the answer carries no card. */
  loadAddressCard?: () => Promise<LoadedAddressCard | null>
  now?: () => Date
  pauseMs?: number
  sleep?: (ms: number) => Promise<void>
}

/** What a meta_schema read found, and the compact text of a schema for the model. */
interface SchemaRead {
  readonly outcome: ToolOutcome
  readonly text?: string
}

/** meta_schema, {network, refresh?}. Every argument is checked before the first read. */
async function readMetaSchema(args: unknown, deps: GraphSchemaDependencies): Promise<SchemaRead> {
  const record = isRecord(args) ? args : {}
  const refresh = record.refresh
  if (refresh !== undefined && refresh !== null && typeof refresh !== 'boolean') {
    return { outcome: failedWith('invalid_refresh: refresh must be true or false') }
  }
  try {
    const schema = await getGraphSchema({
      network: record.network,
      refresh: refresh === true,
      endpoint: deps.endpoint,
      withClient: deps.withClient,
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.pauseMs === undefined ? {} : { pauseMs: deps.pauseMs }),
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
    })
    const document = deps.loadAddressCard
      ? await withAddressCard(schema, deps.loadAddressCard)
      : schema
    return { outcome: answered(document), text: formatGraphSchemaText(document) }
  } catch (err) {
    return { outcome: failedWith(err instanceof GraphSchemaError ? err.message : deps.describeFailure(err)) }
  }
}

/**
 * meta_schema: the reply in result.v2, built from what the read found. Its
 * text block stays the compact schema text the model reads, as for the rules
 * and the help: the reply's JSON would be the same facts in many more words.
 */
export async function handleMetaSchema(args: unknown, deps: GraphSchemaDependencies): Promise<ToolReply> {
  const read = await readMetaSchema(args, deps)
  return respond('meta_schema', args, read.outcome, read.text === undefined ? {} : { text: read.text })
}
