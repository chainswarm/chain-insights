import { channel } from 'node:diagnostics_channel'

type Phase = 'mint' | 'spend'
type Entry =
  | {
      kind: 'funding'
      digest: string
      input: bigint
      estimated: bigint
      fee: bigint
      phone: bigint
      allocation: bigint
      block: number
    }
  | {
      kind: 'review'
      digest: string
      until: number
      height: number
      anchor: string
      fee: bigint
      input: bigint
      deposit: bigint
      minimum: bigint
      output: bigint
      change: bigint
      spend: bigint
    }
  | { kind: 'cancelled' | 'approved' | 'rejected'; digest: string }
  | {
      kind: 'reserved'
      phase: Phase
      digest: string
      amount: bigint
      fee: bigint
      height: number
      anchor: string
    }
  | {
      kind: 'status'
      mint: string | null
      spend: string | null
      terms: string | null
      fundState: string
      mintState: string
      spendState: string
      block: number
    }
  | { kind: 'signing'; phase: Phase }
  | { kind: 'saved' | 'attached' | 'submitting'; phase: Phase; hash: string }

// Local diagnostics only. Never publish wallet addresses, a signer, raw bytes or a session.
// Primitive fields keep listeners isolated from the order and the actual signing options.
const events = channel('chain-insights.gamma.purchase')
export function observe(entry: Entry) {
  if (events.hasSubscribers) events.publish(Object.freeze({ ...entry, at: Date.now() }))
}

// Describe the operation only. No path, endpoint, address or credential crosses this boundary.
const activity = channel('chain-insights.wallet.activity')
export function walletActivity(action: 'prompt' | 'read' | 'chain') {
  if (activity.hasSubscribers) activity.publish(action)
}
