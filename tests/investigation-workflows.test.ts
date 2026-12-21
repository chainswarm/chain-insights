import { describe, expect, it } from 'vitest'
import { CIA_WORKFLOWS, formatCiaWorkflows } from '../src/investigation/workflows.js'

describe('CIA workflow catalog', () => {
  it('lists the AML address-risk workflow with its canonical command', () => {
    expect(CIA_WORKFLOWS).toContainEqual(
      expect.objectContaining({
        name: 'aml-address-risk',
        tool: 'aml_address_risk',
        network: 'robinhood',
        command: 'cia workflow aml-address-risk',
      })
    )
  })

  it('lists the know-your-transaction workflow with its canonical command', () => {
    expect(CIA_WORKFLOWS).toContainEqual(
      expect.objectContaining({
        name: 'aml-transaction-risk',
        tool: 'aml_transaction_risk',
        network: 'robinhood',
        command: 'cia workflow aml-transaction-risk',
      })
    )
    expect(formatCiaWorkflows(CIA_WORKFLOWS)).toContain('cia workflow aml-transaction-risk')
  })

  it('formats an actionable workflow table', () => {
    const output = formatCiaWorkflows(CIA_WORKFLOWS)

    expect(output).toContain('CIA workflow tools')
    expect(output).toContain('aml-address-risk')
    expect(output).toContain('robinhood')
    expect(output).toContain('cia workflow aml-address-risk')
  })

  it('reports an empty catalog clearly', () => {
    expect(formatCiaWorkflows([])).toBe('No CIA workflow tools available.')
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
  expect(formatCiaWorkflows(CIA_WORKFLOWS).match(/--result-version 3/g)).toHaveLength(3)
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
    registerRiskWorkflows(cli.command('workflow'), async (request, json) => {
      expect(request.tool).toBe(tool)
      expect(request.args).toEqual({ ...args, surroundings: true })
      reply = JSON.parse(formatToolReply(await call(request.args), { json }).text)
    })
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
  }
})
