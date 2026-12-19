#!/usr/bin/env node
// Records the raw replies of the 23 investigation tools, the proof set of the
// result.v2 schemas.
//
//   npm run build
//   node scripts/record-result-fixtures.mjs            record every planned call
//   node scripts/record-result-fixtures.mjs --check    count what is recorded, write nothing
//
// It starts the built proxy (bin/mcp-proxy.cjs) over stdio, pointed at the
// staging graph endpoint that a `next` build reads, and calls each tool with
// the fixed public arguments of RECORD_PLAN. Each reply is written as it came,
// the whole MCP tool result, to
//
//   tests/fixtures/result-v2/raw/<tool>/<case>.<network>.json
//
// A shape that cannot exist for a tool is written `<case>.n-a.json` with its
// reason, so the check can tell "not possible" from "not recorded".
//
// The coverage rule, per tool: every network the tool serves; a reply that
// finds its subject, one that does not, an empty one, and the tool's own
// refusal; for trade_subnet_activity each of its four sections alone. Plus one
// graph_query reply that carries no `columns`. `--check` prints one line per
// tool and `tools=23 incomplete=<n>`, and exits 1 while any tool is incomplete.
//
// The run spends units of your own Chain Insights Graph access.

import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

export const RAW_DIR = join('tests', 'fixtures', 'result-v2', 'raw')
export const STAGING_ENDPOINT = 'https://mcp-staging.chain-insights.ai/'

export const TOOLS = [
  'graph_query', 'graph_query_batch',
  'meta_schema', 'meta_rules', 'meta_help', 'meta_network_capabilities', 'meta_session_context',
  'meta_dex_lookup', 'meta_exchange_lookup', 'meta_token_lookup',
  'aml_address_risk', 'aml_token_risk', 'aml_transaction_risk', 'aml_exchange_deposit_check', 'aml_deployer_screen',
  'trade_volume_origin', 'trade_smart_flow', 'trade_token_smart_money', 'trade_wallet_record',
  'trade_subnet_activity', 'aml_top_counterparties', 'aml_bridge_top_wallets', 'dex_decode_transaction',
]

/** The four shapes every tool is recorded in, or written n/a with a reason. */
export const CASE_KINDS = ['found', 'not_found', 'empty', 'refusal']
export const SUBNET_SECTION_KINDS = ['section_summary', 'section_wallets', 'section_trades', 'section_sandwiches']
export const NO_COLUMNS_KIND = 'no_columns'

// Public values: each stands in the repository's public docs or fixtures.
const EVM = 'robinhood'
const TAO = 'bittensor'
const KNOWN_ADDRESS = '0x04911a118f11c75667e4d0dfb8e640af5a353550'
const DEPOSIT_ADDRESS = '0x4741be4f260d39f27c6b5ba53d43bdb8c3a93f7b'
const KNOWN_TOKEN = '0x0cf82166c2ca93ef16ed87e3239945953d71b789'
const KNOWN_TRANSFER_TX = '0x350065e1a55d7272de562706fdea5f48ae83cf10e468e56b2209f8cfbaaf1901'
const KNOWN_COLDKEY = '5C9y6fnLPSzBeh1Np7f4DnGen42xV29nL9qZTDuwpVC4iTEE'
// Made up, so that nothing on the chain holds them.
const UNUSED_ADDRESS = `0x${'5eed'.repeat(10)}`
const UNUSED_TX = `0x${'ab'.repeat(32)}`
const BAD_ADDRESS = '0x12'
const HEAD_QUERY = 'USE chain MATCH (h:Head) RETURN h.behind_money, h.behind_dex, h.behind_transfers'
const nodeQuery = (address) => `USE topology MATCH (a:Address {address: '${address}'}) RETURN a.address AS address, labels(a) AS roles LIMIT 1`
const EMPTY_QUERY = `USE topology MATCH (a:Address {address: '${UNUSED_ADDRESS}'})-[f:FLOWED_TO]->(b:Address) RETURN b.address AS address LIMIT 5`

const call = (kind, network, args) => ({ kind, network, args })
const na = (kind, reason) => ({ kind, n_a: reason })
const NO_SUBJECT = 'the tool names no subject, so no reply can miss one'
const NO_ARGUMENTS = 'the tool takes no arguments, so no argument can be refused'
const TEXT_ONLY = 'the tool returns fixed text: never empty'

/**
 * The calls per tool. `networks` lists every network the tool serves: the
 * check asks for one recorded reply on each.
 */
