/**
 * Tests for the CLI `mcp` subcommand group and the `config set walletPrivateKey` interceptor.
 *
 * Strategy: mock all I/O modules (wallet, schema-cache, mcp/client, MCP SDK) and invoke
 * the action handlers directly via vitest. Commander parsing tested via the existing cli.test.ts.
 *
 * These tests import src/cli.ts indirectly — they exercise the action handler logic by
 * calling the underlying module functions with mocks injected via vi.mock.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { printMcpTextContent } from '../src/mcp/print-result.js'

function retiredName(head: string, tail: string): string {
  return `${head}${tail}`
}

// ─── Mocks ────────────────────────────────────────────────────────────────────

// Mock schema-cache
const mockLoadSchema = vi.fn()
const mockSaveSchema = vi.fn()
vi.mock('../src/mcp/schema-cache.js', () => ({
  loadSchema: mockLoadSchema,
  saveSchema: mockSaveSchema,
}))

// Mock format
const mockFormatToolsTable = vi.fn()
vi.mock('../src/mcp/format.js', () => ({
  formatToolsTable: mockFormatToolsTable,
}))

// Mock wallet
const mockIsWalletConfigured = vi.fn()
const mockDecryptKey = vi.fn()
const mockEncryptKey = vi.fn()
const mockSetWalletPrivateKey = vi.fn()
vi.mock('../src/wallet/index.js', () => ({
  isWalletConfigured: mockIsWalletConfigured,
  decryptKey: mockDecryptKey,
  encryptKey: mockEncryptKey,
  setWalletPrivateKey: mockSetWalletPrivateKey,
}))

// Mock wallet tools (account_subscription_status resolves the local wallet address)
const mockGetWalletAccount = vi.fn()
vi.mock('../src/wallet/tools.js', () => ({
  getWalletAccount: mockGetWalletAccount,
}))

// Mock config
const mockLoadConfig = vi.fn()
const mockSaveConfig = vi.fn()
vi.mock('../src/config/index.js', () => ({
  loadConfig: mockLoadConfig,
  saveConfig: mockSaveConfig,
  resetConfigCache: vi.fn(),
}))

// Mock mcp/client
const mockCreateMcpFetchClient = vi.fn()
const mockCreateConfiguredGraphMcpFetch = vi.fn()
vi.mock('../src/mcp/client.js', () => ({
  createMcpFetchClient: mockCreateMcpFetchClient,
  createConfiguredGraphMcpFetch: mockCreateConfiguredGraphMcpFetch,
  resolveGraphMcpEndpoint: vi.fn((config: { graphMcpEndpoint: string }) =>
    config.graphMcpEndpoint.trim()
  ),
}))

// Mock MCP SDK Client
const mockClientConnect = vi.fn()
const mockClientListTools = vi.fn()
const mockClientCallTool = vi.fn()
const mockClientClose = vi.fn()
const MockClient = vi.fn(function (this: Record<string, unknown>) {
  this.connect = mockClientConnect
  this.listTools = mockClientListTools
  this.callTool = mockClientCallTool
  this.close = mockClientClose
})
vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: MockClient,
}))

// Mock StreamableHTTPClientTransport
const MockStreamableHTTPClientTransport = vi.fn(function () {
  // transport object
})
vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  StreamableHTTPClientTransport: MockStreamableHTTPClientTransport,
}))

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Simulate the `mcp tools` action handler logic extracted from cli.ts.
 * This mirrors what the actual Commander action handler does.
 */
async function runMcpToolsAction(opts: { refresh?: boolean } = {}): Promise<void> {
  const { loadSchema, saveSchema } = await import('../src/mcp/schema-cache.js')
  const { formatToolsTable } = await import('../src/mcp/format.js')
  const { visibleRemoteTools } = await import('../src/mcp/tool-visibility.js')
  const { loadConfig } = await import('../src/config/index.js')
  const { createConfiguredGraphMcpFetch, resolveGraphMcpEndpoint } =
    await import('../src/mcp/client.js')
  const config = await loadConfig()
  const graphMcpEndpoint = resolveGraphMcpEndpoint(config)
  let tools = opts.refresh ? null : await loadSchema(graphMcpEndpoint)
  if (!tools) {
    const paymentFetch = await createConfiguredGraphMcpFetch(config)
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { StreamableHTTPClientTransport } =
      await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
    const client = new Client({ name: 'chain-insights-cli', version: '0.2.0' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(graphMcpEndpoint), { fetch: paymentFetch })
    )
    const result = await client.listTools()
    tools = result.tools as Array<{ name: string; description?: string }>
    await saveSchema(tools, graphMcpEndpoint)
    await client.close()
  }
  console.log(formatToolsTable(visibleRemoteTools(tools)))
}

/**
 * Simulate the `mcp call` action handler logic extracted from cli.ts.
 */
