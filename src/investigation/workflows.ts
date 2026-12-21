import { toolChainFamily } from '../mcp/tool-names.js'

export interface CiaWorkflow {
  name: string
  tool: string
  network: string
  description: string
  command: string
}

export const CIA_WORKFLOWS: readonly CiaWorkflow[] = [
  {
    name: 'aml-address-risk',
    tool: 'aml_address_risk',
    network: 'robinhood',
    description: 'Screen one address for AML risk, behavior, and exchange exposure.',
    command: 'cia workflow aml-address-risk',
  },
  {
    name: 'aml-token-risk',
    tool: 'aml_evm_token_risk',
    network: 'robinhood',
    description: 'Screen one token or pool: its founder, factory, gas wallets and pools, each with its own risk word.',
    command: 'cia workflow aml-token-risk',
  },
  {
    name: 'aml-transaction-risk',
    tool: 'aml_transaction_risk',
    network: 'robinhood',
    description: 'Know your transaction: every party of one mined transaction with its role and its risk word, and who raised the word.',
    command: 'cia workflow aml-transaction-risk',
  },
  {
    name: 'trade-subnet-activity',
    tool: 'trade_bittensor_subnet_activity',
    network: 'bittensor',
    description: 'Read price action, wallet activity and sandwich evidence for a Bittensor subnet.',
    command: 'cia workflow trade-subnet-activity',
  },
  {
    name: 'trade-volume-origin',
    tool: 'trade_evm_volume_origin',
    network: 'robinhood',
    description: "Who made a token's DEX volume over the last 30 days and who is net buying it, by wallet kind.",
    command: 'cia workflow trade-volume-origin',
  },
  {
    name: 'aml-exchange-deposit-check',
    tool: 'aml_exchange_deposit_check',
    network: 'robinhood',
    description: 'Trace an exchange deposit sweep.',
    command: 'cia workflow aml-exchange-deposit-check',
  },
  {
    name: 'aml-top-counterparties',
    tool: 'aml_top_counterparties',
    network: 'robinhood',
    description: 'Rank the largest senders or receivers.',
    command: 'cia workflow aml-top-counterparties',
  },
  {
    name: 'aml-bridge-top-wallets',
    tool: 'aml_bridge_top_wallets',
    network: 'robinhood',
    description: 'Rank wallets by bridge activity.',
    command: 'cia workflow aml-bridge-top-wallets',
  },
  {
    name: 'aml-deployer-screen',
    tool: 'aml_evm_deployer_screen',
    network: 'robinhood',
    description: 'Find the launcher and first funder.',
    command: 'cia workflow aml-deployer-screen',
  },
  {
    name: 'dex-decode-transaction',
    tool: 'dex_evm_decode_transaction',
    network: 'robinhood',
    description: 'Identify swap payers and receivers.',
    command: 'cia workflow dex-decode-transaction',
  },
]

// Keep the full descriptions in JSON. A terminal row has room for one short action.
const summaries: Record<string, string> = {
  'aml-address-risk': 'Check address risk and exchange ties.',
  'aml-transaction-risk': 'Check risk for each transaction party.',
  'aml-token-risk': 'Check a token, its founder and pools.',
  'trade-volume-origin': 'See who drove 30 days of trading.',
  'trade-subnet-activity': 'See prices, stake flows and sandwiches.',
}

export function workflowGroup(workflow: CiaWorkflow) {
  const family = toolChainFamily(workflow.tool)
  return family === 'all' ? 'Generic' : family
}

export function workflowSummary(workflow: CiaWorkflow) {
  return summaries[workflow.name] ?? workflow.description
}

export function formatCiaWorkflows(workflows: readonly CiaWorkflow[]): string {
  if (workflows.length === 0) return 'No CIA workflow tools available.'

  const width = Math.max(...workflows.map(({ name }) => name.length))
  const rows: string[] = []
  for (const group of ['Generic', 'EVM', 'Bittensor']) {
    const screens = workflows.filter(workflow => workflowGroup(workflow) === group)
    if (screens.length === 0) continue
    rows.push(group)
    for (const workflow of screens) {
      rows.push(`${workflow.name.padEnd(width)}  ${workflowSummary(workflow)}`)
    }
    rows.push('')
  }
  rows.push('cia workflow <name> --help')
  return rows.join('\n')
}
