import { displayedPayment } from '../src/mcp/payment-evidence.js'
import { describe, it, expect } from 'vitest'
import { encodeAbiParameters, parseAbiParameters, toEventSelector, type Hex } from 'viem'
import { checkSource, payment, zeroTokenLog } from '../src/mcp/evm-payments.js'
import { swapContacts } from '../src/mcp/swap-contacts.js'
import { matchSale, nativeSaleCredit, saleNext } from '../src/mcp/sale-receipts.js'
import { settlement } from '../src/mcp/result/settlement.js'

const addr = (s: string) => ('0x' + s.repeat(40)) as Hex
const word = (n: number | string) => '0x' + BigInt(n).toString(16).padStart(64, '0')
const owner = addr('1'),
  payee = addr('2'),
  token = addr('a'),
  tx = word(19)
const expiry = 2000000000
const uid = (word(12) + owner.slice(2) + expiry.toString(16)) as Hex
function tradeData(output: Hex, id: Hex, bought = 77n, fee = 0n) {
  return encodeAbiParameters(parseAbiParameters('address,address,uint256,uint256,uint256,bytes'), [
    token,
    output,
    83n,
    bought,
    fee,
    id,
  ])
}

function example(native: boolean) {
  const output = addr(native ? 'e' : 'b')
  const transfer = toEventSelector('Transfer(address,address,uint256)')
  const trade = toEventSelector('Trade(address,address,address,uint256,uint256,uint256,bytes)')
  const slot = {
    blockHash: word(100),
    blockNumber: '0x7',
    transactionIndex: '0x0',
    from: addr('9'),
    to: settlement,
  }
  const logs = [
    {
      address: settlement,
      topics: [trade, word(owner)],
      data: tradeData(output, uid),
    },
    { address: token, topics: [transfer, word(owner), word(settlement)], data: word(83) },
    ...(native
      ? []
      : [{ address: output, topics: [transfer, word(settlement), word(payee)], data: word(77) }]),
  ]
  const order = {
    sell_token: token,
    buy_token: output,
    receiver: payee,
    sell_raw: '83',
    minimum_raw: '72',
    valid_to: expiry,
    payments: native
      ? [{ call_index: 44, from_address: settlement, to_address: payee, raw_amount: '77' }]
      : undefined,
  }
  const c = checkSource('robinhood', tx, {
    tx_key: 7 * 1048576,
    block_timestamp: 1800000000000,
    dex_source: {
      network: 'robinhood',
      tx_hash: tx,
      block_hash: slot.blockHash,
      transaction: { ...slot, hash: tx, value: '0x0', sell_order: order },
      receipt: {
        ...slot,
        transactionHash: tx,
        status: '0x1',
        logs: logs.map((l, i) => ({
          ...slot,
          ...l,
          transactionHash: tx,
          logIndex: '0x' + (i + 4).toString(16),
          removed: false,
        })),
      },
      trace_available: false,
      trace: null,
    },
  })!
  const debit = payment(c, 'erc20', 5, owner, settlement, 83n, {
    network: 'robinhood',
    symbol: 'A',
    contract: token,
    decimals: 18,
  })
  const payout = payment(c, 'erc20', 6, settlement, payee, 77n, {
    network: 'robinhood',
    symbol: 'B',
    contract: output,
    decimals: 6,
  })
  return { c, debit, payout }
}

it('uses a swap emitter only as a pair lookup for the sold token', () => {
  const { c, debit, payout } = example(false)
  const pool = addr('8')
  const logs = c.source.receipt.logs
  const swapped = toEventSelector(
    'Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)'
  )
  logs.push({
    ...logs[1],
    address: pool,
    logIndex: 7,
    topics: [swapped, word(1), word(owner)],
    data: encodeAbiParameters(parseAbiParameters('int128,int128,uint160,uint128,int24,uint24'), [
      -83n,
      77n,
      1n << 96n,
      100000n,
      -5,
      3000,
    ]),
  })
  expect(swapContacts(c, [debit]).size).toBe(0)
  logs.push({ ...logs[1], logIndex: 8, topics: [logs[1].topics[0], word(settlement), word(pool)] })
  expect(swapContacts(c, [debit, payout]).get(token)).toEqual(new Set([pool]))
  expect(swapContacts(c, [payout]).size).toBe(0)
  const data = logs[3].data
  logs[3].data = data.slice(0, -64)
  expect(swapContacts(c, [debit]).size).toBe(0)
  logs[3].data = data
  logs[4].data = word(0)
  expect(swapContacts(c, [debit]).size).toBe(0)
})

it('requires a checked zero transfer at the exact graph position before excluding it', () => {
  const { c } = example(true)
  const row = {
    kind: 'token',
    token_standard: 'ERC20',
    raw_amount: '0',
    edge_index: 0,
    event_index: 5,
    evidence_state: 'RAW_CAPTURED_V1',
    from_address: owner,
    to_address: settlement,
    asset_contract: token,
    tx_id: c.tx,
    block_height: c.block,
    block_timestamp: c.time,
  }
  expect(zeroTokenLog(c, row)).toBe(false)
  c.source.receipt.logs[1].data = word(0)
  expect(zeroTokenLog(c, row)).toBe(true)
  for (const change of [
    { event_index: 4 },
    { to_address: payee },
    { block_hash: word(44) },
    { asset_contract: owner },
  ])
    expect(zeroTokenLog(c, { ...row, ...change })).toBe(false)
  c.source.receipt.status = '0x0'
  expect(zeroTokenLog(c, row)).toBe(false)
})

