// The recording rules of scripts/record-result-fixtures.mjs: what a recorded
// file must hold to count for its case, which n/a stands, and how the script
// waits. No endpoint is called here.
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { INVESTIGATION_TOOLS } from '../src/mcp/result/core.js'
import { lacksColumns, rawOutcome } from '../src/mcp/result/raw-outcome.js'
import { STAGING_GRAPH_MCP_ENDPOINT } from '../src/config/mcp-endpoint.js'
import {
  ARGUMENTS_FILE,
  CASE_KINDS,
  MAX_ATTEMPTS,
  MAX_WAIT_MS,
  NO_COLUMNS_KIND,
  N_A_REASONS,
  OWN_REFUSAL_KIND,
  PAUSE_MS,
  RAW_DIR,
  RECORD_PLAN,
  STAGING_ENDPOINT,
  SUBNET_SECTION_KINDS,
  TOOLS,
  coverageOf,
  dexGuardVerdict,
  entryOfFile,
  fileNameOf,
  keeps,
  naHolds,
  newerThanBuild,
  outcomeName,
  readDeclaredArguments,
  readRecorded,
  retryWaitMs,
} from '../scripts/record-result-fixtures.mjs'

type Entry = { kind: string; network?: string | null; outcome?: string; noColumns?: boolean; n_a?: string }
type Planned = { kind: string; network?: string | null; args?: Record<string, unknown>; n_a?: string; none?: string }
type Plan = Record<string, { networks: string[]; cases: Planned[] }>
type Declared = Record<string, { properties: string[] }>

const plan = RECORD_PLAN as Plan
const root = join(import.meta.dirname, '..')
const judge = { rawOutcome, lacksColumns }
const declared = readDeclaredArguments(join(root, RAW_DIR)) as Declared

/**
 * What the plan would record if every call answered its case. A `refusal`
 * call is the SDK's check where the plan also holds a `refusal_own`, and the
 * tool's own refusal otherwise.
 */
function plannedRecordings(): Record<string, Entry[]> {
  return Object.fromEntries(
    TOOLS.map((tool) => {
      const ownPlanned = plan[tool]!.cases.some((entry) => entry.kind === OWN_REFUSAL_KIND)
      const outcomeOf = (kind: string): string =>
        kind === NO_COLUMNS_KIND ? 'found' : kind === 'refusal' && !ownPlanned ? OWN_REFUSAL_KIND : kind
      return [
        tool,
        plan[tool]!.cases
          .filter((entry) => !('none' in entry))
          .map((entry) =>
            'n_a' in entry
              ? { kind: entry.kind, n_a: entry.n_a }
              : { kind: entry.kind, network: entry.network ?? null, outcome: outcomeOf(entry.kind), noColumns: true }
          ),
      ]
    })
  )
}

