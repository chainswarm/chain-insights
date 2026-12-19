/**
 * How a tool is named: `<type>_<chain family>_<what>`. The type is the first
 * word. The chain family word (`evm` or `bittensor`) is there only when the
 * thing itself exists on one family only: a token, a DEX or a contract
 * deployer is EVM, a subnet is Bittensor. An address, a transaction, an
 * exchange or a bridge exists everywhere and takes no family word.
 */
export const TOOL_TYPES = ['graph', 'meta', 'aml', 'dex', 'trade', 'account'] as const

/** The first word of every account and money tool: usage, subscription, wallet. */
export const ACCOUNT_TOOL_PREFIX = 'account_'

/** True for an account or money tool, by its prefix. */
export function isAccountTool(name: string): boolean {
  return name.startsWith(ACCOUNT_TOOL_PREFIX)
}

/**
 * The tools renamed in 0.115.0, old name to new name. An old name is an
 * unknown tool: no alias serves it. The unknown-tool message names the new
 * one. CHANGELOG.md prints the same table.
 */
export const RENAMED_TOOLS: Readonly<Record<string, string>> = {
  meta_token_lookup: 'meta_evm_token_lookup',
  meta_dex_lookup: 'meta_evm_dex_lookup',
  aml_deployer_screen: 'aml_evm_deployer_screen',
  aml_token_risk: 'aml_evm_token_risk',
  dex_decode_transaction: 'dex_evm_decode_transaction',
  trade_volume_origin: 'trade_evm_volume_origin',
  trade_subnet_activity: 'trade_bittensor_subnet_activity',
  meta_usage_status: 'account_usage_status',
  meta_subscription_status: 'account_subscription_status',
  subscription_topup: 'account_subscription_topup',
  wallet_balance: 'account_wallet_balance',
  wallet_topup: 'account_wallet_topup',
}

/** The new name of a renamed tool, or undefined. */
export function renamedTo(name: string): string | undefined {
  return Object.hasOwn(RENAMED_TOOLS, name) ? RENAMED_TOOLS[name] : undefined
}
