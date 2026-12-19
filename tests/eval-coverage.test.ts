import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { address, key, call, sample, smallTree } from './support/eval-coverage-tree.js'

const plan = (pattern = 'graph_query', match = 'contains', target = 'last_message') => ({
  type: 'regex',
  pattern,
  match,
  target,
})
async function proof(
  graders: unknown[],
  prompt = 'graph_query',
  tags = ['plan-only'],
  tool = 'graph_query'
) {
  const { proofOf } = await import('../src/eval-coverage/proof.js')
  const { caseSchema, toolSchema } = await import('../src/eval-coverage/types.js')
  return proofOf(
    caseSchema.parse({ ...sample, tags, execution: { prompt }, graders, text: prompt }),
    toolSchema.parse(tool),
    new Set([address(), key()])
  )
}
it('counts calls before reads and plans', async () => {
  expect(await proof([plan(), call('graph_query')], 'The graph_query answer ' + address())).toBe(
    'calls'
  )
  expect(await proof([plan()], '"tool" : "graph_query" ' + key())).toBe('reads')
  expect(await proof([], 'The graph_query answer ' + address())).toBe('reads')
})
it('requires a pasted answer and recorded addresses for a tag', async () => {
  const tags = ['pasted-answer', 'tool:graph_query']
  expect(await proof([], address(), tags)).toBe('reads')
  expect(await proof([], address(), ['plan-only', 'tool:graph_query'])).toBeNull()
  expect(await proof([], 'none', tags)).toBeNull()
  expect(await proof([], 'The graph_query answer ' + address() + ' ' + address('b'))).toBeNull()
})
it('rejects optional and forbidden calls', async () => {
  for (const extra of [{ max: 0 }, { min: 0 }, { tool: 'graph_query' }])
    expect(await proof([{ ...call('graph_query'), ...extra }])).toBeNull()
})
it('requires positive last message matches', async () => {
  for (const grader of [
    plan('graph_query', 'not_contains'),
    plan('graph_query', 'count:0'),
    plan('graph_query', 'contains', 'mock_calls'),
    { type: 'llm', criteria: 'graph_query' },
    { type: 'tool_order', before: 'graph_query', after: 'meta_help' },
  ])
    expect(await proof([grader])).toBeNull()
  expect(await proof([plan('graph_query', 'count:1')])).toBe('plans')
})
it('matches only whole names outside negative groups', async () => {
  for (const pattern of [
    'graph_query_batch',
    'my_graph_query',
    '(?<!graph_query)',
    '(?!a(b)c[)]graph_query)meta_evm_dex_lookup',
    String.raw`(?!a\)graph_query)`,
  ])
    expect(await proof([plan(pattern)])).toBeNull()
  expect(
    await proof(
      [plan('(?!a(b)c[)]graph_query)meta_evm_dex_lookup')],
      'test',
      undefined,
      'meta_evm_dex_lookup'
    )
  ).toBe('plans')
})
it('gives explicit families priority and leaves ambiguous cases out', async () => {
  const { familiesOf } = await import('../src/eval-coverage/proof.js')
  const { caseSchema } = await import('../src/eval-coverage/types.js')
  const family = (text: string, ...tags: string[]) =>
    familiesOf(
      caseSchema.parse({
        ...sample,
        text,
        tags: ['plan-only', ...tags],
        execution: { prompt: text },
      })
    )
  expect(family(address(), 'subnet')).toEqual([])
  expect(family(address(), 'subnet', 'family:bittensor')).toEqual(['bittensor'])
  expect(family('BITTENSOR')).toEqual(['bittensor'])
  expect(family('Robinhood')).toEqual(['evm'])
  expect(family(address() + 'f')).toEqual([])
  expect(family('unknown')).toEqual([])
})
it('counts the tools with no declared output schema and the tools in no tool family', async () => {
  const { root, put } = smallTree()
  const { readTree } = await import('../src/eval-coverage/tree.js')
  const { buildInventory, count } = await import('../src/eval-coverage/count.js')
  put(
    'src/mcp/proxy.ts',
    `export const LOCAL_TOOL_NAMES = new Set(['meta_evm_dex_lookup','meta_help','view'])
 export const APP_ONLY_LOCAL_TOOL_NAMES = new Set(['view'])
 server.registerTool('meta_help', { outputSchema: TOOL_RESULT_SCHEMAS.meta_help })
 server.registerTool(graphTool, { outputSchema: graphTool === 'graph_query' ? TOOL_RESULT_SCHEMAS.graph_query : TOOL_RESULT_SCHEMAS.graph_query_batch })`
  )
  put('src/mcp/result/core.ts', `export const TOOL_FAMILY = {\n  graph_query: 'query',\n  meta_help: 'meta',\n  meta_evm_dex_lookup: 'meta',\n} as const`)
  const parts = await readTree(root)
  const coverage = count(buildInventory(parts), parts.cases, parts.skills, parts.recorded, parts)
  expect(coverage.tools_without_output_schema).toEqual(['meta_evm_dex_lookup'])
  expect(coverage.tools_without_family).toEqual(['graph_query_batch'])
  expect(coverage.counts).toMatchObject({ tools_without_output_schema: 1, tools_without_family: 1 })
})
it('counts no tool of NOT_OFFERED_TOOLS as served, though LOCAL_TOOL_NAMES names it', async () => {
  const { root, put } = smallTree()
  const { readTree } = await import('../src/eval-coverage/tree.js')
  put(
    'src/mcp/proxy.ts',
    `export const LOCAL_TOOL_NAMES = new Set(['meta_evm_dex_lookup','meta_help','trade_wallet_record','view'])
 export const APP_ONLY_LOCAL_TOOL_NAMES = new Set(['view'])`
  )
  put('src/mcp/result/core.ts', `export const NOT_OFFERED_TOOLS = [\n  'trade_wallet_record',\n] as const`)
  const parts = await readTree(root)
  expect([...parts.tools].sort()).toEqual(['graph_query', 'graph_query_batch', 'meta_evm_dex_lookup', 'meta_help'])
})
it('refuses a NOT_OFFERED_TOOLS it cannot read, rather than count those tools as served', async () => {
  const { root, put } = smallTree()
  const { readTree } = await import('../src/eval-coverage/tree.js')
  for (const text of [
    `export const NOT_OFFERED_TOOLS = [...OTHER, 'trade_wallet_record'] as const`,
    `export const NOT_OFFERED_TOOLS = TRADE_RECORD_TOOLS`,
  ]) {
    put('src/mcp/result/core.ts', text)
    await expect(readTree(root)).rejects.toThrow('cannot read NOT_OFFERED_TOOLS in ')
  }
  // A core.ts from before the list has none.
  put('src/mcp/result/core.ts', `export const TOOL_FAMILY = {\n  graph_query: 'query',\n} as const`)
  await expect(readTree(root)).resolves.toBeDefined()
})
it('reads the NOT_OFFERED_TOOLS of this tree: the served tools are the offered ones', async () => {
  const { readTree } = await import('../src/eval-coverage/tree.js')
  const { NOT_OFFERED_TOOLS } = await import('../src/mcp/result/core.js')
  const parts = await readTree(join(import.meta.dirname, '..'))
  for (const tool of NOT_OFFERED_TOOLS) expect(parts.tools, tool).not.toContain(tool)
})
it('separates skill gaps, proof gaps, account tools and two doors', async () => {
  const { root, put, caseFile } = smallTree()
  put(caseFile, { ...sample, graders: [...sample.graders, call('graph_query')] })
  const { readTree } = await import('../src/eval-coverage/tree.js')
  const { buildInventory, count } = await import('../src/eval-coverage/count.js')
  const parts = await readTree(root)
  expect(parts.recorded).toEqual(new Map([['graph_query', new Set([address(), key()])]]))
  const inventory = buildInventory(parts)
  expect(inventory.tools).toEqual([
    'graph_query',
    'graph_query_batch',
    'meta_evm_dex_lookup',
    'meta_help',
  ])
  const coverage = count(inventory, parts.cases, parts.skills, parts.recorded)
  expect(coverage.tools_without_skill).toEqual(['graph_query'])
  expect(coverage.tools_without_proof).toEqual(inventory.tools.slice(1))
  expect(coverage.rows.slice(2).map((row) => row.door_of)).toEqual([
    ['chain-insights-test'],
    ['chain-insights-test'],
  ])
  expect(coverage.rows[0]).toMatchObject({ proof: 1, calls: 1, evm: 1, named_only: 0 })
})
it('writes stable tables and checks changes without writing', async () => {
  const { run } = await import('../src/eval-coverage/cli.js')
  const { root, out, put, caseFile } = smallTree()
  const lines: string[] = []
  const execute = (...args: string[]) => run([...args, '--tree', root], (line) => lines.push(line))
  expect(await execute('inventory')).toBe(0)
  expect(JSON.parse(readFileSync(join(out, 'inventory.json'), 'utf8')).schema).toBe(
    'eval-coverage.inventory.v1'
  )
  expect(lines[0]).toBe(
    'tools=4 account_tools_left_out=5 skills=1 doors=2 skills_without_door=0 families=2 layer_groups=1'
  )
  expect(await execute('count')).toBe(0)
  const file = join(out, 'coverage.json')
  const before = readFileSync(file, 'utf8')
  expect(JSON.parse(before).rows[0]).toMatchObject({ named_only: 1, proof: 0 })
  const time = statSync(file).mtimeMs
  expect(await execute('count')).toBe(0)
  expect(statSync(file).mtimeMs).toBe(time)
  expect(await execute('count', '--check')).toBe(0)
  expect(lines.at(-1)).toBe('changed_files=0')
  put(caseFile, { ...sample, graders: [call('graph_query')] })
  expect(await execute('count', '--check')).toBe(1)
  expect(lines.at(-1)).toBe('changed_files=3')
  expect(readFileSync(file, 'utf8')).toBe(before)
})
it('stops on malformed cases and unknown doors before writing', async () => {
  const { run } = await import('../src/eval-coverage/cli.js')
  const { root, out, put, caseFile, skill } = smallTree()
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    for (const change of [
      { tags: [] },
      { tags: ['tool-call', 'plan-only'] },
      { graders: [{ type: 'contains' }] },
      { execution: {} },
    ]) {
      put(caseFile, { ...sample, ...change })
      expect(await run(['count', '--tree', root], () => {})).toBe(2)
      expect(error).toHaveBeenLastCalledWith(
        expect.stringMatching(/^case is not readable: sample:/)
      )
    }
    put(caseFile, sample)
    put(skill, 'door: unknown')
    expect(await run(['count', '--tree', root], () => {})).toBe(2)
    expect(error).toHaveBeenLastCalledWith(
      'skill door is not a served tool: chain-insights-test unknown'
    )
    expect(existsSync(out)).toBe(false)
  } finally {
    error.mockRestore()
  }
})
it('requires the tool in every top-level alternative', async () => {
  for (const pattern of [
    'DEPLOYED_CONTRACT|meta_evm_dex_lookup',
    'meta_evm_dex_lookup|',
    'meta_evm_dex_lookup|(?!meta_evm_dex_lookup)other',
  ])
    expect(await proof([plan(pattern)], 'test', undefined, 'meta_evm_dex_lookup')).toBeNull()
  for (const pattern of [
    'graph_query first|then graph_query',
    '(a|b)graph_query',
    '[|]graph_query',
    String.raw`a\|graph_query`,
  ])
    expect(await proof([plan(pattern)])).toBe('plans')
})
it('recognizes escaped word boundaries around a tool', async () => {
  expect(await proof([plan(String.raw`\bgraph_query\b`)])).toBe('plans')
})
it('credits graph_query_batch alone for its grader', async () => {
  const graders = [plan('graph_query_batch')]
  expect(await proof(graders, 'test', undefined, 'graph_query_batch')).toBe('plans')
  expect(await proof(graders)).toBeNull()
})
it('counts an unrecorded pasted answer as named only once', async () => {
  const { root, caseFile, put } = smallTree()
  put(caseFile, {
    ...sample,
    tags: ['pasted-answer', 'tool:graph_query'],
    execution: { prompt: '"tool": "graph_query" ' + address('b') },
  })
  const { readTree } = await import('../src/eval-coverage/tree.js')
  const { count, buildInventory } = await import('../src/eval-coverage/count.js')
  const parts = await readTree(root)
  const result = count(buildInventory(parts), parts.cases, parts.skills, parts.recorded)
  expect(result.rows[0]).toMatchObject({ tool: 'graph_query', named_only: 1, proof: 0 })
})
it('checks fixtures by tool and ignores case only for EVM addresses', async () => {
  const { root, caseFile, put } = smallTree()
  const { readTree } = await import('../src/eval-coverage/tree.js')
  const { count, buildInventory } = await import('../src/eval-coverage/count.js')
  put('plugin/evals/mocks/chain-insights/fixtures/meta_help/info.txt', address('B'))
  for (const [value, reads] of [
    [address('b'), 1],
    [address(), 0],
    [key(), 0],
  ] as const) {
    put(caseFile, {
      ...sample,
      tags: ['pasted-answer', 'tool:meta_help'],
      execution: { prompt: value },
    })
    const parts = await readTree(root)
    const result = count(buildInventory(parts), parts.cases, parts.skills, parts.recorded)
    expect(result.rows.find((row) => row.tool === 'meta_help')).toMatchObject({ reads })
  }
  const tags = ['pasted-answer', 'tool:graph_query']
  expect(await proof([], address('A'), tags)).toBe('reads')
  expect(await proof([], key().toLowerCase(), tags)).toBeNull()
})
it('assigns deposit-check fixtures to aml_exchange_deposit_check', async () => {
  const { root, put } = smallTree()
  put(
    'src/mcp/tool-visibility.ts',
    'export const PUBLIC_MCP_TOOL_REQUIRED_ARGS = {aml_exchange_deposit_check: []}'
  )
  put('plugin/evals/mocks/chain-insights/fixtures/deposit-check/info.txt', address('b'))
  const { readTree } = await import('../src/eval-coverage/tree.js')
  const parts = await readTree(root)
  expect(parts.recorded).toEqual(new Map([['aml_exchange_deposit_check', new Set([address('b')])]]))
})
it('reports unreadable tree inputs on one line and exits 2', async () => {
  const { run } = await import('../src/eval-coverage/cli.js')
  const { root, out, put } = smallTree()
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const file = 'src/mcp/families.json'
    for (const change of [() => put(file, {}), () => unlinkSync(join(root, file))]) {
      change()
      error.mockClear()
      expect(await run(['count', '--tree', root], () => {})).toBe(2)
      expect(error).toHaveBeenCalledTimes(1)
      expect(error).toHaveBeenCalledWith('cannot read the tree: ' + join(root, file))
      expect(existsSync(out)).toBe(false)
    }
  } finally {
    error.mockRestore()
  }
})
