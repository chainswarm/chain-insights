import { describe, expect, it, vi } from 'vitest'
import { McpToolError } from '../src/mcp/print-result.js'
import {
  PUBLIC_MCP_TOOL_ALLOWED_ARGS,
  PUBLIC_MCP_TOOL_REQUIRED_ARGS,
  assertPublicMcpToolName,
  formatMcpCallError,
  isHiddenRemoteToolName,
  validatePublicMcpToolArguments,
  visibleRemoteTools,
} from '../src/mcp/tool-visibility.js'

it('allows a bridge cutoff for a money trail only', () => {
  const args = { network: 'ethereum', bridge_end: '2025-03-01T00:00:00Z' }
  expect(() => validatePublicMcpToolArguments('aml_money_trail', args)).not.toThrow()
  expect(() => validatePublicMcpToolArguments('aml_exposure', args)).toThrow(/bridge_end/)
})

describe('aml_address_risk is a local tool of the proxy, and address_risk stays hidden', () => {
  it('is no hidden name; the retired remote address_risk still is', () => {
    expect(isHiddenRemoteToolName('aml_address_risk')).toBe(false)
    expect(isHiddenRemoteToolName('address_risk')).toBe(true)
    expect(
      visibleRemoteTools([
        { name: 'address_risk' },
        { name: 'risk_view_pin' },
        { name: 'risk_view_read' },
        { name: 'graph_query' },
        { name: 'graph_query_batch' },
      ]).map((tool) => tool.name)
    ).toEqual(['graph_query', 'graph_query_batch'])
    expect(() => assertPublicMcpToolName('aml_address_risk')).not.toThrow()
    expect(() => assertPublicMcpToolName('address_risk')).toThrow(
      "MCP tool 'address_risk' is not exposed by Chain Insights."
    )
  })

  it('has a public argument contract: network, address, surroundings and result version', () => {
    expect(PUBLIC_MCP_TOOL_REQUIRED_ARGS).not.toHaveProperty('aml_address_risk')
    expect(PUBLIC_MCP_TOOL_ALLOWED_ARGS['aml_address_risk']).toEqual([
      'network',
      'address',
      'surroundings',
      'result_version',
    ])
  })
})

describe('the tools not offered yet are hidden everywhere a tool is listed or called', () => {
  it.each(['trade_smart_flow', 'trade_token_smart_money'])(
    '%s: no remote listing passes it, and a call is refused as an unknown tool',
    (name) => {
      expect(isHiddenRemoteToolName(name)).toBe(true)
      expect(visibleRemoteTools([{ name }, { name: 'graph_query' }]).map((tool) => tool.name)).toEqual([
        'graph_query',
      ])
      expect(() => assertPublicMcpToolName(name)).toThrow(
        `Unknown MCP tool "${name}". Run \`cia mcp tools --refresh\` to list available tools.`
      )
    }
  )

  it('keeps the trade tools that are served', () => {
    for (const name of ['trade_evm_volume_origin', 'trade_bittensor_subnet_activity', 'trade_wallet_record']) {
      expect(isHiddenRemoteToolName(name)).toBe(false)
      expect(() => assertPublicMcpToolName(name)).not.toThrow()
    }
  })
})

describe('MCP CLI error guidance', () => {
  it('admits the session context fields for local validation', () => {
    expect(PUBLIC_MCP_TOOL_ALLOWED_ARGS['meta_session_context']).toEqual([
      'question', 'context', 'plan', 'network', 'model', 'skills', 'turn', 'why',
    ])
  })

  it.each(['MCP error -32602: unknown tool "unknown"', 'Tool unknown not found'])(
    'turns an unknown remote tool error into a catalog-directed message: %s',
    (message) => {
      expect(formatMcpCallError('unknown', new Error(message))).toBe(
        'Unknown MCP tool "unknown". Run `cia mcp tools --refresh` to list available tools.'
      )
    }
  )

  it('preserves non-tool errors', () => {
    expect(formatMcpCallError('graph_query', new Error('Graph endpoint unavailable'))).toBe(
      'Graph endpoint unavailable'
    )
  })

  it('keeps the catalog-directed message for an error reply that names an unknown tool and has no envelope', () => {
    expect(formatMcpCallError('unknown', new McpToolError('Tool unknown not found'))).toBe(
      'Unknown MCP tool "unknown". Run `cia mcp tools --refresh` to list available tools.'
    )
  })

  it('prints a tool error with an envelope as the server text and one code line', () => {
    const err = new McpToolError(
      'facts_busy: no free slot for this read in 2s. Retry after a short wait.',
      {
        code: 'facts_busy',
        class: 'capacity',
        fix: 'Retry after a short wait.',
      }
    )
    expect(formatMcpCallError('graph_query', err)).toBe(
      'facts_busy: no free slot for this read in 2s. Retry after a short wait.\n  code facts_busy · class capacity · Retry after a short wait.'
    )
  })
})

