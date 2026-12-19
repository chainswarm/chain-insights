// The published coverage file, eval-coverage/coverage.json, ships in the npm
// package and is never stale: it equals the count of this tree, at the
// version package.json names, and it holds only the tools the package offers.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { describe, expect, it } from 'vitest'
import { buildInventory, count } from '../src/eval-coverage/count.js'
import {
  PUBLISHED_COVERAGE_FILE,
  PUBLISHED_COVERAGE_SCHEMA_FILE,
  REWRITE_COMMAND,
  publishedJsonSchemaText,
  publishedOf,
  renderPublished,
} from '../src/eval-coverage/published.js'
import { readTree } from '../src/eval-coverage/tree.js'
import { isAccountTool } from '../src/mcp/tool-names.js'
import { NOT_OFFERED_TOOLS } from '../src/mcp/result/core.js'
import { smallTree } from './support/eval-coverage-tree.js'

const root = join(import.meta.dirname, '..')
type Json = Record<string, unknown>
const read = (path: string) => readFileSync(join(root, path), 'utf8')
const packageVersion = () => (JSON.parse(read('package.json')) as { version: string }).version
const shipped = () => JSON.parse(read(PUBLISHED_COVERAGE_FILE)) as Json & { tools: Json[] }

describe(PUBLISHED_COVERAGE_FILE, () => {
  it('equals the count of this tree, byte for byte', async () => {
    const parts = await readTree(root)
    const coverage = count(buildInventory(parts), parts.cases, parts.skills, parts.recorded, parts)
    const fresh = renderPublished(publishedOf(coverage, packageVersion()))
    expect(read(PUBLISHED_COVERAGE_FILE), `${PUBLISHED_COVERAGE_FILE} is stale: run ${REWRITE_COMMAND}`).toBe(fresh)
  })

  it('names the version of package.json', () => {
    expect(shipped().version, `the version differs from package.json: run ${REWRITE_COMMAND}`).toBe(packageVersion())
  })

  it('holds only the investigation tools the package offers', () => {
    const tools = shipped().tools.map((row) => row.tool as string)
    expect(tools.length).toBeGreaterThan(0)
    expect(tools).toEqual([...tools].sort())
    for (const tool of tools) {
      expect(isAccountTool(tool), tool).toBe(false)
      expect(NOT_OFFERED_TOOLS as readonly string[], tool).not.toContain(tool)
    }
  })

  it('ships in the npm package', () => {
    const packed = JSON.parse(
      execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    ) as Array<{ files: Array<{ path: string }> }>
    const paths = packed[0]!.files.map((file) => file.path)
    expect(paths).toContain(PUBLISHED_COVERAGE_FILE)
    expect(paths).toContain(PUBLISHED_COVERAGE_SCHEMA_FILE)
    expect(paths).not.toContain('eval-coverage/checkpoint.json')
  })
})

describe(PUBLISHED_COVERAGE_SCHEMA_FILE, () => {
  const ajv = new Ajv2020({ strict: true, allErrors: true })
  const check = ajv.compile(JSON.parse(read(PUBLISHED_COVERAGE_SCHEMA_FILE)) as Json)

  it('equals what the code writes today, byte for byte (rewrite with npm run schemas:write)', () => {
    expect(read(PUBLISHED_COVERAGE_SCHEMA_FILE)).toBe(publishedJsonSchemaText())
  })

  it('accepts the shipped file', () => {
    expect(check(shipped()), JSON.stringify(check.errors)).toBe(true)
  })

  it.each([
    ['a field outside the format', (d: Json & { tools: Json[] }) => ({ ...d, cases: [] })],
    ['a row with its case list', (d: Json & { tools: Json[] }) => ({ ...d, tools: [{ ...d.tools[0], cases: [] }] })],
    ['a negative proof', (d: Json & { tools: Json[] }) => ({ ...d, tools: [{ ...d.tools[0], proof: -1 }] })],
    ['a row without proof', (d: Json & { tools: Json[] }) => ({ ...d, tools: [{ tool: 'graph_query' }] })],
    ['another schema', (d: Json & { tools: Json[] }) => ({ ...d, schema: 'eval-coverage.coverage.v1' })],
    ['a version that is not semver', (d: Json & { tools: Json[] }) => ({ ...d, version: 'latest' })],
  ])('refuses %s', (_name, change) => {
    expect(check(change(shipped()))).toBe(false)
  })
})

describe('npm run eval:coverage -- count', () => {
  it('writes the published file beside the tables, and --check fails when the version moves', async () => {
    const { run } = await import('../src/eval-coverage/cli.js')
    const { root: tree, put } = smallTree()
    const lines: string[] = []
    const execute = (...args: string[]) => run([...args, '--tree', tree], (line) => lines.push(line))
    expect(await execute('count')).toBe(0)
    const file = join(tree, PUBLISHED_COVERAGE_FILE)
    const written = JSON.parse(readFileSync(file, 'utf8')) as Json & { tools: Json[] }
    expect(written).toMatchObject({ schema: 'eval-coverage.coverage.v2', version: '1.0.0', eval_cases: 1 })
    expect(written.tools.map((row) => row.tool)).toEqual([
      'graph_query',
      'graph_query_batch',
      'meta_evm_dex_lookup',
      'meta_help',
    ])
    expect(Object.keys(written.tools[0]!)).toEqual([
      'tool',
      'proof',
      'calls',
      'reads',
      'plans',
      'evm',
      'bittensor',
      'named_only',
      'skills',
      'door_of',
    ])
    expect(await execute('count', '--check')).toBe(0)
    put('package.json', { version: '1.0.1' })
    expect(await execute('count', '--check')).toBe(1)
    expect(lines.at(-1)).toBe('changed_files=1')
    expect(await execute('count')).toBe(0)
    expect(JSON.parse(readFileSync(file, 'utf8')).version).toBe('1.0.1')
  })
})
