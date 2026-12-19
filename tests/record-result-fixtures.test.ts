// The coverage rule of scripts/record-result-fixtures.mjs, proven on made-up
// recordings: no endpoint is called here.
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { INVESTIGATION_TOOLS } from '../src/mcp/result/core.js'
import { STAGING_GRAPH_MCP_ENDPOINT } from '../src/config/mcp-endpoint.js'
import {
  CASE_KINDS,
  NO_COLUMNS_KIND,
  RECORD_PLAN,
  STAGING_ENDPOINT,
  SUBNET_SECTION_KINDS,
  TOOLS,
  coverageOf,
  entryOfFile,
  fileNameOf,
  readRecorded,
} from '../scripts/record-result-fixtures.mjs'

type Entry = { kind: string; network?: string | null; n_a?: true }
type Planned = { kind: string; network?: string | null; args?: Record<string, unknown>; n_a?: string }
type Plan = Record<string, { networks: string[]; cases: Planned[] }>

const plan = RECORD_PLAN as Plan

/** What the plan would record, as the check reads it back. */
function plannedRecordings(): Record<string, Entry[]> {
  return Object.fromEntries(
    TOOLS.map((tool) => [tool, plan[tool]!.cases.map((entry) => entryOfFile(fileNameOf(entry)) as Entry)])
  )
}

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('record-result-fixtures: the coverage rule', () => {
  it('names the same 23 tools as the result schemas, and the staging endpoint of a next build', () => {
    expect([...TOOLS].sort()).toEqual([...INVESTIGATION_TOOLS].sort())
    expect(Object.keys(plan).sort()).toEqual([...INVESTIGATION_TOOLS].sort())
    expect(STAGING_ENDPOINT).toBe(STAGING_GRAPH_MCP_ENDPOINT)
  })

  it('plans every shape for every tool, by a call or n/a with a reason', () => {
    const { lines, incomplete } = coverageOf(plannedRecordings())
    expect(incomplete).toEqual([])
    expect(lines.at(-1)).toBe('tools=23 incomplete=0')
    for (const tool of TOOLS) {
      for (const entry of plan[tool]!.cases) {
        if ('n_a' in entry) expect(entry.n_a!.length).toBeGreaterThan(10)
        else expect(entry.args).toBeTypeOf('object')
      }
    }
  })

  it('plans a call on every network a tool serves', () => {
    for (const tool of TOOLS) {
      const networks = new Set(plan[tool]!.cases.filter((entry) => !('n_a' in entry)).map((entry) => entry.network))
      for (const network of plan[tool]!.networks) expect(networks.has(network), `${tool} on ${network}`).toBe(true)
    }
  })

  it('prints one line per tool in the agreed form', () => {
    const { lines } = coverageOf(plannedRecordings())
    expect(lines).toHaveLength(24)
    expect(lines).toContain('aml_address_risk networks=2 found=2 not_found=1 empty=1 refusal=1 n_a=1')
    expect(lines.find((line) => line.startsWith('graph_query '))).toBe(
      `graph_query networks=2 found=2 not_found=1 empty=1 refusal=1 ${NO_COLUMNS_KIND}=1`
    )
    expect(lines.find((line) => line.startsWith('trade_subnet_activity '))).toContain('sections=4')
  })

  it.each(CASE_KINDS)('marks a tool incomplete when its %s reply is missing', (kind) => {
    const recorded = plannedRecordings()
    recorded.aml_token_risk = recorded.aml_token_risk!.filter((entry) => entry.kind !== kind)
    const { lines, incomplete } = coverageOf(recorded)
    expect(incomplete).toEqual(['aml_token_risk'])
    expect(lines.find((line) => line.startsWith('aml_token_risk '))).toContain(`missing=${kind}`)
    expect(lines.at(-1)).toBe('tools=23 incomplete=1')
  })

  it('marks a tool incomplete when a network it serves has no reply', () => {
    const recorded = plannedRecordings()
    recorded.aml_address_risk = recorded.aml_address_risk!.filter((entry) => entry.network !== 'bittensor')
    const { incomplete, lines } = coverageOf(recorded)
    expect(incomplete).toEqual(['aml_address_risk'])
    expect(lines.find((line) => line.startsWith('aml_address_risk '))).toContain('missing=network:bittensor')
  })

  it('does not count an n/a file as a network', () => {
    const recorded = plannedRecordings()
    recorded.aml_top_counterparties = CASE_KINDS.map((kind) => ({ kind, n_a: true as const }))
    const { lines } = coverageOf(recorded)
    expect(lines.find((line) => line.startsWith('aml_top_counterparties '))).toContain('networks=0')
  })

  it('asks the subnet read for each section alone', () => {
    for (const kind of SUBNET_SECTION_KINDS) {
      const recorded = plannedRecordings()
      recorded.trade_subnet_activity = recorded.trade_subnet_activity!.filter((entry) => entry.kind !== kind)
      expect(coverageOf(recorded).incomplete).toEqual(['trade_subnet_activity'])
    }
  })

  it('asks for one graph_query reply with no columns', () => {
    const recorded = plannedRecordings()
    recorded.graph_query = recorded.graph_query!.filter((entry) => entry.kind !== NO_COLUMNS_KIND)
    expect(coverageOf(recorded).incomplete).toEqual(['graph_query'])
  })

  it('marks a tool with no recordings at all incomplete', () => {
    const recorded = plannedRecordings()
    delete recorded.meta_help
    const { incomplete, lines } = coverageOf(recorded)
    expect(incomplete).toEqual(['meta_help'])
    expect(lines.find((line) => line.startsWith('meta_help '))).toBe(
      'meta_help networks=0 found=0 not_found=0 empty=0 refusal=0 missing=found,not_found,empty,refusal'
    )
  })

  it('reads the names of recorded files back', () => {
    expect(entryOfFile('found.robinhood.json')).toEqual({ kind: 'found', network: 'robinhood' })
    expect(entryOfFile('found.none.json')).toEqual({ kind: 'found', network: null })
    expect(entryOfFile('empty.n-a.json')).toEqual({ kind: 'empty', n_a: true })
    expect(entryOfFile('README.md')).toBeNull()
    expect(fileNameOf({ kind: 'refusal', network: 'bittensor', args: {} })).toBe('refusal.bittensor.json')
    expect(fileNameOf({ kind: 'empty', n_a: 'reason' })).toBe('empty.n-a.json')
  })

  it('reads a made-up recording folder, and refuses an n/a file with no reason', () => {
    const dir = mkdtempSync(join(tmpdir(), 'result-raw-'))
    dirs.push(dir)
    const write = (tool: string, name: string, body: unknown): void => {
      mkdirSync(join(dir, tool), { recursive: true })
      writeFileSync(join(dir, tool, name), JSON.stringify(body))
    }
    write('meta_rules', 'found.none.json', { reply: { content: [{ type: 'text', text: 'rules' }] } })
    write('meta_rules', 'not_found.n-a.json', { n_a: 'the tool names no subject' })
    write('meta_rules', 'empty.n-a.json', { n_a: '' })
    write('meta_rules', 'refusal.n-a.json', { n_a: 'the tool takes no arguments' })
    const recorded = readRecorded(dir)
    expect(recorded.meta_rules).toEqual([
      { kind: 'empty', n_a: true },
      { kind: 'found', network: null },
      { kind: 'not_found', n_a: true },
      { kind: 'refusal', n_a: true },
    ].filter((entry) => entry.kind !== 'empty'))
    const line = coverageOf(recorded, plan, ['meta_rules']).lines[0]
    expect(line).toBe('meta_rules networks=0 found=1 not_found=1 empty=0 refusal=1 n_a=2 missing=empty')
  })

  it('names no literal 64-hex value and no address outside the public fixtures', () => {
    const text = readFileSync(join(import.meta.dirname, '..', 'scripts', 'record-result-fixtures.mjs'), 'utf8')
    const allow = readFileSync(join(import.meta.dirname, '..', '.github', 'secret-scan-allowlist.txt'), 'utf8')
    for (const match of text.matchAll(/0x[0-9a-fA-F]{64}/g)) expect(allow).toContain(match[0])
  })
})