export const RECORD_PLAN = {
  graph_query: {
    networks: [EVM, TAO],
    cases: [
      call('found', EVM, { network: EVM, query: nodeQuery(KNOWN_ADDRESS) }),
      call('found', TAO, { network: TAO, query: nodeQuery(KNOWN_COLDKEY) }),
      call('not_found', EVM, { network: EVM, query: nodeQuery(UNUSED_ADDRESS) }),
      call('empty', EVM, { network: EVM, query: EMPTY_QUERY }),
      call('refusal', EVM, { network: EVM, query: 'MATCH (a) RETURN a' }),
      call(NO_COLUMNS_KIND, EVM, { network: EVM, query: HEAD_QUERY }),
    ],
  },
  graph_query_batch: {
    networks: [EVM, TAO],
    cases: [
      call('found', EVM, { network: EVM, queries: [{ id: 'head', query: HEAD_QUERY }, { id: 'node', query: nodeQuery(KNOWN_ADDRESS) }] }),
      call('found', TAO, { network: TAO, queries: [{ id: 'node', query: nodeQuery(KNOWN_COLDKEY) }] }),
      call('not_found', EVM, { network: EVM, queries: [{ id: 'node', query: nodeQuery(UNUSED_ADDRESS) }] }),
      call('empty', EVM, { network: EVM, queries: [{ id: 'flows', query: EMPTY_QUERY }] }),
      call('refusal', EVM, { network: EVM, queries: [{ id: 'bad', query: 'MATCH (a) RETURN a' }] }),
    ],
  },
  meta_schema: {
    networks: [EVM, TAO],
    cases: [
      call('found', EVM, { network: EVM }),
      call('found', TAO, { network: TAO }),
      na('not_found', 'the schema of a served network always exists; an unserved network is the refusal'),
      na('empty', 'a served network always has a schema'),
      call('refusal', EVM, { network: 'no-such-network' }),
    ],
  },
  meta_rules: {
    networks: [],
    cases: [call('found', null, {}), na('not_found', NO_SUBJECT), na('empty', TEXT_ONLY), na('refusal', NO_ARGUMENTS)],
  },
  meta_help: {
    networks: [],
    cases: [call('found', null, {}), na('not_found', NO_SUBJECT), na('empty', TEXT_ONLY), na('refusal', NO_ARGUMENTS)],
  },
  meta_network_capabilities: {
    networks: [],
    cases: [
      call('found', null, {}),
      na('not_found', NO_SUBJECT),
      na('empty', 'the endpoint always lists the networks it serves'),
      na('refusal', NO_ARGUMENTS),
    ],
  },
  meta_session_context: {
    networks: [],
    cases: [
      call('found', null, { question: 'What does this address do?' }),
      na('not_found', NO_SUBJECT),
      na('empty', 'the reply is the state of the settings: never empty'),
      call('refusal', null, { question: 'q'.repeat(2001) }),
    ],
  },
  meta_dex_lookup: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM, name: 'aero' }),
      call('not_found', EVM, { network: EVM, name: 'no such exchange name' }),
      call('empty', EVM, { network: EVM, address: UNUSED_ADDRESS }),
      call('refusal', EVM, { network: EVM, address: BAD_ADDRESS }),
    ],
  },
  meta_exchange_lookup: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM, name: 'bitunix' }),
      call('not_found', EVM, { network: EVM, name: 'no such exchange name' }),
      call('empty', EVM, { network: EVM, address: UNUSED_ADDRESS }),
      call('refusal', EVM, { network: EVM, address: BAD_ADDRESS }),
    ],
  },
  meta_token_lookup: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM, symbol: 'USDC' }),
      call('not_found', EVM, { network: EVM, symbol: 'ZZQQXX' }),
      call('empty', EVM, { network: EVM, symbol: 'USDC', offset: 100000 }),
      call('refusal', EVM, { network: EVM, symbol: 'USDC', offset: -1 }),
    ],
  },
  aml_address_risk: {
    networks: [EVM, TAO],
    cases: [
      call('found', EVM, { network: EVM, address: KNOWN_ADDRESS }),
      call('found', TAO, { network: TAO, address: KNOWN_COLDKEY }),
      call('not_found', EVM, { network: EVM, address: UNUSED_ADDRESS }),
      na('empty', 'a found address always has a word; a missing one is not_found'),
      call('refusal', EVM, { network: EVM, address: BAD_ADDRESS }),
    ],
  },
  aml_token_risk: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM, address: KNOWN_TOKEN }),
      call('not_found', EVM, { network: EVM, address: UNUSED_ADDRESS }),
      call('empty', EVM, { network: EVM, address: KNOWN_ADDRESS }),
      call('refusal', EVM, { network: EVM, address: BAD_ADDRESS }),
    ],
  },
  aml_transaction_risk: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM, tx_hash: KNOWN_TRANSFER_TX }),
      call('not_found', EVM, { network: EVM, tx_hash: UNUSED_TX }),
      na('empty', 'a found transaction always moves something; a missing one is not_found'),
      call('refusal', EVM, { network: EVM, tx_hash: '0x12' }),
    ],
  },
  aml_exchange_deposit_check: {
    networks: [EVM, TAO],
    cases: [
      call('found', EVM, { network: EVM, address: DEPOSIT_ADDRESS }),
      call('found', TAO, { network: TAO, address: KNOWN_COLDKEY }),
      call('not_found', EVM, { network: EVM, address: UNUSED_ADDRESS }),
      call('empty', EVM, { network: EVM, address: KNOWN_ADDRESS }),
      call('refusal', EVM, { network: EVM, address: BAD_ADDRESS }),
    ],
  },
  aml_deployer_screen: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM, address: KNOWN_TOKEN }),
      call('not_found', EVM, { network: EVM, address: UNUSED_ADDRESS }),
      call('empty', EVM, { network: EVM, address: KNOWN_ADDRESS }),
      call('refusal', EVM, { network: EVM, address: BAD_ADDRESS }),
    ],
  },
  trade_volume_origin: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM, token: KNOWN_TOKEN }),
      call('not_found', EVM, { network: EVM, token: UNUSED_ADDRESS }),
      call('empty', EVM, { network: EVM, token: KNOWN_TOKEN, as_of: '2026-05-01' }),
      call('refusal', EVM, { network: EVM, token: BAD_ADDRESS }),
    ],
  },
  trade_smart_flow: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM }),
      na('not_found', 'the tool reads one day of the chain and names no subject'),
      call('empty', EVM, { network: EVM, day: '2026-05-01' }),
      call('refusal', EVM, { network: EVM, day: 'yesterday' }),
    ],
  },
  trade_token_smart_money: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM, token: KNOWN_TOKEN }),
      call('not_found', EVM, { network: EVM, token: UNUSED_ADDRESS }),
      call('empty', EVM, { network: EVM, token: KNOWN_TOKEN, limit: 1, style: 'sniper' }),
      call('refusal', EVM, { network: EVM, token: BAD_ADDRESS }),
    ],
  },
  trade_wallet_record: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM, wallet: KNOWN_ADDRESS }),
      call('not_found', EVM, { network: EVM, wallet: UNUSED_ADDRESS }),
      call('empty', EVM, { network: EVM, wallet: KNOWN_ADDRESS, from_day: '2026-05-01', to_day: '2026-05-01' }),
      call('refusal', EVM, { network: EVM, wallet: BAD_ADDRESS }),
    ],
  },
  trade_subnet_activity: {
    networks: [TAO],
    cases: [
      call('found', TAO, { network: TAO, subnet: 'SN90', hours: 24 }),
      call('not_found', TAO, { network: TAO, subnet: 'no such subnet name' }),
      call('empty', TAO, { network: TAO, subnet: 'SN90', hours: 1, end_timestamp: 1_746_057_600_000 }),
      call('refusal', TAO, { network: TAO, subnet: 'SN90', hours: 1000 }),
      ...SUBNET_SECTION_KINDS.map((kind) =>
        na(kind, 'the tool takes no section argument: every call reads all four sections; a reply with one section alone comes only from a network that served one read')
      ),
    ],
  },
  aml_top_counterparties: {
    networks: [EVM, TAO],
    cases: [
      call('found', EVM, { network: EVM, address: KNOWN_ADDRESS }),
      call('found', TAO, { network: TAO, address: KNOWN_COLDKEY }),
      call('not_found', EVM, { network: EVM, address: UNUSED_ADDRESS }),
      call('empty', EVM, { network: EVM, address: KNOWN_ADDRESS, days: 1 }),
      call('refusal', EVM, { network: EVM, address: BAD_ADDRESS }),
    ],
  },
  aml_bridge_top_wallets: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM, direction: 'arrivals' }),
      na('not_found', 'the tool ranks the wallets of a bridge direction and names no subject'),
      call('empty', EVM, { network: EVM, direction: 'arrivals', days: 1, remote_network: 'no-such-chain' }),
      call('refusal', EVM, { network: EVM, direction: 'sideways' }),
    ],
  },
  dex_decode_transaction: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM, tx_hash: KNOWN_TRANSFER_TX }),
      call('not_found', EVM, { network: EVM, tx_hash: UNUSED_TX }),
      na('empty', 'a found transaction is decoded or reports its outcome; a missing one is not_found'),
      call('refusal', EVM, { network: EVM, tx_hash: '0x12' }),
    ],
  },
}

