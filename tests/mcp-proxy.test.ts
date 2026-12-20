import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as z from 'zod'
import { PACKAGE_VERSION } from '../src/version.js'
import { factsReadViolations } from './support/facts-contract.js'

function retiredName(head: string, tail: string): string {
  return `${head}${tail}`
}

const testDataDir = vi.hoisted(() => `/tmp/chain-insights-mcp-proxy-test-${process.pid}`)
const dossierAppendFindingMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const sessionStartMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue({
    sessionId: '20260512_001_exchange-deposit-clustering_s001',
    startTime: '2026-05-12T20:00:00.000Z',
    status: 'active',
  })
)
const sessionEndMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const sessionArchiveOldMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))

// Mock all external dependencies before importing proxy
// The drawn graph view is off until it draws result.v2 (src/mcp/view-switch.ts).
// A test of the view as it will be turns it on; afterEach turns it off again.
const viewSwitch = vi.hoisted(() => ({ on: false }))
vi.mock('../src/mcp/view-switch.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/mcp/view-switch.js')>()),
  graphViewOn: () => viewSwitch.on,
}))
vi.mock('../src/config/index.js', () => ({
  loadConfig: vi.fn().mockResolvedValue({
    graphMcpEndpoint: 'http://localhost:8012/mcp',
    graphMcpAuthToken: 'graph-debug-token',
    serverPort: 4321,
    dataDir: testDataDir,
    version: '1',
  }),
}))

vi.mock('../src/wallet/index.js', () => ({
  isWalletConfigured: vi.fn().mockResolvedValue(true),
  decryptKey: vi
    .fn()
    .mockResolvedValue('0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef'),
}))

vi.mock('../src/wallet/tools.js', () => ({
  getWalletAccount: vi.fn().mockResolvedValue({
    address: '0x0000000000000000000000000000000000000001',
    privateKey: '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
  }),
  getWalletBalanceResult: vi.fn().mockResolvedValue({
    schema: 'chain-insights.result.v1',
    tool: 'account_wallet_balance',
    hint: null,
    facts: {
      wallet: {
        address: '0x0000000000000000000000000000000000000001',
        payment_network: 'base',
        payment_network_display: 'Base',
        chain_id: 8453,
        token: 'USDC',
        token_balance: '4.200000',
        gas_token: 'ETH',
        gas_balance: '0.0001',
      },
    },
  }),
  formatWalletBalanceResult: vi
    .fn()
    .mockReturnValue(
      [
        'Payment wallet: 0x0000000000000000000000000000000000000001',
        'USDC on Base: 4.200000',
        'Gas on Base: 0.0001 ETH',
        'Payment network: Base',
        'Base ETH is used only for one-time payment setup gas.',
      ].join('\n')
    ),
  getWalletBalanceText: vi
    .fn()
    .mockResolvedValue(
      [
        'Payment wallet: 0x0000000000000000000000000000000000000001',
        'USDC on Base: 4.200000',
        'Gas on Base: 0.0001 ETH',
        'Payment network: Base',
      ].join('\n')
    ),
}))

vi.mock('../src/wallet/topup-server.js', () => ({
  startTopupServer: vi.fn().mockResolvedValue('http://127.0.0.1:4500'),
  generateArtifactHtml: vi.fn().mockReturnValue('<html>copied topup component</html>'),
}))

// The Robinhood Chain balance reads of account_subscription_topup: no node in a push test.
vi.mock('../src/wallet/robinhood.js', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  getCiaBalance: vi.fn().mockResolvedValue('1200.5'),
  getRobinhoodEthBalance: vi.fn().mockResolvedValue('0.002'),
}))

vi.mock('../src/mcp/client.js', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return {
    ...actual,
    createMcpFetchClient: vi.fn().mockReturnValue(fetch),
    createConfiguredGraphMcpFetch: vi.fn().mockResolvedValue(fetch),
    resolveGraphMcpEndpoint: vi.fn((config: { graphMcpEndpoint: string }) =>
      config.graphMcpEndpoint.trim()
    ),
  }
})

vi.mock('../src/mcp/schema-cache.js', () => ({
  loadSchema: vi.fn().mockResolvedValue(null), // default: cache miss
  saveSchema: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@modelcontextprotocol/sdk/server/mcp.js', () => {
  const McpServer = vi.fn(function () {
    const registeredTools = new Map<string, Function>()
    const registeredPrompts = new Map<string, Function>()
    return {
      server: { getClientVersion: vi.fn() },
      registerTool: vi.fn(function (name: string, _opts: unknown, handler: Function) {
        registeredTools.set(name, handler)
      }),
      registerPrompt: vi.fn(function (name: string, _opts: unknown, handler: Function) {
        registeredPrompts.set(name, handler)
      }),
      registerResource: vi.fn(),
      connect: vi.fn().mockResolvedValue(undefined),
      _registeredTools: registeredTools,
      _registeredPrompts: registeredPrompts,
    }
  })
  // The kept-result doors are resource templates (src/mcp/result/doors.ts).
  const ResourceTemplate = vi.fn(function (uriTemplate: string) {
    return { uriTemplate }
  })
  return { McpServer, ResourceTemplate }
})

vi.mock('@modelcontextprotocol/sdk/server/stdio.js', () => ({
  // Must use regular function (not arrow) so `new StdioServerTransport()` works
  StdioServerTransport: vi.fn(function () {
    return { close: vi.fn() }
  }),
}))

vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  // Must use regular function (not arrow) so `new Client()` works
  Client: vi.fn(function () {
    return {
      connect: vi.fn().mockResolvedValue(undefined),
      listTools: vi.fn().mockResolvedValue({
        tools: [
          { name: 'trace_address', description: 'Trace address on-chain' },
          {
            name: retiredName('money', '_flows_between_exchanges'),
            description: 'Exchange flow tracing',
          },
          { name: 'address_connection_risk', description: 'Connection risk' },
          { name: 'graph_query', description: 'Federated graph query' },
          { name: 'graph_query_batch', description: 'Federated graph query batch' },
          { name: 'topup', description: 'Unsupported top-up tool from stale remote schema' },
          { name: 'usage_status', description: 'Free quota of the caller' },
        ],
      }),
      listPrompts: vi.fn().mockResolvedValue({
        prompts: [
          {
            name: 'address-risk',
            title: 'Address Risk',
            description: 'Full address screening',
            arguments: [
              { name: 'address', description: 'Blockchain address', required: true },
              { name: 'network', description: 'Network', required: false },
            ],
          },
          {
            name: 'trace-tools',
            title: 'Trace Tools',
            description: 'Trace funds by address role',
            arguments: [
              { name: 'addresses', description: 'Input addresses', required: true },
              { name: 'role', description: 'victim, suspect, or deposit', required: true },
              { name: 'network', description: 'Network', required: false },
            ],
          },
          {
            name: 'address-poisoning-funding-probe',
            title: 'Address Poisoning Funding Probe',
            description: 'Private probe prompt',
            arguments: [{ name: 'seed_address', required: true }],
          },
        ],
      }),
      getPrompt: vi.fn().mockResolvedValue({
        messages: [
          {
            role: 'user',
            content: { type: 'text', text: 'remote prompt text' },
          },
        ],
      }),
      callTool: vi.fn().mockResolvedValue({
        content: [{ type: 'text', text: 'result' }],
        isError: false,
      }),
    }
  }),
}))

vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  // Must use regular function (not arrow) so `new StreamableHTTPClientTransport()` works
  StreamableHTTPClientTransport: vi.fn(function () {
    return {}
  }),
}))

function findToolHandler(
  serverInstance: { registerTool: ReturnType<typeof vi.fn> },
  name: string
): Function {
  const call = serverInstance.registerTool.mock.calls.find((entry) => entry[0] === name)
  if (!call) {
    throw new Error(`Tool was not registered: ${name}`)
  }
  return call[2] as Function
}

// The browser link every drawn answer carries (src/mcp/view-server.ts).
const VIEW_URL = /^http:\/\/127\.0\.0\.1:\d+\/view\?view=[A-Za-z0-9_-]+$/

/** structuredContent as the graph endpoint or the click answered it, view_url apart. */
function withoutViewUrl(structuredContent: Record<string, unknown>): Record<string, unknown> {
  const { view_url: viewUrl, ...rest } = structuredContent
  expect(viewUrl).toMatch(VIEW_URL)
  return rest
}

function findToolConfig(
  serverInstance: { registerTool: ReturnType<typeof vi.fn> },
  name: string
): Record<string, unknown> {
  const call = serverInstance.registerTool.mock.calls.find((entry) => entry[0] === name)
  if (!call) {
    throw new Error(`Tool was not registered: ${name}`)
  }
  return call[1] as Record<string, unknown>
}

function findPromptHandler(
  serverInstance: { registerPrompt: ReturnType<typeof vi.fn> },
  name: string
): Function {
  const call = serverInstance.registerPrompt.mock.calls.find((entry) => entry[0] === name)
  if (!call) {
    throw new Error(`Prompt was not registered: ${name}`)
  }
  return call[2] as Function
}

// Trace seed inputs trigger an address-grain existence pre-flight batch
// before the main tool batch. This response confirms nothing: per R2/R3, a
// seed whose :Address existence probe returns no row is OMITTED from tracing
// (reported as unresolved), so callers that need a seed to actually trace
// must use seedExistenceConfirms() instead.
// Confirms each seed input (in order) exists as a real :Address node via the
// seed_address_exists_N pre-flight batch, mirroring a real indexed match.
async function readJsonl(path: string): Promise<Array<Record<string, unknown>>> {
  const text = await readFile(path, 'utf8')
  return text
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}

let originalSigintListeners: NodeJS.SignalsListener[] = []
let originalSigtermListeners: NodeJS.SignalsListener[] = []
let originalWorkspace: string | undefined
let originalProxyMode: string | undefined
let originalActionLog: string | undefined

function removeAddedSignalListeners(
  signal: NodeJS.Signals,
  original: NodeJS.SignalsListener[]
): void {
  for (const listener of process.listeners(signal)) {
    if (!original.includes(listener)) {
      process.removeListener(signal, listener)
    }
  }
}

