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
]

const NAME_WIDTH = 22
const NETWORK_WIDTH = 12
const COMMAND_WIDTH = 34

function formatRow(values: string[]): string {
  return [
    values[0]?.padEnd(NAME_WIDTH),
    values[1]?.padEnd(NETWORK_WIDTH),
    values[2]?.padEnd(COMMAND_WIDTH),
  ].join('  ')
}

export function formatCiaWorkflows(workflows: readonly CiaWorkflow[]): string {
  if (workflows.length === 0) return 'No CIA workflow tools available.'

  const rows = workflows.flatMap((workflow) => [
    formatRow([workflow.name, workflow.network, workflow.command]),
    `  ${workflow.description}`,
    ...(workflow.name.startsWith('aml-') ? ['  --result-version 3 shows risk, Exposure and direct counterparties separately.'] : []),
  ])

  return [
    'CIA workflow tools',
    '',
    formatRow(['Workflow', 'Network', 'Run with']),
    formatRow(['-'.repeat(NAME_WIDTH), '-'.repeat(NETWORK_WIDTH), '-'.repeat(COMMAND_WIDTH)]),
    ...rows,
  ].join('\n')
}
