import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { CIA_WORKFLOWS, formatCiaWorkflows } from '../src/investigation/workflows.js'

const groups = {
  Generic: {
    'aml-money-trail': 'aml_money_trail',
    'aml-exposure': 'aml_exposure',
    'aml-address-risk': 'aml_address_risk',
    'aml-transaction-risk': 'aml_transaction_risk',
    'aml-exchange-deposit-check': 'aml_exchange_deposit_check',
    'aml-top-counterparties': 'aml_top_counterparties',
    'aml-bridge-top-wallets': 'aml_bridge_top_wallets',
  },
  EVM: {
    'aml-token-risk': 'aml_evm_token_risk',
    'aml-deployer-screen': 'aml_evm_deployer_screen',
    'dex-decode-transaction': 'dex_evm_decode_transaction',
    'trade-volume-origin': 'trade_evm_volume_origin',
  },
  Bittensor: {
    'trade-subnet-activity': 'trade_bittensor_subnet_activity',
    'trade-wallet-trades': 'trade_bittensor_wallet_trades',
    // Its name names no family: its input's network enum (bittensor) does.
    'trade-wallet-record': 'trade_wallet_record',
  },
}

describe('CIA workflow catalog', () => {
  it('keeps the public JSON shape, command names and exact tool mappings', () => {
    const expected = Object.assign({}, ...Object.values(groups))
    expect(CIA_WORKFLOWS).toHaveLength(Object.keys(expected).length)
    for (const [name, tool] of Object.entries(expected)) {
      expect(CIA_WORKFLOWS).toContainEqual({
        name, tool, description: expect.any(String), command: `cia workflow ${name}`,
        network: name in groups.Bittensor ? 'bittensor' : 'robinhood',
      })
    }
  })

  it('prints one compact row per screen under the right family and one next command', () => {
    const output = formatCiaWorkflows(CIA_WORKFLOWS)
    const rows = output.split('\n')
    expect(rows.every((line) => line.length <= 80)).toBe(true)
    expect(output.match(/cia workflow /g)).toHaveLength(1)
    expect(rows.at(-1)).toContain('cia workflow <name> --help')
    for (const [group, tools] of Object.entries(groups)) {
      const start = rows.indexOf(group)
      expect(start).toBeGreaterThanOrEqual(0)
      const names = rows.slice(start + 1, start + 1 + Object.keys(tools).length).map(row => row.split(' ')[0])
      expect(names.sort()).toEqual(Object.keys(tools).sort())
    }
    expect(formatCiaWorkflows(CIA_WORKFLOWS.slice(0, 1))).not.toContain('Bittensor')
    expect(formatCiaWorkflows([])).toBe('No CIA workflow tools available.')
  })

  it.each([
    ['aml-exchange-deposit-check', '--address', 'address'],
    ['aml-top-counterparties', '--address', 'address'],
    ['aml-bridge-top-wallets', '--days', 'days'],
    ['aml-bridge-top-wallets', '--limit', 'limit'],
    ['aml-bridge-top-wallets', '--remote-network', 'remote_network'],
    ['dex-decode-transaction', '--expected-block-hash', 'expected_block_hash'],
    ['aml-deployer-screen', '--address', 'address'],
    ['dex-decode-transaction', '--tx-hash', 'tx_hash'],
  ])('%s refuses malformed input before any graph read', { timeout: 15000 }, (name, flag, rule) => {
    const result = spawnSync(process.execPath, [
      'bin/cli.js', 'workflow', name, '--network', 'robinhood', flag, 'bad', '--json',
      ...(flag === '--expected-block-hash' ? ['--tx-hash', '0x' + '1'.repeat(64)] : []),
    ], { encoding: 'utf8' })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(JSON.parse(result.stderr)).toMatchObject({
      schema: 'chain-insights.result.v2',
      tool: CIA_WORKFLOWS.find(row => row.name === name)?.tool,
      error_detail: { code: rule === 'remote_network' ? 'invalid_network' : 'invalid_argument', rule },
    })
  })
})

it('prints the version 3 assessment in reading order and keeps the full reply in JSON mode', async () => {
  const {
    riskSample: { input, source },
  } = await import('./helpers/risk-view.js')
  const { formatToolReply } = await import('../src/mcp/print-result.js')
  const { handleAmlAddressRisk } = await import('../src/mcp/address-risk.js')
  const result = await handleAmlAddressRisk(
    input,
    source() as import('../src/mcp/address-risk.js').AddressRiskDependencies
  )
  expect(JSON.parse(formatToolReply(result, { json: true }).text)).toEqual(result.structuredContent)
  const summary = formatToolReply(result).text
  expect(summary).toMatch(
    /Personal risk[\s\S]*peak[\s\S]*current[\s\S]*Exposure[\s\S]*Direct counterparties/
  )
})

