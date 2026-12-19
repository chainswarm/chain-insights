import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ErrorDetailSchema } from '../src/mcp/result/core.js'
import {
  LOCAL_ERROR_CODES,
  errorFromServer,
  errorFromText,
  outputInvalid,
} from '../src/mcp/result/errors.js'

const root = join(import.meta.dirname, '..')

describe('the error object: each bare-text error to its code and class', () => {
  it.each([
    ['invalid_address: address must be 0x plus 40 hex characters', 'invalid_argument', 'address', 'refused'],
    ['invalid_offset: offset is a whole number from 0', 'invalid_argument', 'offset', 'refused'],
    ['invalid_tx_hash: tx_hash is required: 0x plus 64 hex characters, a mined transaction.', 'invalid_argument', 'tx_hash', 'refused'],
    ['invalid_surroundings: surroundings is true or false.', 'invalid_argument', 'surroundings', 'refused'],
    ['invalid_arguments: pass either name or address', 'invalid_argument', 'arguments', 'refused'],
    ['Missing required argument: query', 'invalid_argument', 'query', 'refused'],
    ['invalid_network: "x" is not a network identifier', 'invalid_network', 'network', 'refused'],
    ['invalid_remote_network: remote_network is a chain name', 'invalid_network', 'remote_network', 'refused'],
    ['network_not_covered: the registry holds no entry for this network', 'invalid_network', 'network', 'refused'],
    ['network_not_served: "x" is not a network this endpoint serves.', 'invalid_network', 'network', 'refused'],
    [
      'Payment required for graph_query. This tool costs USDC on Base via x402 micropayments. Next steps: run `cia wallet ready`.',
      'payment_required',
      'payment',
      'refused',
    ],
    ['MCP call failed: MCP error -32001: Request timed out', 'timeout', 'request_timeout', 'killed'],
    ['MCP call failed: The operation was aborted due to timeout', 'timeout', 'request_timeout', 'killed'],
    [
      'Chain Insights Graph is not connected at http://127.0.0.1:8012/mcp. Restart the Chain Insights MCP proxy after the endpoint is reachable.',
      'graph_unreachable',
      'endpoint',
      'failed',
    ],
    [
      'MCP call failed: Could not reach the Chain Insights Graph endpoint http://127.0.0.1:8012/mcp (connection refused). Check that the endpoint is correct and running.',
      'graph_unreachable',
      'endpoint',
      'failed',
    ],
    ['MCP call failed: fetch failed', 'graph_unreachable', 'endpoint', 'failed'],
    ['MCP call failed: unexpected end of JSON', 'upstream_failed', '', 'failed'],
    ['Network capabilities failed: bad gateway', 'upstream_failed', '', 'failed'],
    ['No address risk read was sent: the card dictionary did not load.', 'upstream_failed', '', 'failed'],
    ['graph_query_failed: the node read failed', 'upstream_failed', '', 'failed'],
    [
      'aml_address_risk was not run: Chain Insights Graph is limiting requests from this address. Wait 30 seconds, then send the same request once.',
      'rate_limited',
      'requests_per_address',
      'capacity',
    ],
  ])('%s', (text, code, rule, errorClass) => {
    const detail = errorFromText(text)
    expect(detail).toMatchObject({ code, rule, class: errorClass })
    expect(ErrorDetailSchema.safeParse(detail).success).toBe(true)
    expect(detail.fix.length).toBeGreaterThan(0)
  })

  it('takes the fix of an argument error from the text after its code', () => {
    expect(errorFromText('invalid_address: address must be 0x plus 40 hex characters').fix)
      .toBe('address must be 0x plus 40 hex characters')
  })

  it('maps an unknown text to upstream_failed and keeps the text as the fix', () => {
    expect(errorFromText('something new went wrong')).toEqual({
      code: 'upstream_failed',
      rule: '',
      class: 'failed',
      fix: 'something new went wrong',
      example: '',
    })
  })

  it('maps every errorResult code the tool files write today to its code, none to the catch-all', () => {
    const dir = join(root, 'src', 'mcp')
    const prefixes = new Set<string>()
    for (const file of readdirSync(dir).filter((name) => name.endsWith('.ts'))) {
      const text = readFileSync(join(dir, file), 'utf8')
      // Each coded text a tool file writes: `errorResult('invalid_x: ...')` and the
      // texts its helpers build for it (`invalid_network: ...`, `network_not_covered: ...`).
      for (const match of text.matchAll(/errorResult\(\s*[`'"]([a-z_]+):|[`'"]((?:invalid|network_not|graph_query)_[a-z_]*): /g)) {
        prefixes.add(match[1] ?? match[2] ?? '')
      }
    }
    // graph_query_failed names a failed graph read: upstream_failed on purpose.
    // Any other prefix that lands in the catch-all is a new error text with no code yet.
    const caught = [...prefixes].filter((prefix) => errorFromText(`${prefix}: words`).code === 'upstream_failed')
    expect(prefixes.size).toBeGreaterThan(20)
    expect(caught).toEqual(['graph_query_failed'])
  })

  it('gives each local code one class', () => {
    expect(LOCAL_ERROR_CODES).toEqual({
      invalid_argument: 'refused',
      invalid_network: 'refused',
      payment_required: 'refused',
      free_tier_spent: 'refused',
      payment_failed: 'refused',
      rate_limited: 'capacity',
      timeout: 'killed',
      graph_unreachable: 'failed',
      upstream_failed: 'failed',
      output_invalid: 'failed',
    })
  })
})

describe('server refusals pass through', () => {
  const pinned = (JSON.parse(readFileSync(join(root, 'tests/fixtures/server-refusal-codes.json'), 'utf8')) as {
    codes: Array<{ code: string; class: string }>
  }).codes

  it('passes each of the 42 pinned server codes with its own code and class', () => {
    expect(pinned).toHaveLength(42)
    for (const { code, class: errorClass } of pinned) {
      const detail = errorFromServer({ code, rule: 'scope', class: errorClass, fix: 'Start with USE.', example: 'USE topology' })
      expect(detail).toEqual({ code, rule: 'scope', class: errorClass, fix: 'Start with USE.', example: 'USE topology' })
      expect(ErrorDetailSchema.safeParse(detail).success).toBe(true)
    }
  })

  it('reads an unknown class as unknown and keeps the server word', () => {
    expect(errorFromServer({ code: 'graph_busy', class: 'throttled', rule: 'queue', fix: 'Wait.', example: '' })).toEqual({
      code: 'graph_busy',
      rule: 'queue',
      class: 'unknown',
      server_word: 'throttled',
      fix: 'Wait.',
      example: '',
    })
  })

  it('fills the class of a local code the server object leaves out: free_tier_spent, payment_failed, rate_limited', () => {
    expect(errorFromServer({ code: 'free_tier_spent' })).toMatchObject({ code: 'free_tier_spent', class: 'refused', rule: '', fix: '', example: '' })
    expect(errorFromServer({ code: 'payment_failed' })).toMatchObject({ class: 'refused' })
    expect(errorFromServer({ code: 'rate_limited', rule: 'requests_per_address', class: 'capacity', fix: 'Wait.', example: '' }))
      .toMatchObject({ class: 'capacity' })
  })

  it('reads the server object loosely: missing texts are empty, extra keys are dropped', () => {
    expect(errorFromServer({ code: 'facts_pair_required', class: 'refused', since: 'next' })).toEqual({
      code: 'facts_pair_required',
      rule: '',
      class: 'refused',
      fix: '',
      example: '',
    })
  })

  it('gives null for a value that is no refusal', () => {
    expect(errorFromServer(null)).toBeNull()
    expect(errorFromServer({ class: 'refused' })).toBeNull()
    expect(errorFromServer({ code: 'Has Spaces' })).toBeNull()
    expect(errorFromServer('invalid_scope')).toBeNull()
  })
})

describe('output_invalid', () => {
  it('names the failing key paths, never a value', () => {
    const detail = outputInvalid('aml_token_risk', ['body.pool_list'])
    expect(detail).toMatchObject({ code: 'output_invalid', class: 'failed', rule: 'body.pool_list' })
    expect(ErrorDetailSchema.safeParse(detail).success).toBe(true)
  })
})
