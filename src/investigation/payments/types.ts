// A provider supplies verified rows, never the caller or a language model.
// Coordinates are independent of what a row claims. Keep amounts as decimal
// integers across the storage boundary. The decision uses bigint internally.
import type { PaymentNetwork } from './networks.js'
export type LedgerNetwork = PaymentNetwork | 'base'
export type PaymentKey = readonly [network: LedgerNetwork, tx: string, event: number, edge: number]
export type TraceAsset = {
  network: LedgerNetwork
  contract: string
  symbol: string
  decimals: number
  // A raw receipt can be displayed before token metadata is available.
  // Zero is then the scale of the displayed integer, never a token claim.
  rawUnits?: true
}
export type Opening = {
  account: string
  asset: TraceAsset
  raw: string
  proof: string
}
export type Destination =
  | { kind: 'wallet' }
  | {
      kind: 'deposit' | 'exchange'
      name: string
      proof: string
      atBlock: number
    }
  | { kind: 'gap'; reason: string }
export type Conversion = {
  // The first output remains the single-output reader's key.
  additionalOutputs?: readonly PaymentKey[]
  refund?: PaymentKey
  orderProof?: string
} & (
  | { kind: 'swap'; output: PaymentKey; feeRaw: string; proof: string }
  | {
      kind: 'bridge'
      output: PaymentKey
      protocol: string
      message: string
      emitter: string
      recipient: string
      outputAsset: TraceAsset
      feeRaw: string
      proof: string
    }
)
export type TracePayment = {
  key: PaymentKey
  from: string
  to: string
  asset: TraceAsset
  // Net units delivered. Conversion fees are in the output asset.
  raw: string
  proof: string
  destination: Destination
  conversion?: Conversion
  fee?: 'network'
}
export type ObservedMovement = {
  payment: TracePayment
  block: number
  time: number
  after: PaymentKey
  hops: number
  stop?: 'return' | 'service'
}
export type TraceReceipt = {
  network: LedgerNetwork
  tx: string
  block: number
  position: number
  // Epoch milliseconds. Only use to place independent networks, never to
  // infer a crossing. Same-network order comes from block and position.
  time: number
  version: string
  state: 'complete' | 'partial'
  movements: TracePayment[]
}
export type TraceCoverage = {
  network: LedgerNetwork
  block: number
  version: string
} & ({ kind: 'complete' } | { kind: 'gap'; reason: string })
type BlockIdentity = { block: number; hash: string }
export type TraceInput = {
  // Retain the source interval apart from the last fully processed block.
  bittensorRange?: { start: BlockIdentity; end: BlockIdentity; digest: string }
  ledgerRange?: { network: LedgerNetwork; start: BlockIdentity; end: BlockIdentity; digest: string }
  anchors?: (BlockIdentity & { network: LedgerNetwork })[]
  selected: PaymentKey[]
  openings: Opening[]
  receipts: TraceReceipt[]
  coverage: TraceCoverage[]
}
export type TraceLot = { raw: string; path: PaymentKey[] }
export type TraceBalance = {
  account: string
  asset: TraceAsset
  fifo: TraceLot[]
}
export type TraceLeg = {
  key: PaymentKey
  block: number
  time: number
  from: string
  to: string
  asset: TraceAsset
  raw: string
  share: string
  basis: 'selected' | 'ordered' | 'estimate'
  proof: string
  kind: 'transfer' | 'swap' | 'bridge' | 'fee' | 'output'
  conversion?: Conversion & { outputAsset: TraceAsset; feeShare: string; refundShare?: string }
  via?: PaymentKey
}
export type TraceStop = {
  key: PaymentKey
  kind: 'deposit' | 'exchange' | 'loop' | 'fee' | 'dust'
  raw: string
  asset: TraceAsset
  proof: string
  name?: string
  atBlock?: number
}
export type TraceFrontier = {
  account: string
  asset: TraceAsset
  raw: string
}
export type TraceResult = {
  status: 'continue' | 'waiting' | 'caught-up' | 'ended'
  gaps: string[]
  checked: TraceCoverage[]
  legs: TraceLeg[]
  stops: TraceStop[]
  open: TraceFrontier[]
  balances: TraceBalance[]
  // Count complete transactions, including those with no traced value.
  processed: number
}
export type EvidenceStep = {
  input: TraceInput
  limit: number
  // Only from a previously committed server snapshot. The input is the
  // ordered source set, including the already visited prefix.
  previous?: { input: TraceInput; result: TraceResult }
}
export type EvidenceTool = (step: EvidenceStep) => TraceResult

export type PaymentChoice = Pick<
  TraceLeg,
  'key' | 'from' | 'to' | 'block' | 'time' | 'asset' | 'raw' | 'proof'
>
export type RiskContext = {
  word: 'low' | 'medium' | 'high' | 'critical' | 'unscored'
  basis: string
  standing: ('reported' | 'predicted' | 'proven')[]
  proof: string
  savedAt: number
  first?: number
  last?: number
  read?: number
  omitted?: number
  partial: boolean
}
export type ContactPath = {
  direction: 'in' | 'out'
  period: 'before' | 'after'
  // A direct payment or two receipts in chronological order.
  payments: [PaymentChoice] | [PaymentChoice, PaymentChoice]
  // Applies only to the far wallet.
  context?: RiskContext
}
export type ExposureView = {
  account: string
  cutoff: PaymentChoice
  card?: RiskContext
  contacts: ContactPath[]
  omitted: number
  coverage: string
}
