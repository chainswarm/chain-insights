import { describe, it, expect, vi, afterEach } from 'vitest'
import { McpToolError, formatMcpTextContent, formatToolReply, printMcpTextContent } from '../src/mcp/print-result.js'
import * as recorded from './helpers/recorded-replies.js'

describe('printMcpTextContent', () => {
  afterEach(() => vi.restoreAllMocks())

  it('prints text content lines on a successful result', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    printMcpTextContent({
      content: [
        { type: 'text', text: 'hello' },
        { type: 'text', text: 'world' },
      ],
    })
    expect(log).toHaveBeenCalledWith('hello')
    expect(log).toHaveBeenCalledWith('world')
  })

  it('renders graph query JSON as a readable result table by default', () => {
    const result = JSON.stringify({
      schema: 'chain-insights.result.v1',
      tool: 'graph_query',
      facts: {
        query: {
          count: 2,
          billable_units: 2,
          elapsed_ms: 7,
          truncated: false,
          results: [
            { address: '0xabc', tx_count: 3 },
            { address: '0xdef', tx_count: 4 },
          ],
        },
      },
      subject: { network: 'robinhood' },
    })

    const formatted = formatMcpTextContent(result, 'graph_query')

    expect(formatted).toContain('Tool: graph_query')
    expect(formatted).toContain('Network: robinhood')
    expect(formatted).toContain('Rows: 2')
    expect(formatted).toContain('Billed units: 2')
    expect(formatted).not.toContain('(by ')

    // A server that prices by work states the bill and the part that set it.
    const byTime = formatMcpTextContent(
      JSON.stringify({
        schema: 'chain-insights.result.v1',
        tool: 'graph_query',
        facts: {
          query: { count: 1, results: [{ total: 26714 }], billable_units: 1, billed_units: 7, billed_by: 'time', elapsed_ms: 63 },
        },
      }),
      'graph_query'
    )
    expect(byTime).toContain('Billed units: 7 (by time)')
    expect(byTime).not.toContain('Billed units: 1')
    expect(formatted).toContain('0xabc')
    expect(formatted).toContain('0xdef')
    expect(formatted).not.toContain('"schema"')
  })

  it('handles sparse graph metadata and tabular values', () => {
    const result = JSON.stringify({
      facts: {
        subject: { network: 'robinhood' },
        query: {
          results: [{ address: null, active: false, metadata: { source: 'test' } }, 'ignored'],
        },
      },
    })

    const formatted = formatMcpTextContent(result)

    expect(formatted).toContain('Tool: MCP result')
    expect(formatted).toContain('Network: robinhood')
    expect(formatted).toContain('Rows: 1')
    expect(formatted).toContain('active')
    expect(formatted).toContain('{"source":"test"}')
  })

  it('renders batch query errors and empty results', () => {
    const result = JSON.stringify({
      facts: {
        queries: [
          null,
          { id: '', results: 'invalid', error: 'partial failure' },
          { count: 0, results: [] },
        ],
      },
    })

    const formatted = formatMcpTextContent(result, 'graph_query_batch')

    expect(formatted).toContain('Tool: graph_query_batch')
    expect(formatted).toContain('Queries: 3')
    expect(formatted).toContain('Error: partial failure')
    expect(formatted).toContain('[query]')
    expect(formatted).toContain('Rows: 0')
    expect(formatted).toContain('Results: none')
  })

  it('preserves plain text and formats non-graph JSON', () => {
    expect(formatMcpTextContent('not json')).toBe('not json')
    expect(formatMcpTextContent('{"ok":true}')).toBe('{\n  "ok": true\n}')
    expect(formatMcpTextContent('true')).toBe('true')
    expect(formatMcpTextContent('null')).toBe('')
  })

  it('pretty-prints JSON when JSON output is requested', () => {
    const result = '{"schema":"chain-insights.result.v1","facts":{"ok":true}}'

    expect(formatMcpTextContent(result, 'graph_query', { json: true })).toBe(
      '{\n  "schema": "chain-insights.result.v1",\n  "facts": {\n    "ok": true\n  }\n}'
    )
  })

  it('throws the joined error text when the result is an error', () => {
    expect(() =>
      printMcpTextContent({
        isError: true,
        content: [{ type: 'text', text: 'query failed: bad syntax' }],
      })
    ).toThrow(/query failed: bad syntax/)
  })

  it('throws a generic message when the error result has no text', () => {
    expect(() => printMcpTextContent({ isError: true, content: [] })).toThrow(/error/i)
  })

  // The graph server answers a refused or killed query as a tool error: the
  // text a plain client reads, and beside it structuredContent.error_detail with
  // the code, the rule, the class, the fix and a working example. The text below
  // is the server's own text for a switched-off chain layer.
  const CHAIN_OFF_TEXT =
    'chain_unavailable: the chain layer is switched off. Check chain_admission.enabled in network_capabilities.'
  const CHAIN_OFF_DETAIL = {
    code: 'chain_unavailable',
    rule: 'layer_off',
    class: 'failed',
    fix: 'Check chain_admission.enabled in network_capabilities.',
    example: 'USE chain MATCH (h:Head) RETURN h.block_height',
  }

  it('throws an McpToolError that keeps the server text and the error_detail of the reply', () => {
    const attempt = (): void =>
      printMcpTextContent({
        isError: true,
        content: [{ type: 'text', text: CHAIN_OFF_TEXT }],
        structuredContent: {
          schema: 'chain-insights.result.v1',
          tool: 'graph_query',
          error_detail: CHAIN_OFF_DETAIL,
        },
      })
    let thrown: unknown
    try {
      attempt()
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(McpToolError)
    expect(thrown).toBeInstanceOf(Error)
    expect((thrown as McpToolError).message).toBe(CHAIN_OFF_TEXT)
    expect((thrown as McpToolError).errorDetail).toEqual(CHAIN_OFF_DETAIL)
  })

  it('throws an McpToolError with no errorDetail when the reply carries none', () => {
    let thrown: unknown
    try {
      printMcpTextContent({
        isError: true,
        content: [{ type: 'text', text: 'query failed: bad syntax' }],
      })
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(McpToolError)
    expect((thrown as McpToolError).message).toBe('query failed: bad syntax')
    expect((thrown as McpToolError).errorDetail).toBeUndefined()
  })

  it('McpToolError ignores an error_detail that is not an object of text fields', () => {
    for (const structuredContent of [
      { error_detail: 'chain_unavailable' },
      { error_detail: ['x'] },
      { error_detail: { code: 7, class: null } },
      { error_detail: {} },
    ]) {
      let thrown: unknown
      try {
        printMcpTextContent({
          isError: true,
          content: [{ type: 'text', text: 'boom' }],
          structuredContent,
        })
      } catch (err) {
        thrown = err
      }
      expect(
        (thrown as McpToolError).errorDetail,
        JSON.stringify(structuredContent)
      ).toBeUndefined()
    }
  })

  it('a successful result with structuredContent is printed and is no McpToolError', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    printMcpTextContent({
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: { error_detail: CHAIN_OFF_DETAIL },
    })
    expect(log).toHaveBeenCalledWith('ok')
  })
})

