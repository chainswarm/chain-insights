import { describe, it, expect } from 'vitest'
import { execFileSync, execSync, spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LINKED_TEXT } from '../src/wallet/free-key-link.js'

const srcCli = join(process.cwd(), 'src', 'cli.ts')
const tsxLoader = join(process.cwd(), 'node_modules', 'tsx', 'dist', 'loader.mjs')
const cliBin = join(process.cwd(), 'bin', 'cli.js')
const cli = `node ${JSON.stringify(cliBin)}`

/** Runs node with the arguments and stdin, without blocking this process (a local stand-in server must answer meanwhile). */
function runWithInput(
  args: string[],
  input: string,
  env: NodeJS.ProcessEnv
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { env })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk))
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk))
    child.on('error', reject)
    child.on('close', (status) => resolve({ status, stdout, stderr }))
    child.stdin.end(input)
  })
}

const commandHelpPaths: string[][] = [
  [],
  ['networks'],
  ['network'],
  ['status'],
  ['update'],
  ['debug'],
  ['debug', 'on'],
  ['debug', 'off'],
  ['debug', 'status'],
  ['access-key'],
  ['access-key', 'set'],
  ['access-key', 'clear'],
  ['access-key', 'status'],
  ['setup'],
  ['setup', 'claude-code'],
  ['setup', 'claude'],
  ['setup', 'codex'],
  ['setup', 'hermes'],
  ['config'],
  ['config', 'get'],
  ['config', 'set'],
  ['wallet'],
  ['wallet', 'create'],
  ['wallet', 'import'],
  ['wallet', 'address'],
  ['wallet', 'balance'],
  ['wallet', 'ready'],
  ['wallet', 'topup'],
  ['wallet', 'backup'],
  ['wallet', 'restore'],
  ['login'],
  ['logout'],
  ['gamma'],
  ['gamma', 'balance'],
  ['gamma', 'buy'],
  ['credits'],
  ['credits', 'buy'],
  ['credits', 'status'],
  ['buy'],
  ['buy', 'day'],
  ['buy', 'month'],
  ['workflows'],
  ['workflow'],
  ['workflow', 'aml-address-risk'],
  ['workflow', 'aml-transaction-risk'],
  ['mcp'],
  ['mcp', 'networks'],
  ['mcp', 'tools'],
  ['mcp', 'call'],
  ['help'],
  ['help', 'network'],
]

const incompleteCommandCases: Array<{ args: string[]; usage: string }> = [
  { args: ['network'], usage: 'Usage: cia network [options] <name>' },
  { args: ['debug', 'on'], usage: 'Usage: cia debug on [options]' },
  { args: ['access-key', 'set'], usage: 'Usage: cia access-key set [options] <key>' },
  { args: ['config', 'get'], usage: 'Usage: cia config get [options] <key>' },
  {
    args: ['config', 'set', 'graphMcpEndpoint'],
    usage: 'Usage: cia config set [options] <key> <value>',
  },
  { args: ['wallet', 'backup'], usage: 'Usage: cia wallet backup [options]' },
  { args: ['wallet', 'restore'], usage: 'Usage: cia wallet restore [options]' },
  { args: ['gamma', 'buy'], usage: 'Usage: cia gamma buy [options]' },
  { args: ['wallet', 'import'], usage: 'Usage: cia wallet import [options] <private-key>' },
  {
    args: ['workflow', 'aml-address-risk'],
    usage: 'Usage: cia workflow aml-address-risk [options]',
  },
  {
    args: ['workflow', 'aml-transaction-risk'],
    usage: 'Usage: cia workflow aml-transaction-risk [options]',
  },
  { args: ['mcp', 'call'], usage: 'Usage: cia mcp call [options] <tool> [args...]' },
]