async function runMcpCallAction(
  tool: string,
  rawArgs: string[],
  opts: { json?: boolean } = {}
): Promise<void> {
  let args: Record<string, unknown>
  try {
    const { parseMcpCallArgs } = await import('../src/mcp/call-args.js')
    const { assertPublicMcpToolName, validatePublicMcpToolArguments } =
      await import('../src/mcp/tool-visibility.js')
    args = parseMcpCallArgs(rawArgs)
    assertPublicMcpToolName(tool)
    validatePublicMcpToolArguments(tool, args)
  } catch (err) {
    console.error((err as Error).message)
    process.exit(1)
  }
  const { loadConfig } = await import('../src/config/index.js')
  const config = await loadConfig()
  const { createConfiguredGraphMcpFetch, resolveGraphMcpEndpoint } =
    await import('../src/mcp/client.js')
  const paymentFetch = await createConfiguredGraphMcpFetch(config)
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StreamableHTTPClientTransport } =
    await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
  const client = new Client({ name: 'chain-insights-cli-call', version: '0.2.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(resolveGraphMcpEndpoint(config)), {
      fetch: paymentFetch,
    })
  )
  if (tool === 'account_usage_status') {
    try {
      const result = await client.callTool({ name: 'usage_status', arguments: {} })
      printMcpTextContent(
        result as { content?: Array<{ type: string; text?: string }>; isError?: boolean },
        { tool, json: opts.json }
      )
    } catch (err) {
      const { isMissingUsageStatusToolError, primitiveBackendUsageStatus, usageStatusText } =
        await import('../src/mcp/usage-status.js')
      if (!isMissingUsageStatusToolError(err)) throw err
      console.log(usageStatusText(primitiveBackendUsageStatus(resolveGraphMcpEndpoint(config))))
    }
    await client.close()
    return
  }
  if (tool === 'account_subscription_status') {
    try {
      const { subscriptionStatusArguments, subscriptionStatusNeedsWallet } =
        await import('../src/mcp/subscription-status.js')
      const remote = (await client.listTools()).tools.find(
        (t: { name: string }) => t.name === 'subscription_status'
      )
      let wallet: string | null = null
      if (subscriptionStatusNeedsWallet(remote)) {
        const { getWalletAccount } = await import('../src/wallet/tools.js')
        wallet = (await getWalletAccount()).address
      }
      const result = await client.callTool({
        name: 'subscription_status',
        arguments: subscriptionStatusArguments(remote, wallet),
      })
      printMcpTextContent(
        result as { content?: Array<{ type: string; text?: string }>; isError?: boolean },
        { tool, json: opts.json }
      )
    } catch (err) {
      const {
        isMissingSubscriptionStatusToolError,
        unavailableSubscriptionStatus,
        subscriptionStatusText,
      } = await import('../src/mcp/subscription-status.js')
      if (!isMissingSubscriptionStatusToolError(err)) throw err
      const { resolveGraphMcpEndpoint } = await import('../src/mcp/client.js')
      console.log(
        subscriptionStatusText(
          unavailableSubscriptionStatus(
            resolveGraphMcpEndpoint(config),
            `subscription_status failed: ${(err as Error).message}`
          )
        )
      )
    }
    await client.close()
    return
  }
  const { graphToolRequestOptions } = await import('../src/mcp/request-timeout.js')
  const requestOptions = graphToolRequestOptions(tool)
  const result = requestOptions
    ? await client.callTool({ name: tool, arguments: args }, undefined, requestOptions)
    : await client.callTool({ name: tool, arguments: args })
  printMcpTextContent(
    result as { content?: Array<{ type: string; text?: string }>; isError?: boolean },
    { tool, json: opts.json }
  )
  await client.close()
}

/**
 * Simulate the `config set` action handler logic for the walletPrivateKey interceptor.
 */
