import type { Command } from 'commander'
import { toolFamily } from '../mcp/tool-networks.js'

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
    description:
      'Screen one token or pool: its founder, factory, gas wallets and pools, each with its own risk word.',
    command: 'cia workflow aml-token-risk',
  },
  {
    name: 'aml-money-trail',
    tool: 'aml_money_trail',
    network: 'robinhood',
    description: 'Trace one payment forward and check related wallets for exchange contacts.',
    command: 'cia workflow aml-money-trail',
  },
  {
    name: 'aml-exposure',
    tool: 'aml_exposure',
    network: 'robinhood',
    description: 'Check exposure paths and direct contacts for one address on the selected network.',
    command: 'cia workflow aml-exposure',
  },
  {
    name: 'aml-transaction-risk',
    tool: 'aml_transaction_risk',
    network: 'robinhood',
    description:
      'Know your transaction: every party of one mined transaction with its role and its risk word, and who raised the word.',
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
    name: 'trade-wallet-trades',
    tool: 'trade_bittensor_wallet_trades',
    network: 'bittensor',
    description: 'List the subnet trades of one Bittensor coldkey, newest first, with the proxy that signed each one.',
    command: 'cia workflow trade-wallet-trades',
  },
  {
    name: 'trade-wallet-record',
    tool: 'trade_wallet_record',
    network: 'bittensor',
    description: 'Read the trading record of one Bittensor coldkey: round trips in each subnet, cost, proceeds and result in TAO with USD beside.',
    command: 'cia workflow trade-wallet-record',
  },
  {
    name: 'trade-volume-origin',
    tool: 'trade_evm_volume_origin',
    network: 'robinhood',
    description:
      "Who made a token's DEX volume over the last 30 days and who is net buying it, by wallet kind.",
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
  'aml-money-trail': 'Follow one payment forward.',
  'aml-exposure': 'Check paths and direct contacts.',
  'aml-address-risk': 'Check address risk and exchange ties.',
  'aml-transaction-risk': 'Check risk for each transaction party.',
  'aml-token-risk': 'Check a token, its founder and pools.',
  'trade-volume-origin': 'See who drove 30 days of trading.',
  'trade-subnet-activity': 'See prices, stake flows and sandwiches.',
  'trade-wallet-trades': "List one coldkey's subnet trades.",
  'trade-wallet-record': "Read one coldkey's trading record.",
}

export function workflowGroup(workflow: CiaWorkflow) {
  const family = toolFamily(workflow.tool)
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
  rows.push('Details: cia workflow <name> --help')
  return rows.join('\n')
}

export function riskVersion(value: unknown): 2 | 3 {
  if (value === undefined || value === '2' || value === 2) return 2
  if (value === '3' || value === 3) return 3
  throw new Error('Choose result version 2 or 3.')
}

type RiskArgs = { network: string; result_version: 2 | 3; surroundings?: boolean }
type RiskRequest =
  | { tool: 'aml_transaction_risk'; args: RiskArgs & { tx_hash: string; me?: string } }
  | { tool: 'aml_address_risk' | 'aml_evm_token_risk'; args: RiskArgs & { address: string } }

/** The CLI and the tool receive the same version, identifiers and network. */
export function registerRiskWorkflows(
  parent: Command,
  run: (request: RiskRequest, json: boolean) => Promise<void>
) {
  for (const { name, description, tool } of CIA_WORKFLOWS) {
    if (
      tool !== 'aml_address_risk' &&
      tool !== 'aml_evm_token_risk' &&
      tool !== 'aml_transaction_risk'
    )
      continue
    const command = parent.command(name).description(description).showHelpAfterError()
    if (tool === 'aml_transaction_risk') {
      command
        .requiredOption(
          '--tx-hash <hash>',
          'The mined transaction: 0x plus 64 hex characters, or on Bittensor its extrinsic, such as 5913583-11'
        )
        .option('--me <address>', 'Your own address. Check who paid you or whom you paid.')
    } else {
      command.requiredOption(
        '--address <address>',
        tool === 'aml_address_risk'
          ? 'Full blockchain address to screen'
          : 'Full address of the token contract or the pool'
      )
    }
    command
      .requiredOption(
        '--network <network>',
        'Network to query. Run `cia networks` for supported networks.'
      )
      .option('--surroundings', 'Show up to 60 nodes and their links from the same reads')
      .option(
        '--result-version <version>',
        'Choose 2 (default) or 3 for separate risk, Exposure and counterparties'
      )
      .option('--json', 'Print the whole reply as JSON instead of its facts for a person')
      .action(async (opts) => {
        const args: RiskArgs = {
          network: opts.network,
          result_version: riskVersion(opts.resultVersion),
          ...(opts.surroundings ? { surroundings: true } : {}),
        }
        await run(
          tool === 'aml_transaction_risk'
            ? {
                tool,
                args: {
                  ...args,
                  tx_hash: opts.txHash,
                  ...(opts.me === undefined ? {} : { me: opts.me }),
                },
              }
            : { tool, args: { ...args, address: opts.address } },
          !!opts.json
        )
      })
  }
}
