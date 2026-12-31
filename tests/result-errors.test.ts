import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ErrorDetailSchema } from '../src/mcp/result/core.js'
import {
  LOCAL_ERROR_CODES,
  SERVER_REFUSAL_CODES,
  errorFromServer,
  outputInvalid,
  readToolText,
  type TextPattern,
} from '../src/mcp/result/errors.js'
import { PAYMENT_NEXT_STEPS } from '../src/mcp/client.js'
import { FREE_TIER_SHARING_NOTICE } from '../src/mcp/free-tier-notice.js'
import { globalLimitText } from '../src/mcp/usage-status.js'
import { isCauseTemplate, sourceErrorTexts, withCause } from './helpers/tool-error-texts.js'

const root = join(import.meta.dirname, '..')
const RAW = join(root, 'tests', 'fixtures', 'result-v2', 'raw')

/** The catch-all rules: a text a tool makes today never reads to one of them. */
const CATCH_ALL: readonly TextPattern[] = ['unknown_text', 'unknown_server_code']

function codeOf(text: string): string {
  const reading = readToolText(text)
  return reading.kind === 'error' ? reading.detail.code : 'not_found'
}

const RATE_TEXT =
  'MCP call failed: Streamable HTTP error: Error POSTing to endpoint: {"error":"too many requests from this address; retry after 54 seconds"}\n'