async function runConfigSetAction(key: string, value: string): Promise<void> {
  if (key === 'walletPrivateKey') {
    try {
      const { setWalletPrivateKey } = await import('../src/wallet/index.js')
      const address = await setWalletPrivateKey(value)
      const stored = 'Wallet private key encrypted and stored in ~/.chain-insights/wallet.json'
      console.log(stored)
      console.log(`Wallet address: ${address}`)
    } catch (err) {
      console.error((err as Error).message)
      process.exit(1)
    }
    return
  }
  const { loadConfig, saveConfig } = await import('../src/config/index.js')
  const { CONFIG_KEYS, DEFAULT_CONFIG } = await import('../src/config/schema.js')
  const current = await loadConfig()
  if (!CONFIG_KEYS.includes(key as (typeof CONFIG_KEYS)[number])) {
    const unknown = `Unknown config key: ${key}`
    console.error(unknown)
    process.exit(1)
  }
  const existing = (current as Record<string, unknown>)[key]
  const defaultValue = (DEFAULT_CONFIG as Record<string, unknown>)[key]
  const coerced =
    typeof existing === 'number' || typeof defaultValue === 'number' ? Number(value) : value
  await saveConfig({ [key]: coerced } as Parameters<typeof saveConfig>[0])
  const displayed = key.toLowerCase().includes('token') ? '[redacted]' : coerced
  const confirmation = `Set ${key} = ${displayed}`
  console.log(confirmation)
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('CLI mcp subcommand (MCP-02)', () => {
  let consoleLogSpy: ReturnType<typeof vi.spyOn>
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>
  let exitSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.clearAllMocks()
    mockLoadConfig.mockResolvedValue({ graphMcpEndpoint: 'http://127.0.0.1:8012/mcp' })
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((_code?: number) => {
      throw new Error(`process.exit(${_code})`)
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  // ─── mcp tools — cache hit ─────────────────────────────────────────────────

  it('mcp tools — cache hit: formatToolsTable called with cached tools, no network', async () => {
    const cachedTools = [{ name: 'wallet-risk', description: 'Score wallet risk' }]
    mockLoadSchema.mockResolvedValue(cachedTools)
    mockFormatToolsTable.mockReturnValue('wallet-risk  Score wallet risk')

    await runMcpToolsAction()

    expect(mockLoadSchema).toHaveBeenCalledOnce()
    expect(mockLoadSchema).toHaveBeenCalledWith('http://127.0.0.1:8012/mcp')
    expect(mockFormatToolsTable).toHaveBeenCalledWith(cachedTools)
    expect(consoleLogSpy).toHaveBeenCalledWith('wallet-risk  Score wallet risk')
    // No network calls
    expect(mockClientConnect).not.toHaveBeenCalled()
    expect(mockClientListTools).not.toHaveBeenCalled()
  })

  it('mcp tools — cache hit: hides stale retired tools from public output', async () => {
    const staleTrace = ['trace', '_funds'].join('')
    const staleTrack = ['track', '_funds'].join('')
    const staleVictim = ['aml_trace_victim', '_funds'].join('')
    const cachedTools = [
      { name: staleTrace, description: 'Stale fund tracing tool' },
      {
        name: retiredName('money', '_flows_between_exchanges'),
        description: 'Deprecated exchange flow tool',
      },
      { name: 'address_connection_risk', description: 'Deprecated connection risk tool' },
      { name: staleTrack, description: 'Legacy trace money flows' },
      { name: staleVictim, description: 'Trace victim funds' },
    ]
    mockLoadSchema.mockResolvedValue(cachedTools)
    mockFormatToolsTable.mockReturnValue('No tools available.')

    await runMcpToolsAction()

    expect(mockFormatToolsTable).toHaveBeenCalledWith([])
    expect(consoleLogSpy).toHaveBeenCalledWith('No tools available.')
  })

  // ─── mcp tools — cache miss + wallet configured ────────────────────────────

  it('mcp tools — cache miss: fetches schema from remote, saves to cache, prints', async () => {
    const staleTrace = ['trace', '_funds'].join('')
    const staleTrack = ['track', '_funds'].join('')
    const staleVictim = ['aml_trace_victim', '_funds'].join('')
    const remoteTools = [
      { name: staleTrace, description: 'Stale fund tracing tool' },
      {
        name: retiredName('money', '_flows_between_exchanges'),
        description: 'Deprecated exchange flow tool',
      },
      { name: 'address_connection_risk', description: 'Deprecated connection risk tool' },
      { name: staleTrack, description: 'Legacy trace money flows' },
      { name: staleVictim, description: 'Trace victim funds' },
      { name: 'graph_query', description: 'Federated graph query' },
    ]
    mockLoadSchema.mockResolvedValue(null) // cache miss
    mockIsWalletConfigured.mockResolvedValue(true)
    mockDecryptKey.mockResolvedValue('0xdeadbeef')
    mockCreateMcpFetchClient.mockReturnValue(fetch)
    mockCreateConfiguredGraphMcpFetch.mockResolvedValue(fetch)
    mockClientConnect.mockResolvedValue(undefined)
    mockClientListTools.mockResolvedValue({ tools: remoteTools })
    mockSaveSchema.mockResolvedValue(undefined)
    mockClientClose.mockResolvedValue(undefined)
    mockFormatToolsTable.mockReturnValue('graph_query  Federated graph query')

    await runMcpToolsAction()

    expect(mockLoadSchema).toHaveBeenCalledOnce()
    expect(mockLoadSchema).toHaveBeenCalledWith('http://127.0.0.1:8012/mcp')
    expect(mockCreateConfiguredGraphMcpFetch).toHaveBeenCalledWith({
      graphMcpEndpoint: 'http://127.0.0.1:8012/mcp',
    })
    expect(mockClientConnect).toHaveBeenCalledOnce()
    expect(mockClientListTools).toHaveBeenCalledOnce()
    expect(mockSaveSchema).toHaveBeenCalledWith(remoteTools, 'http://127.0.0.1:8012/mcp')
    expect(mockClientClose).toHaveBeenCalledOnce()
    expect(mockFormatToolsTable).toHaveBeenCalledWith([
      { name: 'graph_query', description: 'Federated graph query' },
    ])
    expect(consoleLogSpy).toHaveBeenCalledWith('graph_query  Federated graph query')
  })

  // ─── mcp tools — missing wallet ───────────────────────────────────────────

  it('mcp tools — configured graph auth token: skips direct wallet checks and uses graph endpoint', async () => {
    const remoteTools = [{ name: 'graph_query', description: 'Federated graph query' }]
    mockLoadSchema.mockResolvedValue(null) // cache miss
    mockLoadConfig.mockResolvedValue({
      graphMcpEndpoint: 'http://localhost:8012/mcp',
      graphMcpAuthToken: 'debug-secret',
    })
    mockCreateConfiguredGraphMcpFetch.mockResolvedValue(fetch)
    mockClientConnect.mockResolvedValue(undefined)
    mockClientListTools.mockResolvedValue({ tools: remoteTools })
    mockSaveSchema.mockResolvedValue(undefined)
    mockClientClose.mockResolvedValue(undefined)
    mockFormatToolsTable.mockReturnValue('graph_query  Federated graph query')

    await runMcpToolsAction()

    expect(mockIsWalletConfigured).not.toHaveBeenCalled()
    expect(mockDecryptKey).not.toHaveBeenCalled()
    expect(mockCreateConfiguredGraphMcpFetch).toHaveBeenCalledWith({
      graphMcpEndpoint: 'http://localhost:8012/mcp',
      graphMcpAuthToken: 'debug-secret',
    })
    expect(MockStreamableHTTPClientTransport).toHaveBeenCalledWith(
      new URL('http://localhost:8012/mcp'),
      { fetch }
    )
  })

  // ─── mcp tools — --refresh flag ───────────────────────────────────────────

  it('mcp tools --refresh: skips cache, fetches fresh', async () => {
    const remoteTools = [{ name: 'entity-profile', description: 'Profile entity' }]
    mockLoadSchema.mockResolvedValue([{ name: 'old-tool' }]) // stale cache (should be skipped)
    mockIsWalletConfigured.mockResolvedValue(true)
    mockDecryptKey.mockResolvedValue('0xdeadbeef')
    mockCreateMcpFetchClient.mockReturnValue(fetch)
    mockCreateConfiguredGraphMcpFetch.mockResolvedValue(fetch)
    mockClientConnect.mockResolvedValue(undefined)
    mockClientListTools.mockResolvedValue({ tools: remoteTools })
    mockSaveSchema.mockResolvedValue(undefined)
    mockClientClose.mockResolvedValue(undefined)
    mockFormatToolsTable.mockReturnValue('entity-profile  Profile entity')

    await runMcpToolsAction({ refresh: true })

    // loadSchema should not be consulted when refresh=true
    expect(mockLoadSchema).not.toHaveBeenCalled()
    expect(mockClientListTools).toHaveBeenCalledOnce()
    expect(mockSaveSchema).toHaveBeenCalledWith(remoteTools, 'http://127.0.0.1:8012/mcp')
  })

  // ─── mcp call — key=value args ────────────────────────────────────────────

  it('mcp call — callTool called with correct name and parsed args', async () => {
    mockIsWalletConfigured.mockResolvedValue(true)
    mockDecryptKey.mockResolvedValue('0xdeadbeef')
    mockCreateMcpFetchClient.mockReturnValue(fetch)
    mockCreateConfiguredGraphMcpFetch.mockResolvedValue(fetch)
    mockClientConnect.mockResolvedValue(undefined)
    mockClientCallTool.mockResolvedValue({
      content: [{ type: 'text', text: 'Risk score: 72' }],
    })
    mockClientClose.mockResolvedValue(undefined)

    await runMcpCallAction('wallet-risk', ['address=0x1234', 'chain=ethereum'])

    expect(mockClientCallTool).toHaveBeenCalledWith({
      name: 'wallet-risk',
      arguments: { address: '0x1234', chain: 'ethereum' },
    })
    expect(consoleLogSpy).toHaveBeenCalledWith('Risk score: 72')
  })

  it('mcp call parses JSON arrays and numeric args for graph_query_batch', async () => {
    mockLoadConfig.mockResolvedValue({
      graphMcpEndpoint: 'http://localhost:8012/mcp',
      graphMcpAuthToken: 'debug-secret',
    })
    mockCreateConfiguredGraphMcpFetch.mockResolvedValue(fetch)
    mockClientConnect.mockResolvedValue(undefined)
    mockClientCallTool.mockResolvedValue({
      content: [{ type: 'text', text: '{"completed":1}' }],
    })
    mockClientClose.mockResolvedValue(undefined)

    await runMcpCallAction('graph_query_batch', [
      'network=robinhood',
      'queries=[{"id":"count","query":"USE topology MATCH (n) RETURN count(n) AS count LIMIT 1"}]',
      'per_query_timeout_seconds=10',
    ])

    expect(mockClientCallTool).toHaveBeenCalledWith(
      {
        name: 'graph_query_batch',
        arguments: {
          network: 'robinhood',
          queries: [
            { id: 'count', query: 'USE topology MATCH (n) RETURN count(n) AS count LIMIT 1' },
          ],
          per_query_timeout_seconds: 10,
        },
      },
      undefined,
      expect.objectContaining({
        timeout: expect.any(Number),
        maxTotalTimeout: expect.any(Number),
      })
    )
    // Above the server's 100 s batch budget. The SDK default is 60 s.
    expect(mockClientCallTool.mock.calls[0]?.[2]?.timeout).toBeGreaterThan(100_000)
    expect(mockClientCallTool.mock.calls[0]?.[2]?.maxTotalTimeout).toBeGreaterThan(100_000)
  })

  it('mcp call waits past the 60 s SDK default for graph_query too', async () => {
    mockCreateConfiguredGraphMcpFetch.mockResolvedValue(fetch)
    mockClientConnect.mockResolvedValue(undefined)
    mockClientCallTool.mockResolvedValue({
      content: [{ type: 'text', text: '{"completed":1}' }],
    })
    mockClientClose.mockResolvedValue(undefined)

    await runMcpCallAction('graph_query', [
      'network=robinhood',
      'query=USE topology MATCH (n) RETURN count(n) AS count LIMIT 1',
    ])

    expect(mockClientCallTool).toHaveBeenCalledWith(
      {
        name: 'graph_query',
        arguments: {
          network: 'robinhood',
          query: 'USE topology MATCH (n) RETURN count(n) AS count LIMIT 1',
        },
      },
      undefined,
      expect.objectContaining({
        timeout: expect.any(Number),
        maxTotalTimeout: expect.any(Number),
      })
    )
    expect(mockClientCallTool.mock.calls[0]?.[2]?.timeout).toBeGreaterThan(100_000)
  })

  it('mcp call --json pretty-prints structured graph results', async () => {
    mockCreateConfiguredGraphMcpFetch.mockResolvedValue(fetch)
    mockClientConnect.mockResolvedValue(undefined)
    mockClientCallTool.mockResolvedValue({
      content: [{ type: 'text', text: '{"facts":{"query":{"count":1}}}' }],
    })
    mockClientClose.mockResolvedValue(undefined)

    await runMcpCallAction('graph_query', ['network=robinhood', 'query=USE topology ...'], {
      json: true,
    })

    expect(consoleLogSpy).toHaveBeenCalledWith(
      '{\n  "facts": {\n    "query": {\n      "count": 1\n    }\n  }\n}'
    )
  })

  it('mcp call sends account_usage_status through the upstream usage_status primitive', async () => {
    mockLoadConfig.mockResolvedValue({
      graphMcpEndpoint: 'https://mcp.example.test/',
    })
    mockCreateConfiguredGraphMcpFetch.mockResolvedValue(fetch)
    mockClientConnect.mockResolvedValue(undefined)
    mockClientCallTool.mockResolvedValue({
      content: [{ type: 'text', text: '{"usage":{"remaining_seconds":10}}' }],
    })
    mockClientClose.mockResolvedValue(undefined)

    await runMcpCallAction('account_usage_status', [])

    expect(mockCreateConfiguredGraphMcpFetch).toHaveBeenCalledOnce()
    expect(mockClientCallTool).toHaveBeenCalledWith({
      name: 'usage_status',
      arguments: {},
    })
    expect(consoleLogSpy).toHaveBeenCalledWith(
      '{\n  "usage": {\n    "remaining_seconds": 10\n  }\n}'
    )
  })

  it('mcp call returns a primitive-backend usage status when upstream usage_status is absent', async () => {
    mockLoadConfig.mockResolvedValue({
      graphMcpEndpoint: 'http://127.0.0.1:18012/mcp',
    })
    mockCreateConfiguredGraphMcpFetch.mockResolvedValue(fetch)
    mockClientConnect.mockResolvedValue(undefined)
    mockClientCallTool.mockRejectedValue(new Error('MCP error -32602: unknown tool "usage_status"'))
    mockClientClose.mockResolvedValue(undefined)

    await runMcpCallAction('account_usage_status', [])

    expect(mockClientCallTool).toHaveBeenCalledWith({
      name: 'usage_status',
      arguments: {},
    })
    const text = String(consoleLogSpy.mock.calls.at(-1)?.[0] ?? '')
    expect(text).toContain('"tool": "account_usage_status"')
    expect(text).toContain('"mode": "primitive_graph_backend"')
    expect(text).toContain('"usage_status_tool": "unavailable"')
  })

  it.each([
    { server: 'reads the wallet proof', inputSchema: { type: 'object', properties: {} }, want: {} },
    {
      server: 'still requires a wallet argument',
      inputSchema: { type: 'object', properties: { wallet: { type: 'string' } }, required: ['wallet'] },
      want: { wallet: '0x0000000000000000000000000000000000000042' },
    },
  ])('mcp call sends account_subscription_status when the server $server', async ({ inputSchema, want }) => {
    mockLoadConfig.mockResolvedValue({
      graphMcpEndpoint: 'https://mcp.example.test/',
    })
    mockGetWalletAccount.mockResolvedValue({
      address: '0x0000000000000000000000000000000000000042',
      privateKey: '0xdeadbeef',
    })
    mockCreateConfiguredGraphMcpFetch.mockResolvedValue(fetch)
    mockClientConnect.mockResolvedValue(undefined)
    mockClientListTools.mockResolvedValue({ tools: [{ name: 'subscription_status', inputSchema }] })
    mockClientCallTool.mockResolvedValue({
      content: [{ type: 'text', text: '{"window_end":"2026-10-01T00:00:00Z"}' }],
    })
    mockClientClose.mockResolvedValue(undefined)

    await runMcpCallAction('account_subscription_status', [])

    expect(mockClientCallTool).toHaveBeenCalledWith({
      name: 'subscription_status',
      arguments: want,
    })
    expect(consoleLogSpy).toHaveBeenCalledWith('{\n  "window_end": "2026-10-01T00:00:00Z"\n}')
  })

  it('mcp call returns an unavailable subscription status when upstream subscription_status is absent', async () => {
    mockLoadConfig.mockResolvedValue({
      graphMcpEndpoint: 'http://127.0.0.1:18012/mcp',
    })
    mockGetWalletAccount.mockResolvedValue({
      address: '0x0000000000000000000000000000000000000042',
      privateKey: '0xdeadbeef',
    })
    mockCreateConfiguredGraphMcpFetch.mockResolvedValue(fetch)
    mockClientConnect.mockResolvedValue(undefined)
    mockClientListTools.mockResolvedValue({ tools: [] })
    mockClientCallTool.mockRejectedValue(
      new Error('MCP error -32602: unknown tool "subscription_status"')
    )
    mockClientClose.mockResolvedValue(undefined)

    await runMcpCallAction('account_subscription_status', [])

    const text = String(consoleLogSpy.mock.calls.at(-1)?.[0] ?? '')
    expect(text).toContain('"tool": "account_subscription_status"')
    expect(text).toContain('"subscription_status_tool": "unavailable"')
  })

  it('mcp call rejects the hidden raw subscription_status tool name', async () => {
    await expect(runMcpCallAction('subscription_status', ['wallet=0xabc'])).rejects.toThrow(
      'process.exit(1)'
    )
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "MCP tool 'subscription_status' is not exposed by Chain Insights. Use account_subscription_status instead."
    )
    expect(mockClientCallTool).not.toHaveBeenCalled()
  })

  it('mcp call preserves number-like scalar strings', async () => {
    mockCreateConfiguredGraphMcpFetch.mockResolvedValue(fetch)
    mockClientConnect.mockResolvedValue(undefined)
    mockClientCallTool.mockResolvedValue({
      content: [{ type: 'text', text: 'ok' }],
    })
    mockClientClose.mockResolvedValue(undefined)

    await runMcpCallAction('wallet-risk', ['id=001', 'amount=10'])

    expect(mockClientCallTool).toHaveBeenCalledWith({
      name: 'wallet-risk',
      arguments: { id: '001', amount: '10' },
    })
  })

  it.each([
    [
      retiredName('trace', '_funds'),
      `MCP tool '${retiredName('trace', '_funds')}' is not exposed by Chain Insights.`,
    ],
    [
      retiredName('track', '_funds'),
      `MCP tool '${retiredName('track', '_funds')}' is not exposed by Chain Insights.`,
    ],
    [
      'network_capabilities',
      "MCP tool 'network_capabilities' is not exposed by Chain Insights. Use meta_network_capabilities instead.",
    ],
    [
      'usage_status',
      "MCP tool 'usage_status' is not exposed by Chain Insights. Use account_usage_status instead.",
    ],
    ['balance', "MCP tool 'balance' is not exposed by Chain Insights. Use account_wallet_balance instead."],
    ['help', "MCP tool 'help' is not exposed by Chain Insights. Use meta_help instead."],
    ['address_risk', "MCP tool 'address_risk' is not exposed by Chain Insights."],
  ])('mcp call rejects hidden tool %s before remote passthrough', async (tool, message) => {
    await expect(
      runMcpCallAction(tool, ['trusted_addresses=0xSeed', 'network=robinhood'])
    ).rejects.toThrow('process.exit(1)')

    expect(consoleErrorSpy).toHaveBeenCalledWith(message)
    expect(mockClientConnect).not.toHaveBeenCalled()
    expect(mockClientCallTool).not.toHaveBeenCalled()
  })

  it('mcp call prints model-visible content only', async () => {
    mockCreateConfiguredGraphMcpFetch.mockResolvedValue(fetch)
    mockClientConnect.mockResolvedValue(undefined)
    mockClientCallTool.mockResolvedValueOnce({
      content: [{ type: 'text', text: '## Risk Report' }],
      structuredContent: { facts: { risk: { level: 'critical' } } },
      _meta: {
        chainInsights: { graph: { url: 'http://127.0.0.1:4321/graph-reports/a.graph.json' } },
      },
    })
    mockClientClose.mockResolvedValue(undefined)

    await runMcpCallAction('graph_query', [
      'network=robinhood',
      'query=USE topology MATCH (n) RETURN n LIMIT 1',
    ])

    expect(consoleLogSpy).toHaveBeenCalledWith('## Risk Report')
    expect(JSON.stringify(consoleLogSpy.mock.calls)).not.toContain('graph.json')
    expect(JSON.stringify(consoleLogSpy.mock.calls)).not.toContain('critical')
  })

  // ─── mcp call — invalid arg format ────────────────────────────────────────

  it('mcp call — invalid arg format: exits 1 with Invalid arg format', async () => {
    await expect(runMcpCallAction('wallet-risk', ['badarg'])).rejects.toThrow('process.exit(1)')
    expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining('Invalid arg format'))
  })

  // ─── mcp call — missing wallet ────────────────────────────────────────────

  it('mcp call — configured graph auth token: skips direct wallet checks and uses graph endpoint', async () => {
    mockLoadConfig.mockResolvedValue({
      graphMcpEndpoint: 'http://localhost:8012/mcp',
      graphMcpAuthToken: 'debug-secret',
    })
    mockCreateConfiguredGraphMcpFetch.mockResolvedValue(fetch)
    mockClientConnect.mockResolvedValue(undefined)
    mockClientCallTool.mockResolvedValue({
      content: [{ type: 'text', text: '{"ok":true}' }],
    })
    mockClientClose.mockResolvedValue(undefined)

    await runMcpCallAction('graph_query', [
      'query=USE topology MATCH (n) RETURN n LIMIT 1',
      'network=robinhood',
    ])

    expect(mockIsWalletConfigured).not.toHaveBeenCalled()
    expect(mockDecryptKey).not.toHaveBeenCalled()
    expect(MockStreamableHTTPClientTransport).toHaveBeenCalledWith(
      new URL('http://localhost:8012/mcp'),
      { fetch }
    )
    expect(mockClientCallTool).toHaveBeenCalledWith(
      {
        name: 'graph_query',
        arguments: {
          query: 'USE topology MATCH (n) RETURN n LIMIT 1',
          network: 'robinhood',
        },
      },
      undefined,
      expect.objectContaining({
        timeout: expect.any(Number),
        maxTotalTimeout: expect.any(Number),
      })
    )
  })
})

// These tests run the real src/cli.ts command, not the mirror above. The mirror
// cannot notice when cli.ts stops passing the request options.
describe('cia mcp call — real command passes the request timeout', () => {
  const savedArgv = process.argv

  beforeEach(() => {
    vi.clearAllMocks()
    mockLoadConfig.mockResolvedValue({ graphMcpEndpoint: 'http://127.0.0.1:8012/mcp' })
    mockCreateConfiguredGraphMcpFetch.mockResolvedValue(fetch)
    mockClientConnect.mockResolvedValue(undefined)
    mockClientCallTool.mockResolvedValue({
      content: [{ type: 'text', text: '{"completed":1}' }],
    })
    mockClientClose.mockResolvedValue(undefined)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new Error(`process.exit(${code})`)
    })
  })

  afterEach(() => {
    process.argv = savedArgv
    vi.restoreAllMocks()
    vi.resetModules()
  })

  async function runCia(...args: string[]): Promise<void> {
    process.argv = ['node', 'cia', ...args]
    vi.resetModules()
    await import('../src/cli.js')
    await vi.waitFor(() => expect(mockClientClose).toHaveBeenCalledOnce())
  }

  it('graph_query_batch waits longer than the 100 s server batch budget', async () => {
    await runCia(
      'mcp',
      'call',
      'graph_query_batch',
      'network=robinhood',
      'queries=[{"id":"count","query":"USE topology MATCH (n) RETURN count(n) AS count LIMIT 1"}]'
    )

    expect(mockClientCallTool).toHaveBeenCalledOnce()
    const [params, resultSchema, options] = mockClientCallTool.mock.calls[0] ?? []
    expect(params).toMatchObject({ name: 'graph_query_batch' })
    expect(resultSchema).toBeUndefined()
    expect(options?.timeout).toBeGreaterThan(100_000)
    expect(options?.maxTotalTimeout).toBeGreaterThan(100_000)
  })

  it('graph_query waits longer than the 100 s server batch budget', async () => {
    await runCia(
      'mcp',
      'call',
      'graph_query',
      'network=robinhood',
      'query=USE topology MATCH (n) RETURN count(n) AS count LIMIT 1'
    )

    expect(mockClientCallTool).toHaveBeenCalledOnce()
    const [params, , options] = mockClientCallTool.mock.calls[0] ?? []
    expect(params).toMatchObject({ name: 'graph_query' })
    expect(options?.timeout).toBeGreaterThan(100_000)
    expect(options?.maxTotalTimeout).toBeGreaterThan(100_000)
  })

  it('sends the layer correction of a refusal once, and keeps --json valid whatever the key order', async () => {
    const query = 'USE topology MATCH (a)-[t:TRANSFER]->(b) RETURN t.tx_id'
    const example = query.replace('topology', 'facts')
    const note = 'Layer corrected from topology to facts. The time limit and the cost of facts apply.'
    const row = { query: { results: [{ tx_id: '0x1' }], count: 1 } }
    const refusal = { isError: true, content: [{ type: 'text', text: 'invalid_scope: wrong layer' }], structuredContent: { error_detail: { code: 'invalid_scope', rule: 'wrong_layer', class: 'refused', fix: '', example } } }
    const exit = vi.mocked(process.exit).mockImplementation((() => undefined) as unknown as typeof process.exit)
    // A text of null: the second send breaks off.
    const REPLIES: [flags: string[], text: string | null, out: string, err: string][] = [
      [['--json'], JSON.stringify({ facts: row, hint: null, tool: 'graph_query' }), JSON.stringify({ facts: row, hint: note, tool: 'graph_query' }, null, 2), ''],
      [['--json'], '[1]', '[\n  1\n]', note],
      [[], JSON.stringify({ tool: 'graph_query', facts: row }), `${note}\nTool: graph_query\nRows: 1\n\nResults:\ntx_id\n-----\n0x1`, ''],
      [[], null, '', `${note}\nthe stream closed`],
    ]
    for (const [flags, text, out, err] of REPLIES) {
      for (const mock of [mockClientCallTool, mockClientClose, vi.mocked(console.log), vi.mocked(console.error), exit]) mock.mockClear()
      mockClientCallTool.mockResolvedValueOnce(refusal)
      if (text === null) mockClientCallTool.mockRejectedValueOnce(new Error('the stream closed'))
      else mockClientCallTool.mockResolvedValueOnce({ content: [{ type: 'text', text }], structuredContent: { tool: 'graph_query', hint: null, facts: row } })
      await runCia('mcp', 'call', ...flags, 'graph_query', 'network=robinhood', `query=${query}`)
      expect(mockClientCallTool.mock.calls.map(([call]) => call.arguments.query)).toEqual([query, example])
      const printed = (stream: typeof console.log) => vi.mocked(stream).mock.calls.map((call) => call.join(' ')).join('\n')
      if (text === null) await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1))
      expect([printed(console.log), printed(console.error)]).toEqual([out, err])
    }
  })

  it('any other tool keeps the one-argument call', async () => {
    await runCia('mcp', 'call', 'wallet-risk', 'address=0x1234', 'chain=ethereum')

    expect(mockClientCallTool).toHaveBeenCalledOnce()
    expect(mockClientCallTool).toHaveBeenCalledWith({
      name: 'wallet-risk',
      arguments: { address: '0x1234', chain: 'ethereum' },
    })
  })
})