describe('meta_evm_dex_lookup admits the address form through the CLI', () => {
  it('lists address beside name, so `cia mcp call meta_evm_dex_lookup address=0x…` is not refused before the proxy runs', () => {
    expect(PUBLIC_MCP_TOOL_ALLOWED_ARGS['meta_evm_dex_lookup']).toEqual(['network', 'name', 'address', 'pools'])
  })
})

describe('answerUnknownToolsByName: the unknown-tool words over MCP tools/call', () => {
  async function connected(server: import('@modelcontextprotocol/sdk/server/mcp.js').McpServer) {
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const [hostSide, serverSide] = InMemoryTransport.createLinkedPair()
    await server.connect(serverSide)
    const host = new Client({ name: 'host', version: '1' })
    await host.connect(hostSide)
    return host
  }
  type Reply = { isError?: boolean; content: Array<{ type: string; text?: string }> }

  it('leaves a registered tool\'s own error untouched, even in the library\'s words, and answers an unknown name', async () => {
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    const { answerUnknownToolsByName, unknownMcpToolMessage } = await import('../src/mcp/tool-visibility.js')
    const server = new McpServer({ name: 'test', version: '1' })
    server.registerTool('own_text', { description: 'answers an error in the library words' }, async () => ({
      content: [{ type: 'text' as const, text: 'Tool own_text not found' }],
      isError: true,
    }))
    server.registerTool('thrower', { description: 'throws the library words' }, async () => {
      throw new Error('Tool thrower not found')
    })
    const warn = vi.fn()
    expect(answerUnknownToolsByName(server, warn)).toBe(true)
    expect(warn).not.toHaveBeenCalled()
    const host = await connected(server)
    const own = (await host.callTool({ name: 'own_text', arguments: {} })) as Reply
    expect(own).toMatchObject({ isError: true, content: [{ type: 'text', text: 'Tool own_text not found' }] })
    const thrown = (await host.callTool({ name: 'thrower', arguments: {} })) as Reply
    expect(thrown.content[0]?.text).toBe('Tool thrower not found')
    const unknown = (await host.callTool({ name: 'nope', arguments: {} })) as Reply
    expect(unknown).toEqual({ isError: true, content: [{ type: 'text', text: unknownMcpToolMessage('nope') }] })
    await host.close()
  })

  it('writes one warning line and goes on when the library keeps no tools/call handler yet', async () => {
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    const { answerUnknownToolsByName } = await import('../src/mcp/tool-visibility.js')
    const warn = vi.fn()
    // Before any tool is registered the library has no tools/call handler.
    expect(answerUnknownToolsByName(new McpServer({ name: 'test', version: '1' }), warn)).toBe(false)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[0]).toMatch(/^\[chain-insights\] proxy\.unknown_tool_words_off reason=no_tools_call_handler\n$/)
  })

  it('writes one warning line and goes on when the library keeps no handler map', async () => {
    const { answerUnknownToolsByName } = await import('../src/mcp/tool-visibility.js')
    const warn = vi.fn()
    expect(answerUnknownToolsByName({ server: {} }, warn)).toBe(false)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[0]).toMatch(/^\[chain-insights\] proxy\.unknown_tool_words_off reason=no_handler_map\n$/)
  })

  it('writes its warning to stderr by default, never to stdout', async () => {
    const { answerUnknownToolsByName } = await import('../src/mcp/tool-visibility.js')
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      answerUnknownToolsByName({ server: {} })
      expect(stderr).toHaveBeenCalledTimes(1)
      expect(String(stderr.mock.calls[0]?.[0])).toContain('proxy.unknown_tool_words_off')
      expect(stdout).not.toHaveBeenCalled()
    } finally {
      stderr.mockRestore()
      stdout.mockRestore()
    }
  })
})
