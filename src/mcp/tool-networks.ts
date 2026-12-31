/**
 * The networks a tool takes when its name names no chain family: the `network`
 * enum of its input schema, the same constant the proxy registers. The README's
 * Networks column and the workflow groups read the family from here, so they
 * say what the tool takes today.
 */

import { paymentNetworkNames } from '../investigation/payments/networks.js'
import { toolChainFamily, type ToolChainFamily } from './tool-names.js'
import { TRADE_WALLET_RECORD_TOOL, WALLET_RECORD_NETWORKS } from './wallet-record.js'

/** The network enum of each tool whose name names no family and whose input has one. */
export const TOOL_NETWORK_ENUMS: Readonly<Record<string, readonly string[]>> = {
  aml_money_trail: paymentNetworkNames,
  aml_exposure: paymentNetworkNames,
  [TRADE_WALLET_RECORD_TOOL]: WALLET_RECORD_NETWORKS,
}

/** The chain family of a tool: from its name, else from its network enum, else all. */
export function toolFamily(name: string): ToolChainFamily {
  return toolChainFamily(name, Object.hasOwn(TOOL_NETWORK_ENUMS, name) ? TOOL_NETWORK_ENUMS[name] : undefined)
}
