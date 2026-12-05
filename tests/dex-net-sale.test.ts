import { describe, expect, it } from 'vitest'
import { toEventSelector } from 'viem'
import { decodeDexSource } from '../src/mcp/dex-transaction.js'

const curve = '0x8c2c7e5e0b0c2afa03bed452e861c3f2bd744ce0'
const token = '0xfd68ee5d93d213c69a2b3e9bfd56a85d98815555'
const implementation = '0x4d5f43b4bd82c0d6a14767a3ce37a01827b99de2'
const seller = '0x' + 'ab'.repeat(20)
const word = (n: number) => n.toString(16).padStart(64, '0')
const topic = (a: string) => '0x' + a.slice(2).padStart(64, '0')
const pin = {
  network: 'robinhood',
  tx_hash: '0x' + '01'.repeat(32),
  expected_block_hash: '0x' + '02'.repeat(32),
}

function directSale(payouts: number[]) {
  const sold = {
    address: token,
    topics: [toEventSelector('Transfer(address,address,uint256)'), topic(seller), topic(curve)],
    data: '0x' + word(7),
  }
  const sale = {
    address: curve,
    topics: [toEventSelector('Sell(address,uint256,uint256,uint256)'), topic(seller)],
    data: '0x' + word(7) + word(100) + word(95),
  }
  const calls = [
    { type: 'CALL', from: curve, to: token, logs: [{ ...sold, position: '0x0' }] },
    ...payouts.map((n) => ({
      type: 'CALL',
      from: curve,
      to: seller,
      value: '0x' + n.toString(16),
    })),
  ]
  const receipt = {
    transactionHash: pin.tx_hash,
    blockHash: pin.expected_block_hash,
    status: '0x1',
    logs: [sold, sale].map((r, i) => ({
      ...r,
      transactionHash: pin.tx_hash,
      blockHash: pin.expected_block_hash,
      logIndex: '0x' + i,
    })),
  }
  const source = {
    ...pin,
    block_hash: pin.expected_block_hash,
    transaction: {
      hash: pin.tx_hash,
      blockHash: pin.expected_block_hash,
      from: seller,
      to: curve,
      value: '0x0',
    },
    receipt,
    trace: {
      type: 'CALL',
      from: seller,
      to: curve,
      calls: [
        {
          type: 'DELEGATECALL',
          from: curve,
          to: implementation,
          calls,
          logs: [{ ...sale, position: '0x' + calls.length.toString(16) }],
        },
      ],
    },
  }
  return decodeDexSource(pin, source).result
}

describe('direct fee-curve sales', () => {
  it('uses the witnessed net payment and the seller’s token transfer', () => {
    expect(directSale([95]).swaps[0]).toMatchObject({
      outcome: 'route_proven',
      payer: seller,
      receiver: seller,
      input: { amount: '7', source_step: 'log:0' },
      output: { amount: '95', source_step: 'call:3' },
    })
  })
  it.each([[100], [95, 95]])(
    'withholds attribution for unmatched or ambiguous payments',
    (...amounts) => {
      expect(directSale(amounts).swaps).toEqual([
        {
          source_step: 'log:1',
          outcome: 'decoded_but_attribution_unresolved',
          references: ['log:1'],
        },
      ])
    }
  )
})