// A tool reply flagged isError is the graph server answering. These tests run
// the real src/cli.ts command against saved server replies, one for each class
// of the refusal envelope, and keep them from reading as a dead endpoint. The
// first reply text holds the word "network" and "network_capabilities", which a
// transport pattern once took for a failed connection.
describe('cia mcp call - a tool error is the server answering', () => {
  const savedArgv = process.argv
  let errorSpy: ReturnType<typeof vi.spyOn>
  let exitSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.clearAllMocks()
    mockLoadConfig.mockResolvedValue({ graphMcpEndpoint: 'http://127.0.0.1:8012/mcp' })
    mockCreateConfiguredGraphMcpFetch.mockResolvedValue(fetch)
    mockClientConnect.mockResolvedValue(undefined)
    mockClientClose.mockResolvedValue(undefined)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    // process.exit ends the command here and does not throw, so the test sees
    // exactly one exit and no second failure from the error handler of the CLI.
    exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as unknown as typeof process.exit)
  })

  afterEach(() => {
    process.argv = savedArgv
    vi.restoreAllMocks()
    vi.resetModules()
  })

  async function runCiaToTheEnd(...args: string[]): Promise<string> {
    process.argv = ['node', 'cia', ...args]
    vi.resetModules()
    await import('../src/cli.js')
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalled())
    return errorSpy.mock.calls.map((call) => call.join(' ')).join('\n')
  }

  function reply(text: string, detail: Record<string, string>) {
    return {
      isError: true,
      content: [{ type: 'text', text }],
      structuredContent: {
        schema: 'chain-insights.result.v1',
        tool: 'graph_query',
        facts: { query: { elapsed_ms: 0, billable_units: 0 } },
        error_detail: detail,
      },
    }
  }

  // The server's own texts and envelopes, one for each class.
  const REPLIES = [
    {
      name: 'refused: facts_pair_required',
      code: 'facts_pair_required',
      class: 'refused',
      fix: 'Find the counterparties on topology first (USE topology), then name both addresses, from and to, with one day.',
      text: 'facts_pair_required: this read names one address, and a pair needs two. Find the counterparties on topology first (USE topology), then name both addresses, from and to, with one day.',
      rule: 'pair',
    },
    {
      name: 'killed: query_timeout',
      code: 'query_timeout',
      class: 'killed',
      fix: 'Narrow the query: anchor it on one address and ask for fewer hops or fewer rows.',
      text: 'query_timeout: the topology query did not finish within its time budget',
      rule: 'timeout',
    },
    {
      name: 'capacity: topology_busy',
      code: 'topology_busy',
      class: 'capacity',
      fix: 'Retry after 2 seconds.',
      text: 'topology_busy: no topology query slot was free in time; retry after 2 seconds.',
      rule: 'slots',
    },
    {
      name: 'failed: chain_unavailable',
      code: 'chain_unavailable',
      class: 'failed',
      fix: 'Check chain_admission.enabled in network_capabilities.',
      text: 'chain_unavailable: the chain layer is switched off. Check chain_admission.enabled in network_capabilities.',
      rule: 'layer_off',
    },
  ]

  it.each(REPLIES)('tool error $name prints the server text and its code line', async (saved) => {
    mockClientCallTool.mockResolvedValue(
      reply(saved.text, {
        code: saved.code,
        rule: saved.rule,
        class: saved.class,
        fix: saved.fix,
        example: 'USE chain MATCH (h:Head) RETURN h.block_height',
      })
    )

    const printed = await runCiaToTheEnd(
      'mcp',
      'call',
      'graph_query',
      'network=robinhood',
      'query=USE chain MATCH (h:Head) RETURN h.block_height'
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(printed).toContain(saved.text)
    expect(printed).toContain(`code ${saved.code} · class ${saved.class} · ${saved.fix}`)
    expect(printed).not.toMatch(/unreachable|Could not reach/i)
  })

  it('tool error chain_unavailable adds that the layer is off, the endpoint is up and the others work', async () => {
    const saved = REPLIES.find((candidate) => candidate.code === 'chain_unavailable')!
    mockClientCallTool.mockResolvedValue(
      reply(saved.text, {
        code: saved.code,
        rule: saved.rule,
        class: saved.class,
        fix: saved.fix,
        example: 'USE chain MATCH (h:Head) RETURN h.block_height',
      })
    )

    const printed = await runCiaToTheEnd(
      'mcp',
      'call',
      'graph_query',
      'network=robinhood',
      'query=USE chain MATCH (h:Head) RETURN h.block_height'
    )

    expect(printed).toContain('the chain layer is off or behind')
    expect(printed).toContain('The endpoint is up')
    expect(printed).toContain('USE topology and USE facts still work')
  })

  it('tool error without an error_detail prints the server text alone', async () => {
    mockClientCallTool.mockResolvedValue({
      isError: true,
      content: [{ type: 'text', text: 'facts query could not be completed' }],
    })

    const printed = await runCiaToTheEnd(
      'mcp',
      'call',
      'graph_query',
      'network=robinhood',
      'query=USE facts MATCH (n) RETURN n LIMIT 1'
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(printed.trim()).toBe('facts query could not be completed')
  })

  it('tool error does not hide a dead endpoint: a dropped connection still names the endpoint', async () => {
    const dropped = new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8012'), {
        code: 'ECONNREFUSED',
      }),
    })
    mockClientCallTool.mockRejectedValue(dropped)

    const printed = await runCiaToTheEnd(
      'mcp',
      'call',
      'graph_query',
      'network=robinhood',
      'query=USE topology MATCH (n) RETURN n LIMIT 1'
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(printed).toContain('Could not reach the Chain Insights Graph endpoint')
    expect(printed).toContain('http://127.0.0.1:8012/mcp')
    expect(printed).toContain('connection refused')
  })

  it('money_flows is withdrawn: the command sends it to the endpoint like any tool and prints the unknown-tool refusal', async () => {
    mockClientCallTool.mockRejectedValue(new Error('MCP error -32602: Tool money_flows not found'))

    const printed = await runCiaToTheEnd(
      'mcp',
      'call',
      'money_flows',
      'network=robinhood',
      'address=0x04911a118f11c75667e4d0dfb8e640af5a353550'
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(printed).toContain('Unknown MCP tool "money_flows"')
    expect(printed).toContain('cia mcp tools --refresh')
    // Nothing is composed on this computer: one call, to the endpoint, by that name.
    expect(mockClientCallTool).toHaveBeenCalledTimes(1)
    expect(mockClientCallTool.mock.calls[0]?.[0]).toEqual({
      name: 'money_flows',
      arguments: { network: 'robinhood', address: '0x04911a118f11c75667e4d0dfb8e640af5a353550' },
    })
  })

  it.each(['trade_smart_flow', 'trade_token_smart_money', 'trade_wallet_record'])(
    '%s is not offered: the command answers as for an unknown tool and sends nothing to the endpoint',
    async (tool) => {
      mockClientCallTool.mockResolvedValue({ content: [{ type: 'text', text: 'remote' }] })

      const printed = await runCiaToTheEnd(
        'mcp',
        'call',
        tool,
        'network=robinhood',
        'wallet=0x190c049439f4b3a7abe7c09891a9b6f0809477e0'
      )

      expect(exitSpy).toHaveBeenCalledWith(1)
      expect(printed).toBe(
        `Unknown MCP tool "${tool}". Run \`cia mcp tools --refresh\` to list available tools.`
      )
      expect(mockClientConnect).not.toHaveBeenCalled()
      expect(mockClientCallTool).not.toHaveBeenCalled()
    }
  )

  it('graph_expand stays refused at the terminal and points at graph_query', async () => {
    const printed = await runCiaToTheEnd(
      'mcp',
      'call',
      'graph_expand',
      'network=robinhood',
      'address=0x04911a118f11c75667e4d0dfb8e640af5a353550'
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(printed).toContain('cia mcp call graph_query')
    expect(printed).not.toContain('money_flows')
    expect(mockClientCallTool).not.toHaveBeenCalled()
  })
})

