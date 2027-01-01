import { describe, expect, it } from 'vitest'
import { encodeAbiParameters, parseAbiParameters, toEventSelector, type Hex } from 'viem'
import {
  outsideRoute,
  matchesRoute,
  readDispatch,
  readExecution,
} from '../src/mcp/ccip-receipts.js'
import { checkSource, issuances, payment } from '../src/mcp/evm-payments.js'
import { displayedPayment } from '../src/mcp/payment-evidence.js'
import { savedReader } from '../src/mcp/trail-batches.js'
import { trailContacts } from '../src/mcp/trail-contacts.js'
import type { Span } from '../src/mcp/bridge-coverage.js'

const addr = (s: string) => ('0x' + s.repeat(40)) as Hex
const word = (n: number | string) => '0x' + BigInt(n).toString(16).padStart(64, '0')
const sender = addr('1'),
  recipient = addr('2'),
  pool = addr('3'),
  remote = addr('4'),
  token = addr('5'),
  out = addr('6'),
  on = addr('7'),
  off = addr('8')
const id = word(123)
const ccip = {
  origin_selector: '11',
  destination_selector: '12',
  source_pool: pool,
  destination_pool: remote,
  on_ramp: on,
  off_ramp: off,
}
const at = Date.UTC(2025, 2, 2)
const source: Span = {
  protocol: 'CCIP',
  ccip,
  chain_id: '964',
  counterpart_chain_id: '4663',
  direction: 'OUTBOUND',
  emitter: on,
  version: 'onramp-2.0.0',
  decoder_digest: word(77),
  start: at,
  end_exclusive: at + 2000,
  first: 9,
  last: 10,
  final_height: 11,
  final_hash: word(8),
  canonical_logs: 1,
  matched_logs: 1,
  reconciled: true,
  assets: [{ input: { contract: token, decimals: 18 }, output: { contract: out, decimals: 18 } }],
}
const destination: Span = {
  ...source,
  chain_id: '4663',
  counterpart_chain_id: '964',
  direction: 'INBOUND',
  emitter: off,
  version: 'offramp-2.0.0',
}
function check(origin: boolean, logs: { address: string; topics: string[]; data: string }[]) {
  const slot = { blockHash: word(99), blockNumber: '0xa', transactionIndex: '0x0' }
  const tx = word(origin ? 20 : 21),
    endpoints = { from: sender, to: pool }
  return checkSource(origin ? 'bittensor_evm' : 'robinhood', tx, {
    tx_key: 10 * 1048576,
    block_timestamp: at + (origin ? 0 : 1000),
    dex_source: {
      network: origin ? 'bittensor' : 'robinhood',
      tx_hash: tx,
      block_hash: slot.blockHash,
      transaction: { ...slot, ...endpoints, hash: tx, value: '0x0' },
      receipt: {
        ...slot,
        ...endpoints,
        transactionHash: tx,
        status: '0x1',
        logs: logs.map((l, i) => ({
          ...l,
          ...slot,
          transactionHash: tx,
          removed: false,
          logIndex: '0x' + (i + 12).toString(16),
        })),
      },
      trace_available: false,
      trace: null,
    },
  })!
}
const transfer = toEventSelector('Transfer(address,address,uint256)')
const debit = { address: token, topics: [transfer, word(sender), word(pool)], data: word(83) }
const lock = {
  address: pool,
  topics: [toEventSelector('Locked(address,uint256)'), word(on)],
  data: word(83),
}
const issue = { address: out, topics: [transfer, word(0), word(recipient)], data: word(83) }
const mint = {
  address: remote,
  topics: [toEventSelector('Minted(address,address,uint256)'), word(off), word(recipient)],
  data: word(83),
}
function packet() {
  const short = (a: string) => '14' + a.slice(2)
  const move = '01' + word(83).slice(2) + [pool, token, out, recipient].map(short).join('') + '0000'
  return ('0x01' +
    [11, 12, 13].map((n) => n.toString(16).padStart(16, '0')).join('') +
    '00'.repeat(44) +
    [on, off, sender, recipient].map(short).join('') +
    '0000' +
    (move.length / 2).toString(16).padStart(4, '0') +
    move +
    '0000') as Hex
}
const dispatch = {
  address: on,
  topics: [
    toEventSelector(
      'CCIPMessageSent(uint64,address,bytes32,address,uint256,bytes,(address,uint32,uint32,uint256,bytes)[],bytes[])'
    ),
    word(12),
    word(sender),
    id,
  ],
  data: encodeAbiParameters(
    parseAbiParameters('address,uint256,bytes,(address,uint32,uint32,uint256,bytes)[],bytes[]'),
    [token, 83n, packet(), [], []]
  ),
}
const execute = (state: number) => ({
  address: off,
  topics: [
    toEventSelector('ExecutionStateChanged(uint64,uint64,bytes32,uint8,bytes)'),
    word(11),
    word(13),
    id,
  ],
  data: encodeAbiParameters(parseAbiParameters('uint8,bytes'), [state, '0x']),
})

