#!/usr/bin/env node
// Run the built CLI and the actual stdio tool server against a loopback
// protocol example. No external graph, credentials, wallet or model.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { encodeAddress } from '@polkadot/util-crypto'
import { RAW_DIR, ARGUMENTS_FILE, RECORD_PLAN } from './record-result-fixtures.mjs'

const network = 'bittensor'
const address = (i) => encodeAddress(new Uint8Array(32).fill(i), 42)
const at = Date.UTC(2025, 0, 1)
const key = 'a'.repeat(64)
const cut = {
  network,
  height: 20,
  block_hash: '0x' + key,
  holders_through_block: 18,
  holder_hash: '0x' + key,
}
const view = {
  epoch: 1,
  snapshot_id: key,
  graph_ref: key,
  evidence_revision: key,
  profile: key,
  exposure_id: key,
  reader_bundle: key,
  cuts: [cut],
  covered: [{ network, through: 20 }],
}
const pin = { view, expires_at: Math.floor(Date.now() / 1000) + 600, token: key }
const path = {
  scam_kind: 'example',
  band: 'low',
  score: 0.1,
  steps: 1,
  trail_id: 'one',
  path_address: address(3),
  way: 'in',
  link_payments: 1,
  link_two_way: false,
  possible_victim: false,
}
const values = {
  address: {
    labels: [],
    steps: [],
    marks: [],
    current: null,
    peak: null,
    confirmation: null,
    body: null,
    fold_id: key,
    exposure: { state: 'ready', profile: key, evidence_revision: key, paths: [path] },
  },
  facts: { kind: 'account', claims: [], card: {} },
  registry: { name: null },
  delegation: { delegate: null },
  authorization: [],
  payment: {
    exchange_ends: [],
    senders_read: false,
    partners: [],
    left_out: 3,
    limits: ['Newest 25'],
  },
  dictionary: Object.fromEntries(
    ['address-card', 'address-card-next', 'address-card-v5'].map((file, i) => [
      ['frozen', 'next', 'severity'][i],
      JSON.parse(readFileSync('registry/' + file + '.json', 'utf8')).words,
    ])
  ),
}
function payment(block, from, to) {
  return {
    tx_id: block + '-1',
    block_height: block,
    block_timestamp: at + 12000 * (block - 12),
    asset_contract: 'native',
    asset_symbol: 'TAO',
    decimals: 9,
    raw_amount: '9007199254740993',
    from_address: address(from),
    to_address: address(to),
    event_index: 3,
    edge_index: 0,
  }
}
let later = [payment(13, 2, 3)]
let native = false
function rows(query) {
  if (native) {
    const [a, b] = [...query.matchAll(/address:"(\w+)"/g)].map((m) => m[1])
    if (query.includes(':SubnetTrade')) return []
    if (query.includes(':Head')) return [{ block_height: 500, block_timestamp: at + 6000000 }]
    if (query.includes(':FLOWED_TO')) {
      const out = query.includes(']->(b:')
      const pairs = [
        [address(1), address(2), at, at],
        [address(2), address(3), at + 12000, later.at(-1).block_timestamp],
      ]
      return pairs
        .filter(([f, t]) => a === (out ? f : t))
        .map(([f, t, first, last]) => ({
          anchor: a,
          peer: out ? t : f,
          first_seen_timestamp: first,
          last_seen_timestamp: last,
        }))
    }
    if (query.includes('USE topology')) return [{ address: a }]
    if (a && b && query.includes(':TRANSFER'))
      return [payment(12, 1, 2), ...later].filter((p) => p.from_address === a && p.to_address === b)
  }
  // The legacy day-only example has no indexed head.
  if (query.includes(':Head')) return []
  if (query.includes(':Block'))
    return [{ block_date: '2025-01-01', block_height: 12, block_timestamp: at }]
  if (query.includes('t.tx_id = "12-1"') && query.includes('t.block_date = "2025-01-01"'))
    return [payment(12, 1, 2)]
  if (query.includes(':FLOWED_TO'))
    return query.includes(address(2))
      ? [
          {
            from_address: address(2),
            to_address: address(3),
            first_seen_timestamp: at + 12000,
            last_seen_timestamp: later.at(-1).block_timestamp,
          },
        ]
      : []
  if (query.includes(':TRANSFER') && query.includes(address(2)) && query.includes(address(3)))
    return later
  throw Error('Read outside the example')
}
let hasViews = true
const remoteNames = ['graph_query_batch', 'risk_view_pin', 'risk_view_read']
const requests = []
function handle(message) {
  const { method, params } = message
  if (method === 'initialize')
    return {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'example', version: '1' },
    }
  if (method === 'tools/list')
    return {
      tools: remoteNames
        .filter((name) => hasViews || !name.startsWith('risk_view_'))
        .map((name) => ({ name, inputSchema: { type: 'object', properties: {} } })),
    }
  if (method === 'resources/list') return { resources: [] }
  if (method === 'prompts/list') return { prompts: [] }
  assert.equal(method, 'tools/call')
  const { name, arguments: args } = params
  assert(remoteNames.includes(name))
  requests.push(name)
  let result
  if (name === 'graph_query_batch') {
    assert.equal(args.network, network)
    result = {
      facts: {
        network,
        queries: args.queries.map(({ id, query }) => ({
          id,
          ok: true,
          results: rows(query),
          truncated: false,
        })),
      },
    }
  } else if (name === 'risk_view_pin') result = pin
  else result = { pin, results: args.queries.map((q) => ({ ...q, value: values[q.kind] })) }
  return {
    structuredContent: result,
    content: [{ type: 'text', text: JSON.stringify(result) }],
    isError: false,
  }
}
const failures = []
const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/mcp') {
    res.writeHead(405).end()
    return
  }
  let body = ''
  for await (const chunk of req) body += chunk
  const message = JSON.parse(body)
  if (message.id === undefined) {
    res.writeHead(202).end()
    return
  }
  try {
    const result = handle(message)
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
  } catch (e) {
    failures.push(e)
    res.writeHead(400).end()
  }
})
const home = mkdtempSync(join(tmpdir(), 'payment-example-'))
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const env = {
  HOME: home,
  PATH: process.env.PATH,
  CHAIN_INSIGHTS_SKILL_REFRESH: '0',
  CHAIN_INSIGHTS_SKIP_UPDATE_CHECK: '1',
  CHAIN_INSIGHTS_GRAPH_MCP_ENDPOINT: `http://127.0.0.1:${server.address().port}/mcp`,
}
const cli = async (...args) =>
  (await promisify(execFile)(process.execPath, ['bin/cli.js', ...args], { env, timeout: 18000 }))
    .stdout
