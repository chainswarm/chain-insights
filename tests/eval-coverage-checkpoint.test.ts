import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { smallTree } from './support/eval-coverage-tree.js'

async function setup() {
  const { run } = await import('../src/eval-coverage/cli.js')
  const { root, put } = smallTree()
  const checkpoint = 'eval-coverage/checkpoint.json'
  const paths = [
    'src/cli.ts',
    'registry/data.json',
    'src/mcp/proxy.ts',
    'package.json',
    'package-lock.json',
    'plugin/.claude-plugin/plugin.json',
    'plugin/.mcp.json',
    'CHANGELOG.md',
    '.github/config',
    checkpoint,
  ]
  const track = (changes: string[] = [], mode = '100644') =>
    put(
      'tracked',
      paths
        .map(
          (path) =>
            mode + ' ' + (changes.includes(path) ? 'b' : 'a').repeat(40) + ' 0\t' + path + '\0'
        )
        .join('')
    )
  const tracked = track()
  function release(version: string) {
    put('package.json', { version })
    put('package-lock.json', { version, packages: { '': { version } } })
    put('plugin/.claude-plugin/plugin.json', { version })
    put('plugin/.mcp.json', {
      mcpServers: { plugin: { args: ['--package=chain-insights@' + version] } },
    })
  }
  release('1.0.0')
  async function execute(command = 'check') {
    const lines: string[] = []
    const code = await run([command, '--tree', root, '--tracked', tracked], (line) =>
      lines.push(line)
    )
    return { code, line: lines.join('\n') }
  }
  const { line } = await execute('digest')
  expect(line).toBe(
    'digest=bc164e2cd584ba369bdb3caaf3b344d3654ee8029c823209bd2562cce5dbfc94 files=7'
  )
  const done = { state: 'done' }
  const steps = {
    inventory: done,
    count: done,
    judge: done,
    close_gaps: done,
    dependents: done,
    checkpoint: done,
  }
  const counts = {
    cases: 1,
    skills: 1,
    tools: 4,
    account_tools_left_out: 5,
    tools_without_proof: 4,
    tools_without_skill: 1,
    tools_without_output_schema: 4,
    tools_without_family: 4,
    cases_without_proof: 1,
    cases_without_family: 0,
  }
  const judged = { rules: 1, covered: 1, uncovered: 0, doubts: 0, unjudged: 0 }
  const save = (change: object = {}) =>
    put(checkpoint, {
      schema: 'eval-coverage.checkpoint.v1',
      digest: line.slice(7, 71),
      steps,
      counts,
      judged,
      ...change,
    })
  return { execute, track, put, save, steps, counts, judged, release, checkpoint, root, tracked }
}
it('reports a missing checkpoint', async () => {
  const { execute } = await setup()
  expect(await execute()).toEqual({ code: 1, line: 'no checkpoint: run the release checklist' })
})
it('refuses tracked code and non-version changes before counting', async () => {
  const { execute, save, track, put, root, tracked, release } = await setup()
  save()
  for (const path of ['src/cli.ts', 'registry/data.json', 'src/mcp/proxy.ts']) {
    track([path])
    expect(await execute()).toEqual({ code: 1, line: 'checkpoint is older than the tree' })
  }
  track([], '100755')
  expect((await execute()).code).toBe(1)
  track()
  put('package.json', { version: '1', scripts: { build: 'build' } })
  expect((await execute()).code).toBe(1)
  release('1.0.0')
  const stale = { code: 1, line: 'checkpoint is older than the tree' }
  const mcp = (pin: string, arg = '--yes') =>
    put('plugin/.mcp.json', {
      mcpServers: { plugin: { args: [arg, '--package=chain-insights@' + pin] } },
    })
  const lock = (version: string) =>
    put('package-lock.json', {
      version: '1.0.0',
      packages: { '': { version: '1.0.0' }, 'node_modules/x': { version } },
    })
  const plugin = (name: string) =>
    put('plugin/.claude-plugin/plugin.json', { version: '1.0.0', name })
  mcp('1.0.0')
  lock('1.0.0')
  plugin('original')
  save({ digest: (await execute('digest')).line.slice(7, 71) })
  expect((await execute()).code).toBe(0)
  lock('1.0.1')
  expect(await execute()).toEqual(stale)
  lock('1.0.0')
  plugin('renamed')
  expect(await execute()).toEqual(stale)
  plugin('original')
  mcp('1.0.0', '--no')
  expect(await execute()).toEqual(stale)
  for (const pin of ['npm:other@1.0.0', 'file:../fork', 'next']) {
    mcp(pin)
    expect(await execute()).toEqual(stale)
  }
  mcp('1.0.1-next.2')
  expect((await execute()).code).toBe(0)
  track(['src/mcp/proxy.ts'])
  put('src/mcp/proxy.ts', '')
  expect(await execute()).toEqual(stale)
  const { readTrackedFiles } = await import('../src/eval-coverage/tree.js')
  put('tracked', '100644 ' + 'a'.repeat(40) + ' 2\tsrc/cli.ts\0')
  expect(() => readTrackedFiles(root, tracked)).toThrow('cannot read the tree')
})
it('keeps releases fresh and the digest independent of file order', async () => {
  const { execute, save, track, release, put, checkpoint, tracked } = await setup()
  save()
  const before = await execute('digest')
  const entries = readFileSync(tracked, 'utf8').split('\0').filter(Boolean)
  put('tracked', entries.reverse().join('\0') + '\0')
  expect(await execute('digest')).toEqual(before)
  release('2.0.0')
  track([
    'package.json',
    'package-lock.json',
    'plugin/.claude-plugin/plugin.json',
    'plugin/.mcp.json',
    'CHANGELOG.md',
    '.github/config',
    checkpoint,
  ])
  put('plugin/evals/results/data.json', {})
  expect(await execute()).toEqual({ code: 0, line: 'checkpoint=fresh steps_done=6/6' })
})
it('allows unfinished steps with reasons', async () => {
  const { execute, save, steps } = await setup()
  save({
    steps: { ...steps, inventory: { state: 'could_not_run', reason: 'endpoint_unreachable' } },
  })
  expect(await execute()).toEqual({ code: 0, line: 'checkpoint=fresh steps_done=5/6' })
  save({
    steps: {
      ...steps,
      judge: { state: 'could_not_run', reason: 'judge_unavailable' },
      close_gaps: { state: 'not_run', reason: 'hotfix' },
    },
    judged: null,
  })
  expect(await execute()).toEqual({ code: 0, line: 'checkpoint=fresh steps_done=4/6' })
})
it('refuses invalid steps, incomplete totals and changed counts', async () => {
  const { execute, save, steps, judged, counts, put, checkpoint } = await setup()
  const invalid = { code: 1, line: expect.stringMatching(/^checkpoint is not readable: [^\n]+$/) }
  put(checkpoint, '{')
  expect(await execute()).toEqual(invalid)
  for (const change of [
    { judged: null },
    { judged: { ...judged, unjudged: 3 } },
    { steps: { ...steps, count: undefined } },
    { steps: { ...steps, other: steps.count } },
    { steps: { ...steps, count: { state: 'could_not_run' } } },
    { steps: { ...steps, judge: { state: 'not_run', reason: 'hotfix' } } },
  ]) {
    save(change)
    expect(await execute()).toEqual(invalid)
  }
  save({ counts: { ...counts, tools_without_proof: 0 } })
  expect(await execute()).toEqual({
    code: 1,
    line: 'checkpoint counts are not the fresh count: tools_without_proof',
  })
})