const RATE_REPLY = {
  content: [
    {
      type: 'text',
      text: 'The address risk read failed: MCP call failed: Streamable HTTP error: Error POSTing to endpoint: {"error":"too many requests from this address; retry after 54 seconds"}\n This is not "no risk": send the same call again once.',
    },
  ],
  isError: true,
}

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('record-result-fixtures: a reply counts only for the case its content is', () => {
  it('names the same 24 tools as the result schemas, and the staging endpoint of a next build', () => {
    expect([...TOOLS].sort()).toEqual([...INVESTIGATION_TOOLS].sort())
    expect(Object.keys(plan).sort()).toEqual([...INVESTIGATION_TOOLS].sort())
    expect(STAGING_ENDPOINT).toBe(STAGING_GRAPH_MCP_ENDPOINT)
  })

  it('never keeps a rate limit, a timeout or a payment refusal as any case', () => {
    expect(rawOutcome('aml_address_risk', RATE_REPLY)).toMatchObject({ case: 'failed', code: 'rate_limited' })
    const timeout = { content: [{ type: 'text', text: 'The smart money read failed: MCP call failed: MCP error -32001: Request timed out' }], isError: true }
    expect(rawOutcome('trade_smart_flow', timeout)).toMatchObject({ case: 'failed', code: 'timeout' })
    const spent = { content: [{ type: 'text', text: 'The free allowance is spent.' }], structuredContent: { code: 'free_tier_spent' }, isError: true }
    expect(rawOutcome('graph_query', spent)).toMatchObject({ case: 'failed', code: 'free_tier_spent' })
    const behind = { content: [{ type: 'text', text: 'The deployer screen read failed: Query execution failed: family_behind: the money family is 9975786 blocks behind' }], isError: true }
    expect(rawOutcome('aml_evm_deployer_screen', behind)).toMatchObject({ case: 'failed', code: 'family_behind' })
    for (const kind of [...CASE_KINDS, NO_COLUMNS_KIND]) {
      for (const reply of [RATE_REPLY, timeout, spent, behind]) {
        const verdict = rawOutcome('aml_address_risk', reply)
        expect(keeps(kind, outcomeName(verdict))).toBe(false)
      }
    }
  })

  it('fails a success reply that quotes the rate limit where cia writes what it could not read, never for a row', () => {
    const reply = { structuredContent: { matched: { dex: 'aero' }, notes: ['graph reads failed: too many requests from this address'] }, isError: false }
    expect(rawOutcome('meta_evm_dex_lookup', reply)).toMatchObject({ case: 'failed', code: 'rate_limited' })
    const notRead = { structuredContent: { found: true, not_read: [{ part: 'x', code: 'not_served', reason: 'too many requests' }] }, isError: false }
    expect(rawOutcome('aml_address_risk', notRead)).toMatchObject({ case: 'failed', code: 'rate_limited' })
    const row = { structuredContent: { rows: [{ token_name: 'Too Many Requests Coin' }] }, isError: false }
    expect(rawOutcome('trade_smart_flow', row).case).toBe('found')
  })

  it('tells the SDK input check from the tool\'s own refusal', () => {
    const sdk = { content: [{ type: 'text', text: 'MCP error -32602: Input validation error: Invalid arguments for tool meta_rules: Unrecognized key: "stray"' }], isError: true }
    const own = { content: [{ type: 'text', text: 'invalid_symbol: a symbol holds no double quote, backslash or control character.' }], isError: true }
    expect(outcomeName(rawOutcome('meta_rules', sdk))).toBe('refusal')
    expect(outcomeName(rawOutcome('meta_evm_token_lookup', own))).toBe(OWN_REFUSAL_KIND)
    expect(keeps('refusal', 'refusal')).toBe(true)
    expect(keeps('refusal', OWN_REFUSAL_KIND)).toBe(true)
    expect(keeps(OWN_REFUSAL_KIND, 'refusal')).toBe(false)
    expect(keeps(OWN_REFUSAL_KIND, OWN_REFUSAL_KIND)).toBe(true)
  })

  it('never counts a decode of source_unavailable for any case: it is a failed inner read', () => {
    const unavailable = { structuredContent: { outcome: 'source_unavailable', movements: [], swaps: [] }, isError: false }
    const verdict = rawOutcome('dex_evm_decode_transaction', unavailable)
    expect(verdict).toMatchObject({ case: 'failed', code: 'upstream_failed' })
    for (const kind of [...CASE_KINDS, OWN_REFUSAL_KIND]) expect(keeps(kind, outcomeName(verdict))).toBe(false)
  })

  it('lets the decoder be called only when its own decode of the source names no report candidate', () => {
    const decodeOf = (result: Record<string, unknown>, candidates: unknown[]) => ({ decodeDexSource: () => ({ result, candidates }) })
    const moved = { outcome: 'no_matching_decoder', movements: [{ asset: 'native' }], swaps: [] }
    const still = { outcome: 'no_matching_decoder', movements: [], swaps: [] }
    const request = { network: 'robinhood', tx_hash: '0x', expected_block_hash: undefined }
    expect(dexGuardVerdict(decodeOf(moved, []), request, {}, 'found').ok).toBe(true)
    expect(dexGuardVerdict(decodeOf(moved, [{ contract: '0x' }]), request, {}, 'found')).toMatchObject({ ok: false, why: expect.stringContaining('write') })
    expect(dexGuardVerdict(decodeOf(still, []), request, {}, 'found').ok).toBe(false)
    expect(dexGuardVerdict(decodeOf(still, []), request, {}, 'empty').ok).toBe(true)
    expect(dexGuardVerdict(decodeOf(moved, []), request, {}, 'empty').ok).toBe(false)
    expect(dexGuardVerdict(decodeOf({ ...still, outcome: 'source_unavailable' }, []), request, {}, 'empty').ok).toBe(false)
    const broken = { decodeDexSource: () => { throw new Error('Source pin mismatch') } }
    expect(dexGuardVerdict(broken, request, {}, 'found').ok).toBe(false)
  })

  it('counts a refusal only when the tool refused the arguments, and a normal reply never as a refusal', () => {
    const refusal = { content: [{ type: 'text', text: 'invalid_address: address must be 0x plus 40 hex characters' }], isError: true }
    expect(rawOutcome('meta_evm_dex_lookup', refusal).case).toBe('refusal')
    const schemaReply = { structuredContent: { layers: { topology: { labels: ['Address'] } } }, isError: false }
    expect(rawOutcome('meta_schema', schemaReply).case).toBe('found')
  })

  it('reads found, not found and empty from the content of each tool', () => {
    const sc = (structuredContent: Record<string, unknown>) => ({ structuredContent, isError: false })
    expect(rawOutcome('aml_address_risk', sc({ found: false })).case).toBe('not_found')
    expect(rawOutcome('aml_address_risk', sc({ found: true })).case).toBe('found')
    expect(rawOutcome('graph_query', sc({ facts: { query: { results: [] } } })).case).toBe('empty')
    expect(rawOutcome('meta_evm_token_lookup', sc({ candidates: [], match_count: 0 })).case).toBe('not_found')
    expect(rawOutcome('meta_evm_token_lookup', sc({ candidates: [], match_count: null, offset: 100000 })).case).toBe('empty')
    expect(rawOutcome('dex_evm_decode_transaction', sc({ outcome: 'no_matching_decoder', movements: [{}], swaps: [] })).case).toBe('found')
    expect(rawOutcome('dex_evm_decode_transaction', sc({ outcome: 'no_matching_decoder', movements: [], swaps: [] })).case).toBe('empty')
    expect(rawOutcome('trade_evm_volume_origin', sc({ token: null })).case).toBe('not_found')
    const noSubnet = { content: [{ type: 'text', text: 'No active registration matched. Check the subnet number or spelling.' }], isError: true }
    expect(rawOutcome('trade_bittensor_subnet_activity', noSubnet).case).toBe('not_found')
  })
})