/** The file name of one planned case. */
export function fileNameOf(entry) {
  return 'n_a' in entry ? `${entry.kind}.n-a.json` : `${entry.kind}.${entry.network ?? 'none'}.json`
}

/** One recorded file, read back from its name: kind, network, or n/a. */
export function entryOfFile(name) {
  const match = /^([a-z_]+)\.([a-z0-9-]+)\.json$/.exec(name)
  if (!match) return null
  const [, kind, where] = match
  if (where === 'n-a') return { kind, n_a: true }
  return { kind, network: where === 'none' ? null : where }
}

/**
 * The coverage of one set of recordings against the plan. `recorded` maps a
 * tool to the entries of its files. Pure: it reads nothing.
 */
export function coverageOf(recorded, plan = RECORD_PLAN, tools = TOOLS) {
  const lines = []
  const incomplete = []
  for (const tool of tools) {
    const entries = recorded[tool] ?? []
    const served = plan[tool]?.networks ?? []
    const networks = new Set(entries.filter((e) => !e.n_a && e.network).map((e) => e.network))
    const count = (kind) => entries.filter((e) => e.kind === kind).length
    const kinds = tool === 'trade_subnet_activity' ? [...CASE_KINDS, ...SUBNET_SECTION_KINDS] : CASE_KINDS
    const missing = [
      ...served.filter((network) => !networks.has(network)).map((network) => `network:${network}`),
      ...kinds.filter((kind) => count(kind) === 0),
      ...(tool === 'graph_query' && count(NO_COLUMNS_KIND) === 0 ? [NO_COLUMNS_KIND] : []),
    ]
    const parts = [
      `networks=${networks.size}`,
      ...CASE_KINDS.map((kind) => `${kind}=${count(kind)}`),
      ...(tool === 'trade_subnet_activity'
        ? [`sections=${SUBNET_SECTION_KINDS.filter((kind) => count(kind) > 0).length}`]
        : []),
      ...(tool === 'graph_query' ? [`${NO_COLUMNS_KIND}=${count(NO_COLUMNS_KIND)}`] : []),
    ]
    const notApplicable = entries.filter((e) => e.n_a).length
    if (notApplicable > 0) parts.push(`n_a=${notApplicable}`)
    if (missing.length > 0) {
      parts.push(`missing=${missing.join(',')}`)
      incomplete.push(tool)
    }
    lines.push(`${tool} ${parts.join(' ')}`)
  }
  lines.push(`tools=${tools.length} incomplete=${incomplete.length}`)
  return { lines, incomplete }
}