const client = new Client({ name: 'payment-examples', version: '1' })
const cases = [
  [
    'aml_evidence',
    { network, tx_hash: '12-1', event_index: 3, edge_index: 0 },
    /9007199\.254740993 TAO/,
  ],
  ['aml_exposure', { network, address: address(2) }, /Exposure · ready/],
]
// Refusals happen before any read. The opt-in writer records only these
// replies from the actual proxy and the declarations for these two tools.
function record(tool, args, reply) {
  const dir = join(RAW_DIR, tool.name)
  const file = join(RAW_DIR, ARGUMENTS_FILE)
  const data = JSON.parse(readFileSync(file, 'utf8'))
  data.tools[tool.name] = {
    properties: Object.keys(tool.inputSchema.properties),
    required: tool.inputSchema.required,
    additional_properties: tool.inputSchema.additionalProperties ?? null,
  }
  data.tools = Object.fromEntries(Object.entries(data.tools).sort(([a], [b]) => a.localeCompare(b)))
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n')
  mkdirSync(dir, { recursive: true })
  const body = {
    tool: tool.name,
    case: 'refusal',
    network,
    recorded_on: new Date().toISOString().slice(0, 10),
    arguments: args,
    reply,
  }
  writeFileSync(join(dir, 'refusal.bittensor.json'), JSON.stringify(body, null, 2) + '\n')
}
try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['bin/mcp-proxy.cjs'],
      env,
      stderr: 'pipe',
    })
  )
  const { tools } = await client.listTools()
  const catalog = JSON.parse(await cli('workflows', '--json'))
  for (const [name, args] of cases) {
    const tool = tools.find((t) => t.name === name)
    assert(tool?.outputSchema && tool?.annotations?.readOnlyHint, name)
    assert.equal(catalog.filter((w) => w.tool === name && w.network === network).length, 1)
    const bad = RECORD_PLAN[name].cases.find((c) => c.kind === 'refusal').args
    const before = requests.length
    const refused = await client.callTool({ name, arguments: bad })
    assert(
      refused.isError && refused.structuredContent?.error_detail?.code === 'invalid_argument',
      name + ' refusal'
    )
    assert.equal(requests.length, before)
    if (process.argv.includes('--record-refusals')) record(tool, bad, refused)
  }
  for (const [name, args, words] of cases) {
    const workflow = name.replace('_', '-')
    const flags = Object.entries(args).flatMap(([k, v]) => [
      '--' + k.replaceAll('_', '-'),
      String(v),
    ])
    assert.match(await cli('workflow', workflow, '--help'), /--network/)
    const direct = (await client.callTool({ name, arguments: args })).structuredContent
    if (failures.length) throw failures[0]
    assert.equal(
      direct.body?.detail.state,
      name === 'aml_evidence' ? 'waiting' : 'ready',
      name + ' state ' + JSON.stringify(direct.not_read)
    )
    if (name === 'aml_evidence') {
      assert.equal(direct.body.rows[0].raw_amount, '9007199254740993')
      assert.equal(direct.body.rows[1].share_raw, null)
    } else {
      assert.deepEqual(direct.body.rows, [path])
      assert.equal(direct.body.detail.contacts_omitted, 3)
      assert.equal(direct.body.detail.senders_read, false)
      assert.deepEqual(direct.body.detail.contact_limits, ['Newest 25'])
    }
    const terminal = JSON.parse(await cli('workflow', workflow, ...flags, '--json'))
    const call = JSON.parse(
      await cli('mcp', 'call', name, ...Object.entries(args).map(([k, v]) => k + '=' + v), '--json')
    )
    assert.deepEqual(call, terminal)
    // Only the stdio agent gets display instructions after the shared safety hint.
    assert.equal(
      direct.hint.startsWith(terminal.hint + ' Answer under exactly these headings'),
      true
    )
    assert.deepEqual({ ...direct, hint: terminal.hint }, terminal)
    assert.match(await cli('workflow', workflow, ...flags), words)
  }
  if (failures.length) throw failures[0]
  assert.deepEqual(new Set(requests), new Set(remoteNames))
  // Use one terminal's token on the actual tool server and vice versa.
  // Position 32 ends at block 43 and a changed prefix invalidates both.
  later = Array.from({ length: 35 }, (_, i) => payment(i + 13, 2, 3))
  const [name, selection] = cases[0]
  const workflow = [
    'workflow',
    'aml-evidence',
    '--network',
    network,
    '--tx-hash',
    '12-1',
    '--event-index',
    '3',
    '--edge-index',
    '0',
    '--json',
  ]
  const first = JSON.parse(await cli(...workflow))
  assert.equal(first.body.detail.state, 'continue')
  assert.equal(first.body.rows.length, 32)
  const token = first.body.detail.continuation
  const byTool = (extra = {}) => client.callTool({ name, arguments: { ...selection, ...extra } })
  const remote = (await byTool()).structuredContent.body
  assert.deepEqual(remote, first.body)
  const rest = (await byTool({ continuation: token })).structuredContent.body
  const resume = [...workflow, '--continuation', remote.detail.continuation]
  assert.deepEqual(JSON.parse(await cli(...resume)).body, rest)
  assert.deepEqual(
    rest.rows.map((r) => r.tx_id),
    ['44-1', '45-1', '46-1', '47-1']
  )
  assert.equal(rest.detail.continuation, null)
  later[0].raw_amount = '2'
  assert((await byTool({ continuation: token })).isError)
  await assert.rejects(
    cli(...resume),
    (e) => e.code === 1 && /continuation no longer matches/i.test(e.stdout + e.stderr)
  )
  console.log('resume=32+4 changed_receipt=refused both_hosts=pass')
  native = true
  const start = ['workflow', 'aml-evidence', '--network', network, '--json']
  const trace = JSON.parse(await cli(...start, '--tx', '12-1')).body
  assert.equal(trace.detail.mode, 'native-trail')
  assert.equal(trace.detail.state, 'continue')
  for (const [role, wallet] of [
    ['victim', address(1)],
    ['scammer', address(2)],
  ]) {
    const args = { network, [role]: wallet, day: '2025-01-01' }
    const viaTool = (await client.callTool({ name, arguments: args })).structuredContent.body
    const viaCli = JSON.parse(await cli(...start, '--' + role, wallet, '--day', args.day)).body
    assert.deepEqual(viaTool, trace)
    assert.deepEqual(viaCli, trace)
  }
  await assert.rejects(cli(...start, '--tx', '12-1', '--tx-hash', '13-1'))
  assert.equal(
    (await byTool({ continuation: trace.detail.continuation })).structuredContent.body.rows.length,
    4
  )
  console.log('native=32+4 tx=pass victim=pass scammer=pass day=pass')
  hasViews = false
  const checked = requests.length
  for (const flags of [
    ['workflow', 'aml-exposure', '--network', network, '--address', address(2)],
    ['mcp', 'call', 'aml_exposure', 'network=' + network, 'address=' + address(2)],
  ]) {
    const noView = JSON.parse(await cli(...flags, '--json'))
    assert.equal(noView.body.detail.state, 'unavailable')
    assert.deepEqual(requests.slice(checked), [], 'No legacy query when the path view is missing')
  }
  if (failures.length) throw failures[0]
  console.log('workflows=2 tools=2 divergent=0')
} finally {
  await client.close()
  server.closeAllConnections()
  server.close()
  rmSync(home, { recursive: true, force: true })
}