describe('record-result-fixtures: the coverage rule', () => {
  it('plans every shape for every tool: a call, an n/a whose reason holds, or no call with why', () => {
    for (const tool of TOOLS) {
      for (const entry of plan[tool]!.cases) {
        if ('n_a' in entry) expect(naHolds(tool, entry.kind, entry.n_a, declared), `${tool} ${entry.kind}`).toBe(true)
        else if ('none' in entry) expect(entry.none!.length).toBeGreaterThan(20)
        else expect(entry.args).toBeTypeOf('object')
      }
    }
  })

  it('completes when every planned call answers its case', () => {
    const recorded = plannedRecordings()
    const none = TOOLS.filter((tool) => plan[tool]!.cases.some((entry) => 'none' in entry))
    const { incomplete } = coverageOf(recorded, declared)
    expect(incomplete).toEqual(none)
  })

  it('counts a file whose content is another case as wrong, never as its name', () => {
    const recorded = plannedRecordings()
    recorded.aml_evm_token_risk = recorded.aml_evm_token_risk!.map((entry) => (entry.kind === 'found' ? { ...entry, outcome: 'failed_rate_limited' } : entry))
    const line = coverageOf(recorded, declared).lines.find((item) => item.startsWith('aml_evm_token_risk '))
    expect(line).toContain('found=0')
    expect(line).toContain('wrong=found:failed_rate_limited')
    expect(line).toContain('missing=found')
  })

  it('stands an n/a only on a reason that holds on the declared arguments', () => {
    expect(naHolds('meta_rules', 'empty', 'no_arguments', declared)).toBe(true)
    expect(naHolds('aml_address_risk', 'not_found', 'no_subject_argument', declared)).toBe(false)
    expect(naHolds('aml_address_risk', 'empty', 'no_arguments', declared)).toBe(false)
    expect(naHolds('meta_rules', 'refusal', 'no_arguments', declared)).toBe(false)
    expect(naHolds('meta_rules', OWN_REFUSAL_KIND, 'no_arguments', declared)).toBe(true)
    expect(naHolds('meta_evm_token_lookup', OWN_REFUSAL_KIND, 'no_arguments', declared)).toBe(false)
    expect(naHolds('meta_rules', 'empty', 'it never happens', declared)).toBe(false)
    expect(naHolds('trade_bittensor_subnet_activity', 'section_wallets', 'no_section_argument', { trade_bittensor_subnet_activity: { properties: ['network', 'subnet', 'parts'] } })).toBe(false)
    const recorded = plannedRecordings()
    recorded.aml_top_counterparties = [...recorded.aml_top_counterparties!, { kind: 'not_found', n_a: 'no_subject_argument' }]
    const line = coverageOf(recorded, declared).lines.find((item) => item.startsWith('aml_top_counterparties '))
    expect(line).toContain('n_a_unverified=not_found')
  })

  it('knows the declared arguments of every tool, and the subnet read declares no section argument', () => {
    expect(Object.keys(declared).sort()).toEqual([...INVESTIGATION_TOOLS].sort())
    expect(declared.trade_bittensor_subnet_activity!.properties).toEqual(['network', 'subnet', 'hours', 'end_timestamp'])
    for (const kind of SUBNET_SECTION_KINDS) expect(naHolds('trade_bittensor_subnet_activity', kind, 'no_section_argument', declared)).toBe(true)
    expect(Object.keys(N_A_REASONS).sort()).toEqual(['no_arguments', 'no_section_argument', 'no_subject_argument'])
  })

  it('marks a tool incomplete when its only refusal is the SDK input check', () => {
    const recorded = plannedRecordings()
    recorded.meta_evm_token_lookup = recorded.meta_evm_token_lookup!.filter((entry) => entry.kind !== OWN_REFUSAL_KIND)
    const line = coverageOf(recorded, declared).lines.find((item) => item.startsWith('meta_evm_token_lookup '))
    expect(line).toContain('refusal=1 refusal_own=0')
    expect(line).toContain('missing=refusal_own')
  })

  it('marks a tool incomplete when a network it serves has no kept reply', () => {
    const recorded = plannedRecordings()
    recorded.aml_address_risk = recorded.aml_address_risk!.filter((entry) => entry.network !== 'bittensor')
    const line = coverageOf(recorded, declared).lines.find((item) => item.startsWith('aml_address_risk '))
    expect(line).toContain('missing=network:bittensor')
  })

  it('asks for one graph_query reply with no columns, by its content', () => {
    const recorded = plannedRecordings()
    recorded.graph_query = recorded.graph_query!.map((entry) => (entry.kind === NO_COLUMNS_KIND ? { ...entry, noColumns: false } : entry))
    expect(coverageOf(recorded, declared).incomplete).toContain('graph_query')
  })

  it('prints one line per tool and the total', () => {
    const { lines } = coverageOf(plannedRecordings(), declared)
    expect(lines).toHaveLength(25)
    expect(lines.find((line) => line.startsWith('meta_evm_token_lookup '))).toBe(
      'meta_evm_token_lookup networks=1 found=1 not_found=1 empty=1 refusal=1 refusal_own=1 n_a=0'
    )
  })

  it('judges a recording folder by content, file by file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'result-raw-'))
    dirs.push(dir)
    const write = (tool: string, name: string, body: unknown): void => {
      mkdirSync(join(dir, tool), { recursive: true })
      writeFileSync(join(dir, tool, name), JSON.stringify(body))
    }
    write('aml_evm_token_risk', 'found.robinhood.json', { reply: RATE_REPLY })
    write('aml_evm_token_risk', 'not_found.robinhood.json', { reply: { structuredContent: { found: false }, isError: false } })
    write('meta_rules', 'empty.n-a.json', { n_a: { because: 'no_arguments' } })
    const recorded = readRecorded(dir, judge)
    expect(recorded.aml_evm_token_risk).toEqual([
      { kind: 'found', network: 'robinhood', outcome: 'failed_rate_limited', noColumns: false },
      { kind: 'not_found', network: 'robinhood', outcome: 'not_found', noColumns: false },
    ])
    expect(recorded.meta_rules).toEqual([{ kind: 'empty', n_a: 'no_arguments' }])
  })

  it('reads the names of recorded files back', () => {
    expect(entryOfFile('found.robinhood.json')).toEqual({ kind: 'found', network: 'robinhood' })
    expect(entryOfFile('found.none.json')).toEqual({ kind: 'found', network: null })
    expect(entryOfFile('empty.n-a.json')).toEqual({ kind: 'empty', n_a: true })
    expect(entryOfFile(ARGUMENTS_FILE)).toBeNull()
    expect(fileNameOf({ kind: 'refusal', network: 'bittensor', args: {} })).toBe('refusal.bittensor.json')
    expect(fileNameOf({ kind: 'empty', n_a: 'no_arguments' })).toBe('empty.n-a.json')
    expect(fileNameOf({ kind: 'empty', none: 'why' })).toBeNull()
  })
})