describe('readToolText: each text to its code, whatever wraps it', () => {
  it.each([
    // The cause inside the wrappers of the 16 tool files.
    ['The address risk read failed: ' + RATE_TEXT + ' This is not "no risk": send the same call again once.', 'rate_limited', 'requests_per_address', 'capacity'],
    ['Streamable HTTP error: Error POSTing to endpoint: {"error":"too many requests from this address; retry after 53 seconds"}', 'rate_limited', 'requests_per_address', 'capacity'],
    ['The smart money read failed: MCP call failed: MCP error -32001: Request timed out', 'timeout', 'request_timeout', 'killed'],
    ['The volume read failed: family_behind: the money family is 120000 blocks behind This is not "no volume".', 'family_behind', '', 'refused'],
    ['family_behind: the money family is 120000 blocks behind', 'family_behind', '', 'refused'],
    ['graph_query_failed: Too many requests from this address; retry after 4 seconds', 'rate_limited', 'requests_per_address', 'capacity'],
    ['The token risk read failed: read failed: query_timeout after 20 s This is not "no risk".', 'query_timeout', '', 'killed'],
    ['invalid_scope: query must begin with exactly one of `USE topology`, `USE facts` or `USE chain`', 'invalid_scope', '', 'refused'],
    ['Give a name or an address, not both.', 'invalid_argument', 'name_or_address', 'refused'],
    ['MCP error -32602: Input validation error: Invalid arguments for tool meta_evm_token_lookup: Too small: expected number to be >=0 at offset', 'invalid_argument', 'offset', 'refused'],
    ['MCP error -32602: Input validation error: Invalid arguments for tool dex_evm_decode_transaction: Invalid string: must match pattern /^0x[0-9a-f]{64}$/i at tx_hash', 'invalid_argument', 'tx_hash', 'refused'],
    // The texts of design.md "The error object".
    ['invalid_address: address must be 0x plus 40 hex characters', 'invalid_argument', 'address', 'refused'],
    ['invalid_tx_hash: No movement matches all supplied roles, dates and coordinates.', 'invalid_argument', 'tx_hash', 'refused'],
    ['invalid_tx_hash: tx_hash is required: 0x plus 64 hex characters, a mined transaction.', 'invalid_argument', 'tx_hash', 'refused'],
    ['invalid_arguments: pass either name or address', 'invalid_argument', 'arguments', 'refused'],
    ['Missing required argument: query', 'invalid_argument', 'query', 'refused'],
    ['invalid_network: "x" is not a network identifier', 'invalid_network', 'network', 'refused'],
    ['invalid_remote_network: remote_network is a chain name', 'invalid_network', 'remote_network', 'refused'],
    ['network_not_covered: the registry holds no entry for this network', 'invalid_network', 'network', 'refused'],
    ['Payment required for graph_query. This tool costs USDC on Base via x402 micropayments.', 'payment_required', 'payment', 'refused'],
    ['MCP call failed: The operation was aborted due to timeout', 'timeout', 'request_timeout', 'killed'],
    ['Chain Insights Graph is not connected at http://127.0.0.1:8012/mcp. Restart the Chain Insights MCP proxy after the endpoint is reachable.', 'graph_unreachable', 'endpoint', 'failed'],
    ['No address risk read was sent: Chain Insights Graph is not connected at http://127.0.0.1:8012/mcp. There is no answer yet.', 'graph_unreachable', 'endpoint', 'failed'],
    ['MCP call failed: fetch failed', 'graph_unreachable', 'endpoint', 'failed'],
    ['Network capabilities failed: bad gateway', 'upstream_failed', 'network_capabilities', 'failed'],
    ['The bridge read failed: unexpected end of JSON This is not an answer.', 'upstream_failed', 'bridge', 'failed'],
    ['No address risk read was sent: the address card dictionary did not load (ENOENT).', 'upstream_failed', 'card_dictionary', 'failed'],
    ['graph_query_failed: the graph endpoint answered without chain-insights.result.v1 rows', 'upstream_failed', 'graph_query', 'failed'],
    ['aml_address_risk was not run: Chain Insights Graph is limiting requests from this address. Wait 30 seconds, then send the same request once.', 'rate_limited', 'requests_per_address', 'capacity'],
  ])('%s', (text, code, rule, errorClass) => {
    const reading = readToolText(text)
    expect(reading.kind).toBe('error')
    if (reading.kind !== 'error') return
    expect(reading.detail).toMatchObject({ code, rule, class: errorClass })
    expect(ErrorDetailSchema.safeParse(reading.detail).success).toBe(true)
    expect(reading.detail.fix.length).toBeGreaterThan(0)
    expect(CATCH_ALL).not.toContain(reading.pattern)
  })

  // Every text the payment client and the proxy answer a payment with (src/mcp/client.ts
  // describePaymentRequirement and paymentRequiredError, src/mcp/usage-status.ts, src/mcp/proxy.ts
  // remoteCallFailureText), alone and inside a tool's read wrapper: a payment code, class refused,
  // never upstream_failed. The wallet steps stay in the fix.
  const NO_REQUIREMENT = `Payment required — this tool costs USDC on Base via x402 micropayments. ${PAYMENT_NEXT_STEPS}`
  it.each([
    [NO_REQUIREMENT, 'payment_required'],
    [`${NO_REQUIREMENT} ${FREE_TIER_SHARING_NOTICE}`, 'payment_required'],
    [`x402 payment failed: payment_required (scheme=exact network=eip155:8453 amount=1000). ${PAYMENT_NEXT_STEPS}`, 'payment_failed'],
    [
      'x402 payment failed: allowance_required (scheme=upto network=eip155:8453). Run `cia wallet approval` to check your USDC allowance on Base. Changing the allowance costs ETH.',
      'payment_failed',
    ],
    [
      'Local payment wallet matches the MCP payTo address. Configure a separate payer wallet with USDC on Base; do not use the service recipient wallet as the client payment wallet.',
      'payment_failed',
    ],
    [`${globalLimitText('units')} ${NO_REQUIREMENT}`, 'free_tier_spent'],
    [`${globalLimitText('calls')} ${NO_REQUIREMENT}`, 'free_tier_spent'],
    [`${globalLimitText('slots')} ${NO_REQUIREMENT}`, 'free_tier_spent'],
    [
      `The free tier for today is used up: this installation spent 1,250 of 1,250 free units, and the quota resets at midnight UTC. Until then every graph call is paid per call. ${NO_REQUIREMENT}`,
      'free_tier_spent',
    ],
    ['Payment required for graph_query. This tool costs USDC on Base via x402 micropayments. ' + PAYMENT_NEXT_STEPS, 'payment_required'],
    ['MCP call failed: payment required', 'payment_required'],
    // The proxy's own rule (remoteCallFailureText): an HTTP 402 is a payment asked for.
    ['402 payment required', 'payment_required'],
  ])('reads the payment text %s as %s, class refused, alone and inside a read', (text, code) => {
    for (const wrapped of [text, `The address risk read failed: ${text} This is not "no risk".`, `MCP call failed: ${text}`]) {
      const reading = readToolText(wrapped)
      expect(reading.kind).toBe('error')
      if (reading.kind !== 'error') return
      expect(reading.detail, wrapped).toMatchObject({ code, class: 'refused' })
      expect(reading.detail.fix).not.toMatch(/send the same call again|send the same request once/i)
    }
  })

  it('reads 429 as a rate limit only as an HTTP status, never as a bare number', () => {
    expect(codeOf('The smart money read failed: the head is 429 blocks behind')).toBe('upstream_failed')
    expect(codeOf('MCP call failed: Streamable HTTP error: Error POSTing to endpoint (HTTP 429): slow down')).toBe('rate_limited')
    expect(codeOf('MCP call failed: status 429')).toBe('rate_limited')
  })

  it('reads the SDK input check as the caller\'s argument only when it is the outer text, never inside a read of cia', () => {
    const inner = readToolText('The address risk read failed: MCP call failed: MCP error -32602: Invalid params')
    expect(inner).toMatchObject({ kind: 'error', pattern: 'inner_invalid_params', detail: { code: 'upstream_failed', rule: 'address_risk', class: 'failed' } })
    expect(codeOf('MCP error -32602: Input validation error: Invalid arguments for tool meta_rules: Unrecognized key: "stray"')).toBe('invalid_argument')
  })

  it('gives the wait the server asks for in the fix of a rate limit', () => {
    const reading = readToolText(RATE_TEXT)
    expect(reading.kind === 'error' && reading.detail.fix).toBe('Wait 54 seconds, then send the same request once.')
  })

  it('reads a text that says the subject is not there as not found, never as an error', () => {
    expect(readToolText('0x5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed is not in the robinhood topology graph')).toEqual({
      kind: 'not_found',
      pattern: 'not_found',
    })
    expect(readToolText('No active registration matched. Check the subnet number or spelling.').kind).toBe('not_found')
  })

  it('takes the fix of an argument error from the text after its code', () => {
    const reading = readToolText('invalid_address: address must be 0x plus 40 hex characters')
    expect(reading.kind === 'error' && reading.detail.fix).toBe('address must be 0x plus 40 hex characters')
  })

  it('keeps a coded text it does not know as that code with the class unknown, and any other text as the catch-all', () => {
    expect(readToolText('graph_overloaded: wait a while')).toEqual({
      kind: 'error',
      pattern: 'unknown_server_code',
      detail: { code: 'graph_overloaded', rule: '', class: 'unknown', fix: 'wait a while', example: '' },
    })
    expect(readToolText('something new went wrong')).toEqual({
      kind: 'error',
      pattern: 'unknown_text',
      detail: { code: 'upstream_failed', rule: '', class: 'failed', fix: 'something new went wrong', example: '' },
    })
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

describe('every error text the tools make today has its own rule', () => {
  const { texts, expressions } = sourceErrorTexts()

  it('reads every literal error text of the source to a rule, none to the catch-all', () => {
    // A text whose cause is its first part is read with each cause in the next test.
    const caught = texts
      .filter((item) => !(isCauseTemplate(item) && item.raw.startsWith('${')))
      .map((item) => ({ ...item, pattern: readToolText(item.text).pattern }))
      .filter((item) => CATCH_ALL.includes(item.pattern))
      .map((item) => `${item.file}:${item.line} ${item.text}`)
    console.log(`source_error_texts=${texts.length} catch_all=${caught.length}`)
    expect(texts.length).toBeGreaterThan(120)
    expect(caught).toEqual([])
  })

  it('puts the code of the cause, not of the wrapper, on every wrapped failure', () => {
    const causes: ReadonlyArray<readonly [string, string]> = [
      [RATE_TEXT, 'rate_limited'],
      ['MCP call failed: MCP error -32001: Request timed out', 'timeout'],
      ['MCP call failed: Could not reach the Chain Insights Graph endpoint https://example.invalid/ (connection refused).', 'graph_unreachable'],
      ['family_behind: the money family is 120000 blocks behind', 'family_behind'],
      ['facts_busy: the facts layer is busy', 'facts_busy'],
      ['Chain Insights Graph is not connected at https://example.invalid/.', 'graph_unreachable'],
    ]
    const templates = texts.filter(isCauseTemplate)
    const wrong = templates.flatMap((item) =>
      causes
        .map(([cause, code]) => ({ text: withCause(item, cause), code }))
        .filter(({ text, code }) => codeOf(text) !== code)
        .map(({ text, code }) => `${item.file}:${item.line} wants ${code}, reads ${codeOf(text)}: ${text.slice(0, 80)}`)
    )
    expect(templates.length).toBeGreaterThan(30)
    expect(wrong).toEqual([])
  })

  it('knows where every error text that is no literal comes from', () => {
    // Each expression below hands a text on that is collected elsewhere: a
    // DexRegistryError or GraphSchemaError message, an `error:` or `failure:`
    // literal, a `*_TEXT` constant, refusalText (a server code first), the
    // proxy's describeFailure (`MCP call failed: ...`), or `unavailable`
    // (`Chain Insights Graph is not connected at ...`). A new expression is a
    // new source of text: read it, give its texts a rule, then list it here.
    const known = new Set([
      "src/mcp/aml-money-trail.ts: 'invalid_tx_hash: ' + why",
      "src/mcp/trail-case.ts: 'invalid_tx_hash: ' + why",
      'src/mcp/address-risk.ts: err instanceof DexRegistryError ? err.message : `invalid_network: ${(err as Error).message}`',
      'src/mcp/bridge-top-wallets.ts: parsed.error',
      'src/mcp/deployer-screen.ts: err instanceof DexRegistryError ? err.message : `invalid_network: ${(err as Error).message}`',
      'src/mcp/dex-tool.ts: (err as Error).message',
      'src/mcp/dex-tool.ts: err instanceof DexRegistryError ? err.message : `exchange registry unavailable: ${(err as Error).message}`',
      'src/mcp/exchange-deposit-check.ts: err instanceof DexRegistryError ? err.message : `invalid_network: ${(err as Error).message}`',
      'src/mcp/exchange-tool.ts: (err as Error).message',
      'src/mcp/exchange-tool.ts: err instanceof DexRegistryError ? err.message : `exchange lookup unavailable: ${(err as Error).message}`',
      'src/mcp/flows.ts: deps.describeFailure(err)',
      'src/mcp/flows.ts: unavailable',
      'src/mcp/flows.ts: refusalText(answer)',
      'src/mcp/flows.ts: read.error',
      'src/mcp/flows.ts: network.error',
      'src/mcp/flows.ts: BOTH_FORMS_TEXT',
      'src/mcp/flows.ts: from.error',
      'src/mcp/flows.ts: to.error',
      'src/mcp/flows.ts: day.error',
      'src/mcp/flows.ts: limit.error',
      'src/mcp/flows.ts: skip.error',
      'src/mcp/flows.ts: firstDay.error',
      'src/mcp/flows.ts: DETAILS_FORM_TEXT',
      'src/mcp/flows.ts: address.error',
      'src/mcp/flows.ts: inOffset.error',
      'src/mcp/flows.ts: outOffset.error',
      // The throws of the decoder's argument check and of the subnet read: their texts are read at their throw sites.
      'src/mcp/dex-transaction.ts: err instanceof Error ? err.message : String(err)',
      'src/mcp/subnet-activity.ts: error instanceof Error ? error.message : reader.describeFailure(error)',
      'src/mcp/graph-schema.ts: err instanceof GraphSchemaError ? err.message : deps.describeFailure(err)',
      'src/mcp/smart-money.ts: checked.error',
      'src/mcp/token-lookup.ts: err instanceof DexRegistryError ? err.message : `invalid_network: ${(err as Error).message}`',
      'src/mcp/token-risk.ts: err instanceof DexRegistryError ? err.message : `invalid_network: ${(err as Error).message}`',
      'src/mcp/top-counterparties.ts: parsed.error',
      'src/mcp/transaction-risk.ts: err instanceof DexRegistryError ? err.message : `invalid_network: ${(err as Error).message}`',
      'src/mcp/volume-origin.ts: err instanceof DexRegistryError ? err.message : `invalid_network: ${(err as Error).message}`',
      'src/mcp/volume-origin.ts: input.error',
      'src/mcp/volume-origin.ts: parsedAsOf.error',
      'src/mcp/wallet-record.ts: checked.error',
      // failureText: facts_not_served (or facts_no_anchor of an older server) first, else `The wallet record read failed: ...` or `The round trips read failed: ...`, read by its read rule. read.failure is the whole batch's failure, record.failure the record member's when both members failed.
      'src/mcp/wallet-record.ts: record.failure',
      'src/mcp/wallet-record.ts: read.failure',
      // The throws of the trades read's argument check: their texts are read at their throw sites.
      'src/mcp/wallet-trades.ts: error instanceof Error ? error.message : String(error)',
      // failureText: a server code first (facts_no_anchor, not_served), else `The trades read failed: ...`, read by its read rule.
      'src/mcp/wallet-trades.ts: read.failure',
    ])
    const found = new Set(expressions.map((item) => `${item.file}: ${item.expression}`))
    expect([...found].filter((item) => !known.has(item))).toEqual([])
    expect([...known].filter((item) => !found.has(item))).toEqual([])
  })

  it('reads every error text of the recorded replies to a rule, none to the catch-all', () => {
    const read: string[] = []
    const caught: string[] = []
    if (existsSync(RAW)) {
      for (const tool of readdirSync(RAW)) {
        if (!existsSync(join(RAW, tool)) || tool.endsWith('.json')) continue
        for (const name of readdirSync(join(RAW, tool))) {
          const file = JSON.parse(readFileSync(join(RAW, tool, name), 'utf8')) as {
            reply?: { isError?: boolean; content?: Array<{ type?: string; text?: string }>; structuredContent?: { error_detail?: unknown } }
          }
          if (file.reply?.isError !== true) continue
          const text = (file.reply.content ?? []).map((block) => block.text ?? '').join('\n')
          read.push(`${tool}/${name}`)
          // A reply that carries its error object (result.v2, or the server's refusal) is read by its code, never by its text.
          const detail = ErrorDetailSchema.safeParse(file.reply.structuredContent?.error_detail)
          if (detail.success) {
            if (!(detail.data.code in LOCAL_ERROR_CODES) && !(detail.data.code in SERVER_REFUSAL_CODES)) caught.push(`${tool}/${name}: ${detail.data.code}`)
            continue
          }
          if (CATCH_ALL.includes(readToolText(text).pattern)) caught.push(`${tool}/${name}: ${text.slice(0, 80)}`)
        }
      }
    }
    console.log(`recorded_error_texts=${read.length} catch_all=${caught.length}`)
    expect(read.length).toBeGreaterThan(10)
    expect(caught).toEqual([])
  })
})

describe('server refusals pass through', () => {
  const pinned = (JSON.parse(readFileSync(join(root, 'tests/fixtures/server-refusal-codes.json'), 'utf8')) as {
    codes: Array<{ code: string; class: string }>
  }).codes

  it('holds the 43 pinned server codes with their classes', () => {
    expect(pinned).toHaveLength(43)
    expect(SERVER_REFUSAL_CODES).toEqual(Object.fromEntries(pinned.map(({ code, class: c }) => [code, c])))
  })

  it('passes each of the 43 pinned server codes with its own code and class', () => {
    for (const { code, class: errorClass } of pinned) {
      const detail = errorFromServer({ code, rule: 'scope', class: errorClass, fix: 'Start with USE.', example: 'USE topology' })
      expect(detail).toEqual({ code, rule: 'scope', class: errorClass, fix: 'Start with USE.', example: 'USE topology' })
      expect(ErrorDetailSchema.safeParse(detail).success).toBe(true)
      // The same code inside a text keeps its class too.
      const reading = readToolText(`${code}: words`)
      expect(reading.kind === 'error' && reading.detail.class).toBe(errorClass)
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

  it('fills the class of a local or pinned code the server object leaves out', () => {
    expect(errorFromServer({ code: 'free_tier_spent' })).toMatchObject({ code: 'free_tier_spent', class: 'refused', rule: '', fix: '', example: '' })
    expect(errorFromServer({ code: 'payment_failed' })).toMatchObject({ class: 'refused' })
    expect(errorFromServer({ code: 'facts_busy' })).toMatchObject({ class: 'capacity' })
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

  it('writes a code outside the pattern in it, and never loses a refusal that carries a code', () => {
    expect(errorFromServer({ code: 'chain.busy', class: 'capacity' })).toMatchObject({ code: 'chain_busy', class: 'capacity' })
    expect(errorFromServer({ code: 'Has Spaces' })).toMatchObject({ code: 'has_spaces', class: 'unknown' })
    expect(errorFromServer({ code: '42', class: 'failed' })).toMatchObject({ code: 'upstream_failed', class: 'failed' })
    for (const detail of [errorFromServer({ code: 'chain.busy' }), errorFromServer({ code: '---' })]) {
      expect(ErrorDetailSchema.safeParse(detail).success).toBe(true)
    }
  })

  it('gives null for a value that is no refusal', () => {
    expect(errorFromServer(null)).toBeNull()
    expect(errorFromServer({ class: 'refused' })).toBeNull()
    expect(errorFromServer({ code: '' })).toBeNull()
    expect(errorFromServer('invalid_scope')).toBeNull()
  })
})

describe('output_invalid', () => {
  it('names the failing key paths, never a value', () => {
    const detail = outputInvalid('aml_evm_token_risk', ['body.pool_list'])
    expect(detail).toMatchObject({ code: 'output_invalid', class: 'failed', rule: 'body.pool_list' })
    expect(ErrorDetailSchema.safeParse(detail).success).toBe(true)
  })
})