describe('the shell path carries the twins the proxy writes (#509)', () => {
  afterEach(() => vi.restoreAllMocks())

  const row = { balance: '10003752747799400', nonce: 38, last_seen_timestamp: 1792286196000 }
  const reply = {
    schema: 'chain-insights.result.v1',
    tool: 'graph_query',
    facts: { query: { count: 1, billable_units: 1, elapsed_ms: 5, truncated: false, results: [row] } },
    subject: { network: 'robinhood' },
  }

  it('prints the ETH and UTC twins beside the wei and the milliseconds for a graph_query --json', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    printMcpTextContent({ content: [{ type: 'text', text: JSON.stringify(reply) }] }, { tool: 'graph_query', json: true })
    const printed = JSON.parse(log.mock.calls[0]?.[0] as string) as typeof reply
    expect(printed.facts.query.results[0]).toEqual({
      ...row,
      balance_eth: '0.0100037527477994',
      last_seen_timestamp_utc: '2026-10-18 01:16:36 UTC',
    })
  })

  it('shows the twins in the readable table too, and leaves a non-graph tool alone', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    printMcpTextContent({ content: [{ type: 'text', text: JSON.stringify(reply) }] }, { tool: 'graph_query' })
    expect(log.mock.calls[0]?.[0]).toContain('0.0100037527477994')
    log.mockClear()
    printMcpTextContent({ content: [{ type: 'text', text: JSON.stringify(reply) }] }, { tool: 'meta_rules', json: true })
    expect(log.mock.calls[0]?.[0]).not.toContain('balance_eth')
  })

  it('reads a result that carries structured content and rewrites its text block with it', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    printMcpTextContent(
      { content: [{ type: 'text', text: JSON.stringify(reply) }], structuredContent: reply },
      { tool: 'graph_query_batch', json: true }
    )
    expect(log.mock.calls[0]?.[0]).toContain('"balance_eth": "0.0100037527477994"')
  })
})

