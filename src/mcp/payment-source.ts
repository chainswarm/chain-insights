import { withinWindow } from './receipt-window.js'
import { isEvmNetwork, type PaymentNetwork } from '../investigation/payments/networks.js'
import { checkedBlock, checkedPayments, uniquePayments, type Payment } from './payment-evidence.js'
import { pairLimit, pairQuery, read, transferDay, type EvidenceReader } from './payment-graph.js'
import { createEvmPayments } from './evm-payments.js'
import { EVM_TX_INPUT, EXTRINSIC_INPUT } from './result/payments.js'

export type PaymentSource = {
  network: PaymentNetwork
  reader: EvidenceReader
  swapPeers?(payment: Payment): ReadonlySet<string> | undefined
  transaction(tx: string): Promise<Payment[] | undefined>
  pair(
    rows: Record<string, unknown>[],
    from: string,
    to: string,
    day: string
  ): Promise<Payment[] | undefined>
}

const selectionLimit = 200

// A native extrinsic can execute an EVM transaction. Its token logs
// have their own hash and contract, even for wrapped TAO. Only exclude
// a clear EVM sibling after checking the size of the complete result.
function tokenSibling(row: Record<string, unknown>, block: { height: number; time: number }) {
  const hex = (x: unknown) => typeof x === 'string' && /^0x[0-9a-f]{40}$/i.test(x)
  return (
    row.block_height === block.height &&
    row.block_timestamp === block.time &&
    typeof row.tx_id === 'string' &&
    EVM_TX_INPUT.test(row.tx_id) &&
    hex(row.asset_contract) &&
    !/^0x0{40}$/i.test(String(row.asset_contract)) &&
    (hex(row.from_address) || row.from_address === '') &&
    (hex(row.to_address) || row.to_address === '') &&
    (hex(row.from_address) || hex(row.to_address))
  )
}

// This key is the position of a native transfer in the warehouse.
// The embedded EVM transaction index is a different coordinate.
function extrinsic(row: Record<string, unknown>) {
  const key = row.tx_key
  if (
    typeof key !== 'number' ||
    !Number.isSafeInteger(key) ||
    key < 0 ||
    Math.floor(key / 1048576) !== row.block_height
  )
    return
  const tx = String(row.block_height) + '-' + (key % 1048576)
  return EXTRINSIC_INPUT.test(tx) ? tx : undefined
}

