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
