import { Command, Option } from 'commander'
import { requireOrdinaryWallet } from '../gamma/transport.js'

type Name = 'approval' | 'ready'
type Options = {
  usdc?: string
  paymentUsdc?: string
  approvalUsdc?: string
  checkOnly?: boolean
  approve?: boolean
  json?: boolean
}

/** Only the original command can write without a customer-supplied amount. */
export function approvalRequest(name: Name, options: Options) {
  const amount = name === 'approval' ? options.usdc : (options.paymentUsdc ?? options.approvalUsdc)
  return {
    amount: amount ?? '1',
    approve:
      (name === 'ready' || amount !== undefined) && !options.checkOnly && options.approve !== false,
  }
}

export function walletApproval(name: Name) {
  const command = new Command(name).showHelpAfterError()
  if (name === 'approval') {
    command
      .description(
        'Check or approve USDC spending on Base. Without an amount, only check the allowance.'
      )
      .option('--usdc <amount>', 'Approve this amount if the allowance is lower. Uses ETH for gas.')
      .option('--check-only', 'Check the allowance without changing it')
  } else {
    command
      .description('Check and prepare the wallet for paid Chain Insights Graph calls')
      .option('--check-only', 'Only check readiness; do not submit the one-time payment setup')
      .addOption(new Option('--no-approve', 'Deprecated alias for --check-only').hideHelp())
      .option('--payment-usdc <amount>', 'USDC setup cap to prepare for paid calls (default: 1)')
      .addOption(
        new Option('--approval-usdc <amount>', 'Deprecated alias for --payment-usdc').hideHelp()
      )
  }
  return command
    .option('--json', 'Print machine-readable readiness metadata')
    .action(async (options: Options) => {
      try {
        const {
          formatWalletReadiness,
          formatAllowance,
          prepareWalletForPaidCalls,
          parsePaymentApprovalUnits,
        } = await import('./tools.js')
        const { approve, amount } = approvalRequest(name, options)
        const minimumApprovalUnits = parsePaymentApprovalUnits(amount)
        if (approve) await requireOrdinaryWallet()
        const result = await prepareWalletForPaidCalls({
          minimumApprovalUnits,
          approve,
          beforeApproval: requireOrdinaryWallet,
        })
        if (options.json) {
          console.log(
            JSON.stringify(
              result,
              (_, value) => (typeof value === 'bigint' ? value.toString() : value),
              2
            )
          )
          return
        }
        console.log(
          name === 'approval'
            ? formatAllowance(result.readiness, result.approval)
            : formatWalletReadiness(result.readiness, result.approval)
        )
      } catch (err) {
        console.error((err as Error).message)
        process.exit(1)
      }
    })
}