describe('CCIP receipts', () => {
  it('stops at a covered source pool without recruiting its other users', async () => {
    const tx = check(true, [debit, lock, dispatch])
    const paid = payment(tx, 'erc20', 12, sender, pool, 83n, {
      network: 'bittensor_evm',
      contract: token,
      decimals: 18,
      symbol: 'Token',
    })
    const row = displayedPayment('selected', paid, tx.block, tx.time)
    const contacts = async (span: Span) => {
      const reader = savedReader({
        checked: {},
        billed: 0,
        coverage: [span],
        window: { start: at, endExclusive: at + 2000, finalHeight: 11, finalHash: word(8) },
      })
      return (await trailContacts([row], 'bittensor_evm', [paid], reader, reader))?.related
    }
    expect(await contacts(source)).toMatchObject({
      unchecked_wallets: 0,
      total_links: 1,
      total_extra_receipts: 0,
      links: [{ to_service: 'bridge', receipts: 1, to_address: pool }],
    })
    for (const other of [
      destination,
      { ...source, last: 9 },
      { ...source, end_exclusive: at },
      { ...source, ccip: { ...ccip, source_pool: remote } },
      { ...source, assets: destination.assets.map((a) => ({ ...a, input: a.output })) },
    ]) {
      expect((await contacts(other))?.unchecked_wallets).toBe(1)
    }
  })
  it('requires the complete pinned route before interpreting an empty day', () => {
    const sent = readDispatch(check(true, [debit, lock, dispatch]), 14, id, source)!
    expect(matchesRoute(destination, sent.ccip!)).toBe(true)
    for (const k of Object.keys(ccip)) {
      const wrong = {
        ...destination,
        ccip: { ...ccip, [k]: k.includes('selector') ? '55' : addr('9') },
      }
      expect(matchesRoute(wrong, sent.ccip!)).toBe(false)
    }
  })
  it('records an unpaired mint without a payer or allocation', () => {
    const issued = issuances(check(false, [issue, mint]))
    expect(issued).toMatchObject([
      { kind: 'issuance', recipient, asset_contract: out, raw_amount: '83', log_index: 12 },
    ])
    expect(issued[0]).not.toHaveProperty('from_address')
    expect(issued[0]).not.toHaveProperty('share_raw')
    expect(issuances(check(true, [debit, lock]))).toEqual([])
  })
  it('distinguishes an equal transfer, resolves a pool-backed mint and preserves a failure', () => {
    const first = { ...debit, topics: [transfer, word(sender), word(recipient)] }
    const sent = readDispatch(check(true, [first, debit, lock, dispatch]), 15, id, source)!
    expect(sent.debit).toMatchObject({ receiver: pool, sender, raw: '83', dispatchLog: 15 })
    expect(
      readExecution(check(false, [issue, mint, execute(2)]), 14, destination, sent)
    ).toMatchObject({
      status: 'success',
      credit: { event: 12, recipient, contract: out, raw: '83' },
    })
    expect(readExecution(check(false, [execute(3)]), 12, destination, sent)).toMatchObject({
      status: 'failed',
    })
    expect(readExecution(check(false, [issue, execute(2)]), 13, destination, sent)).toBeUndefined()
    expect(
      readDispatch(check(true, [debit, debit, lock, dispatch]), 15, id, source)
    ).toBeUndefined()
    expect(
      readDispatch(check(true, [debit, lock, dispatch]), 14, id, {
        ...source,
        ccip: { ...ccip, destination_selector: '99' },
      })
    ).toBeUndefined()
  })
})

it('keeps a different destination selector local and requires its pinned dispatch', () => {
  const local = check(true, [dispatch])
  const span = { ...source, ccip: { ...ccip, destination_selector: '42' } }
  expect(outsideRoute(local, span, sender, id, '12')).toBe(12)
  expect(outsideRoute(local, source, sender, id, '12')).toBeUndefined()
  expect(outsideRoute(local, span, sender, word(77), '12')).toBeUndefined()
  expect(outsideRoute(local, span, recipient, id, '12')).toBeUndefined()
  expect(outsideRoute(local, span, sender, id, '11')).toBeUndefined()
})