describe('CLI scaffold (FOUND-02)', () => {
  it('--help prints the cia command name', () => {
    const out = execSync('node bin/cli.js --help', { encoding: 'utf8' })
    expect(out).toMatch(/^Usage: cia/m)
    expect(out).not.toMatch(/^Usage: chain-insights/m)
  })

  it('--help omits deferred local commands', () => {
    const out = execSync('node bin/cli.js --help', { encoding: 'utf8' })
    expect(out).not.toMatch(/\b(init|serve|viz)\b/)
  })

  it('--help lists status subcommand', () => {
    const out = execSync('node bin/cli.js --help', { encoding: 'utf8' })
    expect(out).toContain('status')
  })

  it('--help lists update subcommand', () => {
    const out = execSync('node bin/cli.js --help', { encoding: 'utf8' })
    expect(out).toContain('update')
  })

  it('update --help exposes check and dry-run flags', () => {
    const out = execFileSync('node', ['--import', tsxLoader, srcCli, 'update', '--help'], {
      encoding: 'utf8',
    })
    expect(out).toContain('--check')
    expect(out).toContain('--dry-run')
  })

  it('--help lists setup subcommand', () => {
    const out = execSync('node bin/cli.js --help', { encoding: 'utf8' })
    expect(out).toContain('setup')
  })

  it('setup --help lists every supported installer subcommand, Claude Desktop included', () => {
    const out = execSync('node bin/cli.js setup --help', { encoding: 'utf8' })
    expect(out).toContain('claude-code')
    expect(out).toContain('claude-desktop')
    expect(out).toContain('codex')
    expect(out).toContain('hermes')
  })

  it('AML workflow exposes JSON output and the surroundings, and has no tool version any more', () => {
    const out = execFileSync(
      'node',
      ['--import', tsxLoader, srcCli, 'workflow', 'aml-address-risk', '--help'],
      { encoding: 'utf8' }
    )
    expect(out).toContain('--json')
    expect(out).toContain('--surroundings')
    expect(out).not.toContain('--version <version>')
    expect(out).not.toContain('--compare-address')
  })

  it('AML workflow refuses a malformed address before any graph session', () => {
    const result = spawnSync(
      'node',
      [
        '--import',
        tsxLoader,
        srcCli,
        'workflow',
        'aml-address-risk',
        '--address',
        '0xabc',
        '--network',
        'robinhood',
      ],
      { encoding: 'utf8' }
    )
    expect(result.status).toBe(1)
    // An error is one line on stderr: the code, the argument it names, and the tool's own words.
    expect(result.stderr.trim().split('\n')).toEqual([
      'invalid_argument (address): address is required: 0x plus 40 hex characters. A name or a ticker is not an address: call meta_evm_token_lookup or meta_exchange_lookup first.',
    ])
    expect(result.stdout).toBe('')
  })

  it('the transaction workflow takes a hash and an optional me, and refuses a malformed hash before any graph session', () => {
    const help = execFileSync(
      'node',
      ['--import', tsxLoader, srcCli, 'workflow', 'aml-transaction-risk', '--help'],
      { encoding: 'utf8' }
    )
    expect(help).toContain('--tx-hash <hash>')
    expect(help).toContain('--me <address>')
    expect(help).toContain('--json')
    const result = spawnSync(
      'node',
      [
        '--import',
        tsxLoader,
        srcCli,
        'workflow',
        'aml-transaction-risk',
        '--tx-hash',
        '0xabc',
        '--network',
        'robinhood',
      ],
      { encoding: 'utf8' }
    )
    expect(result.status).toBe(1)
    expect(result.stderr.trim().split('\n')).toHaveLength(1)
    expect(result.stderr).toMatch(/^invalid_argument \(tx_hash\): tx_hash is required: 0x plus 64 hex characters/)
    // With --json the whole reply, the error object in it.
    const json = spawnSync(
      'node',
      ['--import', tsxLoader, srcCli, 'workflow', 'aml-transaction-risk', '--tx-hash', '0xabc', '--network', 'robinhood', '--json'],
      { encoding: 'utf8' }
    )
    expect(json.status).toBe(1)
    expect(JSON.parse(json.stderr)).toMatchObject({ schema: 'chain-insights.result.v2', body: null, error_detail: { code: 'invalid_argument', rule: 'tx_hash' } })
  })

  it('--help lists wallet subcommand', () => {
    const out = execSync('node bin/cli.js --help', { encoding: 'utf8' })
    expect(out).toContain('wallet')
  })

  it('--help lists debug subcommand', () => {
    const out = execSync('node bin/cli.js --help', { encoding: 'utf8' })
    expect(out).toContain('debug')
  })

  it('--help lists access-key subcommand', () => {
    const out = execSync('node bin/cli.js --help', { encoding: 'utf8' })
    expect(out).toContain('access-key')
  })

  it('--help lists the top-level network overview command', () => {
    const out = execSync('node bin/cli.js --help', { encoding: 'utf8' })
    expect(out).toContain('networks')
  })

  it('--help lists the CIA workflow catalog and execution namespace', () => {
    const out = execFileSync('node', ['--import', tsxLoader, srcCli, '--help'], {
      encoding: 'utf8',
    })
    expect(out).toContain('workflows')
    expect(out).toContain('workflow')
    expect(out).not.toMatch(/^\s+aml-address-risk\b/m)
  })

  it('does not register the direct AML address risk command', () => {
    const result = spawnSync(
      process.execPath,
      ['--import', tsxLoader, srcCli, 'aml-address-risk'],
      { encoding: 'utf8' }
    )
    expect(result.status).not.toBe(0)
    expect(`${result.stdout}\n${result.stderr}`).toMatch(/unknown command/i)
  })

  it('does not register AML address risk under mcp', () => {
    const result = spawnSync(
      process.execPath,
      ['--import', tsxLoader, srcCli, 'mcp', 'aml-address-risk'],
      { encoding: 'utf8' }
    )
    expect(result.status).not.toBe(0)
    expect(`${result.stdout}\n${result.stderr}`).toMatch(/unknown command/i)
  })

  it('runs aml_address_risk through the low-level mcp call as the proxy local tool, checking the address before any read', () => {
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        tsxLoader,
        srcCli,
        'mcp',
        'call',
        'aml_address_risk',
        'address=0xabc',
        'network=robinhood',
      ],
      { encoding: 'utf8' }
    )
    expect(result.status).toBe(1)
    const output = `${result.stdout}\n${result.stderr}`
    expect(result.stderr).toMatch(/^invalid_argument \(address\): address is required: 0x plus 40 hex characters\./)
    expect(result.stderr.trim().split('\n')).toHaveLength(1)
    expect(output).not.toContain('is not exposed by Chain Insights')
  })

  it('runs aml_transaction_risk through the low-level mcp call as the proxy local tool, checking me before any read', () => {
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        tsxLoader,
        srcCli,
        'mcp',
        'call',
        'aml_transaction_risk',
        `tx_hash=0x${'ab'.repeat(32)}`,
        'me=0xabc',
        'network=robinhood',
      ],
      { encoding: 'utf8' }
    )
    expect(result.status).toBe(1)
    const output = `${result.stdout}\n${result.stderr}`
    expect(result.stderr).toMatch(/^invalid_argument \(me\): me is your own address/)
    expect(result.stderr.trim().split('\n')).toHaveLength(1)
    expect(output).not.toContain('is not exposed by Chain Insights')
  })

  it('workflows lists the canonical workflow execution command without network access', () => {
    const out = execFileSync('node', ['--import', tsxLoader, srcCli, 'workflows'], {
      encoding: 'utf8',
      env: { ...process.env, HOME: '/tmp/chain-insights-workflows-test' },
    })
    expect(out).toContain('CIA workflow tools')
    expect(out).toContain('aml-address-risk')
    expect(out).toContain('cia workflow aml-address-risk')
    expect(out).toContain('cia workflow aml-transaction-risk')
  })

  it('workflows --json prints the workflow catalog', () => {
    const out = execFileSync('node', ['--import', tsxLoader, srcCli, 'workflows', '--json'], {
      encoding: 'utf8',
    })
    const parsed = JSON.parse(out) as Array<{ name: string; tool: string }>
    expect(parsed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'aml-address-risk', tool: 'aml_address_risk' }),
        expect.objectContaining({ name: 'aml-transaction-risk', tool: 'aml_transaction_risk' }),
      ])
    )
  })

  it('keeps TAO explicit and refuses background payment confirmation', () => {
    for (const [args, expected] of [
      [['wallet', 'topup', '--asset', 'toa'], /allowed choices|allowed values/i],
      [['wallet', 'backup', '--out', 'elsewhere'], /--asset/],
      [['gamma', 'buy', '--tao', '0.004', '--yes'], /unknown option/],
      [['credits', 'buy', '--gamma', '1', '--usd', '1', '--pay-with', 'tao'], /Use --gamma/],
      [['credits', 'buy', '--gamma', '1'], /interactive terminal/],
    ] as const) {
      const result = spawnSync(process.execPath, ['--import', tsxLoader, srcCli, ...args], {
        encoding: 'utf8',
      })
      expect(result.status).toBe(1)
      expect(result.stdout).toBe('')
      expect(result.stderr).toMatch(expected)
    }
  }, 15000)

  it.each(commandHelpPaths.map((path) => [path.join(' ') || '<root>', path] as const))(
    '%s --help is a registered command path with usable help',
    (_label, path) => {
      const result = spawnSync(
        process.execPath,
        ['--import', tsxLoader, srcCli, ...path, '--help'],
        {
          encoding: 'utf8',
        }
      )

      expect(result.status).toBe(0)
      expect(result.stderr).toBe('')
      expect(result.stdout).toMatch(/^Usage: cia /)
      expect(result.stdout).not.toContain('error:')
    }
  )

  it.each(incompleteCommandCases)(
    '$args shows the relevant command help after an input error',
    ({ args, usage }) => {
      const result = spawnSync(process.execPath, ['--import', tsxLoader, srcCli, ...args], {
        encoding: 'utf8',
      })
      const output = `${result.stdout}\n${result.stderr}`

      expect(result.status).toBe(1)
      expect(output).toContain(usage)
    }
  )

  it('networks --help describes the compact user network overview', () => {
    const out = execFileSync('node', ['--import', tsxLoader, srcCli, 'networks', '--help'], {
      encoding: 'utf8',
    })
    expect(out).toContain('network status and dataset overview')
  })

  it('mcp networks --help describes the detailed Chain Insights capability matrix', () => {
    const out = execFileSync('node', ['--import', tsxLoader, srcCli, 'mcp', 'networks', '--help'], {
      encoding: 'utf8',
    })
    expect(out).toContain('Chain Insights capability matrix')
  })

  it('mcp tools --help identifies remote GraphRAG tools and cache behavior', () => {
    const out = execFileSync('node', ['--import', tsxLoader, srcCli, 'mcp', 'tools', '--help'], {
      encoding: 'utf8',
    })
    expect(out).toContain('remote GraphRAG MCP tools')
    expect(out).toContain('cached for 24 hours')
  })

  it('network --help describes single-network details', () => {
    const out = execSync('node bin/cli.js network --help', { encoding: 'utf8' })
    expect(out).toContain('<name>')
    expect(out).toContain('Show details for one supported graph network')
  })

  it('--help lists Hermes installer flag', () => {
    const out = execSync('node bin/cli.js --help', { encoding: 'utf8' })
    expect(out).toContain('--hermes')
  })

  it('wallet --help lists create, balance, ready, and topup subcommands', () => {
    const out = execSync('node bin/cli.js wallet --help', { encoding: 'utf8' })
    expect(out).toContain('create')
    expect(out).toContain('balance')
    expect(out).toContain('ready')
    expect(out).toContain('topup')
  })

  it('wallet create requires explicit backup confirmation before persisting', () => {
    const home = mkdtempSync(join(tmpdir(), 'chain-insights-wallet-create-'))
    try {
      const result = spawnSync(
        process.execPath,
        ['--import', tsxLoader, srcCli, 'wallet', 'create'],
        {
          encoding: 'utf8',
          input: 'NO\n',
          env: { ...process.env, HOME: home, NO_COLOR: '1' },
        }
      )
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('BACK UP YOUR PRIVATE KEY NOW')
      expect(result.stderr).toContain('Type BACKED UP to continue')
      expect(result.stderr).toContain('Wallet creation cancelled')
      expect(existsSync(join(home, '.chain-insights', 'wallet.json'))).toBe(false)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('wallet create stores the wallet only after backup confirmation, then links the free-tier key', async () => {
    const home = mkdtempSync(join(tmpdir(), 'chain-insights-wallet-create-'))
    // A local stand-in for the graph endpoint: the free-tier link goes here,
    // never to the hosted server.
    const links: { url: string; body: string }[] = []
    const server = createServer((request, response) => {
      let body = ''
      request.on('data', (chunk) => (body += chunk))
      request.on('end', () => {
        links.push({ url: request.url ?? '', body })
        response.writeHead(request.url === '/free-key/link' ? 204 : 404)
        response.end()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`
    try {
      const result = await runWithInput(
        ['--import', tsxLoader, srcCli, 'wallet', 'create'],
        'BACKED UP\n',
        { ...process.env, HOME: home, NO_COLOR: '1', CHAIN_INSIGHTS_GRAPH_MCP_ENDPOINT: endpoint }
      )
      expect(result.status).toBe(0)
      expect(result.stderr).toContain('BACK UP YOUR PRIVATE KEY NOW')
      expect(result.stderr).toMatch(/Type BACKED UP to continue:[\s\S]*> \n$/)
      expect(result.stdout).toContain('Wallet created: 0x')
      expect(result.stdout).toContain('Encrypted local copy:')
      expect(result.stdout).toContain(LINKED_TEXT)
      expect(result.stdout).toContain('Next: cia wallet ready')
      expect(existsSync(join(home, '.chain-insights', 'wallet.json'))).toBe(true)
      expect(links.map((link) => link.url)).toEqual(['/free-key/link'])
      const wallet = /Wallet created: (0x[0-9a-fA-F]{40})/.exec(result.stdout)?.[1]
      expect(JSON.parse(links[0]!.body).wallet).toBe(wallet?.toLowerCase())
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('wallet --help exposes a user-facing wallet import command', () => {
    const out = execFileSync('node', ['--import', 'tsx', srcCli, 'wallet', '--help'], {
      encoding: 'utf8',
    })
    expect(out).toContain('import')
    expect(out).toContain('Import a Base payment wallet')
    expect(out).not.toContain('walletPrivateKey')
  })

  it('wallet import help documents the --force overwrite guard', () => {
    const out = execFileSync(
      'node',
      ['--import', tsxLoader, srcCli, 'wallet', 'import', '--help'],
      { encoding: 'utf8' }
    )
    expect(out).toContain('--force')
    expect(out).toContain('Replace an existing wallet')
  })

  it('wallet ready help uses user-facing payment setup language', () => {
    const out = execFileSync('node', ['--import', 'tsx', srcCli, 'wallet', 'ready', '--help'], {
      encoding: 'utf8',
    })

    expect(out).toContain('--check-only')
    expect(out).toContain('--payment-usdc <amount>')
    expect(out).toMatch(/one-time\s+payment setup/)
    expect(out).not.toContain('--no-approve')
    expect(out).not.toContain('--approval-usdc')
    expect(out).not.toContain('approval')
    expect(out).not.toContain('Permit2')
  })

  it.each([
    ['get', 'Read one Chain Insights configuration value'],
    ['set', 'Write one Chain Insights configuration value'],
  ])('config %s --help includes a leaf description', (command, description) => {
    const out = execFileSync('node', ['--import', tsxLoader, srcCli, 'config', command, '--help'], {
      encoding: 'utf8',
    })
    expect(out).toContain(description)
  })

  it('mcp --help describes low-level access and hides CIA workflows and retired trace commands', () => {
    const out = execSync('node bin/cli.js mcp --help', { encoding: 'utf8' })
    expect(out).toContain('low-level')
    expect(out).not.toContain('aml-address-risk')
    expect(out).not.toContain('trace-victim-funds')
    expect(out).not.toContain('track-funds')
    expect(out).not.toContain('scam-topology')
    expect(out).not.toContain(['trace', '-funds'].join(''))
  })

  it('mcp --help lists no retired trace subcommands', () => {
    const out = execSync('node bin/cli.js mcp --help', { encoding: 'utf8' })
    expect(out).not.toContain('trace-suspect-funds')
    expect(out).not.toContain('trace-deposit-sources')
    expect(out).not.toContain('victim-funds')
  })

  it.each([
    ['track', '-funds'],
    ['trace', '-funds'],
  ])('mcp %s is not registered', (head, tail) => {
    expect(() =>
      execSync(`node bin/cli.js mcp ${head}${tail} --help`, {
        encoding: 'utf8',
        stdio: 'pipe',
      })
    ).toThrow()
  })

  it('--version prints version from package.json', () => {
    const out = execSync('node bin/cli.js --version', { encoding: 'utf8' })
    expect(out.trim()).toMatch(/^\d+\.\d+\.\d+$/)
  })

  it('--claude --help prints help and does NOT run the installer', () => {
    const home = mkdtempSync(join(tmpdir(), 'chain-insights-help-'))
    try {
      const out = execFileSync('node', ['--import', tsxLoader, srcCli, '--claude', '--help'], {
        encoding: 'utf8',
        env: { ...process.env, HOME: home },
      })
      expect(out).toContain('Usage:')
      expect(out).toContain('--claude')
      // The installer must not have written anything.
      expect(existsSync(join(home, '.claude', 'skills'))).toBe(false)
      expect(existsSync(join(home, '.chain-insights', 'config.json'))).toBe(false)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('--claude --version prints the version and does NOT run the installer', () => {
    const home = mkdtempSync(join(tmpdir(), 'chain-insights-ver-'))
    try {
      const out = execFileSync('node', ['--import', tsxLoader, srcCli, '--claude', '--version'], {
        encoding: 'utf8',
        env: { ...process.env, HOME: home },
      })
      expect(out.trim()).toMatch(/^\d+\.\d+\.\d+$/)
      expect(existsSync(join(home, '.chain-insights', 'config.json'))).toBe(false)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('status fails cleanly (no stack trace) on a corrupt config.json', () => {
    const home = mkdtempSync(join(tmpdir(), 'chain-insights-badcfg-'))
    try {
      mkdirSync(join(home, '.chain-insights'), { recursive: true })
      writeFileSync(join(home, '.chain-insights', 'config.json'), '{ not valid json', 'utf8')
      const result = spawnSync('node', ['bin/cli.js', 'status'], {
        encoding: 'utf8',
        env: { ...process.env, HOME: home },
      })
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('Invalid JSON in')
      // A clean one-line error, not a raw Node stack trace.
      expect(result.stderr).not.toMatch(/\n\s+at\s/)
      expect(result.stderr).not.toContain('node:internal')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('package exposes cia as a short CLI alias', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { bin: Record<string, string> }
    expect(pkg.bin['cia']).toBe('./bin/cli.js')
  })

  it.skip('init creates an investigation workspace in the target directory', () => {
    const parent = mkdtempSync(join(tmpdir(), 'chain-insights-cli-'))
    const target = join(parent, 'investigations')
    try {
      const out = execFileSync('node', ['--import', tsxLoader, srcCli, 'init', target], {
        encoding: 'utf8',
      })
      expect(out).toContain(`Workspace initialized: ${target}`)
      expect(readFileSync(join(target, '.chain-insights', 'workspace.json'), 'utf8')).toContain(
        `"workspace_root": "${target}"`
      )
      expect(readFileSync(join(target, '.chain-insights', 'workspace.json'), 'utf8')).toContain(
        '"graph_mcp_endpoint": "https://mcp.chain-insights.ai/"'
      )
      expect(readFileSync(join(target, '.chain-insights', 'workspace.json'), 'utf8')).toContain(
        '"default_network": "robinhood"'
      )
      expect(readFileSync(join(target, '.chain-insights', 'workspace.json'), 'utf8')).toContain(
        '"domain_hints": [\n    "aml"\n  ]'
      )
      const readme = readFileSync(join(target, 'README.md'), 'utf8')
      expect(readme).toContain('Chain Insights Workspace')
      expect(readme).not.toContain('Obsidian')
      expect(readme).toContain('reports/graphs/    Graph JSON for visualization')
      expect(readme).not.toContain(
        'logs/              Workspace-local investigation and preview logs'
      )
      expect(readme).toContain(
        '.chain-insights/runtime/        Workspace-local runtime process state and debug logs'
      )
      expect(readme).toContain('published/         Published bundles and handoff-ready exports')
      expect(readFileSync(join(target, 'imports', 'README.md'), 'utf8')).toContain(
        'External Investigation Inputs'
      )
      expect(readFileSync(join(target, 'templates', 'README.md'), 'utf8')).toContain(
        'Reusable Workspace Templates'
      )
      expect(
        readFileSync(join(target, '.chain-insights', 'schema', 'README.md'), 'utf8')
      ).toContain('robinhood.graph-schema.json')
      const agents = readFileSync(join(target, 'AGENTS.md'), 'utf8')
      const claude = readFileSync(join(target, 'CLAUDE.md'), 'utf8')
      for (const body of [agents, claude]) {
        expect(body).toContain(
          'If this directory is not initialized, run `cia init .` before persistence-producing commands.'
        )
        expect(body).toContain(
          'Do not rerun init in an existing workspace unless replacing scaffolding with `--force`.'
        )
        expect(body).toContain('Workspace output must stay in this initialized workspace.')
        expect(body).toContain(
          'Never write artifacts, reports, graph JSON, HTML, schema captures, or logs to ~/.chain-insights.'
        )
      }
      expect(readFileSync(join(target, 'templates', 'workspace-brief.md'), 'utf8')).toContain(
        '# Workspace Brief'
      )
      const runtimeSkill = readFileSync(
        join(target, '.chain-insights', 'runtime-skill', 'SKILL.md'),
        'utf8'
      )
      expect(runtimeSkill).toContain('Runtime Graph Schema')
      expect(runtimeSkill).toContain('exchange hot wallets as terminal endpoints only')
      expect(runtimeSkill).toContain(
        'The `LINKED` ownership overlay is served on the topology graph only.'
      )
      expect(runtimeSkill).toContain('CIA does not pick a default network')
      expect(runtimeSkill).toContain('meta_network_capabilities')
      expect(
        readFileSync(join(target, '.chain-insights', 'schema', 'README.md'), 'utf8')
      ).toContain('Runtime Schema Captures')
      expect(existsSync(join(target, 'artifacts'))).toBe(true)
      expect(existsSync(join(target, 'logs'))).toBe(false)
      expect(existsSync(join(target, '.chain-insights', 'runtime', 'logs', '.keep'))).toBe(true)
      expect(existsSync(join(target, '.chain-insights', 'runtime', '.keep'))).toBe(true)
      expect(existsSync(join(target, 'published'))).toBe(true)
      expect(existsSync(join(target, 'cases'))).toBe(false)
      expect(existsSync(join(target, 'Evidence'))).toBe(false)
      expect(existsSync(join(target, '.obsidian'))).toBe(false)
      expect(existsSync(join(target, 'Home.md'))).toBe(false)
      expect(existsSync(join(target, 'Reports.md'))).toBe(false)
      expect(existsSync(join(target, 'Artifacts.md'))).toBe(false)
      expect(existsSync(join(target, 'Entities.md'))).toBe(false)
      expect(existsSync(join(target, 'Sessions.md'))).toBe(false)
      expect(existsSync(join(target, 'Agent Console.md'))).toBe(false)
      expect(existsSync(join(target, 'Canvases'))).toBe(false)
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })

  it.skip('bin/cli.js init creates a generic workspace', () => {
    const parent = mkdtempSync(join(tmpdir(), 'chain-insights-cli-'))
    const target = join(parent, 'packaged-investigations')
    const packageFixturesRoot = join(process.cwd(), 'workspace')
    mkdirSync(packageFixturesRoot, { recursive: true })
    const packageRoot = mkdtempSync(join(packageFixturesRoot, 'packaged-cli-'))
    try {
      mkdirSync(join(packageRoot, 'bin'), { recursive: true })
      copyFileSync(join(process.cwd(), 'bin', 'cli.js'), join(packageRoot, 'bin', 'cli.js'))
      copyFileSync(join(process.cwd(), 'package.json'), join(packageRoot, 'package.json'))
      execFileSync(
        'npx',
        [
          'tsdown',
          'src/cli.ts',
          '--no-config',
          '--format',
          'esm',
          '--platform',
          'node',
          '--out-dir',
          join(packageRoot, 'dist'),
          '--shims',
          '--logLevel',
          'error',
        ],
        { encoding: 'utf8' }
      )

      const out = execFileSync('node', ['bin/cli.js', 'init', target], {
        cwd: packageRoot,
        encoding: 'utf8',
      })
      const help = execFileSync('node', ['bin/cli.js', '--help'], {
        cwd: packageRoot,
        encoding: 'utf8',
      })

      expect(out).toContain('Workspace initialized:')
      expect(help).not.toContain('obsidian')
      expect(existsSync(join(target, '.chain-insights', 'workspace.json'))).toBe(true)
      expect(readFileSync(join(target, 'README.md'), 'utf8')).toContain('Chain Insights Workspace')
      expect(existsSync(join(target, '.obsidian'))).toBe(false)
      expect(existsSync(join(target, 'Home.md'))).toBe(false)
    } finally {
      rmSync(packageRoot, { recursive: true, force: true })
      rmSync(parent, { recursive: true, force: true })
    }
  }, 20_000)

  it.skip('init creates a generic workspace without vault scaffolding', () => {
    const parent = mkdtempSync(join(tmpdir(), 'chain-insights-cli-'))
    const target = join(parent, 'investigations')
    try {
      execFileSync('node', ['--import', tsxLoader, srcCli, 'init', target], { encoding: 'utf8' })

      expect(existsSync(join(target, 'artifacts'))).toBe(true)
      expect(existsSync(join(target, 'entities'))).toBe(true)
      expect(existsSync(join(target, 'sessions'))).toBe(true)
      expect(existsSync(join(target, 'published'))).toBe(true)
      expect(existsSync(join(target, 'cases'))).toBe(false)
      expect(existsSync(join(target, 'Evidence'))).toBe(false)
      expect(existsSync(join(target, '.obsidian'))).toBe(false)
      expect(existsSync(join(target, 'Home.md'))).toBe(false)
      expect(existsSync(join(target, 'Agent Console.md'))).toBe(false)
      expect(existsSync(join(target, 'Canvases'))).toBe(false)
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })

  it.skip('init returns workspace files in filesWritten', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'chain-insights-cli-'))
    const target = join(parent, 'investigations')
    try {
      const { initWorkspace } = await import('../src/workspace/init.js')
      const result = await initWorkspace({ targetDir: target })

      expect(result.filesWritten).toContain('.chain-insights/workspace.json')
      expect(result.filesWritten).toContain('README.md')
      expect(result.filesWritten).toContain('AGENTS.md')
      expect(result.filesWritten).toContain('imports/README.md')
      expect(result.filesWritten).not.toContain('.obsidian/app.json')
      expect(result.filesWritten).not.toContain('Home.md')
      expect(result.filesWritten).not.toContain('Agent Console.md')
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })

  it.skip('init refuses to overwrite existing workspace files without --force', () => {
    const parent = mkdtempSync(join(tmpdir(), 'chain-insights-cli-'))
    const target = join(parent, 'investigations')
    try {
      execFileSync('node', ['--import', tsxLoader, srcCli, 'init', target], { encoding: 'utf8' })
      writeFileSync(join(target, 'README.md'), 'custom notes\n')
      expect(() =>
        execFileSync('node', ['--import', tsxLoader, srcCli, 'init', target], {
          encoding: 'utf8',
          stdio: 'pipe',
        })
      ).toThrow()
      expect(readFileSync(join(target, 'README.md'), 'utf8')).toBe('custom notes\n')
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })

  it.skip('init preflights existing files before creating a partial workspace', () => {
    const parent = mkdtempSync(join(tmpdir(), 'chain-insights-cli-'))
    const target = join(parent, 'investigations')
    try {
      mkdirSync(target, { recursive: true })
      writeFileSync(join(target, 'README.md'), 'existing notes\n')
      expect(() =>
        execFileSync('node', ['--import', tsxLoader, srcCli, 'init', target], {
          encoding: 'utf8',
          stdio: 'pipe',
        })
      ).toThrow()
      expect(readFileSync(join(target, 'README.md'), 'utf8')).toBe('existing notes\n')
      expect(existsSync(join(target, '.chain-insights', 'workspace.json'))).toBe(false)
      expect(existsSync(join(target, 'templates'))).toBe(false)
      expect(existsSync(join(target, 'imports'))).toBe(false)
      expect(existsSync(join(target, '.obsidian', 'app.json'))).toBe(false)
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })

  it.skip('init refuses existing workspace files before creating a partial workspace', () => {
    const parent = mkdtempSync(join(tmpdir(), 'chain-insights-cli-'))
    const target = join(parent, 'investigations')
    try {
      mkdirSync(target, { recursive: true })
      writeFileSync(join(target, 'AGENTS.md'), '# Existing workspace instructions\n')
      expect(() =>
        execFileSync('node', ['--import', tsxLoader, srcCli, 'init', target], {
          encoding: 'utf8',
          stdio: 'pipe',
        })
      ).toThrow()
      expect(readFileSync(join(target, 'AGENTS.md'), 'utf8')).toBe(
        '# Existing workspace instructions\n'
      )
      expect(existsSync(join(target, '.chain-insights', 'workspace.json'))).toBe(false)
      expect(existsSync(join(target, 'templates'))).toBe(false)
      expect(existsSync(join(target, '.obsidian', 'app.json'))).toBe(false)
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })

  it.skip('serve reports an occupied port without an unhandled Node error', () => {
    const script = `
      const http = require('node:http');
      const { spawnSync } = require('node:child_process');
      const { mkdtempSync } = require('node:fs');
      const { tmpdir } = require('node:os');
      const { join } = require('node:path');
      const srcCli = ${JSON.stringify(srcCli)};
      const tsxLoader = ${JSON.stringify(tsxLoader)};
      const server = http.createServer((_req, res) => res.end('busy'));
      server.listen(0, '127.0.0.1', () => {
        const port = server.address().port;
        const parent = mkdtempSync(join(tmpdir(), 'chain-insights-serve-'));
        const workspace = join(parent, 'workspace');
        spawnSync(process.execPath, ['--import', tsxLoader, srcCli, 'init', workspace], {
          cwd: process.cwd(),
          encoding: 'utf8',
        });
        const result = spawnSync(process.execPath, ['--import', tsxLoader, srcCli, 'serve', '--port', String(port)], {
          cwd: workspace,
          encoding: 'utf8',
          timeout: 2000,
        });
        server.close(() => {
          process.stdout.write(JSON.stringify({
            status: result.status,
            stderr: result.stderr,
            stdout: result.stdout,
          }));
        });
      });
    `
    const out = execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' })
    const result = JSON.parse(out) as { status: number; stderr: string; stdout: string }
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Port already in use: 127.0.0.1:')
    expect(result.stderr).not.toContain("Unhandled 'error' event")
    expect(result.stdout).not.toContain('Chain Insights server running')
  })

  it.skip('serve requires an initialized workspace', () => {
    const parent = mkdtempSync(join(tmpdir(), 'chain-insights-cli-'))
    const fakeHome = mkdtempSync(join(tmpdir(), 'chain-insights-home-'))
    const env = { ...process.env, HOME: fakeHome, CHAIN_INSIGHTS_WORKSPACE: '' }
    try {
      expect(() =>
        execFileSync(
          process.execPath,
          ['--import', tsxLoader, srcCli, 'serve', '--port', '14501'],
          {
            cwd: parent,
            encoding: 'utf8',
            env,
            stdio: 'pipe',
            timeout: 2000,
          }
        )
      ).toThrow(/No Chain Insights workspace found\. Run: cia init \./)
    } finally {
      rmSync(parent, { recursive: true, force: true })
      rmSync(fakeHome, { recursive: true, force: true })
    }
  })

  it('mcp does not register the retired trace command', () => {
    const fakeHome = mkdtempSync(join(tmpdir(), 'chain-insights-home-'))
    const parent = mkdtempSync(join(tmpdir(), 'chain-insights-cli-'))
    const target = join(parent, 'stolen')
    const env = { ...process.env, HOME: fakeHome, CHAIN_INSIGHTS_WORKSPACE: '' }
    try {
      mkdirSync(target, { recursive: true })
      expect(() =>
        execFileSync(
          process.execPath,
          [
            '--import',
            tsxLoader,
            srcCli,
            'mcp',
            'aml-trace-victim-funds',
            '--victim-addresses',
            '5GT',
            '--network',
            'bittensor',
          ],
          {
            cwd: target,
            encoding: 'utf8',
            env,
            stdio: 'pipe',
          }
        )
      ).toThrow()
    } finally {
      rmSync(fakeHome, { recursive: true, force: true })
      rmSync(parent, { recursive: true, force: true })
    }
  })

  it('debug on/off/status configures graph MCP debug mode without exposing token', () => {
    const fakeHome = mkdtempSync(join(tmpdir(), 'chain-insights-home-'))
    const env = { ...process.env, HOME: fakeHome }
    try {
      const on = execSync(
        'node bin/cli.js debug on --token test-debug-token --endpoint http://localhost:8012/mcp',
        {
          encoding: 'utf8',
          env,
        }
      )
      expect(on).toContain('Chain Insights Graph debug mode enabled')
      expect(on).not.toContain('test-debug-token')
      const status = execSync('node bin/cli.js debug status', { encoding: 'utf8', env })
      expect(status).toContain('Chain Insights Graph mode: debug')
      expect(status).toContain('Debug token:    configured')
      expect(status).not.toContain('test-debug-token')
      const off = execSync('node bin/cli.js debug off', { encoding: 'utf8', env })
      expect(off).toContain('Chain Insights Graph debug mode disabled')
      const statusAfter = execSync('node bin/cli.js debug status', { encoding: 'utf8', env })
      expect(statusAfter).toContain('Chain Insights Graph mode: paid')
      expect(statusAfter).toContain('Debug token:    not configured')
    } finally {
      rmSync(fakeHome, { recursive: true, force: true })
    }
  })

  it('debug on rejects remote http endpoints', () => {
    const fakeHome = mkdtempSync(join(tmpdir(), 'chain-insights-home-'))
    const env = { ...process.env, HOME: fakeHome }
    try {
      const result = spawnSync(
        'node',
        [
          'bin/cli.js',
          'debug',
          'on',
          '--token',
          'test-debug-token',
          '--endpoint',
          'http://mcp.example.test/',
        ],
        {
          encoding: 'utf8',
          env,
        }
      )
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('graphMcpEndpoint must use https:// for remote hosts')
    } finally {
      rmSync(fakeHome, { recursive: true, force: true })
    }
  })

  it('access-key set/clear/status configures Chain Insights Graph test access without exposing key', () => {
    const fakeHome = mkdtempSync(join(tmpdir(), 'chain-insights-home-'))
    const env = { ...process.env, HOME: fakeHome }
    try {
      const set = execSync(
        'node bin/cli.js access-key set ci_test_secret_123456789012345678 --endpoint https://mcp.example.test/',
        {
          encoding: 'utf8',
          env,
        }
      )
      expect(set).toContain('Chain Insights Graph test access key configured')
      expect(set).toContain('Graph endpoint: https://mcp.example.test/')
      expect(set).not.toContain('ci_test_secret')

      const status = execSync('node bin/cli.js access-key status', { encoding: 'utf8', env })
      expect(status).toContain('Graph endpoint: https://mcp.example.test/')
      expect(status).toContain('Access key:     configured')
      expect(status).not.toContain('ci_test_secret')

      const clear = execSync('node bin/cli.js access-key clear', { encoding: 'utf8', env })
      expect(clear).toContain('Chain Insights Graph test access key cleared')
      const statusAfter = execSync('node bin/cli.js access-key status', { encoding: 'utf8', env })
      expect(statusAfter).toContain('Payments:       enabled')
      expect(statusAfter).toContain('Access key:     not configured')
    } finally {
      rmSync(fakeHome, { recursive: true, force: true })
    }
  })
})