describe('MCP proxy (MCP-02, MCP-03)', () => {
  beforeEach(async () => {
    originalSigintListeners = process.listeners('SIGINT')
    originalSigtermListeners = process.listeners('SIGTERM')
    originalWorkspace = process.env['CHAIN_INSIGHTS_WORKSPACE']
    originalProxyMode = process.env['CHAIN_INSIGHTS_MCP_PROXY_MODE']
    originalActionLog = process.env['CIA_ACTION_LOG']
    vi.clearAllMocks()
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    vi.mocked(McpServer).mockClear()
    rmSync(testDataDir, { recursive: true, force: true })
    mkdirSync(join(testDataDir, '.chain-insights'), { recursive: true })
    writeFileSync(
      join(testDataDir, '.chain-insights', 'workspace.json'),
      JSON.stringify({
        schema: 'chain-insights.workspace.v1',
        workspace_root: testDataDir,
      }) + '\n'
    )
    process.env['CHAIN_INSIGHTS_WORKSPACE'] = testDataDir
    process.env['CHAIN_INSIGHTS_MCP_PROXY_MODE'] = 'workspace'
  })

  afterEach(() => {
    viewSwitch.on = false
    if (originalWorkspace === undefined) delete process.env['CHAIN_INSIGHTS_WORKSPACE']
    else process.env['CHAIN_INSIGHTS_WORKSPACE'] = originalWorkspace
    if (originalProxyMode === undefined) delete process.env['CHAIN_INSIGHTS_MCP_PROXY_MODE']
    else process.env['CHAIN_INSIGHTS_MCP_PROXY_MODE'] = originalProxyMode
    if (originalActionLog === undefined) delete process.env['CIA_ACTION_LOG']
    else process.env['CIA_ACTION_LOG'] = originalActionLog
    removeAddedSignalListeners('SIGINT', originalSigintListeners)
    removeAddedSignalListeners('SIGTERM', originalSigtermListeners)
  })

  it('resolves workspace mode by default and accepts explicit stateless proxy mode', async () => {
    const { resolveMcpProxyMode } = await import('../src/mcp/proxy.js')

    expect(resolveMcpProxyMode({})).toBe('stateless')
    expect(resolveMcpProxyMode({ CHAIN_INSIGHTS_MCP_PROXY_MODE: 'stateless' })).toBe('stateless')
    expect(resolveMcpProxyMode({ CHAIN_INSIGHTS_MCP_PROXY_MODE: 'no-workspace' })).toBe('stateless')
    expect(() => resolveMcpProxyMode({ CHAIN_INSIGHTS_MCP_PROXY_MODE: 'cases-only' })).toThrow(
      'CHAIN_INSIGHTS_MCP_PROXY_MODE'
    )
  })

  it('creates a new session per proxy and reads the initialized host from that proxy', async () => {
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { createConfiguredGraphMcpFetch } = await import('../src/mcp/client.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    await createProxy()
    await createProxy()
    const sessions = vi.mocked(createConfiguredGraphMcpFetch).mock.calls.map(([, session]) => session!)
    expect(sessions).toHaveLength(2)
    expect(sessions[0]!.id).not.toBe(sessions[1]!.id)
    const first = vi.mocked(McpServer).mock.results[0]!.value
    const host = { name: 'test client', version: '2' }
    first.server.getClientVersion.mockReturnValue(host)
    expect(sessions[0]!.host()).toBe(host)
    expect(sessions[1]!.host()).toBeUndefined()
    expect(first._registeredTools.has('meta_session_context')).toBe(true)
  })

  it('registers remote tool on the local server by name', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null) // cache miss → fetch from remote

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')

    await createProxy()

    // Client fetched tools
    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      listTools: ReturnType<typeof vi.fn>
    }
    expect(clientInstance.listTools).toHaveBeenCalled()

    // Server registered the tool
    const serverInstance = vi.mocked(McpServer).mock.results.at(-1)?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    expect(serverInstance.registerTool).toHaveBeenCalledWith(
      'trace_address',
      expect.objectContaining({ description: 'Trace address on-chain' }),
      expect.any(Function)
    )
  })

  it('starts local Chain Insights tools when the graph MCP endpoint is unavailable', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    vi.mocked(Client).mockImplementationOnce(function () {
      return {
        connect: vi.fn().mockRejectedValue(new Error('connection refused')),
        listTools: vi.fn(),
        listPrompts: vi.fn(),
        getPrompt: vi.fn(),
        callTool: vi.fn(),
      }
    } as never)

    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()
    stderrSpy.mockRestore()

    const serverInstance = vi.mocked(McpServer).mock.results.at(-1)?.value as {
      registerTool: ReturnType<typeof vi.fn>
      connect: ReturnType<typeof vi.fn>
    }
    const toolNames = serverInstance.registerTool.mock.calls.map((entry) => entry[0])
    expect(toolNames).toContain('account_wallet_balance')
    expect(toolNames).toContain('meta_help')
    expect(toolNames).toContain('meta_network_capabilities')
    expect(toolNames).toContain('account_usage_status')
    expect(toolNames).toContain('graph_query')
    expect(toolNames).not.toContain(retiredName('aml_trace_victim', '_funds'))
    expect(toolNames).not.toContain(retiredName('aml_trace_suspect', '_funds'))
    expect(toolNames).not.toContain(retiredName('aml_trace_deposit', '_sources'))
    expect(toolNames).not.toContain('balance')
    expect(toolNames).not.toContain('help')
    expect(toolNames).not.toContain('network_capabilities')
    expect(toolNames).not.toContain('usage_status')
    expect(toolNames).not.toContain(retiredName('track', '_funds'))
    expect(toolNames).not.toContain(retiredName('scam', '_topology'))
    expect(serverInstance.connect).toHaveBeenCalled()
  })

  it('connects the stdio server and registers the shared tools in stateless mode', async () => {
    process.env['CHAIN_INSIGHTS_MCP_PROXY_MODE'] = 'stateless'
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    vi.mocked(Client).mockImplementationOnce(function () {
      return {
        connect: vi.fn().mockRejectedValue(new Error('connection refused')),
        listTools: vi.fn(),
        listPrompts: vi.fn(),
        getPrompt: vi.fn(),
        callTool: vi.fn(),
      }
    } as never)

    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()
    stderrSpy.mockRestore()

    const serverInstance = vi.mocked(McpServer).mock.results.at(-1)?.value as {
      registerTool: ReturnType<typeof vi.fn>
      connect: ReturnType<typeof vi.fn>
    }
    const toolNames = serverInstance.registerTool.mock.calls.map((entry) => entry[0])
    // The core of issue #136: the stdio server must actually attach in stateless mode.
    expect(serverInstance.connect).toHaveBeenCalled()
    // Shared tools must register in stateless mode too.
    expect(toolNames).toContain('meta_network_capabilities')
    expect(toolNames).toContain('account_usage_status')
    expect(toolNames).toContain('meta_help')
    expect(toolNames).toContain('graph_query')
    // A local tool of the proxy, registered once, in stateless mode too.
    expect(toolNames.filter((name) => name === 'aml_address_risk')).toHaveLength(1)
    expect(toolNames.filter((name) => name === 'aml_transaction_risk')).toHaveLength(1)
    expect(toolNames).not.toContain(retiredName('aml_trace_victim', '_funds'))
    expect(toolNames).not.toContain(retiredName('aml_trace_suspect', '_funds'))
    expect(toolNames).not.toContain(retiredName('aml_trace_deposit', '_sources'))
    expect(toolNames).toContain('account_wallet_balance')
  })

  it('starts local Chain Insights tools when paid Chain Insights Graph fetch setup needs wallet configuration', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const mcpClient = await import('../src/mcp/client.js')
    vi.mocked(mcpClient.createConfiguredGraphMcpFetch).mockRejectedValueOnce(
      new Error('Wallet not configured. Run `cia wallet ready`.')
    )

    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()
    stderrSpy.mockRestore()

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
      connect: ReturnType<typeof vi.fn>
    }
    const toolNames = serverInstance.registerTool.mock.calls.map((entry) => entry[0])

    expect(toolNames).toContain('account_wallet_balance')
    expect(toolNames).toContain('meta_help')
    expect(toolNames).toContain('meta_network_capabilities')
    expect(toolNames).toContain('account_usage_status')
    expect(serverInstance.connect).toHaveBeenCalled()
  })

  it('publishes investigation workflow and live graph schema hints as server instructions', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    expect(McpServer).toHaveBeenCalledWith(
      { name: 'chain-insights', version: PACKAGE_VERSION },
      expect.objectContaining({
        instructions: expect.stringContaining('Workflow:'),
      })
    )
    const instructions = vi.mocked(McpServer).mock.calls[0]?.[1]?.instructions
    expect(instructions).not.toContain('aml_address_risk')
    // The rules come first: before the answer rules, so a host that keeps only
    // the start of the instructions still sends a skill-less chat to meta_rules.
    expect(instructions!.indexOf('call meta_rules once')).toBeGreaterThan(0)
    expect(instructions!.indexOf('call meta_rules once')).toBeLessThan(
      instructions!.indexOf('Answer rules')
    )
    expect(instructions).not.toContain('single-address enrichment')
    expect(instructions).toContain('graph_query(_batch)')
    expect(instructions).toContain('Network is required')
    expect(instructions).not.toContain('Graph visualization behavior')
    expect(instructions).not.toContain('prepares the graph view automatically')
    expect(instructions).not.toContain('iframe')
    expect(instructions).toContain('FLOWED_TO')
    expect(instructions).not.toContain('first_tx_id')
    expect(instructions).toContain('total money flow')
    expect(instructions).toContain('LINKED is served on the topology graph only')
    expect(instructions).toContain('(:Address)-[:OPERATED_BY]->(:Address)')
    // OPERATED_BY points at the transaction sender, never at the approved spender.
    expect(instructions).toContain(
      "the transaction sender that moved the owner's tokens (ERC-20/721), or the event operator (ERC-1155); not the approved spender"
    )
    expect(instructions).not.toMatch(/approved operator/i)
    expect(instructions).toContain('not a risk label')
    expect(instructions).toContain('Pass network=robinhood')
    expect(instructions).toContain('meta_network_capabilities takes no arguments')
    expect(instructions).not.toContain('Call meta_network_capabilities first')
    expect(instructions).toContain('CIA does not pick a default network')
    expect(instructions).toContain('(:Address)-[:LINKED]-(:Address)')
    expect(instructions).toContain('n.network AS network')
    expect(instructions).toContain('declared_owner')
    expect(instructions).toContain('exchange hot wallets are terminal endpoints only')
    expect(instructions).toContain('schema discovery')
    expect(instructions).toContain('Select the graph with USE topology')
    expect(instructions).toContain('address is the node grain, not the topology name')
    expect(instructions).not.toContain('NeuronEndpoint')
    expect(instructions).not.toContain('(:Neuron)-[:MINES|:VALIDATES]->(:Subnet')
    expect(instructions).not.toContain('(:Address)-[:HOTKEY_OF|:COLDKEY_OF]->(:Neuron)')
    expect(instructions).toContain('network=bittensor')
    expect(instructions).toContain('trade_bittensor_subnet_activity')
    expect(instructions).toContain('Never fetch external market data')
    expect(instructions).toContain('Pool trace rule, for every trace')
    expect(instructions).toContain(
      'MATCH p = SHORTEST 1 (a:Address {address: $from} WHERE NOT a:Pool AND NOT a:Protocol AND NOT a:System AND NOT a.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"]) (()-[:FLOWED_TO|SWAPPED]-(via:Address) WHERE NOT via:Pool AND NOT via:Protocol AND NOT via:System AND NOT via.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"] AND NOT via:Exchange){0,4} ()-[:FLOWED_TO|SWAPPED]-(b:Address {address: $to})'
    )
    expect(instructions).toContain(
      'MATCH SHORTEST 1 (a:Address {address: $addr} WHERE NOT a:Pool AND NOT a:Protocol AND NOT a:System AND NOT a.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"]) (()-[:FLOWED_TO|SWAPPED]-(via:Address) WHERE NOT via:Pool AND NOT via:Protocol AND NOT via:System AND NOT via.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"] AND NOT via:Exchange){0,4} ()-[:FLOWED_TO|SWAPPED]-(b:Address)'
    )
    expect(instructions).toContain('A walk may end at a Pool, but never starts at one')
    expect(instructions).toContain(
      'NOT victim:Pool AND NOT victim:Protocol AND NOT victim:System AND NOT victim.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"] AND receiver.address <> victim.address'
    )
    expect(instructions).toContain(
      'A walk of two or more hops also never starts at or passes through a Protocol contract'
    )
    expect(instructions).toContain(
      '-[r:FLOWED_TO|SWAPPED]-(b:Address) WHERE NOT a:Pool AND NOT a:Protocol AND NOT a:System AND NOT a.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"] AND NOT owned:Pool AND NOT owned:Protocol AND NOT owned:System AND NOT owned.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"]'
    )
    expect(instructions).toContain('(:Pool)-[:REMOVED_LIQUIDITY]->(:Address)')
    expect(instructions).toContain('(:Address)-[:SWAPPED]->(:Address)')
    expect(instructions).toContain('BRIDGE_CROSSING')
    expect(instructions).not.toContain('swap.kind')
    expect(instructions).not.toContain('DexTransaction')
    expect(instructions).not.toContain('SS58')
    expect(instructions).toContain('raw chain-native H160 address')
  })

  it.each(['workspace', 'stateless'])(
    'teaches the column convention of the pictures in the %s server instructions',
    async (mode) => {
      process.env['CHAIN_INSIGHTS_MCP_PROXY_MODE'] = mode
      const { loadSchema } = await import('../src/mcp/schema-cache.js')
      vi.mocked(loadSchema).mockResolvedValueOnce(null)

      const { createProxy } = await import('../src/mcp/proxy.js')
      const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

      await createProxy()

      const instructions = String(vi.mocked(McpServer).mock.calls[0]?.[1]?.instructions)
      // The graph rule, with its optional columns.
      expect(instructions).toContain('from_address and to_address columns draw a graph')
      expect(instructions).toContain(
        'amount_usd_sum, tx_count, first_seen_timestamp, last_seen_timestamp, link_kind, from_labels, to_labels'
      )
      // The time-series rule (within a day, and across days as a batch of one-day totals), and the table for the rest.
      expect(instructions).toContain(
        'a day, date, hour, week, month or *_timestamp column, number columns, no address in any value and at least 3 distinct times draw a time series'
      )
      expect(instructions).toContain('each query id the day as "YYYY-MM-DD"')
      // The answer rules come first, so a host that keeps only the start still has them.
      expect(instructions.indexOf('Answer rules')).toBeLessThan(instructions.indexOf('Pictures:'))
      expect(instructions).toContain('Write every address in full')
      expect(instructions).toContain('Any other rows draw a table')
      // One example each: a graph from an anchored address, a chart from one day of a known pair.
      expect(instructions).toContain(
        'RETURN a.address AS from_address, b.address AS to_address, f.amount_usd_sum AS amount_usd_sum'
      )
      const chartExample = /Within one day, the transfers of a known pair: (USE facts [^\n]+)/.exec(
        instructions
      )?.[1]
      // The across-days example: one total row per day, also a read the graph server accepts.
      const dailyExample =
        /each returning one total row: (USE facts .+?RETURN count\(t\) AS tx_count, sum\(t\.amount_usd\) AS amount_usd_sum)/.exec(
          instructions
        )?.[1]
      expect(dailyExample).toBeDefined()
      expect(factsReadViolations(dailyExample ?? '')).toEqual([])
      expect(chartExample).toContain(
        't.block_timestamp AS block_timestamp, t.amount_usd AS amount_usd'
      )
      // The chart example is a read the graph server accepts: a pair and one day, no ORDER BY.
      expect(factsReadViolations(chartExample ?? '')).toEqual([])
      // No dedicated tool is named for a picture.
      expect(instructions).not.toContain('money_flows')
      expect(instructions).not.toContain('graph_expand')
    }
  )

  it('serves the graph names: three label_risk lists, role words, five role flags, no risk score', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const instructions = String(vi.mocked(McpServer).mock.calls[0]?.[1]?.instructions)
    // The three per-label risk lists, as parallel lists, never one label_risk property.
    for (const list of [
      'label_risk_labels',
      'label_risk_levels',
      'label_risk_updated_timestamps',
    ]) {
      expect(instructions).toContain(list)
    }
    expect(instructions).not.toMatch(/label_risk\b(?!_)/)
    // The instructions say what a missing risk_score means and do not teach risk_score as a field.
    expect(instructions).toContain('A missing risk_score is no verdict, never low risk')
    expect(instructions).not.toContain('risk_score float')
    // Role words and the five role flags, each flag present only when true.
    for (const word of ['Exchange', 'Malicious', 'Victim', 'IssuerFrozen']) {
      expect(instructions).toMatch(new RegExp(`\\b${word}\\b`))
    }
    for (const pair of [
      ':Exchange and is_exchange follow the exchange label',
      ':Malicious and is_malicious a malicious case',
      ':Victim and is_victim a victim case',
      ':IssuerFrozen and is_issuer_frozen the issuer_frozen label: an issuer froze this wallet; the token in labels says which',
    ]) {
      expect(instructions).toContain(pair)
    }
    expect(instructions).toContain('present only when true and absent otherwise, never false')
    expect(instructions).not.toMatch(/is_(exchange|malicious|scam|victim|sanctioned|issuer_frozen)\s*=\s*false/)
    // Labels are role words. The claim codes live in the claims lists beside
    // the marks, and the instructions teach them so a risk question is answered.
    expect(instructions).toContain('role words, never a claim code')
    for (const name of ['malicious_claims', 'victim_claims', 'suspect_labels', 'categories', 'case_judgements']) {
      expect(instructions).toContain(name)
    }
    // The served card leads; the older marks come after it, as a fallback, and
    // no read the instructions show asks by one.
    expect(instructions.indexOf(':Malicious')).toBeGreaterThan(-1)
    for (const older of [':Scam', ':Poisoned', ':Sanctioned', ':Targeted', ':OnMoneyTrail']) {
      expect(instructions.indexOf(older), older).toBeGreaterThan(instructions.indexOf(':Malicious'))
    }
    expect(instructions).not.toMatch(/\(\w*:(Scam|Poisoned|Sanctioned|Targeted|OnMoneyTrail)\b|\.(risk|protection|traced)_claims\b/)
    expect(instructions).toContain('WHERE j STARTS WITH "malicious|sanctioned|"')
    for (const code of ['FAKE_TOKEN', 'FAKE_TOKEN_MASS_SENDER', 'ADDRESS_POISONING', 'APPROVAL_DRAINER', 'VICTIM', 'MIXER_WITHDRAWER']) {
      expect(instructions).toMatch(new RegExp(`\\b${code}\\b`))
    }
    expect(instructions).toContain('never the list name or the code')
    // The answer the instructions show is plain words: no code, no list name.
    const examples = /Say what a claim means in plain words, such as (.+?), never the list name/.exec(instructions)?.[1] ?? ''
    expect(examples).toContain('"a fake-token scam"')
    expect(examples).not.toMatch(/[A-Z]{2,}_[A-Z_]+|_claims|suspect_labels/)
    // Names the graph retired.
    for (const retired of [
      'swap_envelope',
      'assets_paired',
      'first_tx_id',
      'last_tx_id',
      'bucket_start_timestamp',
      'bucket_end_timestamp',
      'owner_last_height',
      'updated_through_height',
      'creation_type',
      'pattern_type',
    ]) {
      expect(instructions).not.toContain(retired)
    }
    // A walk passes a labelled node with no is_exchange.
    expect(instructions).toContain('is_exchange is absent unless true')
  })

  it('serves the routing rule and the move by class from the one routing source', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)
    const routing = await import('../src/mcp/layer-routing.js')

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const instructions = String(vi.mocked(McpServer).mock.calls[0]?.[1]?.instructions)
    const text = instructions.replace(/\s+/g, ' ')
    for (const line of routing.routingLines()) {
      expect(text, line).toContain(line)
    }
    for (const line of routing.moveLines()) {
      expect(text, line).toContain(line)
    }
    // The three layers are named, with the chain layer among them.
    expect(text).toContain('`USE topology`')
    expect(text).toContain('`USE facts`')
    expect(text).toContain('`USE chain`')
    // The hints name the field and never a chain limit.
    expect(text).toContain('chain_admission')
    expect(text).not.toMatch(/\b(?:4|four) slots\b/)
  })

  it('reads swap attribution from SWAPPED or the facts SWAP row, never from FLOWED_TO', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const instructions = String(vi.mocked(McpServer).mock.calls[0]?.[1]?.instructions)
    expect(instructions).toContain(
      'Swap attribution is read from SWAPPED, the aggregate (strength, pools, families), or from the USE facts SWAP row, one route. FLOWED_TO carries value only.'
    )
    // FLOWED_TO carries value only: no swap property is named on it.
    for (const stamp of [
      'swap.kind',
      'swap.family',
      'swap.deployment',
      'swap.pool',
      'swap.route_id',
      'swap_envelope',
      'assets_paired',
    ]) {
      expect(instructions).not.toContain(stamp)
    }
    expect(instructions).toContain(
      'FLOWED_TO properties are tx_count, amount_usd_sum, first_seen_timestamp, last_seen_timestamp.'
    )
  })

  it('says tx_count counts internal native transfers and TRANSFER lists each one', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const instructions = String(vi.mocked(McpServer).mock.calls[0]?.[1]?.instructions)
    expect(instructions).toContain('internal native transfers')
    expect(instructions).toContain('USE facts TRANSFER lists all three')
    expect(instructions).toContain('Every TRANSFER row has a kind: token, native or internal.')
    // A link covers all time and a facts read covers one day.
    expect(instructions).toContain('A link covers all time and a USE facts read covers one day')
    // The anchor query stays, on one day and with no ORDER BY, for any pair.
    expect(instructions).toContain(
      'WHERE t.block_date = "YYYY-MM-DD" RETURN t.tx_id, t.block_timestamp LIMIT 1'
    )
  })

  it('says no swap has strength swap today and a 0 on SWAPPED USD can mean no price', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const instructions = String(vi.mocked(McpServer).mock.calls[0]?.[1]?.instructions)
    expect(instructions).toContain('Today no route is swap')
    expect(instructions).toContain('every served route is swap_like')
    expect(instructions).toContain('swap_unsplit')
    expect(instructions).toContain('a route side with no price adds 0, so 0 can mean no price')
    expect(instructions).not.toContain('no reviewed family')
  })

  it('lists the four served FLOWED_TO fields and names the sync bookkeeping as internal', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const instructions = String(vi.mocked(McpServer).mock.calls[0]?.[1]?.instructions)
    // The four served fields, then the two internal ones, named and not to be queried.
    expect(instructions).toContain(
      'FLOWED_TO properties are tx_count, amount_usd_sum, first_seen_timestamp, last_seen_timestamp. pair_key and synced_through_height are internal sync bookkeeping, not to be queried.'
    )
    // Readers are never told the two internal fields do not exist.
    expect(instructions).not.toContain('No other edge fields exist')
  })

  it('forwards tool call arguments to remoteClient.callTool', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
      _registeredTools: Map<string, Function>
    }

    // Call the registered handler
    const handler = findToolHandler(serverInstance, 'trace_address')
    const args = { address: '0xabc123' }
    const result = await handler(args)

    expect(clientInstance.callTool).toHaveBeenCalledWith({
      name: 'trace_address',
      arguments: args,
    })
    expect(result.isError).toBe(false)
    expect(result.content).toEqual([{ type: 'text', text: 'result' }])
  })

  it('uses extended request timeout for proxied graph_query_batch calls', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'graph_query_batch')

    await handler({
      network: 'bittensor',
      per_query_timeout_seconds: 120,
      queries: [{ id: 'slow_facts', query: 'USE facts MATCH (n) RETURN n LIMIT 1' }],
    })

    expect(clientInstance.callTool).toHaveBeenCalledWith(
      {
        name: 'graph_query_batch',
        arguments: expect.objectContaining({
          network: 'bittensor',
          per_query_timeout_seconds: 120,
        }),
        _meta: { 'chain-insights/columns': true },
      },
      undefined,
      expect.objectContaining({
        timeout: expect.any(Number),
        maxTotalTimeout: expect.any(Number),
      })
    )
    expect(clientInstance.callTool.mock.calls[0]?.[2]?.timeout).toBeGreaterThan(60_000)
  })

  it.each([
    ['off', 0, false],
    ['resource', 0, true],
    ['on', 1, true],
  ] as const)('CIA_LOCAL_RESULTS=%s: 20 graph answers open %i listening sockets; the result doors are registered: %s', async (setting, sockets, doors) => {
    const previous = process.env['CIA_LOCAL_RESULTS']
    process.env['CIA_LOCAL_RESULTS'] = setting
    try {
      const { loadSchema } = await import('../src/mcp/schema-cache.js')
      vi.mocked(loadSchema).mockResolvedValueOnce(null)
      const { createProxy } = await import('../src/mcp/proxy.js')
      const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
      const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
      // The local port is opened by the view server, which says so on stderr once it listens.
      const written: string[] = []
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => (written.push(String(chunk)), true))
      await createProxy()
      const clientInstance = vi.mocked(Client).mock.results.at(-1)?.value as { callTool: ReturnType<typeof vi.fn> }
      const rows = Array.from({ length: 300 }, (_, index) => ({ n: index }))
      clientInstance.callTool.mockResolvedValue({
        content: [{ type: 'text', text: 'rows' }],
        structuredContent: { schema: 'chain-insights.result.v1', tool: 'graph_query', facts: { query: { results: rows, count: 300 } } },
        isError: false,
      })
      const serverInstance = vi.mocked(McpServer).mock.results.at(-1)?.value as {
        registerTool: ReturnType<typeof vi.fn>
        registerResource: ReturnType<typeof vi.fn>
      }
      const handler = findToolHandler(serverInstance, 'graph_query')
      const answers = []
      for (let index = 0; index < 20; index += 1) {
        answers.push(await handler({ network: 'robinhood', query: `USE topology MATCH (a:Address) RETURN a.address LIMIT ${300 + index}` }))
      }
      stderr.mockRestore()
      const opened = written.filter((line) => line.includes('view.server.started port=')).length
      console.log(`local_results=${setting} answers=${answers.length} sockets=${opened} cursors=${answers.filter((answer) => answer.structuredContent.page.cursor !== null).length}`)
      expect(opened).toBe(sockets)
      const templates = serverInstance.registerResource.mock.calls.filter((call) => typeof call[1] !== 'string')
      expect(templates.length > 0).toBe(doors)
      for (const answer of answers) {
        expect(answer.structuredContent.page.handle).toBe(setting === 'off' ? 'none' : setting === 'on' ? 'local' : 'resource')
        if (setting === 'off') {
          expect(answer.structuredContent.page.cursor).toBeNull()
          expect(answer.content).toHaveLength(1)
        }
        if (setting !== 'on') expect(answer.structuredContent.page.data_url).toBeNull()
      }
      // A cursor read sends nothing to the server.
      if (setting !== 'off') {
        clientInstance.callTool.mockClear()
        const next = await handler({ network: 'robinhood', cursor: answers[0].structuredContent.page.cursor })
        expect(next.structuredContent.body.rows).toHaveLength(100)
        expect(clientInstance.callTool).not.toHaveBeenCalled()
      }
    } finally {
      if (previous === undefined) delete process.env['CIA_LOCAL_RESULTS']
      else process.env['CIA_LOCAL_RESULTS'] = previous
    }
  })

  it('writes MCP tool and Cypher query logs as JSONL', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'graph_query_batch')
    await handler({
      network: 'bittensor',
      graphMcpAuthToken: 'should-not-leak',
      queries: [
        {
          id: 'address_exists',
          query: [
            'MATCH (n {address: "5GTjfJaLpBNrgybhY24NqhDnKW9r94z72RSYLxeodxJfSkj5"})',
            'RETURN n.labels AS labels',
            'LIMIT 1',
          ].join('\n'),
        },
      ],
    })

    const entries = await readJsonl(
      join(testDataDir, 'runtime', 'logs', 'mcp-proxy.jsonl')
    )
    expect(entries.some((entry) => entry.event === 'proxy.start')).toBe(true)
    expect(
      entries.some((entry) => entry.event === 'tool.start' && entry.tool === 'graph_query_batch')
    ).toBe(true)
    expect(
      entries.some((entry) => entry.event === 'tool.end' && entry.tool === 'graph_query_batch')
    ).toBe(true)

    const cypherStart = entries.find(
      (entry) => entry.event === 'topology.start' && entry.tool === 'graph_query_batch'
    )
    expect(cypherStart).toBeTruthy()
    expect(cypherStart?.network).toBe('bittensor')
    expect(cypherStart?.query_count).toBe(1)
    expect(JSON.stringify(cypherStart)).toContain('MATCH (n {address:')
    expect(JSON.stringify(cypherStart)).not.toContain('\n')
    expect(JSON.stringify(entries)).not.toContain('should-not-leak')
    expect(JSON.stringify(entries)).toContain('[redacted]')
  })

  it('asks the graph server for column meanings on every upstream graph read: graph_query, graph_query_batch and a dedicated tool\'s read', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'graph_query', description: 'Federated graph query' },
      { name: 'graph_query_batch', description: 'Federated graph query batch' },
    ])
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    await createProxy()
    const clientInstance = vi.mocked(Client).mock.results.at(-1)?.value as { callTool: ReturnType<typeof vi.fn> }
    const serverInstance = vi.mocked(McpServer).mock.results.at(-1)?.value as { registerTool: ReturnType<typeof vi.fn> }
    clientInstance.callTool.mockResolvedValue({
      content: [{ type: 'text', text: 'rows' }],
      structuredContent: { schema: 'chain-insights.result.v1', facts: { query: { results: [] }, queries: [] } },
      isError: false,
    })
    await findToolHandler(serverInstance, 'graph_query')({ network: 'robinhood', query: 'USE chain MATCH (h:Head) RETURN h.behind_money' })
    await findToolHandler(serverInstance, 'graph_query_batch')({ network: 'robinhood', queries: [{ id: 'q1', query: 'USE chain MATCH (h:Head) RETURN h.behind_money' }] })
    await findToolHandler(serverInstance, 'meta_evm_token_lookup')({ network: 'robinhood', symbol: 'USDG' })
    // The view's click read too.
    await findToolHandler(serverInstance, 'graph_expand')({ network: 'robinhood', from: '0xc4a21f9d6485fc5893dd4a491b320a83daf4da1d', to: '0x7e3702e9dfaa847f9829a258f1e26fa431160662', day: '2026-07-10' })
    const graphCalls = clientInstance.callTool.mock.calls.filter(([params]) => ['graph_query', 'graph_query_batch'].includes((params as { name: string }).name))
    expect(graphCalls.length).toBeGreaterThanOrEqual(4)
    for (const [params] of graphCalls) {
      expect((params as { _meta?: Record<string, unknown> })._meta, JSON.stringify(params).slice(0, 120)).toMatchObject({ 'chain-insights/columns': true })
    }
    // No other tool asks.
    for (const [params] of clientInstance.callTool.mock.calls.filter(([p]) => !['graph_query', 'graph_query_batch'].includes((p as { name: string }).name))) {
      expect((params as { _meta?: Record<string, unknown> })._meta?.['chain-insights/columns']).toBeUndefined()
    }
  })

  type Refusal = { code: string; rule: string; class: string; fix: string; example: string }
  type HintReply = { content: { text: string }[]; structuredContent: { hint: string | null; error_detail: Refusal | null; body: { members: { id: string; rows: unknown[]; error_detail: Refusal | null }[] } | null } }
  const wrongLayer = (example: string, change: Partial<Refusal> = {}): Refusal => ({ code: 'invalid_scope', rule: 'wrong_layer', class: 'refused', fix: '`TRANSFER` is on USE facts.', example, ...change })
  const rawReply = (facts: Record<string, unknown>, error_detail?: Refusal) => {
    const structuredContent = { schema: 'chain-insights.result.v1', hint: null, facts, ...(error_detail ? { error_detail } : {}) }
    return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent, isError: error_detail !== undefined }
  }
  const WRONG = 'USE topology MATCH (a:Address {address: "0x1"})\n  -[t:TRANSFER]->(b) RETURN t.tx_id'
  const RIGHT = WRONG.replace('topology', 'facts')
  const LAYER_NOTE = 'Layer corrected from topology to facts. The time limit and the cost of facts apply.'

  async function layerProxy() {
    vi.stubEnv('CIA_ANSWER_HINT', 'off')
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([{ name: 'graph_query', description: 'q' }, { name: 'graph_query_batch', description: 'b' }])
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    await createProxy()
    vi.unstubAllEnvs()
    const { callTool } = vi.mocked(Client).mock.results.at(-1)?.value as { callTool: ReturnType<typeof vi.fn> }
    const server = vi.mocked(McpServer).mock.results.at(-1)?.value as { registerTool: ReturnType<typeof vi.fn> }
    const ask = async (tool: string, args: Record<string, unknown>) => {
      const reply = (await findToolHandler(server, tool)({ network: 'robinhood', ...args })) as HintReply
      expect(JSON.parse(reply.content[0].text)).toEqual(reply.structuredContent)
      return reply.structuredContent
    }
    return { callTool, ask, sent: () => callTool.mock.calls.map(([call]) => (call as { arguments: Record<string, unknown> }).arguments) }
  }

  it.each<[what: string, first: Refusal, second: Refusal | null, sends: number]>([
    ['the query itself under another layer word: sent once', wrongLayer(RIGHT), null, 2],
    ['refused again with a new correction: that refusal, no third send', wrongLayer(RIGHT), wrongLayer(WRONG, { rule: 'second' }), 2],
    ['a sample with another address', wrongLayer(RIGHT.replace('0x1', '0x2')), null, 1],
    ['other whitespace', wrongLayer(RIGHT.replace('\n ', '')), null, 1],
    ['the same query', wrongLayer(WRONG), null, 1],
    ['a word that is no layer', wrongLayer(WRONG.replace('topology', 'archive')), null, 1],
    ['no example, as an older server', wrongLayer(''), null, 1],
    ['a timeout', wrongLayer(RIGHT, { code: 'query_timeout', class: 'killed' }), null, 1],
    ['a busy layer', wrongLayer(RIGHT, { code: 'topology_busy', class: 'capacity' }), null, 1],
    ['a payment refusal', wrongLayer(RIGHT, { code: 'payment_required' }), null, 1],
    ['a malformed key', wrongLayer(RIGHT, { code: 'chain_key_invalid' }), null, 1],
  ])('graph_query and the example of a refusal: %s', async (_what, first, second, sends) => {
    const { callTool, ask, sent } = await layerProxy()
    callTool.mockResolvedValueOnce(rawReply({}, first)).mockResolvedValue(second ? rawReply({}, second) : rawReply({ query: { results: [{ n: 1 }], count: 1 } }))
    const { hint, error_detail } = await ask('graph_query', { query: WRONG })
    expect(sent().map(({ query }) => query)).toEqual([WRONG, RIGHT].slice(0, sends))
    expect(error_detail?.rule ?? null).toBe(sends === 1 ? first.rule : (second?.rule ?? null))
    if (sends === 1) expect(hint).toBeNull()
    else expect(hint?.startsWith(LAYER_NOTE)).toBe(true)
  })

  it('graph_query_batch sends only the members whose refusal offers their own query, once, and keeps the rest when that breaks off', async () => {
    const { callTool, ask, sent } = await layerProxy()
    const other = 'USE topology MATCH (a:Address) RETURN a.address'
    const queries = [{ id: 'ok', query: other }, { query: WRONG }, { id: 'sample', query: WRONG }]
    const refused = (id: string, error_detail: Refusal) => ({ id, ok: false, results: [], error: 'invalid_scope', error_detail })
    const first = rawReply({ queries: [{ id: 'ok', ok: true, results: [{ n: 1 }] }, refused('q2', wrongLayer(RIGHT)), refused('sample', wrongLayer(other))] })
    callTool.mockResolvedValueOnce(first).mockResolvedValueOnce(rawReply({ queries: [{ id: 'q2', ok: true, results: [{ n: 2 }] }] }))
    const reply = await ask('graph_query_batch', { queries })
    expect(sent().map((args) => args.queries)).toEqual([queries, [{ id: 'q2', query: RIGHT }]])
    expect(reply.body?.members.map(({ id, rows, error_detail }) => [id, rows, error_detail?.code])).toEqual([['ok', [{ n: 1 }], undefined], ['q2', [{ n: 2 }], undefined], ['sample', [], 'invalid_scope']])
    expect(reply.hint?.startsWith(`[q2] ${LAYER_NOTE}`)).toBe(true)

    for (const breakOff of [() => Promise.reject(new Error('fetch failed')), () => Promise.resolve(rawReply({ queries: [] }))]) {
      callTool.mockResolvedValueOnce(first).mockImplementationOnce(breakOff)
      const broken = await ask('graph_query_batch', { queries })
      expect(broken.body?.members.map(({ rows }) => rows.length)).toEqual([1, 0, 0])
      expect(broken.hint?.startsWith('[q2] The query was sent once more on facts and no answer came back. It may have been billed.')).toBe(true)
    }
  })

  it('graph_query waits out a one-second rate limit and answers from the second send', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    clientInstance.callTool
      .mockRejectedValueOnce(
        new Error(
          'Streamable HTTP error: Error POSTing to endpoint: {"error":"too many requests from this address; retry after 1 seconds"}'
        )
      )
      .mockResolvedValueOnce({
        content: [{ type: 'text', text: 'rows' }],
        structuredContent: { schema: 'chain-insights.result.v1', tool: 'graph_query', facts: { query: { results: [] } } },
        isError: false,
      })

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'graph_query')
    const result = await handler({
      network: 'robinhood',
      query: 'USE topology MATCH (a:Address) RETURN a.address LIMIT 1',
    })

    expect(result.isError).toBe(false)
    // The reply is result.v2; the server's own text is kept unchanged as the raw reply.
    expect(result.structuredContent).toMatchObject({ schema: 'chain-insights.result.v2', tool: 'graph_query', error_detail: null })
    expect(result.structuredContent.page.raw_sha256).toBe(createHash('sha256').update('rows').digest('hex'))
    expect(clientInstance.callTool).toHaveBeenCalledTimes(2)
  })

  it('graph_query answers a repeated rate limit with the capacity envelope', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    clientInstance.callTool.mockRejectedValueOnce(
      new Error('{"error":"too many requests from this address; retry after 60 seconds"}')
    )

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'graph_query')
    const result = await handler({
      network: 'robinhood',
      query: 'USE topology MATCH (a:Address) RETURN a.address LIMIT 1',
    })

    expect(result.isError).toBe(true)
    expect(result.content[0].text).not.toContain('MCP call failed')
    expect(result.structuredContent.error_detail).toMatchObject({
      class: 'capacity',
      code: 'rate_limited',
    })
    expect(clientInstance.callTool).toHaveBeenCalledTimes(1)
  })

  it('action log captures warnings and search_limits from a chain-insights.trace.v1 result', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const actionLogFile = join(testDataDir, 'actions.jsonl')
    process.env['CIA_ACTION_LOG'] = actionLogFile

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    // Remote result carrying warnings at the top level and search_limits
    // under input; the action-log signal extraction must pick both up.
    clientInstance.callTool.mockResolvedValueOnce({
      content: [{ type: 'text', text: 'trace result' }],
      isError: false,
      structuredContent: {
        schema: 'chain-insights.trace.v1',
        tool: 'graph_query',
        input: {
          search_limits: { hop_depth: { requested: 5, used: 3, ceiling: 5 } },
        },
        warnings: ['No upstream sources were connected in the queried topology.'],
      },
    })

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'graph_query_batch')
    await handler({
      network: 'bittensor',
      queries: [{ id: 'q1', query: 'USE topology MATCH (n) RETURN n LIMIT 1' }],
    })

    const entries = await readJsonl(actionLogFile)
    const entry = entries.find((e) => e['tool'] === 'graph_query_batch')
    expect(entry).toBeTruthy()
    expect(entry?.['warnings']).toEqual([
      'No upstream sources were connected in the queried topology.',
    ])
    expect(entry?.['search_limits']).toEqual({ hop_depth: { requested: 5, used: 3, ceiling: 5 } })
  })

  it('action log omits warnings and search_limits for a chain-insights.result.v1 result (neither field exists there)', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const actionLogFile = join(testDataDir, 'actions.jsonl')
    process.env['CIA_ACTION_LOG'] = actionLogFile

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    // Realistic chain-insights.result.v1 shape (aml_address_risk ~lines
    // 995-1000, track_funds ~line 2318): a `facts` object exists but never
    // carries warnings or search_limits.
    clientInstance.callTool.mockResolvedValueOnce({
      content: [{ type: 'text', text: 'risk result' }],
      isError: false,
      structuredContent: {
        schema: 'chain-insights.result.v1',
        tool: 'aml_address_risk',
        facts: {
          subject: { network: 'bittensor', addresses: ['5Grw...'] },
          risk: { level: 'low' },
        },
      },
    })

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'graph_query_batch')
    await handler({
      network: 'bittensor',
      queries: [{ id: 'q1', query: 'USE topology MATCH (n) RETURN n LIMIT 1' }],
    })

    const entries = await readJsonl(actionLogFile)
    const entry = entries.find((e) => e['tool'] === 'graph_query_batch')
    expect(entry).toBeTruthy()
    expect(entry?.['warnings']).toBeUndefined()
    expect(entry?.['search_limits']).toBeUndefined()
  })

  it('returns isError:true when remoteClient.callTool throws', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    clientInstance.callTool.mockRejectedValueOnce(new Error('Payment failed'))

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'trace_address')
    const result = await handler({ address: '0xabc' })

    expect(result.isError).toBe(true)
    expect(result.content[0].type).toBe('text')
    expect(result.content[0].text).toContain('Payment required for trace_address')
    expect(result.content[0].text).toContain('cia wallet ready')
  })

  it('names the spent free tier before the wallet steps when the remote serves usage_status', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    const { PaymentRequiredError } = await import('../src/mcp/client.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    clientInstance.callTool
      .mockRejectedValueOnce(
        new PaymentRequiredError('Payment required — this tool costs USDC on Base via x402 micropayments.')
      )
      .mockResolvedValueOnce({
        content: [],
        structuredContent: {
          schema: 'chain-insights.result.v1',
          tool: 'usage_status',
          facts: {
            usage: {
              access_mode: 'public_free',
              identifier_kind: 'ip',
              daily_units_used: 5000,
              daily_units_limit: 5000,
              remaining_units: 0,
              reset_at: '2026-10-24T00:00:00Z',
              paid_available: true,
            },
          },
        },
      })

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'graph_query')
    const result = await handler({
      network: 'robinhood',
      query: 'USE chain MATCH (h:Head) RETURN h.block_height LIMIT 1',
    })

    expect(result.isError).toBe(true)
    expect(result.structuredContent.error_detail).toMatchObject({ code: 'free_tier_spent', class: 'refused' })
    const text = String(result.structuredContent.error_detail.fix)
    expect(text.startsWith('The free tier for today is used up')).toBe(true)
    expect(text).toContain('5,000 of 5,000 free units')
    expect(text).toContain('resets at 2026-10-24 00:00 UTC')
    expect(text.indexOf('free tier')).toBeLessThan(text.indexOf('USDC'))
    expect(clientInstance.callTool).toHaveBeenLastCalledWith({ name: 'usage_status', arguments: {} })
  })

  it('calls remoteClient.connect but not listTools when schema cache has tools (WR-01: always connect)', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'cached_tool', description: 'From cache' },
    ])

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')

    await createProxy()

    // remoteClient.connect MUST be called even on cache hit — required for tool call forwarding
    // remoteClient.listTools should NOT be called — schema is served from cache
    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      connect: ReturnType<typeof vi.fn>
      listTools: ReturnType<typeof vi.fn>
    }
    expect(clientInstance.connect).toHaveBeenCalledOnce()
    expect(clientInstance.listTools).not.toHaveBeenCalled()
  })

  it('lists the cached tools before a busy endpoint answers, and the first graph call waits for the connect', async () => {
    // Codex starts a fresh proxy on every resumed turn and lists tools about
    // 10 s later; a 429 at connect is retried for up to 15 s. The host must
    // see graph_query meanwhile, or it reports the connector unavailable.
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([{ name: 'graph_query', description: 'Cached' }])

    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    let release: () => void = () => undefined
    const connect = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        })
    )
    const callTool = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: '{"count":0,"results":[]}' }] })
    vi.mocked(Client).mockImplementationOnce(function () {
      return { connect, listTools: vi.fn(), listPrompts: vi.fn(), getPrompt: vi.fn(), callTool, close: vi.fn().mockResolvedValue(undefined) }
    } as never)

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const serverInstance = vi.mocked(McpServer).mock.results.at(-1)?.value as {
      registerTool: ReturnType<typeof vi.fn>
      connect: ReturnType<typeof vi.fn>
    }
    // The stdio server is up and graph_query is registered while the remote connect is still pending.
    expect(serverInstance.connect).toHaveBeenCalled()
    expect(connect).toHaveBeenCalledOnce()
    expect(serverInstance.registerTool.mock.calls.map((entry) => entry[0])).toContain('graph_query')

    const handler = findToolHandler(serverInstance, 'graph_query')
    let settled = false
    const call = handler({ network: 'robinhood', query: 'USE chain MATCH (h:Head) RETURN h.block_height LIMIT 1' }).then(
      (result: unknown) => {
        settled = true
        return result
      }
    )
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(settled).toBe(false)
    expect(callTool).not.toHaveBeenCalled()

    release()
    await call
    expect(callTool).toHaveBeenCalled()
  })

  it('registers a local account_wallet_balance tool backed by the encrypted payment wallet', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const config = findToolConfig(serverInstance, 'account_wallet_balance')
    const handler = findToolHandler(serverInstance, 'account_wallet_balance')
    const result = await handler({})

    expect(config.title).toBe('Wallet Balance')
    expect(result.isError).toBe(false)
    expect(result.content[0].text).toContain('USDC on Base: 4.200000')
    expect(result.content[0].text).toContain('Payment network: Base')
    expect(result.content[0].text).not.toContain('Network: Base')
    expect(result.structuredContent).toMatchObject({
      schema: 'chain-insights.result.v1',
      tool: 'account_wallet_balance',
      facts: {
        wallet: {
          address: '0x0000000000000000000000000000000000000001',
          payment_network: 'base',
          token: 'USDC',
          token_balance: '4.200000',
          gas_token: 'ETH',
          gas_balance: '0.0001',
        },
      },
    })
  })

  it('names the proxy view on account_usage_status and account_subscription_status', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'usage_status', description: 'Usage status' },
      { name: 'subscription_status', description: 'Subscription status' },
    ])

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    for (const name of ['account_usage_status', 'account_subscription_status']) {
      expect(findToolConfig(serverInstance, name)._meta).toEqual({
        ui: { resourceUri: 'ui://chain-insights/view' },
        'ui/resourceUri': 'ui://chain-insights/view',
      })
    }
  })

  it('registers account_usage_status with canonical visible text', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'usage_status', description: 'Usage status' },
    ])

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    clientInstance.callTool.mockResolvedValueOnce({
      content: [{ type: 'text', text: '{"tool":"usage_status"}' }],
      structuredContent: {
        schema: 'chain-insights.result.v1',
        tool: 'usage_status',
        facts: {
          usage: {
            remaining_seconds: 10,
          },
        },
      },
      isError: false,
    })
    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'account_usage_status')
    const result = await handler({})

    expect(clientInstance.callTool).toHaveBeenCalledWith({ name: 'usage_status', arguments: {} })
    expect(result.structuredContent.tool).toBe('account_usage_status')
    expect(result.content[0].text).toContain('"tool": "account_usage_status"')
    expect(result.content[0].text).not.toContain('"tool":"usage_status"')
  })

  it('returns primitive backend usage status when remote usage_status is absent', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'network_capabilities', description: 'Network capabilities' },
      { name: 'graph_query', description: 'Federated graph query' },
      { name: 'graph_query_batch', description: 'Federated graph query batch' },
    ])

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'account_usage_status')
    const result = await handler({})

    expect(clientInstance.callTool).not.toHaveBeenCalledWith({
      name: 'usage_status',
      arguments: {},
    })
    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toMatchObject({
      schema: 'chain-insights.result.v1',
      tool: 'account_usage_status',
      facts: {
        usage: {
          mode: 'primitive_graph_backend',
          usage_status_tool: 'unavailable',
        },
      },
    })
    expect(result.content[0].text).toContain('"usage_status_tool": "unavailable"')
  })

  it('registers account_subscription_status as a local tool and hides the raw remote name', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'subscription_status', description: 'Subscription status' },
    ])

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const toolNames = serverInstance.registerTool.mock.calls.map((entry) => entry[0])
    expect(toolNames).toContain('account_subscription_status')
    expect(toolNames).not.toContain('subscription_status')
  })

  it.each([
    {
      server: 'account_subscription_status sends no wallet argument when the server reads the proof',
      inputSchema: { type: 'object', properties: { wallet: { type: 'string' } } },
      want: {},
    },
    {
      server: 'account_subscription_status sends the local wallet only while the server schema requires it',
      inputSchema: { type: 'object', properties: { wallet: { type: 'string' } }, required: ['wallet'] },
      want: { wallet: '0x0000000000000000000000000000000000000001' },
    },
  ])('$server', async ({ inputSchema, want }) => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'subscription_status', description: 'Subscription status', inputSchema },
    ])

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    clientInstance.callTool.mockResolvedValueOnce({
      content: [{ type: 'text', text: '{"tool":"subscription_status"}' }],
      structuredContent: {
        schema: 'chain-insights.result.v1',
        tool: 'subscription_status',
        facts: {
          wallet: '0x0000000000000000000000000000000000000001',
          active: true,
          window_start: '2026-10-20T00:00:00Z',
          window_end: '2026-11-01T00:00:00Z',
          days_left: 4,
          daily_allowance_usd: 10,
          consumed_today_usd: 1.25,
          remaining_today_usd: 8.75,
          tier: 'subscriber',
          pending_payments: [],
        },
      },
      isError: false,
    })
    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'account_subscription_status')
    const result = await handler({})

    expect(clientInstance.callTool).toHaveBeenCalledWith({
      name: 'subscription_status',
      arguments: want,
    })
    expect(result.isError).toBe(false)
    expect(result.structuredContent.tool).toBe('account_subscription_status')
    expect(result.content[0].text).toContain('"tool": "account_subscription_status"')
    expect(result.content[0].text).toContain('"window_end": "2026-11-01T00:00:00Z"')
  })

  it('account_subscription_status takes no arguments', async () => {
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    await createProxy()
    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const config = findToolConfig(serverInstance, 'account_subscription_status')
    const schema = config.inputSchema as z.ZodType
    expect(schema.safeParse({}).success).toBe(true)
    expect(schema.safeParse({ wallet: '0x0000000000000000000000000000000000000001' }).success).toBe(false)
    expect(config.description).toContain('Takes no arguments')
  })

  it('names the missing wallet proof when the server asks for one', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'subscription_status', description: 'Subscription status' },
    ])
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    await createProxy()
    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    clientInstance.callTool.mockResolvedValueOnce({
      content: [{ type: 'text', text: 'wallet proof required' }],
      isError: true,
    })
    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const result = await findToolHandler(serverInstance, 'account_subscription_status')({})
    expect(result.content[0].text).toContain('wallet proof required')
    expect(result.content[0].text).toContain('cia wallet create')
  })

  it('account_subscription_topup returns the local wallet on Robinhood Chain and no sink address', async () => {
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    await createProxy()
    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const result = await findToolHandler(serverInstance, 'account_subscription_topup')({})
    expect(result.isError).toBe(false)
    expect(result.structuredContent.tool).toBe('account_subscription_topup')
    expect(result.structuredContent.facts.topup).toEqual({
      wallet_address: '0x0000000000000000000000000000000000000001',
      network: 'Robinhood Chain',
      network_display: 'Robinhood Chain',
      chain_id: 4663,
      token: '$CIA',
      token_contract: '0x766bd6598182586beda76414dc5f8deb1530a213',
      gas_token: 'ETH',
      cia_balance: '1200.5',
      eth_balance: '0.002',
    })
    const text = result.content[0].text as string
    expect(text.split('\n')[0]).toBe('Subscription wallet: 0x0000000000000000000000000000000000000001')
    expect(text).toContain('The user buys days in a terminal with `cia subscription buy --days N`. An agent cannot buy.')
    expect(JSON.stringify(result).toLowerCase()).not.toContain('0x67a8c068cc762e371706ea6c399178171f92810d')
  })

  it('account_subscription_topup takes no arguments and is read-only', async () => {
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    await createProxy()
    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const config = findToolConfig(serverInstance, 'account_subscription_topup')
    expect(config.inputSchema).toBeUndefined()
    expect(config.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    })
    expect(config.description).toContain('Takes no arguments')
  })

  it('account_subscription_topup with no wallet says run cia wallet create', async () => {
    const { isWalletConfigured } = await import('../src/wallet/index.js')
    vi.mocked(isWalletConfigured).mockResolvedValueOnce(false)
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    await createProxy()
    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const result = await findToolHandler(serverInstance, 'account_subscription_topup')({})
    expect(result.structuredContent.facts).toEqual({ wallet_configured: false, topup: null })
    expect(result.content[0].text).toContain('Run `cia wallet create`')
  })

  it('no MCP tool can buy: no local tool name contains buy or deposit', async () => {
    const { LOCAL_TOOL_NAMES } = await import('../src/mcp/proxy.js')
    // aml_exchange_deposit_check reads whether an address is an exchange
    // deposit: an AML check of someone else's address, read-only, never a
    // payment. It is the one name the rule lets through.
    const READ_ONLY_CHECKS = new Set(['aml_exchange_deposit_check'])
    const { AML_EXCHANGE_DEPOSIT_CHECK_ANNOTATIONS } = await import('../src/mcp/exchange-deposit-check.js')
    expect(AML_EXCHANGE_DEPOSIT_CHECK_ANNOTATIONS.readOnlyHint).toBe(true)
    const isPayment = (name: string) => /buy|deposit|pay|approve/.test(name) && !READ_ONLY_CHECKS.has(name)
    expect([...LOCAL_TOOL_NAMES].filter(isPayment)).toEqual([])
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    await createProxy()
    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const names = serverInstance.registerTool.mock.calls.map((entry) => entry[0] as string)
    expect(names).toContain('account_subscription_topup')
    expect(names.filter((name) => /buy|deposit/.test(name) && !READ_ONLY_CHECKS.has(name))).toEqual([])
  })

  it('returns an unavailable subscription status when the remote subscription_status tool is absent', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'network_capabilities', description: 'Network capabilities' },
      { name: 'graph_query', description: 'Federated graph query' },
      { name: 'graph_query_batch', description: 'Federated graph query batch' },
    ])

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'account_subscription_status')
    const result = await handler({})

    expect(clientInstance.callTool).not.toHaveBeenCalledWith({
      name: 'subscription_status',
      arguments: { wallet: '0x0000000000000000000000000000000000000001' },
    })
    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toMatchObject({
      schema: 'chain-insights.result.v1',
      tool: 'account_subscription_status',
      facts: {
        subscription: {
          subscription_status_tool: 'unavailable',
        },
      },
    })
    expect(result.content[0].text).toContain('"subscription_status_tool": "unavailable"')
  })

  it('never throws when the upstream subscription_status call fails', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'subscription_status', description: 'Subscription status' },
    ])

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    clientInstance.callTool.mockRejectedValueOnce(
      new Error('MCP error -32602: unknown tool "subscription_status"')
    )
    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'account_subscription_status')
    const result = await handler({})

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toMatchObject({
      schema: 'chain-insights.result.v1',
      tool: 'account_subscription_status',
      facts: {
        subscription: {
          subscription_status_tool: 'unavailable',
        },
      },
    })
    expect(result.structuredContent.facts.subscription.reason).toContain('subscription_status')
  })

  it('returns an unavailable subscription status when the upstream result is a tool error', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'subscription_status', description: 'Subscription status' },
    ])

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    clientInstance.callTool.mockResolvedValueOnce({
      content: [{ type: 'text', text: 'counter unavailable' }],
      isError: true,
    })
    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'account_subscription_status')
    const result = await handler({})

    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toMatchObject({
      schema: 'chain-insights.result.v1',
      tool: 'account_subscription_status',
      facts: {
        subscription: {
          subscription_status_tool: 'unavailable',
          reason: expect.stringContaining('counter unavailable'),
        },
      },
    })
  })

  it('mirrors meta_network_capabilities as every GraphRAG network with its layer blocks and per-network tools', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'network_capabilities', description: 'Network capabilities' },
      { name: 'graph_query', description: 'Federated graph query' },
      { name: 'graph_query_batch', description: 'Federated graph query batch' },
    ])

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    clientInstance.callTool.mockResolvedValueOnce({
      content: [{ type: 'text', text: 'remote network capabilities' }],
      structuredContent: {
        schema: 'chain-insights.result.v1',
        tool: 'network_capabilities',
        hint: null,
        facts: {
          capabilities: {
            schema: 'chain-insights.network-capabilities.v1',
            networks: [
              {
                network: 'bittensor',
                display_name: 'Bittensor',
                status: 'live',
                layers: {
                  topology: { enabled: true },
                  facts: { enabled: true },
                  risk: { enabled: false },
                },
                tools: { graph_query: 'available', graph_query_batch: 'available' },
              },
              {
                network: 'robinhood',
                display_name: 'Robinhood',
                status: 'live',
                layers: {
                  topology: { enabled: true },
                  facts: { enabled: true },
                  risk: { enabled: false },
                },
                chain_admission: { enabled: true, status: 'ok', batch_max: 5 },
                tools: { graph_query: 'available', graph_query_batch: 'available' },
              },
            ],
          },
        },
      },
      isError: false,
    })
    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'meta_network_capabilities')
    const result = await handler({})

    expect(clientInstance.callTool).toHaveBeenCalledWith({
      name: 'network_capabilities',
      arguments: {},
    })
    const networks = result.structuredContent.body.candidates as Array<
      Record<string, unknown>
    >
    expect(networks).toEqual([
      expect.objectContaining({
        network: 'bittensor',
        display_name: 'Bittensor',
        layers: {
          topology: { enabled: true },
          facts: { enabled: true },
          risk: { enabled: false },
        },
        tools: {
          graph_query: 'available',
          graph_query_batch: 'available',
        },
      }),
      expect.objectContaining({
        network: 'robinhood',
        display_name: 'Robinhood',
        layers: {
          topology: { enabled: true },
          facts: { enabled: true },
          risk: { enabled: false },
        },
        chain_admission: { enabled: true, status: 'ok', batch_max: 5 },
        tools: {
          graph_query: 'available',
          graph_query_batch: 'available',
        },
      }),
    ])
    expect(networks[0]).not.toHaveProperty('chain_admission')
    expect(networks).toHaveLength(2)
    expect(result.structuredContent.body.candidates[0]?.tools).not.toHaveProperty(
      'aml_address_risk'
    )
    expect(result.structuredContent.body.candidates[0]?.tools).not.toHaveProperty(
      'network_capabilities'
    )
    expect(result.content[0].text).toContain('bittensor')
    expect(result.content[0].text).toContain('robinhood')
    expect(result.content[0].text).toContain('"topology"')
    expect(result.content[0].text).toContain('"chain_admission"')
    expect(result.content[0].text).toContain('"batch_max": 5')
  })

  it('returns an empty network list when remote capabilities are absent', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'graph_query', description: 'Federated graph query' },
    ])

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'meta_network_capabilities')
    const result = await handler({})

    expect(clientInstance.callTool).not.toHaveBeenCalledWith({
      name: 'network_capabilities',
      arguments: {},
    })
    expect(result.isError).not.toBe(true)
    const networks = result.structuredContent.body.candidates as Array<
      Record<string, unknown>
    >
    expect(networks).toEqual([])
    expect(result.content[0].text).not.toContain('robinhood')
    expect(result.content[0].text).not.toContain('"topology"')
    expect(result.content[0].text).not.toContain('"enabled"')
  })

  it('advertises canonical graph, metadata, and wallet tools but not hidden remote tools', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'graph_query', description: 'Federated graph query' },
      { name: 'graph_query_batch', description: 'Federated graph query batch' },
      { name: 'topup', description: 'Unsupported remote top-up tool' },
      {
        name: retiredName('money', '_flows_between_exchanges'),
        description: 'Deprecated exchange flow tool',
      },
      { name: 'address_connection_risk', description: 'Deprecated connection risk tool' },
    ])

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const toolNames = serverInstance.registerTool.mock.calls.map((entry) => entry[0])

    expect(toolNames).toContain('graph_query')
    expect(toolNames).toContain('graph_query_batch')
    expect(toolNames).toContain('account_wallet_balance')
    expect(toolNames).toContain('meta_network_capabilities')
    expect(toolNames).toContain('account_usage_status')
    expect(toolNames).toContain('meta_help')
    expect(toolNames).not.toContain('balance')
    expect(toolNames).not.toContain('network_capabilities')
    expect(toolNames).not.toContain('usage_status')
    expect(toolNames).not.toContain('help')
    expect(toolNames).not.toContain('topup')
    expect(toolNames).not.toContain(retiredName('money', '_flows_between_exchanges'))
    expect(toolNames).not.toContain('address_connection_risk')

    const graphQueryBatch = findToolConfig(serverInstance, 'graph_query_batch')
    const jsonSchema = z.toJSONSchema(
      z.object(graphQueryBatch.inputSchema as z.ZodRawShape)
    ) as Record<string, unknown>
    const properties = jsonSchema.properties as Record<string, Record<string, unknown>>
    expect(jsonSchema.required).toEqual(['network', 'queries'])
    expect(properties.per_query_timeout_seconds.maximum).toBe(600)
  })

  it('does not expose a retired graph-scope schema property on the graph tools', async () => {
    const retiredScopeArg = retiredName('topology', '_scope')
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'graph_query', description: 'Federated graph query' },
      { name: 'graph_query_batch', description: 'Federated graph query batch' },
    ])

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }

    for (const toolName of ['graph_query', 'graph_query_batch']) {
      const config = findToolConfig(serverInstance, toolName)
      const jsonSchema = z.toJSONSchema(z.object(config.inputSchema as z.ZodRawShape)) as Record<
        string,
        unknown
      >
      const properties = jsonSchema.properties as Record<string, Record<string, unknown>>
      expect(
        properties[retiredScopeArg],
        `${toolName} must not expose a graph-scope argument`
      ).toBeUndefined()
    }
  })

  it('does not register legacy trace tools as public MCP tools', async () => {
    const staleTrace = retiredName('trace', '_funds')
    const staleTrack = retiredName('track', '_funds')
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'graph_query_batch', description: 'Cypher topology query batch' },
      { name: staleTrace, description: 'Stale remote trace funds tool' },
      { name: staleTrack, description: 'Legacy remote track funds tool' },
    ])

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')

    await createProxy()

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const toolNames = serverInstance.registerTool.mock.calls.map((entry) => entry[0])
    expect(toolNames).not.toContain(retiredName('aml_trace_victim', '_funds'))
    expect(toolNames).not.toContain(retiredName('aml_trace_suspect', '_funds'))
    expect(toolNames).not.toContain(retiredName('aml_trace_deposit', '_sources'))
    expect(toolNames).not.toContain(staleTrace)
    expect(toolNames).not.toContain(staleTrack)
  })

  // Renamed from `incident_timestamp_ms` (issue #254). When Chain Insights
  // When a remote tool appears in the remote tool list, registration takes
  // the generic passthrough path:
  // normalizeRemoteToolArguments filters the caller's arguments down to
  // PUBLIC_MCP_TOOL_ALLOWED_ARGS before forwarding to remoteClient.callTool.
  // An argument present on the schema but missing from that allowlist is
  // silently dropped rather than rejected — this is the exact failure mode
  // that shipped with `time_scope`. This test proves `incident_timestamp`
  // survives that filter and reaches the remote call, not just the local
  // fallback tool exercised by the test above.

  // The Claude views are served by this proxy and by nothing else. DESIGN_VIEW_METADATA
  // is the wire contract of the views (the tool and resource metadata block of the
  // design), copied as written. The comparison keeps every key in the design's
  // order, so a renamed key, a reordered object or a changed value fails.
  const DESIGN_VIEW_METADATA = [
    `{
      "name": "graph_expand",
      "title": "Expand a node or a link in the picture",
      "annotations": { "readOnlyHint": true },
      "_meta": { "ui": { "resourceUri": "ui://chain-insights/view", "visibility": ["app"] } }
    }`,
    `{
      "uri": "ui://chain-insights/view",
      "mimeType": "text/html;profile=mcp-app",
      "_meta": { "ui": { "prefersBorder": false, "csp": { "resourceDomains": ["https://assets.claude.ai"] } } }
    }`,
  ].map((text) => JSON.parse(text) as Record<string, unknown>)

  /** The wire object's keys of `designed`, in the design's order, as compact JSON. */
  function pickLikeDesign(wire: Record<string, unknown>, designed: Record<string, unknown>) {
    return JSON.stringify(Object.fromEntries(Object.keys(designed).map((key) => [key, wire[key]])))
  }

  /** A graph endpoint double with spies on the resource calls the proxy must never make. */
  function remoteDouble(callTool: ReturnType<typeof vi.fn>) {
    const listResources = vi.fn().mockResolvedValue({
      resources: [
        {
          uri: 'ui://chain-insights/view',
          name: 'a lane view',
          mimeType: 'text/html;profile=mcp-app',
        },
      ],
    })
    const readResource = vi.fn().mockResolvedValue({
      contents: [{ uri: 'ui://chain-insights/view', text: '<html>lane view</html>' }],
    })
    return {
      listResources,
      readResource,
      client: {
        connect: vi.fn().mockResolvedValue(undefined),
        listTools: vi.fn(),
        listPrompts: vi.fn().mockResolvedValue({ prompts: [] }),
        callTool,
        listResources,
        readResource,
      },
    }
  }

  it('an old tool name over tools/call answers with its new name and never reaches the server', async () => {
    const { RENAMED_TOOLS } = await import('../src/mcp/tool-names.js')
    const { unknownMcpToolMessage } = await import('../src/mcp/tool-visibility.js')
    const renamed = Object.entries(RENAMED_TOOLS)
    expect(renamed.length).toBeGreaterThan(0)
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    // The graph endpoint lists every old name too: none of them may pass through.
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'graph_query', description: 'Federated graph query' },
      { name: 'graph_query_batch', description: 'Federated graph query batch' },
      ...renamed.map(([old]) => ({ name: old, description: old })),
    ])
    const callTool = vi.fn()
    const remote = remoteDouble(callTool)
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    vi.mocked(Client).mockImplementationOnce(function () {
      return remote.client
    } as never)
    const actual = await vi.importActual<typeof import('@modelcontextprotocol/sdk/server/mcp.js')>(
      '@modelcontextprotocol/sdk/server/mcp.js'
    )
    let real: InstanceType<typeof actual.McpServer> | undefined
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    vi.mocked(McpServer).mockImplementationOnce(function (
      ...args: ConstructorParameters<typeof actual.McpServer>
    ) {
      real = new actual.McpServer(...args)
      real.connect = vi.fn().mockResolvedValue(undefined)
      return real
    } as never)

    const { createProxy } = await import('../src/mcp/proxy.js')
    await createProxy()

    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js')
    const { Client: RealClient } = await vi.importActual<typeof import('@modelcontextprotocol/sdk/client/index.js')>(
      '@modelcontextprotocol/sdk/client/index.js'
    )
    const [hostSide, proxySide] = InMemoryTransport.createLinkedPair()
    await real!.server.connect(proxySide)
    const host = new RealClient({ name: 'host', version: '1' })
    await host.connect(hostSide)

    const listed = (await host.listTools()).tools.map((tool) => tool.name)
    for (const [old, now] of renamed) {
      expect(listed, old).not.toContain(old)
      expect(listed, now).toContain(now)
      const answer = (await host.callTool({ name: old, arguments: {} })) as {
        isError?: boolean
        content: Array<{ type: string; text?: string }>
      }
      expect(answer.isError, old).toBe(true)
      expect(answer.content).toEqual([{ type: 'text', text: unknownMcpToolMessage(old) }])
      expect(answer.content[0]?.text).toContain(`renamed to \`${now}\``)
    }
    const never = (await host.callTool({ name: 'no_such_tool', arguments: {} })) as {
      isError?: boolean
      content: Array<{ type: string; text?: string }>
    }
    expect(never.isError).toBe(true)
    expect(never.content).toEqual([{ type: 'text', text: unknownMcpToolMessage('no_such_tool') }])
    expect(never.content[0]?.text).not.toContain('renamed')
    // A tool not offered yet answers exactly as a name that was never a tool, its name aside.
    const notOffered = (await host.callTool({ name: 'trade_smart_flow', arguments: {} })) as {
      isError?: boolean
      content: Array<{ type: string; text?: string }>
    }
    expect(notOffered).toEqual({ isError: true, content: [{ type: 'text', text: unknownMcpToolMessage('trade_smart_flow') }] })
    expect(JSON.stringify(notOffered).replaceAll('trade_smart_flow', 'no_such_tool')).toBe(JSON.stringify(never))
    const sent = callTool.mock.calls.map(([request]) => (request as { name?: string }).name)
    for (const name of [...Object.keys(RENAMED_TOOLS), 'trade_smart_flow']) expect(sent, name).not.toContain(name)
    await host.close()
  })

  it('serves the views itself: tools/list and resources/read on the wire match the design, with no remote resource call', async () => {
    // The view as it will draw result.v2 (src/mcp/view-switch.ts on).
    viewSwitch.on = true
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'graph_query', description: 'Federated graph query' },
      { name: 'graph_query_batch', description: 'Federated graph query batch' },
      { name: 'usage_status', description: 'Usage status' },
      { name: 'subscription_status', description: 'Subscription status' },
    ])
    const remote = remoteDouble(vi.fn())
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    vi.mocked(Client).mockImplementationOnce(function () {
      return remote.client
    } as never)
    // A real MCP server, so tools/list and resources/read are read as a host
    // reads them: JSON-RPC over a transport.
    const actual = await vi.importActual<typeof import('@modelcontextprotocol/sdk/server/mcp.js')>(
      '@modelcontextprotocol/sdk/server/mcp.js'
    )
    let real: InstanceType<typeof actual.McpServer> | undefined
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    vi.mocked(McpServer).mockImplementationOnce(function (
      ...args: ConstructorParameters<typeof actual.McpServer>
    ) {
      real = new actual.McpServer(...args)
      real.connect = vi.fn().mockResolvedValue(undefined)
      return real
    } as never)

    const { createProxy } = await import('../src/mcp/proxy.js')
    await createProxy()

    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js')
    const { LATEST_PROTOCOL_VERSION } = await import('@modelcontextprotocol/sdk/types.js')
    const [host, proxy] = InMemoryTransport.createLinkedPair()
    const answers = new Map<number, Record<string, unknown>>()
    host.onmessage = (message) => {
      const reply = message as { id?: number; result?: Record<string, unknown>; error?: unknown }
      if (typeof reply.id === 'number')
        answers.set(reply.id, reply.result ?? { error: reply.error })
    }
    await real!.server.connect(proxy)
    await host.start()
    const request = async (id: number, method: string, params: Record<string, unknown>) => {
      await host.send({ jsonrpc: '2.0', id, method, params })
      await vi.waitFor(() => expect(answers.has(id)).toBe(true))
      return answers.get(id) as Record<string, unknown>
    }
    await request(1, 'initialize', {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'host', version: '1' },
    })
    await host.send({ jsonrpc: '2.0', method: 'notifications/initialized' })

    const tools = new Map(
      ((await request(2, 'tools/list', {})).tools as Array<Record<string, unknown>>).map((tool) => [
        tool.name as string,
        tool,
      ])
    )
    const [expandDesign, resourceDesign] = DESIGN_VIEW_METADATA
    const expand = tools.get('graph_expand')
    expect(expand, 'tools/list holds graph_expand').toBeDefined()
    expect(pickLikeDesign(expand!, expandDesign)).toBe(JSON.stringify(expandDesign))
    // graph_expand is the one dedicated tool, and the view's alone: the model's
    // list holds no tool that composes a picture.
    expect(
      (expand!._meta as { ui: { visibility: string[] } }).ui.visibility,
      'graph_expand is app-only'
    ).toEqual(['app'])
    expect(tools.has('money_flows'), 'tools/list holds no money_flows').toBe(false)
    // The tools that draw the answer of a call name the same view, with a title
    // and the read-only hint.
    const drawsMeta = JSON.stringify({
      ui: { resourceUri: 'ui://chain-insights/view' },
      'ui/resourceUri': 'ui://chain-insights/view',
    })
    for (const name of ['graph_query', 'account_usage_status', 'account_subscription_status']) {
      const tool = tools.get(name)!
      expect(JSON.stringify(tool._meta), `${name} _meta`).toBe(drawsMeta)
      expect((tool.annotations as Record<string, unknown>).readOnlyHint).toBe(true)
      expect(typeof tool.title === 'string' && tool.title.length > 0).toBe(true)
    }
    // Every form of graph_expand is on the wire: a node, a link with a day, a page of a link's transfers, an address's details.
    const expandProperties = Object.keys(
      (expand!.inputSchema as { properties: Record<string, unknown> }).properties
    ).sort()
    expect(expandProperties).toEqual(
      ['address', 'day', 'details', 'first_day', 'from', 'in_offset', 'limit', 'network', 'out_offset', 'skip', 'to'].sort()
    )
    expect(tools.get('graph_query_batch')?._meta).toBeUndefined()

    const listed = (await request(3, 'resources/list', {})).resources as Array<
      Record<string, unknown>
    >
    const listedView = listed.find((resource) => resource.uri === 'ui://chain-insights/view')
    expect(pickLikeDesign(listedView!, resourceDesign)).toBe(JSON.stringify(resourceDesign))
    const read = (await request(4, 'resources/read', { uri: 'ui://chain-insights/view' }))
      .contents as Array<Record<string, unknown>>
    expect(read).toHaveLength(1)
    expect(pickLikeDesign(read[0], resourceDesign)).toBe(JSON.stringify(resourceDesign))
    const html = read[0].text as string
    expect(html.split('\n')[0]).toMatch(
      /^<!-- Chain Insights UI [0-9a-f]{40} \(npm run build:claude-view\);/
    )
    expect(html).toContain('<html')
    expect(html.length).toBeLessThan(600 * 1024)

    expect(remote.listResources).not.toHaveBeenCalled()
    expect(remote.readResource).not.toHaveBeenCalled()
    await host.close()
  })

  it("ignores the graph endpoint's own views: its app-only tools, _meta.ui and ui:// resources", async () => {
    // The view as it will draw result.v2 (src/mcp/view-switch.ts on).
    viewSwitch.on = true
    const laneMeta = {
      ui: { resourceUri: 'ui://lane/other' },
      'ui/resourceUri': 'ui://lane/other',
    }
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      {
        name: 'graph_expand',
        description: 'lane',
        _meta: { ui: { resourceUri: 'ui://lane/other', visibility: ['app'] } },
      },
      {
        name: 'lane_only_app_tool',
        description: 'lane',
        _meta: { ui: { resourceUri: 'ui://lane/other', visibility: ['app'] } },
      },
      { name: 'graph_query', description: 'Federated graph query', _meta: laneMeta },
      { name: 'trace_address', description: 'Trace', _meta: laneMeta },
    ])
    const queryResult = {
      schema: 'chain-insights.result.v1',
      tool: 'graph_query',
      hint: null,
      facts: { query: { results: [{ a: 1 }] } },
    }
    const callTool = vi.fn().mockResolvedValue({
      content: [{ type: 'text', text: 'rows' }],
      structuredContent: queryResult,
      _meta: { 'ai.chain-insights/billing': { queries: 1 } },
      isError: false,
    })
    const remote = remoteDouble(callTool)
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    vi.mocked(Client).mockImplementationOnce(function () {
      return remote.client
    } as never)

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    await createProxy()
    const serverInstance = vi.mocked(McpServer).mock.results.at(-1)?.value as {
      registerTool: ReturnType<typeof vi.fn>
      registerResource: ReturnType<typeof vi.fn>
    }

    const registered = serverInstance.registerTool.mock.calls.map((call) => call[0] as string)
    expect(registered).not.toContain('money_flows')
    expect(registered.filter((name) => name === 'graph_expand')).toHaveLength(1)
    expect(registered).not.toContain('lane_only_app_tool')
    expect(findToolConfig(serverInstance, 'graph_expand')._meta).toEqual({
      ui: { resourceUri: 'ui://chain-insights/view', visibility: ['app'] },
    })
    expect(findToolConfig(serverInstance, 'graph_query')._meta).toEqual({
      ui: { resourceUri: 'ui://chain-insights/view' },
      'ui/resourceUri': 'ui://chain-insights/view',
    })
    expect(findToolConfig(serverInstance, 'trace_address')).not.toHaveProperty('_meta')

    const resources = serverInstance.registerResource.mock.calls.map((call) => call[1])
    // The views of the proxy; beside them only the templates of the kept results (cia://result/...).
    expect(resources.filter((uri) => typeof uri === 'string').sort()).toEqual(['ui://chain-insights/topup', 'ui://chain-insights/view'])
    expect(resources.filter((uri) => typeof uri !== 'string').map((template) => (template as { uriTemplate: string }).uriTemplate)).toEqual([
      'cia://result/{id}',
      'cia://result/{id}/raw',
    ])
    expect(remote.listResources).not.toHaveBeenCalled()
    expect(remote.readResource).not.toHaveBeenCalled()

    // graph_query answers exactly as the graph endpoint returned it.
    const answer = await findToolHandler(
      serverInstance,
      'graph_query'
    )({ query: 'USE topology MATCH (a:Address) RETURN a LIMIT 1', network: 'robinhood' })
    // graph_query answers in result.v2 with the answer hint, the server's _meta and its browser link in _meta.
    const viewUrl = String(answer._meta['chain-insights/view_url'])
    expect(viewUrl).toMatch(VIEW_URL)
    const { ANSWER_HINT } = await import('../src/mcp/answer-hint.js')
    const { answerFormatSentence } = await import('../src/mcp/result/answer.js')
    // The hint ends on the answer format (answer.v1), CIA_ANSWER_HINT=on by default.
    const { UNTRUSTED_TEXT_RULE } = await import('../src/mcp/result/core.js')
    const hint = `${ANSWER_HINT} ${UNTRUSTED_TEXT_RULE} ${answerFormatSentence(null, 10)}`
    expect(answer.content).toEqual([
      { type: 'text', text: JSON.stringify(answer.structuredContent, null, 2) },
    ])
    expect(answer.structuredContent).toMatchObject({ schema: 'chain-insights.result.v2', tool: 'graph_query', hint, error_detail: null })
    expect(answer._meta).toEqual({ 'ai.chain-insights/billing': { queries: 1 }, 'chain-insights/view_url': viewUrl })
    expect(answer.isError).toBe(false)

    // graph_expand stays out of every tool list the proxy builds for the model.
    const help = await findToolHandler(serverInstance, 'meta_help')({})
    expect(help.content[0].text).not.toContain('money_flows')
    expect(help.content[0].text).not.toContain('graph_expand')
    expect(help.content[0].text).toContain('from_address')

    // meta_rules serves the packaged skill, without its front matter, so a host
    // that loads no local skill (Claude Desktop chat) gets the same rules.
    const skill = await readFile(
      join(import.meta.dirname, '..', 'skills', 'chain-insights-cypher', 'SKILL.md'),
      'utf8'
    )
    const body = skill.slice(skill.indexOf('\n---', 3) + 4).trim()
    const rules = await findToolHandler(serverInstance, 'meta_rules')({})
    expect(rules.content[0].text.trim()).toBe(body)
    expect(rules.isError).toBe(false)
  })

  it('answers a graph_expand node click from three graph_query calls through the remote client', async () => {
    const recorded = JSON.parse(
      await readFile(
        join(import.meta.dirname, 'fixtures', 'flows_scene', 'graph-query-answers.json'),
        'utf8'
      )
    ) as Record<string, unknown>
    const want = JSON.parse(
      await readFile(
        join(import.meta.dirname, 'fixtures', 'flows_scene', 'flows-0x0491.json'),
        'utf8'
      )
    )
    const callTool = vi.fn(async (request: { name: string; arguments: { query: string } }) => {
      if (request.name !== 'graph_query') throw new Error(`unexpected ${request.name}`)
      return recorded[request.arguments.query]
    })
    const remote = remoteDouble(callTool as unknown as ReturnType<typeof vi.fn>)
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    vi.mocked(Client).mockImplementationOnce(function () {
      return remote.client
    } as never)
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([{ name: 'graph_query', description: 'q' }])

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    await createProxy()
    const serverInstance = vi.mocked(McpServer).mock.results.at(-1)?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }

    const result = await findToolHandler(
      serverInstance,
      'graph_expand'
    )({
      address: '0x04911a118f11c75667e4d0dfb8e640af5a353550',
      network: 'robinhood',
    })
    expect(result.isError).toBe(false)
    expect(withoutViewUrl(result.structuredContent)).toEqual(want)
    expect(callTool).toHaveBeenCalledTimes(3)
    for (const call of callTool.mock.calls as unknown as Array<
      [{ name: string; arguments: Record<string, unknown> }, undefined, { timeout: number }]
    >) {
      expect(call[0].name).toBe('graph_query')
      expect(Object.keys(call[0].arguments).sort()).toEqual(['network', 'query'])
      expect(call[0].arguments.network).toBe('robinhood')
      expect(call[2].timeout).toBeGreaterThan(60_000)
    }

    // A malformed address reaches no graph endpoint.
    const refused = await findToolHandler(
      serverInstance,
      'graph_expand'
    )({ network: 'robinhood', address: '0x1234' })
    expect(refused.isError).toBe(true)
    expect(callTool).toHaveBeenCalledTimes(3)
  })

  it('answers a graph_expand link click with one facts graph_query call, and refuses a bad day before any call', async () => {
    const from = '0x04911a118f11c75667e4d0dfb8e640af5a353550'
    const to = '0x7e3702e9dfaa847f9829a258f1e26fa431160662'
    const results = [
      {
        tx_id: `0x${'1'.padStart(64, '0')}`,
        block_timestamp: Date.parse('2026-07-10T08:00:00Z'),
        amount: '0.005',
        asset_symbol: 'ETH',
        amount_usd: 12.5,
      },
      {
        tx_id: `0x${'2'.padStart(64, '0')}`,
        block_timestamp: Date.parse('2026-07-10T09:30:00Z'),
        amount: '0.004',
        asset_symbol: 'ETH',
        amount_usd: null,
      },
    ]
    const callTool = vi.fn().mockResolvedValue({
      content: [{ type: 'text', text: 'rows' }],
      structuredContent: {
        schema: 'chain-insights.result.v1',
        tool: 'graph_query',
        hint: null,
        facts: { query: { results, count: results.length } },
      },
      isError: false,
    })
    const remote = remoteDouble(callTool)
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    vi.mocked(Client).mockImplementationOnce(function () {
      return remote.client
    } as never)
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([{ name: 'graph_query', description: 'q' }])

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    await createProxy()
    const serverInstance = vi.mocked(McpServer).mock.results.at(-1)?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const expand = findToolHandler(serverInstance, 'graph_expand')

    const result = await expand({ network: 'robinhood', from, to, day: '2026-07-10' })
    expect(result.isError).toBe(false)
    expect(withoutViewUrl(result.structuredContent)).toEqual({
      schema: 'chain-insights.transfers.v1',
      network: 'robinhood',
      from,
      to,
      day: '2026-07-10',
      transfers: [results[1], results[0]],
      truncated: false,
    })
    expect(callTool).toHaveBeenCalledTimes(1)
    const [request, , options] = callTool.mock.calls[0] as [
      { name: string; arguments: { network: string; query: string } },
      undefined,
      { timeout: number },
    ]
    expect(request.name).toBe('graph_query')
    expect(request.arguments.network).toBe('robinhood')
    expect(request.arguments.query).toContain('USE facts MATCH')
    expect(request.arguments.query).toContain(`{address: "${from}"})-[t:TRANSFER]->`)
    expect(request.arguments.query).toContain('WHERE t.block_date = "2026-07-10"')
    expect(options.timeout).toBeGreaterThan(60_000)

    // A malformed day and a malformed address reach no graph endpoint.
    for (const bad of [
      { from, to, day: '2026-07-32' },
      { from: '0x1234', to, day: '2026-07-10' },
    ]) {
      const refused = await expand({ network: 'robinhood', ...bad })
      expect(refused.isError).toBe(true)
    }
    expect(callTool).toHaveBeenCalledTimes(1)
  })

  it('answers graph_expand with the unreachable-endpoint text when the graph endpoint is down', async () => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    vi.mocked(Client).mockImplementationOnce(function () {
      return {
        connect: vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED')),
        listTools: vi.fn(),
        listPrompts: vi.fn(),
        callTool: vi.fn(),
      }
    } as never)
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    await createProxy()
    const serverInstance = vi.mocked(McpServer).mock.results.at(-1)?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const result = await findToolHandler(
      serverInstance,
      'graph_expand'
    )({ address: '0x04911a118f11c75667e4d0dfb8e640af5a353550', network: 'robinhood' })
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain('Restart the Chain Insights MCP proxy')
  })

  it('does not offer the trading-record tools: tools/list holds none of them, and a call is answered as for a tool that does not exist', async () => {
    const { NOT_OFFERED_TOOLS } = await import('../src/mcp/result/core.js')
    expect([...NOT_OFFERED_TOOLS]).toEqual(['trade_smart_flow', 'trade_token_smart_money', 'trade_wallet_record'])
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    // A graph endpoint that lists them is not passed through either.
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'graph_query', description: 'Federated graph query' },
      { name: 'graph_query_batch', description: 'Federated graph query batch' },
      ...NOT_OFFERED_TOOLS.map((name) => ({ name, description: 'Remote trading record' })),
    ])
    const callTool = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'remote' }] })
    const remote = remoteDouble(callTool)
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    vi.mocked(Client).mockImplementationOnce(function () {
      return remote.client
    } as never)
    const actual = await vi.importActual<typeof import('@modelcontextprotocol/sdk/server/mcp.js')>(
      '@modelcontextprotocol/sdk/server/mcp.js'
    )
    let real: InstanceType<typeof actual.McpServer> | undefined
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    vi.mocked(McpServer).mockImplementationOnce(function (
      ...args: ConstructorParameters<typeof actual.McpServer>
    ) {
      real = new actual.McpServer(...args)
      real.connect = vi.fn().mockResolvedValue(undefined)
      return real
    } as never)

    const { createProxy, LOCAL_TOOL_NAMES } = await import('../src/mcp/proxy.js')
    await createProxy()
    for (const name of NOT_OFFERED_TOOLS) expect(LOCAL_TOOL_NAMES.has(name), name).toBe(false)

    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js')
    const { LATEST_PROTOCOL_VERSION } = await import('@modelcontextprotocol/sdk/types.js')
    const [host, proxy] = InMemoryTransport.createLinkedPair()
    const answers = new Map<number, Record<string, unknown>>()
    host.onmessage = (message) => {
      const reply = message as { id?: number; result?: Record<string, unknown>; error?: unknown }
      if (typeof reply.id === 'number')
        answers.set(reply.id, reply.result ?? { error: reply.error })
    }
    await real!.server.connect(proxy)
    await host.start()
    const request = async (id: number, method: string, params: Record<string, unknown>) => {
      await host.send({ jsonrpc: '2.0', id, method, params })
      await vi.waitFor(() => expect(answers.has(id)).toBe(true))
      return answers.get(id) as Record<string, unknown>
    }
    await request(1, 'initialize', {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'host', version: '1' },
    })
    await host.send({ jsonrpc: '2.0', method: 'notifications/initialized' })

    const tools = (await request(2, 'tools/list', {})).tools as Array<{ name: string; description?: string }>
    const names = tools.map((tool) => tool.name)
    expect(names).toContain('graph_query')
    expect(names).toContain('trade_evm_volume_origin')
    expect(names).toContain('trade_bittensor_subnet_activity')
    for (const name of NOT_OFFERED_TOOLS) expect(names, name).not.toContain(name)
    // Nowhere in the answer either: no description, no input schema, no next-tool list of an output schema.
    for (const name of NOT_OFFERED_TOOLS) expect(JSON.stringify(tools), name).not.toContain(name)
    expect(JSON.stringify(tools)).not.toMatch(/smart wallets|smart money|trading record/i)

    // A tool that does not exist, and each tool not offered: the same answer, the name aside.
    const unknown = JSON.stringify(
      await request(3, 'tools/call', { name: 'no_such_tool', arguments: { network: 'robinhood' } })
    )
    // The same words as `cia mcp call` (unknownMcpToolMessage), never the SDK's own.
    expect(unknown).toContain('Unknown MCP tool \\"no_such_tool\\". Run `cia mcp tools --refresh` to list available tools.')
    let id = 4
    for (const name of NOT_OFFERED_TOOLS) {
      const answer = JSON.stringify(
        await request(id++, 'tools/call', {
          name,
          arguments: { network: 'robinhood', wallet: '0x190c049439f4b3a7abe7c09891a9b6f0809477e0' },
        })
      )
      expect(answer.replaceAll(name, 'no_such_tool')).toBe(unknown)
    }
    expect(callTool).not.toHaveBeenCalled()
  })

  it('registers no money_flows tool', async () => {
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    const { createProxy } = await import('../src/mcp/proxy.js')
    await createProxy()
    const serverInstance = vi.mocked(McpServer).mock.results.at(-1)?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const registered = serverInstance.registerTool.mock.calls.map((call) => call[0] as string)
    expect(registered).not.toContain('money_flows')
    expect(registered).toContain('graph_expand')
    expect(() => findToolHandler(serverInstance, 'money_flows')).toThrow(
      'Tool was not registered: money_flows'
    )
  })

  it('serves aml_address_risk as its own local tool: listed once, never passed through, and checked before any read', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    // A remote endpoint that lists a tool of the same name never replaces the
    // local one: the proxy lists its own, once.
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'graph_query', description: 'Federated graph query' },
      { name: 'graph_query_batch', description: 'Federated graph query batch' },
      { name: 'aml_address_risk', description: 'Remote address risk' },
    ])
    const callTool = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'remote' }] })
    const remote = remoteDouble(callTool)
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    vi.mocked(Client).mockImplementationOnce(function () {
      return remote.client
    } as never)
    const actual = await vi.importActual<typeof import('@modelcontextprotocol/sdk/server/mcp.js')>(
      '@modelcontextprotocol/sdk/server/mcp.js'
    )
    let real: InstanceType<typeof actual.McpServer> | undefined
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    vi.mocked(McpServer).mockImplementationOnce(function (
      ...args: ConstructorParameters<typeof actual.McpServer>
    ) {
      real = new actual.McpServer(...args)
      real.connect = vi.fn().mockResolvedValue(undefined)
      return real
    } as never)

    const { createProxy } = await import('../src/mcp/proxy.js')
    await createProxy()

    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js')
    const { LATEST_PROTOCOL_VERSION } = await import('@modelcontextprotocol/sdk/types.js')
    const [host, proxy] = InMemoryTransport.createLinkedPair()
    const answers = new Map<number, Record<string, unknown>>()
    host.onmessage = (message) => {
      const reply = message as { id?: number; result?: Record<string, unknown>; error?: unknown }
      if (typeof reply.id === 'number')
        answers.set(reply.id, reply.result ?? { error: reply.error })
    }
    await real!.server.connect(proxy)
    await host.start()
    const request = async (id: number, method: string, params: Record<string, unknown>) => {
      await host.send({ jsonrpc: '2.0', id, method, params })
      await vi.waitFor(() => expect(answers.has(id)).toBe(true))
      return answers.get(id) as Record<string, unknown>
    }
    const initialized = await request(1, 'initialize', {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'host', version: '1' },
    })
    await host.send({ jsonrpc: '2.0', method: 'notifications/initialized' })

    expect(String(initialized.instructions)).not.toContain('aml_address_risk')

    const tools = (await request(2, 'tools/list', {})).tools as Array<{
      name: string
      description?: string
    }>
    const names = tools.map((tool) => tool.name)
    expect(names).toContain('graph_query')
    expect(names.filter((name) => name === 'aml_address_risk')).toHaveLength(1)
    const { AML_ADDRESS_RISK_DESCRIPTION } = await import('../src/mcp/address-risk.js')
    expect(tools.find((tool) => tool.name === 'aml_address_risk')?.description).toBe(
      AML_ADDRESS_RISK_DESCRIPTION
    )
    // The transaction check is listed beside it, once, with its own description.
    expect(names.filter((name) => name === 'aml_transaction_risk')).toHaveLength(1)
    const { AML_TRANSACTION_RISK_DESCRIPTION } = await import('../src/mcp/transaction-risk.js')
    expect(tools.find((tool) => tool.name === 'aml_transaction_risk')?.description).toBe(
      AML_TRANSACTION_RISK_DESCRIPTION
    )

    const prompts = ((await request(3, 'prompts/list', {})).prompts as Array<{ name: string }>).map(
      (prompt) => prompt.name
    )
    expect(prompts).not.toContain('aml-address-risk')

    // The local handler answers: a malformed address is refused before any
    // read, and nothing reaches the endpoint.
    const refused = await request(4, 'tools/call', {
      name: 'aml_address_risk',
      arguments: { network: 'robinhood', address: '0x0491' },
    })
    const refusal = JSON.stringify(refused)
    expect(refusal).toContain('"code":"invalid_argument","rule":"address"')
    expect(refusal).not.toMatch(/not found|unknown tool/i)
    expect(callTool).not.toHaveBeenCalled()
  })

  it('exposes public investigation prompts for Chain Insights tools and cases', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      listPrompts: ReturnType<typeof vi.fn>
    }
    expect(clientInstance.listPrompts).toHaveBeenCalled()

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerPrompt: ReturnType<typeof vi.fn>
    }
    const promptNames = serverInstance.registerPrompt.mock.calls.map((entry) => entry[0])

    expect(promptNames).toEqual(
      expect.arrayContaining([
        'meta-network-capabilities',
        'meta-usage-status',
        'graph-query',
        'graph-query-batch',
        'wallet-balance',
        'meta-help',
      ])
    )
    // The risk screen is a local tool; no prompt names it.
    expect(promptNames).not.toContain('aml-address-risk')
    expect(promptNames).not.toContain('address-risk')
    expect(promptNames).not.toContain('trace-tools')
    expect(promptNames).not.toContain('network-capabilities')
    expect(promptNames).not.toContain('usage-status')
    expect(promptNames).not.toContain('balance')
    expect(promptNames).not.toContain('help')
    expect(promptNames).not.toContain('money-flows-between-exchanges')
    expect(promptNames).not.toContain('address-connection-risk')
    expect(promptNames).not.toContain('address-poisoning-funding-probe')

    const networkCapabilitiesPrompt = serverInstance.registerPrompt.mock.calls.find(
      (entry) => entry[0] === 'meta-network-capabilities'
    )
    const graphQueryPrompt = serverInstance.registerPrompt.mock.calls.find(
      (entry) => entry[0] === 'graph-query'
    )
    const graphQueryBatchPrompt = serverInstance.registerPrompt.mock.calls.find(
      (entry) => entry[0] === 'graph-query-batch'
    )
    expect(graphQueryPrompt?.[1].argsSchema.network).toBeDefined()
    expect(graphQueryBatchPrompt?.[1].argsSchema.network).toBeDefined()
    expect(networkCapabilitiesPrompt?.[1].title).toBe('Network Capabilities')
    expect(graphQueryPrompt?.[1].title).toBe('Graph Query')
    expect(graphQueryBatchPrompt?.[1].title).toBe('Graph Query Batch')
  })

  it('uses local canonical prompt requests instead of deprecated remote prompt names', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')

    await createProxy()

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerPrompt: ReturnType<typeof vi.fn>
    }
    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      getPrompt: ReturnType<typeof vi.fn>
    }

    const handler = findPromptHandler(serverInstance, 'graph-query')
    const result = await handler({
      network: 'robinhood',
      query: 'USE topology MATCH (a:Address) RETURN a.address AS address LIMIT 1',
      empty_optional: '',
    })

    expect(clientInstance.getPrompt).not.toHaveBeenCalled()
    expect(result.messages[0].content.text).toContain('graph_query on robinhood')
    expect(result.messages[0].content.text).not.toContain('aml_address_risk')
  })

  it('gives graph prompts address-grain schema-discovery guidance', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerPrompt: ReturnType<typeof vi.fn>
    }
    const handler = findPromptHandler(serverInstance, 'graph-query')
    const result = await handler({
      network: 'bittensor',
      query: 'USE topology MATCH (a:Address) RETURN a.address LIMIT 1',
    })
    const text = result.messages[0].content.text

    expect(text).toContain('schema context')
    expect(text).toContain('keys(a) AS address_properties')
    expect(text).toContain('keys(r) AS flow_properties')
    expect(text).toContain('Return the full address')
    expect(text).not.toContain('identity_id')
    expect(text).not.toContain('Return full address properties')
  })

  it('does not pass through remote canonical prompts with free-text network arguments', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    vi.mocked(Client).mockImplementationOnce(function () {
      return {
        connect: vi.fn().mockResolvedValue(undefined),
        listTools: vi.fn().mockResolvedValue({
          tools: [
            { name: 'graph_query', description: 'Federated graph query' },
            { name: 'graph_query_batch', description: 'Federated graph query batch' },
          ],
        }),
        listPrompts: vi.fn().mockResolvedValue({
          prompts: [
            {
              name: 'aml-address-risk',
              title: 'Remote AML Address Risk',
              description: 'Remote prompt should not win',
              arguments: [
                { name: 'address', description: 'Address', required: true },
                { name: 'network', description: 'Free-text network', required: true },
              ],
            },
          ],
        }),
        getPrompt: vi.fn().mockResolvedValue({
          messages: [{ role: 'user', content: { type: 'text', text: 'remote canonical prompt' } }],
        }),
        callTool: vi
          .fn()
          .mockResolvedValue({ content: [{ type: 'text', text: 'result' }], isError: false }),
      }
    } as never)

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerPrompt: ReturnType<typeof vi.fn>
    }
    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      getPrompt: ReturnType<typeof vi.fn>
    }
    // The remote prompt of the same name is never passed through, and the
    // proxy registers no prompt of that name: the risk screen is hidden.
    const registered = serverInstance.registerPrompt.mock.calls.map((entry) => entry[0])
    expect(registered).not.toContain('aml-address-risk')
    expect(clientInstance.getPrompt).not.toHaveBeenCalled()
    const graphQueryPrompt = serverInstance.registerPrompt.mock.calls.find(
      (entry) => entry[0] === 'graph-query'
    )
    expect(graphQueryPrompt?.[1].argsSchema.network).toBeDefined()
    const handler = findPromptHandler(serverInstance, 'graph-query')
    const result = await handler({
      network: 'robinhood',
      query: 'USE topology MATCH (a:Address) RETURN a.address AS address LIMIT 1',
    })
    expect(clientInstance.getPrompt).not.toHaveBeenCalled()
    expect(result.messages[0].content.text).toContain('graph_query on robinhood')
    expect(result.messages[0].content.text).not.toContain('remote canonical prompt')
  })

  it('does not expose deprecated Chain Insights Graph prompt names as primary prompts', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerPrompt: ReturnType<typeof vi.fn>
    }

    const promptNames = serverInstance.registerPrompt.mock.calls.map((entry) => entry[0])

    expect(promptNames).not.toContain('address-connection-risk')
    expect(promptNames).not.toContain('money-flows-between-exchanges')
  })

  it('registers known public tools with required Claude-facing schemas', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      {
        name: 'graph_query',
        title: 'Graph Query',
        description: 'Remote query tool',
        _meta: { ui: { resourceUri: 'ui://chain-insights/graph' } },
      },
    ])

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const config = findToolConfig(serverInstance, 'graph_query')
    const inputSchema = config.inputSchema as Record<string, unknown>

    expect(inputSchema.query).toBeDefined()
    expect(inputSchema.network).toBeDefined()
    expect((inputSchema.network as { description?: string }).description).toContain(
      'Network to query'
    )
    expect((inputSchema.network as { description?: string }).description).toContain(
      'meta_network_capabilities'
    )
    expect((inputSchema.network as { description?: string }).description).not.toContain(
      'robinhood is the only supported network'
    )
    expect(config.description).toContain('Required arguments: query, network.')
    expect(config.description).toContain('Do not guess a default network')
  })

  it('uses Chain Insights-owned descriptions for known public tools', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      {
        name: 'graph_query',
        title: 'Graph Query',
        description: 'Upstream stale description. Use address_connection_risk instead.',
        _meta: { ui: { resourceUri: 'ui://chain-insights/graph' } },
      },
    ])

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const config = findToolConfig(serverInstance, 'graph_query')

    expect(config.description).toContain('Run a read-only GQL/Cypher query')
    expect(config.description).toContain('Required arguments: query, network.')
    expect(config.description).not.toContain('Use address_connection_risk instead')
  })

  it('rejects known public tool calls with missing required arguments before remote forwarding', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      {
        name: 'graph_query',
        title: 'Graph Query',
        description: 'Remote query tool',
        _meta: { ui: { resourceUri: 'ui://chain-insights/graph' } },
      },
    ])

    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'graph_query')
    const result = await handler({
      query: 'USE topology MATCH (a:Address) RETURN a.address AS address LIMIT 1',
    })

    expect(result.isError).toBe(true)
    expect(result.structuredContent.error_detail).toMatchObject({ code: 'invalid_argument', rule: 'network', class: 'refused' })
    expect(clientInstance.callTool).not.toHaveBeenCalled()
  })

  it('drops remote graph metadata from proxied results', async () => {
    const remoteGraphData = {
      schema: 'chain-insights.graph.v1',
      nodes: [],
      edges: [],
      flows: [],
      edge_anchors: [],
    }
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      {
        name: 'graph_query',
        title: 'Graph Query',
        description: 'Remote query tool',
        outputSchema: {
          type: 'object',
          properties: { schema: { type: 'string' }, facts: { type: 'object' } },
        },
        _meta: { ui: { resourceUri: 'ui://chain-insights/graph' } },
      },
    ])

    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    clientInstance.callTool.mockResolvedValueOnce({
      content: [{ type: 'text', text: '## Risk Report' }],
      structuredContent: {
        schema: 'chain-insights.result.v1',
        tool: 'graph_query',
        facts: { query: { results: [] }, risk: { level: 'critical' } },
      },
      _meta: {
        chainInsights: {
          graph: {
            schema: 'chain-insights.graph.v1',
            data: remoteGraphData,
          },
        },
      },
      isError: false,
    })

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'graph_query')
    const result = await handler({
      query: 'USE topology MATCH (a:Address) RETURN a.address AS address LIMIT 1',
      network: 'robinhood',
    })

    // The reply is result.v2: its text block is its JSON, a key of facts cia does not name passes unread,
    // and the server's own text is kept unchanged as the raw reply.
    expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent)
    // No browser link: the drawn view is off until it draws result.v2.
    expect(result.content).toHaveLength(1)
    expect(result.structuredContent).toMatchObject({ schema: 'chain-insights.result.v2', body: { rows: [] } })
    expect(result.structuredContent.page.raw_sha256).toBe(createHash('sha256').update('## Risk Report').digest('hex'))
    expect(result.structuredContent).not.toHaveProperty('app_data')
    expect(result._meta).toBeUndefined()
    expect(result.structuredContent).not.toHaveProperty('app_data')
  })

  it('starts graph_query and graph_query_batch with the rules, for hosts that load no skill', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'graph_query', description: 'Federated graph query' },
      { name: 'graph_query_batch', description: 'Federated graph query batch' },
    ])
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    await createProxy()
    const serverInstance = vi.mocked(McpServer).mock.results.at(-1)?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    for (const name of ['graph_query', 'graph_query_batch']) {
      const description = findToolConfig(serverInstance, name).description as string
      expect(description, name).toMatch(/^Rules first: /)
      expect(description, name).toContain('call meta_rules once before this tool')
      expect(description, name).toContain('from_address and to_address')
    }
  })

  it('gives every drawn answer a browser window: view_url, served back by the proxy, and clicks through the same graph_expand', async () => {
    // The view as it will draw result.v2 (src/mcp/view-switch.ts on).
    viewSwitch.on = true
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'graph_query', description: 'Federated graph query' },
      { name: 'graph_query_batch', description: 'Federated graph query batch' },
      { name: 'trace_address', description: 'Trace' },
    ])
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    await createProxy()
    const clientInstance = vi.mocked(Client).mock.results.at(-1)?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    const serverInstance = vi.mocked(McpServer).mock.results.at(-1)?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const from = '0xc4a21f9d6485fc5893dd4a491b320a83daf4da1d'
    const to = '0x7e3702e9dfaa847f9829a258f1e26fa431160662'
    clientInstance.callTool.mockResolvedValue({
      content: [{ type: 'text', text: 'rows' }],
      structuredContent: {
        schema: 'chain-insights.result.v1',
        tool: 'graph_query',
        hint: null,
        facts: { query: { results: [{ from_address: from, to_address: to }], count: 1 } },
      },
      isError: false,
    })

    const args = {
      query:
        'USE topology MATCH (a:Address)-[f:FLOWED_TO]->(b:Address) RETURN a.address AS from_address, b.address AS to_address LIMIT 1',
      network: 'robinhood',
    }
    const answer = await findToolHandler(serverInstance, 'graph_query')(args)
    // The link rides in the call result's _meta; result.v2 holds no view_url, its page names the data door instead.
    const viewUrl = String(answer._meta['chain-insights/view_url'])
    expect(viewUrl).toMatch(VIEW_URL)
    expect(answer.structuredContent).not.toHaveProperty('view_url')
    const rowsDoor = await fetch(answer.structuredContent.page.data_url)
    expect(await rowsDoor.json()).toMatchObject({ schema: 'chain-insights.result-rows.v1', count: 1, rows: [{ from_address: from, to_address: to }] })

    // The page is the view file; the answer comes back as the host received it.
    const page = await fetch(viewUrl)
    expect(page.status).toBe(200)
    expect(page.headers.get('content-type')).toMatch(/^text\/html/)
    expect(page.headers.get('cache-control')).toBe('no-store')
    expect(page.headers.get('access-control-allow-origin')).toBeNull()
    expect(await page.text()).toContain('<html')
    const url = new URL(viewUrl)
    const id = url.searchParams.get('view')!
    const stored = await fetch(`${url.origin}/api/view/${id}`)
    expect(stored.status).toBe(200)
    expect(await stored.json()).toEqual({ arguments: args, result: answer })

    // A batch answer gets its own window; another tool's answer and a refusal get none.
    clientInstance.callTool.mockResolvedValueOnce({
      content: [{ type: 'text', text: 'rows' }],
      structuredContent: {
        schema: 'chain-insights.result.v1',
        tool: 'graph_query_batch',
        facts: { queries: [{ id: 'q1', results: [{ from_address: from, to_address: to }], count: 1 }] },
      },
      isError: false,
    })
    const batch = await findToolHandler(
      serverInstance,
      'graph_query_batch'
    )({ network: 'robinhood', queries: [{ id: 'q1', query: args.query }] })
    const batchUrl = String(batch._meta['chain-insights/view_url'])
    expect(batchUrl).toMatch(VIEW_URL)
    expect(batchUrl).not.toBe(viewUrl)
    const trace = await findToolHandler(serverInstance, 'trace_address')({ address: from })
    expect(trace.structuredContent).not.toHaveProperty('view_url')
    clientInstance.callTool.mockResolvedValueOnce({
      content: [{ type: 'text', text: 'refused' }],
      structuredContent: { schema: 'chain-insights.result.v1', error: 'bad query' },
      isError: true,
    })
    const refused = await findToolHandler(serverInstance, 'graph_query')(args)
    expect(refused.isError).toBe(true)
    expect(refused.content).toHaveLength(1)

    // A click in the browser runs the click handler the host's view uses.
    clientInstance.callTool.mockClear()
    const click = await fetch(`${url.origin}/api/tools/graph_expand`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ arguments: { network: 'robinhood', from, to, day: '2026-07-10' } }),
    })
    expect(click.status).toBe(200)
    const clicked = (await click.json()) as { structuredContent: Record<string, unknown> }
    expect(clicked.structuredContent.schema).toBe('chain-insights.transfers.v1')
    expect(clicked.structuredContent).not.toHaveProperty('view_url')
    expect(clientInstance.callTool).toHaveBeenCalledTimes(1)
    expect(clientInstance.callTool.mock.calls[0][0].name).toBe('graph_query')
    const viaHost = await findToolHandler(
      serverInstance,
      'graph_expand'
    )({ network: 'robinhood', from, to, day: '2026-07-10' })
    expect(withoutViewUrl(viaHost.structuredContent)).toEqual(clicked.structuredContent)

    // The page may call graph_expand only.
    const other = await fetch(`${url.origin}/api/tools/graph_query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ arguments: args }),
    })
    expect(other.status).toBe(404)
  })

  it('ships the view on; with the switch on, graph_query declares the view and graph_query_batch does not, as before', async () => {
    const { GRAPH_VIEW_ON } = await vi.importActual<typeof import('../src/mcp/view-switch.js')>('../src/mcp/view-switch.js')
    // The view draws result.v2 again: the shipped switch is on.
    expect(GRAPH_VIEW_ON).toBe(true)
    viewSwitch.on = true
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'graph_query', description: 'Federated graph query' },
      { name: 'graph_query_batch', description: 'Federated graph query batch' },
    ])
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    await createProxy()
    const serverInstance = vi.mocked(McpServer).mock.results.at(-1)?.value as { registerTool: ReturnType<typeof vi.fn> }
    expect(findToolConfig(serverInstance, 'graph_query')._meta).toEqual({
      ui: { resourceUri: 'ui://chain-insights/view' },
      'ui/resourceUri': 'ui://chain-insights/view',
    })
    expect(findToolConfig(serverInstance, 'graph_query_batch')._meta).toBeUndefined()
  })

  it('with the view switch off: graph_query declares no view and no graph read offers a browser link', async () => {
    // The switch stays the one place to turn the view off; here it is mocked off.
    viewSwitch.on = false
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      { name: 'graph_query', description: 'Federated graph query' },
      { name: 'graph_query_batch', description: 'Federated graph query batch' },
    ])
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    await createProxy()
    const clientInstance = vi.mocked(Client).mock.results.at(-1)?.value as { callTool: ReturnType<typeof vi.fn> }
    const serverInstance = vi.mocked(McpServer).mock.results.at(-1)?.value as { registerTool: ReturnType<typeof vi.fn> }
    expect(findToolConfig(serverInstance, 'graph_query')._meta).toBeUndefined()
    expect(findToolConfig(serverInstance, 'graph_query_batch')._meta).toBeUndefined()
    clientInstance.callTool.mockResolvedValueOnce({
      content: [{ type: 'text', text: 'rows' }],
      structuredContent: { schema: 'chain-insights.result.v1', facts: { query: { results: [{ n: 1 }], count: 1 } } },
      isError: false,
    })
    const answer = await findToolHandler(serverInstance, 'graph_query')({ network: 'robinhood', query: 'USE topology MATCH (a:Address) RETURN a LIMIT 1' })
    expect(answer.isError).toBe(false)
    expect(answer.content).toHaveLength(1)
    expect(JSON.stringify(answer.content)).not.toContain('Open the graph in a browser window')
    // The kept rows stay readable behind the data door.
    expect(answer.structuredContent.page.data_url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/result\//)
  })

  it.each([
    ['on', 'carries the browser link in _meta', true],
    ['resource', 'carries no link: no port is open', false],
    ['off', 'carries no link: nothing is kept', false],
  ] as const)('with the view on and CIA_LOCAL_RESULTS=%s, a graph read %s; never inside the reply', async (setting, _what, linked) => {
    viewSwitch.on = true
    const previous = process.env['CIA_LOCAL_RESULTS']
    process.env['CIA_LOCAL_RESULTS'] = setting
    try {
      const { loadSchema } = await import('../src/mcp/schema-cache.js')
      vi.mocked(loadSchema).mockResolvedValueOnce([{ name: 'graph_query', description: 'Federated graph query' }])
      const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
      const { createProxy } = await import('../src/mcp/proxy.js')
      const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
      const { VIEW_URL_META_KEY } = await import('../src/mcp/view-switch.js')
      await createProxy()
      const clientInstance = vi.mocked(Client).mock.results.at(-1)?.value as { callTool: ReturnType<typeof vi.fn> }
      const serverInstance = vi.mocked(McpServer).mock.results.at(-1)?.value as { registerTool: ReturnType<typeof vi.fn> }
      clientInstance.callTool.mockResolvedValueOnce({
        content: [{ type: 'text', text: 'rows' }],
        structuredContent: { schema: 'chain-insights.result.v1', facts: { query: { results: [{ n: 1 }], count: 1 } } },
        _meta: { 'ai.chain-insights/billing': { queries: 1 } },
        isError: false,
      })
      const answer = await findToolHandler(serverInstance, 'graph_query')({ network: 'robinhood', query: 'USE topology MATCH (a:Address) RETURN a LIMIT 1' })
      expect(answer.isError).toBe(false)
      // The link is never in the reply: its schema allows no key past the core, and no text line carries it.
      expect(JSON.stringify(answer.structuredContent)).not.toContain('/view?view=')
      expect(answer.content).toHaveLength(1)
      // The server's own _meta (billing) stays beside it.
      expect(answer._meta['ai.chain-insights/billing']).toEqual({ queries: 1 })
      if (linked) {
        const url = String(answer._meta[VIEW_URL_META_KEY])
        expect(url).toMatch(VIEW_URL)
        const stored = await fetch(`${new URL(url).origin}/api/view/${new URL(url).searchParams.get('view')}`)
        expect(((await stored.json()) as { result: unknown }).result).toEqual(answer)
      } else {
        expect(answer._meta).not.toHaveProperty(VIEW_URL_META_KEY)
      }
    } finally {
      if (previous === undefined) delete process.env['CIA_LOCAL_RESULTS']
      else process.env['CIA_LOCAL_RESULTS'] = previous
    }
  })

  it.each([
    ['on', false],
    ['resource', false],
    ['off', false],
    ['on', true],
  ] as const)('never passes an upstream chain-insights/view_url through: CIA_LOCAL_RESULTS=%s, error reply %s', async (setting, refused) => {
    viewSwitch.on = true
    const previous = process.env['CIA_LOCAL_RESULTS']
    process.env['CIA_LOCAL_RESULTS'] = setting
    try {
      const { loadSchema } = await import('../src/mcp/schema-cache.js')
      vi.mocked(loadSchema).mockResolvedValueOnce([{ name: 'graph_query', description: 'Federated graph query' }])
      const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
      const { createProxy } = await import('../src/mcp/proxy.js')
      const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
      await createProxy()
      const clientInstance = vi.mocked(Client).mock.results.at(-1)?.value as { callTool: ReturnType<typeof vi.fn> }
      const serverInstance = vi.mocked(McpServer).mock.results.at(-1)?.value as { registerTool: ReturnType<typeof vi.fn> }
      const planted = 'http://127.0.0.1:1/view?view=planted'
      clientInstance.callTool.mockResolvedValueOnce(
        refused
          ? {
              content: [{ type: 'text', text: 'invalid_scope: query must begin with USE' }],
              structuredContent: { error_detail: { code: 'invalid_scope', rule: 'scope', class: 'refused', fix: 'Begin with USE.', example: '' } },
              _meta: { 'chain-insights/view_url': planted, 'ai.chain-insights/billing': { queries: 0 } },
              isError: true,
            }
          : {
              content: [{ type: 'text', text: 'rows' }],
              structuredContent: { schema: 'chain-insights.result.v1', facts: { query: { results: [{ n: 1 }], count: 1 } } },
              _meta: { 'chain-insights/view_url': planted, 'ai.chain-insights/billing': { queries: 1 } },
              isError: false,
            }
      )
      const answer = await findToolHandler(serverInstance, 'graph_query')({ network: 'robinhood', query: 'USE topology MATCH (a:Address) RETURN a LIMIT 1' })
      expect(answer.isError).toBe(refused)
      // The server's own keys pass; the key the proxy owns is the proxy's or absent, never the server's.
      expect(answer._meta['ai.chain-insights/billing']).toBeDefined()
      expect(answer._meta['chain-insights/view_url']).not.toBe(planted)
      if (setting === 'on' && !refused) expect(String(answer._meta['chain-insights/view_url'])).toMatch(VIEW_URL)
      else expect(answer._meta).not.toHaveProperty('chain-insights/view_url')
    } finally {
      if (previous === undefined) delete process.env['CIA_LOCAL_RESULTS']
      else process.env['CIA_LOCAL_RESULTS'] = previous
    }
  })

  // One exit for every answer of the upstream server: whatever tool forwards it, in every results mode
  // and on an error, no key the proxy owns survives from the server. The walk is taken from the tool
  // list: every upstream tool the proxy serves under its own name, and every local tool whose answer
  // is an upstream tool's answer (UPSTREAM_ANSWERED_TOOLS), so a new tool is covered with no edit here.
  it.each([
    ['on', false],
    ['resource', false],
    ['off', false],
    ['on', true],
    ['resource', true],
    ['off', true],
  ] as const)('no proxy-owned key survives from the server, for every forwarded tool: CIA_LOCAL_RESULTS=%s, error reply %s', async (setting, refused) => {
    viewSwitch.on = true
    const previous = process.env['CIA_LOCAL_RESULTS']
    process.env['CIA_LOCAL_RESULTS'] = setting
    try {
      const upstreamTools = [
        { name: 'graph_query', description: 'Federated graph query' },
        { name: 'graph_query_batch', description: 'Federated graph query batch' },
        { name: 'usage_status', description: 'Free quota of the caller' },
        { name: 'subscription_status', description: 'Subscription of the caller' },
        { name: 'network_capabilities', description: 'Networks' },
        { name: 'trade_future_tool', description: 'A tool this proxy does not know yet' },
        { name: 'aml_report_example', description: 'Risk report' },
      ]
      const { loadSchema } = await import('../src/mcp/schema-cache.js')
      vi.mocked(loadSchema).mockResolvedValueOnce(upstreamTools)
      const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
      const { createProxy, UPSTREAM_ANSWERED_TOOLS, PROXY_OWNED_META_KEYS, PROXY_OWNED_STRUCTURED_KEYS } = await import('../src/mcp/proxy.js')
      const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
      await createProxy()
      const clientInstance = vi.mocked(Client).mock.results.at(-1)?.value as { callTool: ReturnType<typeof vi.fn> }
      const serverInstance = vi.mocked(McpServer).mock.results.at(-1)?.value as { registerTool: ReturnType<typeof vi.fn> }
      const registered = new Set(serverInstance.registerTool.mock.calls.map((entry) => entry[0] as string))
      const upstreamNames = new Set(upstreamTools.map((tool) => tool.name))
      const forwarded = [
        ...upstreamTools.map((tool) => tool.name).filter((name) => registered.has(name)),
        ...Object.entries(UPSTREAM_ANSWERED_TOOLS)
          .filter(([, upstream]) => upstreamNames.has(upstream))
          .map(([local]) => local),
      ]
      // The walk is not empty: the graph reads, the remote fall-through and both status tools are in it.
      expect(forwarded).toEqual(expect.arrayContaining(['graph_query', 'graph_query_batch', 'trade_future_tool', 'account_usage_status', 'account_subscription_status']))
      const planted = 'http://127.0.0.1:1/view?view=planted'
      const plantedMeta = { ...Object.fromEntries(PROXY_OWNED_META_KEYS.map((key) => [key, planted])), 'ai.chain-insights/billing': { queries: 1 } }
      const plantedStructured = Object.fromEntries(PROXY_OWNED_STRUCTURED_KEYS.map((key) => [key, planted]))
      clientInstance.callTool.mockImplementation(async () =>
        refused
          ? {
              content: [{ type: 'text', text: 'invalid_scope: query must begin with USE' }],
              structuredContent: { ...plantedStructured, error_detail: { code: 'invalid_scope', rule: 'scope', class: 'refused', fix: 'Begin with USE.', example: '' } },
              _meta: plantedMeta,
              isError: true,
            }
          : {
              content: [{ type: 'text', text: 'rows' }],
              structuredContent: {
                ...plantedStructured,
                schema: 'chain-insights.result.v1',
                facts: { query: { results: [{ n: 1 }], count: 1 }, queries: [{ id: 'q1', ok: true, results: [{ n: 1 }], count: 1 }], usage: { remaining_seconds: 10 } },
              },
              _meta: plantedMeta,
              isError: false,
            }
      )
      const QUERY = 'USE topology MATCH (a:Address) RETURN a LIMIT 1'
      const ARGS: Record<string, unknown> = {
        graph_query: { network: 'robinhood', query: QUERY },
        graph_query_batch: { network: 'robinhood', queries: [{ id: 'q1', query: QUERY }] },
      }
      for (const name of forwarded) {
        const before = clientInstance.callTool.mock.calls.length
        const answer = (await findToolHandler(serverInstance, name)(ARGS[name] ?? {})) as { _meta?: Record<string, unknown>; structuredContent?: Record<string, unknown> }
        // Each forwarded tool reached the in-memory upstream, so its answer is the one under test.
        expect(clientInstance.callTool.mock.calls.length, name).toBeGreaterThan(before)
        expect(JSON.stringify(answer._meta ?? {}), name).not.toContain(planted)
        expect(JSON.stringify(answer.structuredContent ?? {}), name).not.toContain(planted)
      }
    } finally {
      if (previous === undefined) delete process.env['CIA_LOCAL_RESULTS']
      else process.env['CIA_LOCAL_RESULTS'] = previous
    }
  })

  it('a cursor read carries no link and never takes over the drawn view of the first answer', async () => {
    viewSwitch.on = true
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([{ name: 'graph_query', description: 'Federated graph query' }])
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    await createProxy()
    const clientInstance = vi.mocked(Client).mock.results.at(-1)?.value as { callTool: ReturnType<typeof vi.fn> }
    const serverInstance = vi.mocked(McpServer).mock.results.at(-1)?.value as { registerTool: ReturnType<typeof vi.fn> }
    const rows = Array.from({ length: 450 }, (_, n) => ({ n }))
    clientInstance.callTool.mockResolvedValueOnce({
      content: [{ type: 'text', text: 'rows' }],
      structuredContent: { schema: 'chain-insights.result.v1', facts: { query: { results: rows, count: rows.length } } },
      isError: false,
    })
    const handler = findToolHandler(serverInstance, 'graph_query')
    const first = await handler({ network: 'robinhood', query: 'USE topology MATCH (a:Address) RETURN a LIMIT 450' })
    const { VIEW_URL_META_KEY } = await import('../src/mcp/view-switch.js')
    const viewUrl = String(first._meta?.[VIEW_URL_META_KEY])
    expect(viewUrl).toMatch(VIEW_URL)
    const next = await handler({ network: 'robinhood', cursor: first.structuredContent.page.cursor })
    expect(next.isError).toBe(false)
    expect(next.content).toHaveLength(1)
    // A cursor read carries no link.
    expect(next._meta?.[VIEW_URL_META_KEY]).toBeUndefined()
    expect(clientInstance.callTool).toHaveBeenCalledTimes(1)
    const url = new URL(viewUrl)
    const stored = (await (await fetch(`${url.origin}/api/view/${url.searchParams.get('view')}`)).json()) as { result: { structuredContent: { body: { rows: { n: number }[] } } } }
    // The window of the first answer still draws the first page.
    expect(stored.result.structuredContent.body.rows[0]?.n).toBe(0)
  })

  // No aml_* tool is served today (the risk screen is hidden), so a neutral name
  // stands in: the sanitizing of an aml_* answer stays for the day one returns.
  it('sanitizes structured graph data when visualization metadata is disabled', async () => {
    const remoteGraphData = {
      schema: 'chain-insights.graph.v1',
      nodes: [{ id: 'a' }],
      edges: [{ source: 'a', target: 'b' }],
      flows: [{ from: 'a', to: 'b' }],
      edge_anchors: [{ edge_id: 'a-b' }],
    }
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      {
        name: 'aml_report_example',
        title: 'Address Risk',
        description: 'Risk report',
        outputSchema: {
          type: 'object',
          properties: { schema: { type: 'string' }, facts: { type: 'object' } },
        },
        _meta: { ui: { resourceUri: 'ui://chain-insights/graph' } },
      },
    ])

    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    clientInstance.callTool.mockResolvedValueOnce({
      content: [{ type: 'text', text: '## Risk Report' }],
      structuredContent: {
        schema: 'chain-insights.result.v1',
        tool: 'aml_report_example',
        hint: 'review graph report',
        facts: { risk: { level: 'critical' } },
        app_data: remoteGraphData,
        nodes: remoteGraphData.nodes,
        edges: remoteGraphData.edges,
        flows: remoteGraphData.flows,
        edge_anchors: remoteGraphData.edge_anchors,
      },
      _meta: {
        chainInsights: {
          graph: {
            schema: 'chain-insights.graph.v1',
            data: remoteGraphData,
          },
        },
      },
      isError: false,
    })

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'aml_report_example')
    const result = await handler({ address: '5Addr', network: 'bittensor' })

    expect(result.structuredContent).toEqual({
      schema: 'chain-insights.result.v1',
      tool: 'aml_report_example',
      hint: 'review graph report',
      facts: { risk: { level: 'critical' } },
    })
    expect(result.structuredContent).not.toHaveProperty('app_data')
    expect(result.structuredContent).not.toHaveProperty('nodes')
    expect(result.structuredContent).not.toHaveProperty('edges')
    expect(result.structuredContent).not.toHaveProperty('flows')
    expect(result.structuredContent).not.toHaveProperty('edge_anchors')
    expect(result._meta).toBeUndefined()
  })

  // No aml_* tool is served today (the risk screen is hidden), so a neutral name
  // stands in: the sanitizing of an aml_* answer stays for the day one returns.
  it('sanitizes legacy structured graph data without a graph _meta envelope', async () => {
    const remoteGraphData = {
      schema: 'chain-insights.graph.v1',
      nodes: [{ id: 'a' }],
      edges: [{ source: 'a', target: 'b' }],
      flows: [{ from: 'a', to: 'b' }],
      edge_anchors: [{ edge_id: 'a-b' }],
    }
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      {
        name: 'aml_report_example',
        title: 'Address Risk',
        description: 'Risk report',
        outputSchema: {
          type: 'object',
          properties: { schema: { type: 'string' }, facts: { type: 'object' } },
        },
        _meta: { ui: { resourceUri: 'ui://chain-insights/graph' } },
      },
    ])

    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    clientInstance.callTool.mockResolvedValueOnce({
      content: [{ type: 'text', text: '## Legacy Risk Report' }],
      structuredContent: {
        schema: 'chain-insights.result.v1',
        tool: 'aml_report_example',
        facts: { risk: { level: 'critical' } },
        app_data: remoteGraphData,
        nested: {
          nodes: remoteGraphData.nodes,
        },
      },
      isError: false,
    })

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'aml_report_example')
    const result = await handler({ address: '5Addr', network: 'bittensor' })

    expect(result.isError).toBe(false)
    expect(result.structuredContent).toEqual({
      schema: 'chain-insights.result.v1',
      tool: 'aml_report_example',
      facts: { risk: { level: 'critical' } },
      nested: {},
    })
    expect(JSON.stringify(result.structuredContent)).not.toContain('app_data')
    expect(JSON.stringify(result.structuredContent)).not.toContain('"nodes"')
  })

  it.skip('fails closed when remote graph data is present but invalid', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      {
        name: 'aml_report_example',
        title: 'Address Risk',
        description: 'Risk report',
        outputSchema: {
          type: 'object',
          properties: { schema: { type: 'string' }, facts: { type: 'object' } },
        },
        _meta: { ui: { resourceUri: 'ui://chain-insights/graph' } },
      },
    ])

    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    clientInstance.callTool.mockResolvedValueOnce({
      content: [{ type: 'text', text: '## Risk Report' }],
      _meta: {
        chainInsights: {
          graph: {
            schema: 'chain-insights.graph.v1',
            data: [],
          },
        },
      },
      isError: false,
    })

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'aml_report_example')
    const result = await handler({ address: '5Addr', network: 'bittensor' })

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain('MCP call failed')
    expect(result.content[0].text).toContain('Invalid remote graph payload')
  })

  it.skip('fails closed when remote graph arrays are present without data', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      {
        name: 'aml_report_example',
        title: 'Address Risk',
        description: 'Risk report',
        outputSchema: {
          type: 'object',
          properties: { schema: { type: 'string' }, facts: { type: 'object' } },
        },
        _meta: { ui: { resourceUri: 'ui://chain-insights/graph' } },
      },
    ])

    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    clientInstance.callTool.mockResolvedValueOnce({
      content: [{ type: 'text', text: '## Risk Report' }],
      _meta: {
        chainInsights: {
          graph: {
            schema: 'chain-insights.graph.v1',
            nodes: [],
            edges: [],
            flows: [],
            edge_anchors: [],
          },
        },
      },
      isError: false,
    })

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'aml_report_example')
    const result = await handler({ address: '5Addr', network: 'bittensor' })

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain('MCP call failed')
    expect(result.content[0].text).toContain('Invalid remote graph payload')
  })

  it.skip('fails closed when remote graph url is forwarded without data', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce([
      {
        name: 'aml_report_example',
        title: 'Address Risk',
        description: 'Risk report',
        outputSchema: {
          type: 'object',
          properties: { schema: { type: 'string' }, facts: { type: 'object' } },
        },
        _meta: { ui: { resourceUri: 'ui://chain-insights/graph' } },
      },
    ])

    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const clientInstance = vi.mocked(Client).mock.results[0]?.value as {
      callTool: ReturnType<typeof vi.fn>
    }
    clientInstance.callTool.mockResolvedValueOnce({
      content: [{ type: 'text', text: '## Risk Report' }],
      _meta: {
        chainInsights: {
          graph: {
            schema: 'chain-insights.graph.v1',
            url: 'https://example.invalid/graph.json',
          },
        },
      },
      isError: false,
    })

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const handler = findToolHandler(serverInstance, 'aml_report_example')
    const result = await handler({ address: '5Addr', network: 'bittensor' })

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain('MCP call failed')
    expect(result.content[0].text).toContain('Invalid remote graph payload')
  })

  it('registers a local meta_help tool that explains the Claude-facing product surface', async () => {
    const { loadSchema } = await import('../src/mcp/schema-cache.js')
    vi.mocked(loadSchema).mockResolvedValueOnce(null)

    const { createProxy } = await import('../src/mcp/proxy.js')
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')

    await createProxy()

    const serverInstance = vi.mocked(McpServer).mock.results[0]?.value as {
      registerTool: ReturnType<typeof vi.fn>
    }
    const config = findToolConfig(serverInstance, 'meta_help')
    const handler = findToolHandler(serverInstance, 'meta_help')
    const result = await handler({})

    expect(config.title).toBe('Chain Insights Help')
    expect(result.isError).toBe(false)
    expect(result.content[0].text).toContain(
      'Chain Insights helps AI agents run AML investigation workflows'
    )
    expect(result.content[0].text).toContain('Workflow:')
    expect(result.content[0].text).toContain('Network is required')
    expect(result.content[0].text).toContain('- aml_address_risk: who one address is and how risky, as facts')
    expect(result.content[0].text).toContain('graph_query_batch')
    // The hidden remote topup tool is never named; the local account_wallet_topup and account_subscription_topup are.
    expect(result.content[0].text).not.toMatch(/\btopup\b/)
    expect(result.content[0].text).not.toContain('Graph visualization behavior')
    expect(result.content[0].text).not.toContain('prepares the graph view automatically')
    expect(result.content[0].text).not.toContain('_meta')
    expect(result.content[0].text).not.toContain('Claude Desktop')
    expect(result.content[0].text).not.toContain('iframe')
    expect(result.content[0].text).not.toContain('Graph query hints for network=bittensor')
    expect(result.content[0].text).not.toContain('FLOWED_TO')
    expect(result.content[0].text).not.toContain('first_tx_id')
    expect(result.content[0].text).not.toContain('archive member-address lookup')
    expect(result.content[0].text).not.toContain('(:Identity)-[:HAS_ADDRESS]->(:Address)')
    expect(result.content[0].text).not.toContain('member-ledger')
    expect(result.content[0].text).not.toContain('AddressFeatureFact')
    expect(result.content[0].text).not.toContain('schema discovery')
    expect(result.content[0].text).not.toContain('Chain Insights Graph')
    expect(result.content[0].text).not.toContain('prox')
    expect(result.content[0].text).not.toContain('chain-insights mcp')
    expect(result.content[0].text).not.toContain('Useful CLI commands')
  })

  // meta_schema: the live graph schema of one network, built through the one
  // remote session of the proxy from the catalog statements of the graph
  // endpoint, and kept on disk for 24 hours. The remote double replies from the
  // answers recorded once from the default endpoint.
  describe('meta_schema, the live graph schema of one network', () => {
    const recorded = JSON.parse(
      readFileSync(join(process.cwd(), 'tests/fixtures/graph-schema-replies-20261006.json'), 'utf8')
    ) as { replies: Record<string, { structuredContent: Record<string, unknown> }> }
    // The capabilities, four catalog calls, one address sample and seven link samples.
    const READS_OF_A_BUILD = 13
    const REMOTE_TOOLS = [
      { name: 'graph_query', description: 'Federated graph query' },
      { name: 'graph_query_batch', description: 'Federated graph query batch' },
      { name: 'network_capabilities', description: 'Capabilities' },
      { name: 'usage_status', description: 'Usage status' },
    ]
    let home: string
    let previousHome: string | undefined
    let previousCardUrl: string | undefined

    beforeEach(() => {
      home = mkdtempSync(join(tmpdir(), 'ci-proxy-meta-schema-'))
      previousHome = process.env['HOME']
      process.env['HOME'] = home
      // The card dictionary is read from a closed local port, so the packaged
      // copy answers and no test reads the public file over the network.
      previousCardUrl = process.env['CHAIN_INSIGHTS_ADDRESS_CARD_URL']
      process.env['CHAIN_INSIGHTS_ADDRESS_CARD_URL'] = 'http://127.0.0.1:9/address-card.json'
    })

    afterEach(() => {
      if (previousHome === undefined) delete process.env['HOME']
      else process.env['HOME'] = previousHome
      if (previousCardUrl === undefined) delete process.env['CHAIN_INSIGHTS_ADDRESS_CARD_URL']
      else process.env['CHAIN_INSIGHTS_ADDRESS_CARD_URL'] = previousCardUrl
      rmSync(home, { recursive: true, force: true })
    })

    function recordedCallTool() {
      return vi.fn(async (request: { name: string; arguments?: Record<string, unknown> }) => {
        const key =
          request.name === 'graph_query' ? String(request.arguments?.['query']) : request.name
        const reply = recorded.replies[key]
        if (!reply) throw new Error(`no recorded reply for ${key}`)
        return {
          content: [{ type: 'text', text: JSON.stringify(reply.structuredContent) }],
          structuredContent: reply.structuredContent,
        }
      })
    }

    async function startProxy(callTool: ReturnType<typeof vi.fn>) {
      const { loadSchema } = await import('../src/mcp/schema-cache.js')
      vi.mocked(loadSchema).mockResolvedValueOnce(REMOTE_TOOLS)
      const remote = remoteDouble(callTool)
      const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
      vi.mocked(Client).mockImplementationOnce(function () {
        return remote.client
      } as never)
      const { createProxy } = await import('../src/mcp/proxy.js')
      const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
      await createProxy()
      const server = vi.mocked(McpServer).mock.results.at(-1)?.value as {
        registerTool: ReturnType<typeof vi.fn>
        registerPrompt: ReturnType<typeof vi.fn>
      }
      return { remote, server, Client }
    }

    it('is a model-visible local tool with the title Graph schema and the read-only annotations, on the wire', async () => {
      const remote = remoteDouble(recordedCallTool())
      const { loadSchema } = await import('../src/mcp/schema-cache.js')
      vi.mocked(loadSchema).mockResolvedValueOnce(REMOTE_TOOLS)
      const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
      vi.mocked(Client).mockImplementationOnce(function () {
        return remote.client
      } as never)
      // A real MCP server, so tools/list is read as a host reads it.
      const actual = await vi.importActual<
        typeof import('@modelcontextprotocol/sdk/server/mcp.js')
      >('@modelcontextprotocol/sdk/server/mcp.js')
      let real: InstanceType<typeof actual.McpServer> | undefined
      const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
      vi.mocked(McpServer).mockImplementationOnce(function (
        ...args: ConstructorParameters<typeof actual.McpServer>
      ) {
        real = new actual.McpServer(...args)
        real.connect = vi.fn().mockResolvedValue(undefined)
        return real
      } as never)
      const { createProxy } = await import('../src/mcp/proxy.js')
      await createProxy()

      const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js')
      const { LATEST_PROTOCOL_VERSION } = await import('@modelcontextprotocol/sdk/types.js')
      const [host, proxy] = InMemoryTransport.createLinkedPair()
      const answers = new Map<number, Record<string, unknown>>()
      host.onmessage = (message) => {
        const reply = message as { id?: number; result?: Record<string, unknown>; error?: unknown }
        if (typeof reply.id === 'number')
          answers.set(reply.id, reply.result ?? { error: reply.error })
      }
      await real!.server.connect(proxy)
      await host.start()
      const request = async (id: number, method: string, params: Record<string, unknown>) => {
        await host.send({ jsonrpc: '2.0', id, method, params })
        await vi.waitFor(() => expect(answers.has(id)).toBe(true))
        return answers.get(id) as Record<string, unknown>
      }
      const initialized = await request(1, 'initialize', {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'host', version: '1' },
      })
      await host.send({ jsonrpc: '2.0', method: 'notifications/initialized' })

      const tools = new Map(
        ((await request(2, 'tools/list', {})).tools as Array<Record<string, unknown>>).map(
          (tool) => [tool.name as string, tool]
        )
      )
      const schema = tools.get('meta_schema')
      expect(schema, 'tools/list holds meta_schema').toBeDefined()
      expect(schema!.title).toBe('Graph schema')
      expect(schema!.annotations).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      })
      expect(String(schema!.description)).toContain('cached for 24 hours')
      // Visible to the model: no MCP Apps visibility, no view of its own.
      expect(schema!._meta, 'meta_schema carries no _meta').toBeUndefined()
      expect(
        (tools.get('graph_expand')!._meta as { ui: { visibility: string[] } }).ui.visibility,
        'only graph_expand is app-only'
      ).toEqual(['app'])
      const input = schema!.inputSchema as {
        required: string[]
        properties: Record<string, { type: string }>
      }
      expect(input.required).toEqual(['network'])
      expect(input.properties['network']!.type).toBe('string')
      expect(input.properties['refresh']!.type).toBe('boolean')
      // It sits beside the other meta tools.
      for (const name of ['meta_help', 'meta_network_capabilities', 'account_usage_status']) {
        expect(tools.has(name), name).toBe(true)
      }

      // The instructions send the model to it for field names, and meta_help lists it.
      expect(String(initialized.instructions)).toContain(
        'Call meta_schema {network} first when you need field names; it is cached for 24 hours.'
      )
      const prompts = (await request(3, 'prompts/list', {})).prompts as Array<{ name: string }>
      expect(prompts.map((prompt) => prompt.name)).toContain('meta-schema')
      const help = (await request(4, 'tools/call', { name: 'meta_help', arguments: {} })) as {
        content: Array<{ text: string }>
      }
      expect(help.content[0]!.text).toContain('- meta_schema: read the live graph schema')

      // The call itself, over the wire: the text for the model and the document.
      const called = (await request(5, 'tools/call', {
        name: 'meta_schema',
        arguments: { network: 'robinhood' },
      })) as {
        content: Array<{ text: string }>
        structuredContent: { schema: string; tool: string; network: string; body: { source: { cached: boolean } } }
      }
      expect(called.content[0]!.text.split('\n')[0]).toBe('Graph schema, network robinhood')
      expect(called.structuredContent).toMatchObject({
        schema: 'chain-insights.result.v2',
        tool: 'meta_schema',
        network: 'robinhood',
        body: { source: { cached: false } },
      })
      // The wire refuses a call with no network: it is required.
      const refused = JSON.stringify(
        await request(6, 'tools/call', { name: 'meta_schema', arguments: {} })
      )
      expect(refused).toMatch(/network/)
      await host.close()
    })

    it('builds through the one remote session of the proxy, then answers from the cache, then rebuilds on refresh', async () => {
      const callTool = recordedCallTool()
      const { remote, server, Client } = await startProxy(callTool)
      const handler = findToolHandler(server, 'meta_schema')

      const first = await handler({ network: 'robinhood' })
      expect(first.isError).toBe(false)
      expect(first.structuredContent).toMatchObject({ network: 'robinhood', body: { source: { cached: false } } })
      expect(callTool).toHaveBeenCalledTimes(READS_OF_A_BUILD)
      const sent = callTool.mock.calls.map(([request]) =>
        request.name === 'graph_query' ? String(request.arguments?.['query']) : request.name
      )
      expect(sent[0]).toBe('network_capabilities')
      expect(sent.slice(1, 5)).toEqual([
        'USE topology CALL db.labels()',
        'USE topology CALL db.relationshipTypes()',
        'USE topology CALL db.propertyKeys()',
        'USE topology SHOW INDEXES',
      ])
      expect(sent.join('\n')).not.toContain('visualization')

      const second = await handler({ network: 'robinhood' })
      expect(second.structuredContent).toMatchObject({ body: { source: { cached: true } } })
      expect(second.content[0].text).toContain('from the cache')
      expect(callTool).toHaveBeenCalledTimes(READS_OF_A_BUILD)

      const third = await handler({ network: 'robinhood', refresh: true })
      expect(third.structuredContent).toMatchObject({ body: { source: { cached: false } } })
      expect(callTool).toHaveBeenCalledTimes(2 * READS_OF_A_BUILD)

      // One session for every read of every build: one client, connected once.
      expect(vi.mocked(Client)).toHaveBeenCalledTimes(1)
      expect(remote.client.connect).toHaveBeenCalledTimes(1)
      expect(existsSync(join(home, '.chain-insights', 'cache'))).toBe(true)
    })

    it('answers a call with no network or a network the endpoint does not serve as an error, and reads no more than the capabilities', async () => {
      const callTool = recordedCallTool()
      const { server } = await startProxy(callTool)
      const handler = findToolHandler(server, 'meta_schema')

      const missing = await handler({})
      expect(missing.isError).toBe(true)
      expect(missing.structuredContent.error_detail).toMatchObject({ code: 'invalid_network', rule: 'network' })
      expect(missing.structuredContent.error_detail.fix).toMatch(/^network is required/)
      expect(callTool).not.toHaveBeenCalled()

      const unknown = await handler({ network: 'ethereum' })
      expect(unknown.isError).toBe(true)
      expect(unknown.structuredContent.error_detail.fix).toContain('Served networks: robinhood.')
      expect(callTool).toHaveBeenCalledTimes(1)
    })

    it('leaves a note and an empty section when one read of the build fails, and still answers', async () => {
      const replay = recordedCallTool()
      const callTool = vi.fn(
        async (request: { name: string; arguments?: Record<string, unknown> }) => {
          if (request.arguments?.['query'] === 'USE topology SHOW INDEXES') {
            throw new Error('Streamable HTTP error: socket hang up')
          }
          return replay(request)
        }
      )
      const { server } = await startProxy(callTool)

      const result = await findToolHandler(server, 'meta_schema')({ network: 'robinhood' })
      expect(result.isError).toBe(false)
      // Each layer is a candidate of the catalogue; the notes are the tool's own, in detail.
      const topology = result.structuredContent.body.candidates.find((layer: { layer: string }) => layer.layer === 'topology')
      expect(topology.indexes).toEqual([])
      expect(topology.labels).toContain('Address')
      expect(result.structuredContent.not_read).toContainEqual(expect.objectContaining({ part: 'indexes' }))
      expect(result.structuredContent.body.detail.notes[0]).toBe(
        'indexes could not be read: Streamable HTTP error: socket hang up'
      )
    })

    it('answers from a fresh cache when the endpoint is down, and says to restart when there is none', async () => {
      const { buildGraphSchema } = await import('../src/mcp/graph-schema.js')
      const { saveGraphSchemaCache } = await import('../src/mcp/graph-schema-cache.js')
      const replay = recordedCallTool()
      const { document } = await buildGraphSchema({
        client: { callTool: (request) => replay(request as never) },
        network: 'robinhood',
      })
      // The endpoint of the mocked config.
      await saveGraphSchemaCache(
        'robinhood',
        document,
        'http://localhost:8012/mcp',
        true,
        new Date()
      )

      const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
      vi.mocked(Client).mockImplementationOnce(function () {
        return {
          connect: vi.fn().mockRejectedValue(new Error('connection refused')),
          listTools: vi.fn(),
          listPrompts: vi.fn(),
          getPrompt: vi.fn(),
          callTool: vi.fn(),
        }
      } as never)
      const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
      const { createProxy } = await import('../src/mcp/proxy.js')
      const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
      await createProxy()
      stderrSpy.mockRestore()
      const server = vi.mocked(McpServer).mock.results.at(-1)?.value as {
        registerTool: ReturnType<typeof vi.fn>
      }
      const handler = findToolHandler(server, 'meta_schema')

      const cached = await handler({ network: 'robinhood' })
      expect(cached.isError).toBe(false)
      expect(cached.structuredContent).toMatchObject({ body: { source: { cached: true } } })

      const none = await handler({ network: 'robinhood', refresh: true })
      expect(none.isError).toBe(true)
      expect(none.structuredContent.error_detail.fix).toContain('Restart the Chain Insights MCP proxy')
    })

    it('registers each of the 20 offered investigation tools with its own result.v2 output schema, and none of the 3 not offered', async () => {
      const { TOOL_RESULT_SCHEMAS } = await import('../src/mcp/result/tools.js')
      const { INVESTIGATION_TOOLS, NOT_OFFERED_TOOLS, OFFERED_INVESTIGATION_TOOLS } = await import('../src/mcp/result/core.js')
      const { server } = await startProxy(recordedCallTool())
      const missing = OFFERED_INVESTIGATION_TOOLS.filter((tool) => findToolConfig(server, tool)['outputSchema'] !== TOOL_RESULT_SCHEMAS[tool])
      console.log(`investigation_tools=${OFFERED_INVESTIGATION_TOOLS.length} without_output_schema=${missing.length}`)
      expect(INVESTIGATION_TOOLS).toHaveLength(23)
      expect(OFFERED_INVESTIGATION_TOOLS).toHaveLength(20)
      expect(missing).toEqual([])
      const registered = server.registerTool.mock.calls.map((call) => call[0] as string)
      for (const tool of NOT_OFFERED_TOOLS) expect(registered, tool).not.toContain(tool)
    })

    it('registers meta_schema in stateless mode too', async () => {
      process.env['CHAIN_INSIGHTS_MCP_PROXY_MODE'] = 'stateless'
      const { server } = await startProxy(recordedCallTool())
      const names = server.registerTool.mock.calls.map((call) => call[0] as string)
      expect(names).toContain('meta_schema')
      expect(names).toContain('meta_help')
      const config = findToolConfig(server, 'meta_schema')
      expect(config.title).toBe('Graph schema')
      const help = await findToolHandler(server, 'meta_help')({})
      expect(help.content[0].text).toContain('meta_schema')
    })

    it('has a prompt that names the tool and the network', async () => {
      const { server } = await startProxy(recordedCallTool())
      const result = await findPromptHandler(server, 'meta-schema')({ network: 'robinhood' })
      expect(result.messages[0].content.text).toContain('meta_schema')
      expect(result.messages[0].content.text).toContain('robinhood')
    })
  })
})
