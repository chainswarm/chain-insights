import { isEvmNetwork, type PaymentNetwork } from '../investigation/payments/networks.js'
import { checkedBlock, checkedPayments, type Payment } from './payment-evidence.js'
import { read, transferDay, type EvidenceReader } from './payment-graph.js'
import { createEvmPayments } from './evm-payments.js'

export type PaymentSource = {
  network: PaymentNetwork
  reader: EvidenceReader
  transaction(tx: string): Promise<Payment[] | undefined>
  pair(
    rows: Record<string, unknown>[],
    from: string,
    to: string,
    day: string
  ): Promise<Payment[] | undefined>
}

const selectionLimit = 200

function substrate(reader: EvidenceReader) {
  return {
    async transaction(tx: string) {
      const height = Number(tx.split('-')[0])
      const blocks = await read(reader, [
        {
          id: 'block',
          query: `USE chain MATCH (b:Block {block_height: ${height}}) RETURN b.block_height, b.block_date, b.block_timestamp`,
        },
      ])
      const block = checkedBlock(blocks.get('block'), tx)
      if (!block) return
      const rows = (
        await read(reader, [
          {
            id: 'payment',
            query:
              `USE facts MATCH (a:Address)-[t:TRANSFER]->(b:Address) WHERE t.tx_id = "${tx}" AND ` +
              transferDay(block.day, selectionLimit),
          },
        ])
      ).get('payment')
      if (!rows || rows.length >= selectionLimit) return
      return checkedPayments(
        rows,
        block.day,
        (p) => p.key[1] === tx && p.block === block.height && p.time === block.time
      )
    },
    async pair(rows: Record<string, unknown>[], from: string, to: string, day: string) {
      return checkedPayments(rows, day, (p) => p.from === from && p.to === to)
    },
  }
}

/** Per-request caches and the network route belong to this source only. */
export function paymentSource(network: PaymentNetwork, reader: EvidenceReader): PaymentSource {
  const adapter = isEvmNetwork(network) ? createEvmPayments(network, reader) : substrate(reader)
  return { network, reader, ...adapter }
}
