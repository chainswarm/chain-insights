import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

import type { Command } from 'commander'
import { program } from '../src/cli.js'
import { needsHelp } from '../src/cli-discovery.js'
import { CIA_WORKFLOWS } from '../src/investigation/workflows.js'

function cli(...args: string[]) {
  return spawnSync(process.execPath, ['bin/cli.js', ...args], { encoding: 'utf8', timeout: 8000 })
}

// Inspect the real registrations. Running every leaf would install software,
// change wallet settings or delete data.
const discovery = [
  '', 'network', 'workflow', ...CIA_WORKFLOWS.map(({ name }) => 'workflow ' + name),
  'debug', 'debug on', 'access-key', 'access-key set', 'setup', 'config', 'config get', 'config set',
  'mining', 'mining show', 'mining bind', 'mining path', 'mining delete',
  'wallet', 'wallet import', 'wallet topup', 'subscription', 'subscription buy',
  'subscription resume', 'credits', 'credits buy', 'mcp', 'mcp call',
]
const actions = [
  'networks', 'workflows', 'status', 'update', 'debug off', 'debug status',
  'access-key clear', 'access-key status', 'setup claude-code', 'setup claude',
  'setup claude-desktop', 'setup codex', 'setup chatgpt', 'setup hermes',
  'config reset', 'mining on', 'mining off', 'mining list', 'privacy', 'privacy forget',
  'wallet create', 'wallet address', 'wallet balance', 'wallet approval', 'wallet ready',
  'wallet backup', 'wallet restore', 'wallet link', 'wallet unlink', 'subscription topup',
  'subscription status', 'credits on', 'credits off', 'credits status', 'mcp networks', 'mcp tools',
]

describe('CIA command conventions', () => {
  it.each(discovery)(
    'bare %s prints only standard help',
    { timeout: 18000 },
    (path) => {
      const args = path ? path.split(' ') : []
      const bare = cli(...args)
      const help = cli(...args, '--help')
      expect(bare.status).toBe(0)
      expect(bare.stderr).toBe('')
      expect(bare.stdout).toMatch(/^Usage: cia /)
      expect(bare.stdout).toBe(help.stdout)
    }
  )
  it.each(['debug on --token --help', 'wallet backup --asset tao --out -h'])(
    'does not consume help as an option value in %s',
    (path) => {
      const result = cli(...path.split(' '))
      expect(result.status).toBe(0)
      expect(result.stdout).toMatch(/^Usage: cia /)
      expect(result.stderr).toBe('')
    }
  )
  it.each(['network --schema', 'network --json', 'workflow typo', 'workflow aml-address-risk --json',
    'credits buy --json', 'config set key', 'wallet topup --asset typo', '--codex --bogus'])(
    'invalid %s is an error, even with an installer shortcut',
    (path) => {
      const result = cli(...path.split(' '))
      expect(result.status).toBe(1)
      expect(result.stdout).toBe('')
      expect(result.stderr).toMatch(/^error: /)
      expect(result.stderr).toContain('Usage: cia ')
    }
  )
})

it('classifies every registration and alias, including hidden compatibility commands', () => {
  const paths: string[] = []
  function visit(command: Command, tokens: string[]) {
    const path = tokens.join(' ')
    paths.push(path)
    expect(needsHelp(program, tokens), path).toBe(discovery.includes(path))
    for (const child of command.commands) {
      for (const name of [child.name(), ...child.aliases()]) visit(child, [...tokens, name])
    }
  }
  visit(program, [])
  expect(paths.sort()).toEqual([...discovery, ...actions].sort())
  for (const args of [['network', 'bittensor'], ['wallet', 'topup', '--json'], ['setup', 'typo']]) {
    expect(needsHelp(program, args)).toBe(false)
  }
})

it('lists every runnable workflow once and preserves the machine-readable fields', () => {
  const help = cli('workflow').stdout
  for (const group of ['Generic', 'EVM', 'Bittensor']) expect(help).toContain(group)
  const response = cli('workflows', '--json')
  expect(response.status).toBe(0)
  expect(response.stderr).toBe('')
  const rows = JSON.parse(response.stdout)
  const commands = program.commands.find(command => command.name() === 'workflow')!.commands
  expect(rows.map((row: { name: string }) => row.name).sort()).toEqual(commands.map(c => c.name()).sort())
  for (const row of rows) {
    expect(Object.keys(row).sort()).toEqual(['command', 'description', 'name', 'network', 'tool'])
    expect(row.command).toBe('cia workflow ' + row.name)
  }
})

it('names only visible commands in the hints and errors of src', async () => {
  const { readdirSync, readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  // Workspace scaffolding is not a public command (AGENTS.md), so its template is left out.
  const files = (readdirSync('src', { recursive: true }) as string[]).filter(
    (file) => file.endsWith('.ts') && !file.startsWith('workspace/')
  )
  const hidden = (command: Command) => (command as unknown as { _hidden: boolean })._hidden
  const problems = new Set<string>()
  for (const file of files) {
    const text = readFileSync(join('src', file), 'utf8')
      .split('\n')
      .filter((line) => !/^\s*(\/\/|\/\*\*|\*)/.test(line))
      .join('\n')
    for (const match of text.matchAll(/(?:`|Run |Next: |run |with |Use )cia ((?:[a-z][a-z0-9-]*)(?: [a-z][a-z0-9-]*)*)/g)) {
      if (match[1].startsWith('or ')) continue // the $CIA token, as in "cia or tao"
      let command: Command = program
      for (const word of match[1].split(' ')) {
        const child = command.commands.find((entry) => entry.name() === word || entry.aliases().includes(word))
        if (!child) {
          if (command === program) problems.add(file + ': cia ' + match[1])
          break
        }
        if (hidden(child)) problems.add(file + ': cia ' + match[1] + ' (hidden)')
        command = child
      }
    }
  }
  expect([...problems].sort()).toEqual([])
})
