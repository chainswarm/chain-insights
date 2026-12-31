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

/** These internal requests carry a short-lived view token. */
export function isRiskViewRead(name: string): boolean {
  return name === 'risk_view_pin' || name === 'risk_view_read'
}

/** True for an account or money tool, by its prefix. */
export function isAccountTool(name: string): boolean {
  return name.startsWith(ACCOUNT_TOOL_PREFIX)
}

/**
 * Retired tool names, old name to new name. An old name is an
 * unknown tool: no alias serves it. The unknown-tool message names the new
 * one. CHANGELOG.md prints the same table.
 */
export const RENAMED_TOOLS: Readonly<Record<string, string>> = {
  aml_evidence: 'aml_money_trail',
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

/** The chain family a tool is made for, as the README's Networks column writes it. */
export type ToolChainFamily = 'EVM' | 'Bittensor' | 'all'

/**
 * The chain family a tool is made for: the family word of its name after the
 * type (`evm` or `bittensor`). A name with none takes the networks of its
 * input's `network` enum when it has one (src/mcp/tool-networks.ts): only
 * bittensor is Bittensor, only EVM networks is EVM. Else it is `all`. It says
 * what the tool is made for, never which chains are live today
 * (meta_network_capabilities says that).
 */
export function toolChainFamily(name: string, networks?: readonly string[]): ToolChainFamily {
  const family = name.split('_')[1]
  if (family === 'evm') return 'EVM'
  if (family === 'bittensor') return 'Bittensor'
  if (networks === undefined || networks.length === 0) return 'all'
  if (networks.every((network) => network === 'bittensor')) return 'Bittensor'
  if (networks.every((network) => network !== 'bittensor')) return 'EVM'
  return 'all'
}