/** Reads the recorded files of every tool under `dir`. */
export function readRecorded(dir) {
  const recorded = {}
  if (!existsSync(dir)) return recorded
  for (const tool of readdirSync(dir)) {
    const toolDir = join(dir, tool)
    recorded[tool] = readdirSync(toolDir)
      .map((name) => {
        const entry = entryOfFile(name)
        if (entry?.n_a) {
          const reason = JSON.parse(readFileSync(join(toolDir, name), 'utf8')).n_a
          return typeof reason === 'string' && reason.length > 0 ? entry : null
        }
        return entry
      })
      .filter((entry) => entry !== null)
  }
  return recorded
}

async function record() {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js')
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(root, 'bin', 'mcp-proxy.cjs')],
    env: { ...process.env, CHAIN_INSIGHTS_GRAPH_MCP_ENDPOINT: STAGING_ENDPOINT },
    stderr: 'inherit',
  })
  const client = new Client({ name: 'record-result-fixtures', version: '1' })
  await client.connect(transport)
  const recordedOn = new Date().toISOString().slice(0, 10)
  try {
    for (const tool of TOOLS) {
      const toolDir = join(root, RAW_DIR, tool)
      mkdirSync(toolDir, { recursive: true })
      for (const entry of RECORD_PLAN[tool].cases) {
        const file = join(toolDir, fileNameOf(entry))
        if ('n_a' in entry) {
          writeFileSync(file, `${JSON.stringify({ tool, case: entry.kind, n_a: entry.n_a }, null, 2)}\n`)
          continue
        }
        const reply = await client.callTool({ name: tool, arguments: entry.args }, undefined, { timeout: 300_000 })
        const body = { tool, case: entry.kind, network: entry.network, recorded_on: recordedOn, arguments: entry.args, reply }
        writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`)
        console.log(`recorded ${tool} ${entry.kind} ${entry.network ?? ''}`.trim())
      }
    }
  } finally {
    await client.close()
  }
}

async function main() {
  if (process.argv.includes('--check')) {
    const { lines, incomplete } = coverageOf(readRecorded(join(root, RAW_DIR)))
    for (const line of lines) console.log(line)
    process.exitCode = incomplete.length === 0 ? 0 : 1
    return
  }
  await record()
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main()
