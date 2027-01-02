import { parseAbiItem, toEventSelector } from 'viem'
import type { Checked } from './evm-payments.js'
import type { Payment } from './payment-evidence.js'
import { settlement } from './result/settlement.js'

const swapEvent = parseAbiItem(
  'event Swap(bytes32 indexed id,address indexed sender,int128 amount0,int128 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick,uint24 fee)'
)
const swap = toEventSelector(swapEvent)
const swapDataLength =
  2 + 64 * swapEvent.inputs.filter((field) => !('indexed' in field && field.indexed)).length
const transfer = toEventSelector('Transfer(address,address,uint256)')
const addressWord = /^0x0{24}(?!0{40}$)[a-f0-9]{40}$/

// A pool may be absent from address topology. A matching swap emitter
// only supplies a pair to look up. It never proves a payment or ownership.
export function swapContacts(c: Checked, payments: Payment[]) {
  const sold = new Set(
    payments.filter((p) => p.kind === 'erc20' && p.to === settlement).map((p) => p.asset.contract)
  )
  const peers = new Map<string, Set<string>>()
  if (!sold.size || c.source.receipt.status !== '0x1') return peers
  const logs = c.source.receipt.logs
  const emitters = new Set(
    logs
      .filter(
        (l) =>
          l.topics.length === 3 &&
          l.topics[0] === swap &&
          addressWord.test(l.topics[2]) &&
          l.data.length === swapDataLength
      )
      .map((l) => l.address)
  )
  if (!emitters.size) return peers
  for (const { address, topics, data } of logs) {
    if (
      !sold.has(address) ||
      topics.length !== 3 ||
      topics[0] !== transfer ||
      !addressWord.test(topics[1]) ||
      !addressWord.test(topics[2]) ||
      data.length !== 66 ||
      !BigInt(data)
    )
      continue
    for (const word of topics.slice(1)) {
      const peer = '0x' + word.slice(-40)
      if (!emitters.has(peer) || peer === settlement) continue
      const group = peers.get(address) ?? new Set<string>()
      group.add(peer)
      peers.set(address, group)
    }
  }
  return peers
}