describe('record-result-fixtures: the build it calls', () => {
  it('refuses to record when a source file is newer than the build, or no build exists', () => {
    const dir = mkdtempSync(join(tmpdir(), 'result-build-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'src', 'mcp'), { recursive: true })
    mkdirSync(join(dir, 'dist'))
    writeFileSync(join(dir, 'src', 'mcp', 'dex-transaction.ts'), '')
    expect(newerThanBuild(dir)).toBe(join('dist', 'mcp-proxy.cjs'))
    writeFileSync(join(dir, 'dist', 'mcp-proxy.cjs'), '')
    const old = new Date('2026-01-01T00:00:00Z')
    utimesSync(join(dir, 'src', 'mcp', 'dex-transaction.ts'), old, old)
    expect(newerThanBuild(dir)).toBeNull()
    const later = new Date(Date.now() + 60_000)
    utimesSync(join(dir, 'src', 'mcp', 'dex-transaction.ts'), later, later)
    expect(newerThanBuild(dir)).toBe(join('src', 'mcp', 'dex-transaction.ts'))
  })
})

describe('record-result-fixtures: pacing', () => {
  it('pauses between calls, and retries a rate limit after the wait the server asks, a bounded number of times', () => {
    expect(PAUSE_MS).toBeGreaterThanOrEqual(5_000)
    expect(retryWaitMs('rate_limited', 'retry after 54 seconds', 1)).toBe(56_000)
    expect(retryWaitMs('rate_limited', 'no wait named', 1)).toBe(15_000)
    expect(retryWaitMs('rate_limited', 'no wait named', 3)).toBe(60_000)
    expect(retryWaitMs('rate_limited', 'retry after 900 seconds', 2)).toBe(MAX_WAIT_MS)
    expect(retryWaitMs('rate_limited', 'retry after 1 seconds', MAX_ATTEMPTS)).toBeNull()
    expect(retryWaitMs('invalid_argument', '', 1)).toBeNull()
    expect(retryWaitMs('free_tier_spent', '', 1)).toBeNull()
  })

  it('names no literal 64-hex value outside the allow list, and no address outside the public files', () => {
    const text = readFileSync(join(root, 'scripts', 'record-result-fixtures.mjs'), 'utf8')
    const allow = readFileSync(join(root, '.github', 'secret-scan-allowlist.txt'), 'utf8')
    for (const match of text.matchAll(/0x[0-9a-fA-F]{64}/g)) expect(allow).toContain(match[0])
    // Each 0x address the script calls with stands in a public file of the repository first.
    const publicFiles = (dir: string): string[] =>
      readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && /\.(md|json|ts)$/.test(entry.name))
        .map((entry) => join(entry.parentPath, entry.name))
        .filter((file) => !file.endsWith('record-result-fixtures.test.ts'))
    const corpus = [...publicFiles('docs'), ...publicFiles('tests')].map((file) => readFileSync(file, 'utf8')).join('\n')
    const addresses = [...new Set([...text.matchAll(/'(0x[0-9a-f]{40})'/g)].map((match) => match[1]!))]
    expect(addresses.length).toBeGreaterThan(3)
    expect(addresses.filter((address) => !corpus.includes(address))).toEqual([])
  })
})
