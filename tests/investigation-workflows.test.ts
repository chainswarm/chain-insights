import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { CIA_WORKFLOWS, formatCiaWorkflows } from '../src/investigation/workflows.js'

const groups = {
  Generic: {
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
  Bittensor: { 'trade-subnet-activity': 'trade_bittensor_subnet_activity' },
}

describe('CIA workflow catalog', () => {
  it('keeps the public JSON shape, command names and exact tool mappings', () => {
    const expected = Object.assign({}, ...Object.values(groups))
    expect(CIA_WORKFLOWS).toHaveLength(Object.keys(expected).length)
    for (const [name, tool] of Object.entries(expected)) {
      expect(CIA_WORKFLOWS).toContainEqual({
        name, tool, description: expect.any(String), command: `cia workflow ${name}`,
        network: name === 'trade-subnet-activity' ? 'bittensor' : 'robinhood',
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