function substrate(reader: EvidenceReader) {
  // A point lookup by block and extrinsic uses the exact native position.
  // Some receipts return the embedded EVM hash as tx_id instead. A pair
  // lookup alone cannot recover that position from the EVM tx index.
  const verified = new Map<string, Payment>()
  const key = (hash: string, event: unknown, edge: unknown) => JSON.stringify([hash, event, edge])
  async function transaction(tx: string) {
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
          needsEcho: (row) => row.tx_id !== tx,
          query:
            `USE facts MATCH (a:Address)-[t:TRANSFER]->(b:Address) WHERE t.tx_id = "${tx}" AND ` +
            transferDay(block.day, selectionLimit),
        },
      ])
    ).get('payment')
    if (!rows || rows.length >= selectionLimit) return
    const id = rows[0]?.tx_id
    const hash = typeof id === 'string' && EVM_TX_INPUT.test(id) ? id.toLowerCase() : undefined
    if (rows.some((row) => row.tx_id !== id) || (rows.length && id !== tx && !hash)) return
    const nativeRows = hash ? rows.filter((r) => !tokenSibling(r, block)) : rows
    const payments = checkedPayments(
      nativeRows.map((row) => ({ ...row, tx_id: tx })),
      block.day,
      (p) => p.key[1] === tx && p.block === block.height && p.time === block.time
    )
    if (!hash || !payments) return payments
    for (const p of payments) {
      p.evmTxHash = hash
      verified.set(key(hash, p.key[2], p.key[3]), p)
    }
    return payments
  }
  return {
    transaction,
    async pair(rows: Record<string, unknown>[], from: string, to: string, day: string) {
      // Request the native key only for a new embedded transaction. Older
      // readers still support ordinary pair queries and explicit selections.
      const needsKey = rows.some(
        (r) =>
          typeof r.tx_id === 'string' &&
          EVM_TX_INPUT.test(r.tx_id) &&
          !verified.has(key(r.tx_id.toLowerCase(), r.event_index, r.edge_index))
      )
      let positions: Record<string, unknown>[] = []
      if (needsKey) {
        const query = pairQuery({ from, to }, day, false, true)
        const extra = (await read(reader, [{ id: 'positions', query }])).get('positions')
        if (!extra || extra.length >= pairLimit || extra.length !== rows.length) return
        positions = extra
      }
      const checked: Payment[] = []
      for (const row of rows) {
        const id = row.tx_id
        const hash = typeof id === 'string' && EVM_TX_INPUT.test(id) ? id.toLowerCase() : undefined
        const coord = hash && key(hash, row.event_index, row.edge_index)
        let known = coord ? verified.get(coord) : undefined
        if (coord && needsKey) {
          const points = positions.filter(
            (r) =>
              r.tx_id === id &&
              r.event_index === row.event_index &&
              r.edge_index === row.edge_index &&
              r.from_address === from &&
              r.to_address === to &&
              r.raw_amount === row.raw_amount &&
              r.block_timestamp === row.block_timestamp &&
              r.block_height === row.block_height
          )
          const native = points.length === 1 && extrinsic(points[0])
          if (!native) return
          if (!known) {
            const receipt = await transaction(native)
            known = receipt?.find(
              (p) =>
                p.evmTxHash === hash && p.key[2] === row.event_index && p.key[3] === row.edge_index
            )
          }
          if (known?.key[1] !== native) return
        }
        if (hash && (!known || (row.tx_key !== undefined && extrinsic(row) !== known.key[1])))
          return
        const [p] =
          checkedPayments(
            [known ? { ...row, tx_id: known.key[1] } : row],
            day,
            (p) => p.from === from && p.to === to
          ) ?? []
        if (!p) return
        if (
          known &&
          (known.time !== p.time ||
            known.block !== p.block ||
            known.from !== from ||
            known.to !== to ||
            known.raw !== p.raw)
        )
          return
        checked.push(known || p)
      }
      return uniquePayments(checked)
    },
  }
}

/** Per-request caches and the network route belong to this source only. */
export function paymentSource(network: PaymentNetwork, reader: EvidenceReader): PaymentSource {
  const adapter = isEvmNetwork(network) ? createEvmPayments(network, reader) : substrate(reader)
  const w = reader.receiptWindow
  if (!w) return { network, reader, ...adapter }
  const window = w
  async function bounded(rows: Payment[] | undefined) {
    if (network !== 'bittensor' || !rows) return withinWindow(window, rows)
    const last = rows.find((p) => p.block === window.finalHeight)
    if (!last) return withinWindow(window, rows)
    const header = (
      await read(reader, [
        {
          id: 'pin',
          query:
            'USE chain MATCH (b:Block {block_height: ' +
            last.block +
            '}) RETURN b.block_height, b.block_date, b.block_timestamp, b.native_block_hash',
        },
      ])
    ).get('pin')
    const block = checkedBlock(header, last.key[1])
    if (
      !block ||
      header?.[0]?.native_block_hash !== window.finalHash ||
      rows.some(
        (p) =>
          p.block === last.block &&
          (p.time !== block.time || (p.version !== undefined && p.version !== window.finalHash))
      )
    )
      return
    return withinWindow(
      window,
      rows.map((p) => (p.block === last.block ? { ...p, version: window.finalHash } : p))
    )
  }
  return {
    network,
    reader,
    ...adapter,
    transaction: async (tx) => bounded(await adapter.transaction(tx)),
    pair: async (rows, from, to, day) => bounded(await adapter.pair(rows, from, to, day)),
  }
}