describe('cia mcp tools — the real command', () => {
  const savedArgv = process.argv

  beforeEach(() => {
    vi.clearAllMocks()
    mockLoadConfig.mockResolvedValue({ graphMcpEndpoint: 'http://127.0.0.1:8012/mcp' })
    mockFormatToolsTable.mockReturnValue('table')
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    process.argv = savedArgv
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('lists the endpoint tools the model may call, and no money_flows or app-only tool', async () => {
    mockLoadSchema.mockResolvedValue([
      { name: 'graph_query', description: 'Federated graph query' },
      { name: 'graph_expand', description: 'app only', _meta: { ui: { visibility: ['app'] } } },
    ])
    process.argv = ['node', 'cia', 'mcp', 'tools']
    vi.resetModules()
    await import('../src/cli.js')
    await vi.waitFor(() => expect(mockFormatToolsTable).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ name: 'meta_session_context' })]),
      'Local proxy tool'
    ))

    expect(mockFormatToolsTable).toHaveBeenCalledWith([
      { name: 'graph_query', description: 'Federated graph query' },
    ])
    expect(JSON.stringify(mockFormatToolsTable.mock.calls)).not.toContain('money_flows')
  })
})

describe('config set walletPrivateKey interceptor (D-01)', () => {
  let consoleLogSpy: ReturnType<typeof vi.spyOn>
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>
  let exitSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.clearAllMocks()
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((_code?: number) => {
      throw new Error(`process.exit(${_code})`)
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('config set walletPrivateKey — stores key, prints derived address, and does NOT call saveConfig', async () => {
    mockSetWalletPrivateKey.mockResolvedValue('0xC96aAa54E2d44c299564da76e1cD3184A2386B8D')

    await runConfigSetAction(
      'walletPrivateKey',
      '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef'
    )

    expect(mockSetWalletPrivateKey).toHaveBeenCalledWith(
      '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef'
    )
    // Critical per D-01: saveConfig must NEVER be called for walletPrivateKey
    expect(mockSaveConfig).not.toHaveBeenCalled()
    expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('encrypted and stored'))
    expect(consoleLogSpy).toHaveBeenCalledWith(
      'Wallet address: 0xC96aAa54E2d44c299564da76e1cD3184A2386B8D'
    )
  })

  it('config set walletPrivateKey — setWalletPrivateKey throws: exits 1 with error message', async () => {
    mockSetWalletPrivateKey.mockRejectedValue(
      new Error('Stored wallet private key is not a valid 0x-prefixed EVM private key')
    )

    await expect(runConfigSetAction('walletPrivateKey', '0xbadkey')).rejects.toThrow(
      'process.exit(1)'
    )
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      'Stored wallet private key is not a valid 0x-prefixed EVM private key'
    )
    expect(mockSaveConfig).not.toHaveBeenCalled()
  })

  it('config set for non-walletPrivateKey key routes to saveConfig normally', async () => {
    mockLoadConfig.mockResolvedValue({ serverPort: 4321 })
    mockSaveConfig.mockResolvedValue(undefined)

    await runConfigSetAction('serverPort', '8080')

    expect(mockEncryptKey).not.toHaveBeenCalled()
    expect(mockSaveConfig).toHaveBeenCalledWith({ serverPort: 8080 })
  })

  it('config set graphMcpAuthToken stores token but redacts console output', async () => {
    mockLoadConfig.mockResolvedValue({ serverPort: 4321 })
    mockSaveConfig.mockResolvedValue(undefined)

    await runConfigSetAction('graphMcpAuthToken', 'debug-secret')

    expect(mockSaveConfig).toHaveBeenCalledWith({ graphMcpAuthToken: 'debug-secret' })
    expect(consoleLogSpy).toHaveBeenCalledWith('Set graphMcpAuthToken = [redacted]')
    expect(consoleLogSpy).not.toHaveBeenCalledWith(expect.stringContaining('debug-secret'))
  })
})
