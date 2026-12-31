/** Ledger identity is independent of the graph endpoint. A destination can
 * receive a checked delivery without offering its own history reader. */
type Ledger = {
  family: 'substrate' | 'evm'
  graph: string
  native: { contract: 'native'; symbol: string; decimals: number }
  history: 'transfers' | 'transfers-and-root'
  receipt: 'trace' | 'transfers' | 'extrinsic'
  exposure: 'pinned'
}

function evm(graph: string, symbol: string, receipt: 'trace' | 'transfers' = 'trace') {
  return {
    family: 'evm',
    graph,
    receipt,
    native: { contract: 'native', symbol, decimals: 18 },
    history: 'transfers',
    exposure: 'pinned',
  } as const satisfies Ledger
}

export const paymentNetworks = {
  robinhood: evm('robinhood', 'ETH'),
  ethereum: evm('ethereum', 'ETH', 'transfers'),
  bittensor: {
    family: 'substrate',
    graph: 'bittensor',
    receipt: 'extrinsic',
    native: { contract: 'native', symbol: 'TAO', decimals: 9 },
    history: 'transfers-and-root',
    exposure: 'pinned',
  },
  bittensor_evm: evm('bittensor', 'TAO'),
} as const satisfies Record<string, Ledger>

export type PaymentNetwork = keyof typeof paymentNetworks
export type EvmNetwork = {
  [N in PaymentNetwork]: (typeof paymentNetworks)[N]['family'] extends 'evm' ? N : never
}[PaymentNetwork]
export const paymentNetworkNames = Object.keys(paymentNetworks) as [
  PaymentNetwork,
  ...PaymentNetwork[],
]
export function isEvmNetwork(network: PaymentNetwork): network is EvmNetwork {
  return paymentNetworks[network].family === 'evm'
}