it('runs each workflow with the same versioned arguments and public reply as its tool', async () => {
  const { Command } = await import('commander')
  const { registerRiskWorkflows } = await import('../src/investigation/workflows.js')
  const {
    riskSample: { network, address, key, source },
  } = await import('./helpers/risk-view.js')
  const { handleAmlAddressRisk } = await import('../src/mcp/address-risk.js')
  const { handleAmlTransactionRisk } = await import('../src/mcp/transaction-risk.js')
  const { handleAmlTokenRisk } = await import('../src/mcp/token-risk.js')
  const { formatToolReply } = await import('../src/mcp/print-result.js')
  const { readFileSync } = await import('node:fs')
  const { default: Ajv } = await import('ajv/dist/2020.js')
  const validate = new Ajv({ strict: false, validateFormats: false }).compile(
    JSON.parse(readFileSync(new URL('../schemas/result.v3.json', import.meta.url), 'utf8'))
  )
  const handlers = {
    aml_address_risk: handleAmlAddressRisk,
    aml_transaction_risk: handleAmlTransactionRisk,
    aml_evm_token_risk: handleAmlTokenRisk,
  }
  for (const [name, tool] of [
    ['aml-address-risk', 'aml_address_risk'],
    ['aml-transaction-risk', 'aml_transaction_risk'],
    ['aml-token-risk', 'aml_evm_token_risk'],
  ] as const) {
    const tx = tool === 'aml_transaction_risk'
    const id = tx ? '0x' + key : address
    const args = { network, [tx ? 'tx_hash' : 'address']: id, result_version: 3 }
    const call = (input: unknown) =>
      handlers[tool](
        input,
        source() as Parameters<typeof handleAmlAddressRisk>[1] &
          Parameters<typeof handleAmlTransactionRisk>[1] &
          Parameters<typeof handleAmlTokenRisk>[1]
      )
    const plain = await call(args)
    expect(plain.structuredContent).not.toHaveProperty('body.surroundings')
    expect((await call({ ...args, surroundings: false })).structuredContent).toEqual(
      plain.structuredContent
    )
    const direct = await call({ ...args, surroundings: true })
    expect(direct.structuredContent).toHaveProperty(
      'body.surroundings.nodes.0.risk_word',
      'critical'
    )
    expect(direct.isError).toBe(false)
    expect(validate(direct.structuredContent)).toBe(true)
    if (tx) {
      const absent = await handleAmlTransactionRisk(
        { ...args, me: address },
        source({ transaction: { found: false } }) as Parameters<typeof handleAmlTransactionRisk>[1]
      )
      expect(validate(absent.structuredContent)).toBe(true)
      expect(validate({ ...absent.structuredContent, found: true })).toBe(false)
    }
    const cli = new Command()
    let reply: unknown
    const workflows = cli.command('workflow')
    registerRiskWorkflows(workflows, async (request, json) => {
      expect(request.tool).toBe(tool)
      expect(request.args).toEqual({ ...args, surroundings: true })
      reply = JSON.parse(formatToolReply(await call(request.args), { json }).text)
    })
    const help = workflows.commands.find(command => command.name() === name)?.helpInformation()
    expect(help).toContain('--result-version <version>')
    expect(help).toContain('2 (default) or 3')
    await cli.parseAsync(
      [
        'workflow',
        name,
        '--network',
        network,
        tx ? '--tx-hash' : '--address',
        id,
        '--result-version',
        '3',
        '--surroundings',
        '--json',
      ],
      { from: 'user' }
    )
    expect(reply).toEqual(direct.structuredContent)
    const baseArgs = [name, '--network', network, tx ? '--tx-hash' : '--address', id]
    for (const version of [undefined, '2', '3', '0', '-1', '3.0', '2,3', 'future']) {
      const probe = new Command()
      const seen: unknown[] = []
      registerRiskWorkflows(probe, async request => { seen.push(request.args) })
      const parsed = probe.parseAsync([
        ...baseArgs, ...(tx ? ['--me', address] : []),
        ...(version === undefined ? [] : ['--result-version', version]),
      ], { from: 'user' })
      if (version === undefined || version === '2' || version === '3') {
        await parsed
        expect(seen).toEqual([{ ...args, result_version: Number(version ?? 2), ...(tx ? { me: address } : {}) }])
      } else {
        await expect(parsed).rejects.toThrow('Choose result version 2 or 3.')
        expect(seen).toHaveLength(0)
      }
    }
  }
})
