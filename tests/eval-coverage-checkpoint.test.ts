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
it('refuses tracked code, registry, mode and package content changes', async () => {
  const { execute, save, track, put, root, tracked } = await setup()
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
  const { readTrackedFiles } = await import('../src/eval-coverage/tree.js')
  put('tracked', '100644 ' + 'a'.repeat(40) + ' 2\tsrc/cli.ts\0')
  expect(() => readTrackedFiles(root, tracked)).toThrow('cannot read the tree')
})
it('keeps releases, excluded paths and untracked results fresh', async () => {
  const { execute, save, track, release, put, checkpoint } = await setup()
  save()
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
