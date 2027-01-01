import type { EvmNetwork } from './networks.js'
import type { TracePayment } from './types.js'

// A protocol reader derives this constraint from the original dispatch,
// independently of the list of debits. Never take it from a tool argument.
export type Debit = {
  network: EvmNetwork
  transaction: string
  block: number
  blockHash: string
  sender: string
  receiver: string
  contract: string
  decimals: number
  raw: string
  dispatchLog: number
}

type Movement = TracePayment & {
  version?: string
  block: number
  ambiguous?: true
  ambiguityScope?: 'native-only'
  kind?: 'native' | 'internal' | 'erc20'
}

const wallet = /^0x(?!0{40}$)[a-f0-9]{40}$/
const hash = /^0x[a-f0-9]{64}$/

// This selector proves a single ERC-20 debit. A receipt without a call trace
// can prove a token log if all the sibling logs were read and checked.
// Internal movements and native value need a separate ordering proof.
export function principal<T extends Movement>(payments: readonly T[], debit: Debit): T | undefined {
  if (
    !wallet.test(debit.sender) ||
    !wallet.test(debit.receiver) ||
    !wallet.test(debit.contract) ||
    debit.sender === debit.receiver ||
    !hash.test(debit.transaction) ||
    !hash.test(debit.blockHash) ||
    !Number.isSafeInteger(debit.block) ||
    debit.block < 0 ||
    !Number.isSafeInteger(debit.dispatchLog) ||
    debit.dispatchLog < 1 ||
    !Number.isInteger(debit.decimals) ||
    debit.decimals < 0 ||
    debit.decimals > 255 ||
    !/^[1-9][0-9]{0,77}$/.test(debit.raw) ||
    BigInt(debit.raw) >= 1n << 256n
  )
    return
  let chosen: T | undefined
  for (const p of payments) {
    const [network, transaction, event, edge] = p.key
    if (
      // A missing native call tree cannot add an ERC-20 Transfer log.
      // Unknown token siblings and clipped receipts remain ambiguous.
      (p.ambiguous && p.ambiguityScope !== 'native-only') ||
      network !== debit.network ||
      p.asset.network !== network ||
      p.block !== debit.block ||
      p.version !== debit.blockHash ||
      transaction !== debit.transaction
    )
      return
    if (p.from !== debit.sender || p.to !== debit.receiver || p.asset.contract !== debit.contract)
      continue
    if (
      p.asset.rawUnits ||
      p.asset.decimals !== debit.decimals ||
      p.kind !== 'erc20' ||
      edge !== 0 ||
      !Number.isSafeInteger(event) ||
      event < 0
    )
      return
    if (p.raw !== debit.raw || event >= debit.dispatchLog) continue
    if (chosen) return
    chosen = p
  }
  return chosen
}