describe('direct settlement', () => {
  it('requires the named payee and a real credit with the order and debit', () => {
    const { c, debit, payout } = example(false)
    expect(matchSale(c, debit, [debit, payout])?.sale).toMatchObject({
      trade_event: 4,
      order_uid: uid,
      seller: owner,
      receiver: payee,
      buy_raw: '77',
      credit: payout.proof,
    })
    expect(matchSale(c, debit, [debit])).toBeUndefined()
    expect(matchSale(c, debit, [{ ...payout, to: owner }])).toBeUndefined()
    c.source.transaction.sell_order!.valid_to--
    expect(matchSale(c, debit, [debit, payout])).toBeUndefined()
  })
  it('accepts a unique internal payment once and refuses ambiguous native proceeds', () => {
    const { c, debit } = example(true)
    const sale = matchSale(c, debit, [debit])
    expect(sale?.credit.key).toEqual(['robinhood', tx, 44, 2])
    expect(sale?.sale).toMatchObject({ receiver: payee, buy_contract: 'native', buy_raw: '77' })
    const list = c.source.transaction.sell_order!.payments!
    list.push({ ...list[0], call_index: 45 })
    expect(matchSale(c, debit, [debit])).toBeUndefined()
    list.length = 0
    expect(matchSale(c, debit, [debit])).toBeUndefined()
  })
})

it('reselects the exact native proceeds and rejects a conflicting trace, wrong call or payee', () => {
  const { c, debit } = example(true)
  const selected = nativeSaleCredit(c, [debit], 44)!
  expect(selected.to).toBe(payee)
  expect(nativeSaleCredit(c, [debit], 43)).toBeUndefined()
  const { sale } = matchSale(c, debit, [debit])!
  const credit = displayedPayment('observed', selected, c.block, c.time, debit.key, 1)
  const end = '2027-01-16T00:00:00Z'
  expect(saleNext(sale, [credit], end)).toMatchObject([
    {
      arguments: {
        network: 'robinhood',
        tx_hash: tx,
        event_index: 44,
        edge_index: 2,
        bridge_end: end,
      },
    },
  ])
  expect(saleNext(sale, [{ ...credit, to_address: owner }], end)).toEqual([])
  expect(matchSale(c, debit, [debit, { ...selected, raw: '78' }])).toBeUndefined()
  c.source.trace_available = true
  expect(matchSale(c, debit, [debit])).toBeUndefined()
  expect(matchSale(c, debit, [debit, selected])?.credit).toEqual(selected)
})

function withoutOrder() {
  const { c, debit } = example(true)
  const t = c.source.transaction
  const order = t.sell_order!
  delete t.sell_order
  t.native_calls = [{ ...order.payments![0], to_address: owner }]
  return { c, debit, t, order, calls: t.native_calls, logs: c.source.receipt.logs }
}

const otherUid = (word(13) + payee.slice(2) + expiry.toString(16)) as Hex
function batch() {
  const receipt = withoutOrder()
  const { logs, calls, c } = receipt
  logs.push(
    {
      ...logs[0],
      logIndex: 6,
      topics: [logs[0].topics[0], word(payee)],
      data: tradeData(addr('e'), otherUid, 99n),
    },
    { ...logs[1], logIndex: 7, topics: [logs[1].topics[0], word(payee), word(settlement)] }
  )
  calls.push({ ...calls[0], call_index: 48, to_address: payee, raw_amount: '99' })
  const other = payment(c, 'erc20', 7, payee, settlement, 83n, receipt.debit.asset)
  return { ...receipt, other }
}

it('selects each seller by exact payout position in the same batch', () => {
  const { c, debit, other, logs } = batch()
  const rows = [debit, other]
  expect(nativeSaleCredit(c, rows, 44)).toMatchObject({ to: owner, raw: '77' })
  expect(nativeSaleCredit(c, rows, 48)).toMatchObject({ to: payee, raw: '99' })
  expect(nativeSaleCredit(c, rows, 46)).toBeUndefined()
  logs[2].data = tradeData(addr('e'), otherUid, 99n, 1n)
  expect(matchSale(c, debit, rows)?.sale).toMatchObject({
    seller: owner,
    receiver: owner,
    trade_event: 4,
  })
  expect(matchSale(c, other, rows)).toBeUndefined()
})

it('requires a routed call for a single trade without terms and never overrides an order', () => {
  const { c, debit, t, order, calls } = withoutOrder()
  expect(matchSale(c, debit, [debit])).toBeUndefined()
  t.to = c.source.receipt.to = addr('8')
  expect(matchSale(c, debit, [debit])?.credit.to).toBe(owner)
  t.sell_order = order
  expect(matchSale(c, debit, [debit])).toBeUndefined()
  delete t.sell_order
  calls[0].to_address = payee
  expect(matchSale(c, debit, [debit])).toBeUndefined()
})

it('refuses ambiguous batch amounts, malformed or repeated trades and conflicting calls', () => {
  const { c, debit, calls, logs } = batch()
  const select = () => matchSale(c, debit, [debit])
  const original = logs[2]
  logs[2] = { ...original, data: tradeData(addr('e'), otherUid) }
  expect(select()).toBeUndefined()
  logs[2].data = '0x'
  expect(select()).toBeUndefined()
  logs.push({ ...original, logIndex: 8 })
  logs[2] = original
  expect(select()).toBeUndefined()
  logs.pop()
  calls.push({ ...calls[0], call_index: 50, to_address: payee })
  expect(select()).toBeUndefined()
  calls.pop()
  calls[1].call_index = calls[0].call_index
  expect(select()).toBeUndefined()
})