describe('a result.v2 reply for a person', () => {
  const { fitRecording, rawRecordings } = recorded
  const replyOf = (file: string) => {
    const rec = rawRecordings().find((item) => item.file === file)
    if (!rec) throw new Error(`no recording ${file}`)
    const fitted = fitRecording(rec)
    if (!fitted.ok) throw new Error(fitted.why)
    return { content: [{ type: 'text', text: JSON.stringify(fitted.reply) }], structuredContent: fitted.reply, isError: fitted.reply.error_detail !== null }
  }

  it('prints an error as one line on stderr: the code, the argument, the cause and the fix', () => {
    const printed = formatToolReply(replyOf('aml_address_risk/refusal.robinhood.json'))
    expect(printed.stream).toBe('stderr')
    expect(printed.failed).toBe(true)
    expect(printed.text.split('\n')).toHaveLength(1)
    expect(printed.text).toMatch(/^invalid_argument \(address\): address is required/)
  })

  it('prints the whole reply as JSON with --json, an error too', () => {
    const error = formatToolReply(replyOf('aml_address_risk/refusal.robinhood.json'), { json: true })
    expect(JSON.parse(error.text)).toMatchObject({ schema: 'chain-insights.result.v2', error_detail: { code: 'invalid_argument' } })
    const good = formatToolReply(replyOf('trade_smart_flow/found.robinhood.json'), { json: true })
    expect(good.stream).toBe('stdout')
    expect(JSON.parse(good.text)).toMatchObject({ tool: 'trade_smart_flow' })
  })

  it.each([
    ['aml_address_risk/found.robinhood.json', [/^Tool: aml_address_risk$/m, /^Network: robinhood$/m, /^Subject: address 0x[0-9a-f]{40}$/m, /^Word: \S+ \(risk, set by \S+\)$/m]],
    ['trade_smart_flow/found.robinhood.json', [/^Tool: trade_smart_flow$/m, /^Rows:$/m, / \| /]],
    ['meta_evm_dex_lookup/found.robinhood.json', [/^Tool: meta_evm_dex_lookup$/m, /^Matched: true$/m, /^Source: /m]],
    ['graph_query/found.robinhood.json', [/^Tool: graph_query$/m, /^Results:$/m]],
    ['graph_query_batch/found.robinhood.json', [/^Tool: graph_query_batch$/m, /^\[[^\]]+\]$/m]],
  ] as const)('prints the facts of %s for a person, no JSON envelope', (file, patterns) => {
    const printed = formatToolReply(replyOf(file))
    expect(printed).toMatchObject({ stream: 'stdout', failed: false })
    for (const pattern of patterns) expect(printed.text).toMatch(pattern)
    expect(printed.text).not.toContain('"schema"')
    expect(printed.text).not.toContain('chain-insights.result.v2')
  })

  it('prints a text tool as its text', () => {
    const printed = formatToolReply({
      content: [{ type: 'text', text: 'Rules.' }],
      structuredContent: { schema: 'chain-insights.result.v2', tool: 'meta_rules', family: 'meta', network: null, found: null, not_read: [], next: [], page: {}, error_detail: null, body: { kind: 'text', text: 'Rules.' } },
    })
    expect(printed.text).toBe('Tool: meta_rules\nRules.')
  })

  it('prints a reply in another format as its text, as before', () => {
    expect(formatToolReply({ content: [{ type: 'text', text: 'plain' }] })).toEqual({ stream: 'stdout', text: 'plain', failed: false })
  })
})
