import { encodeAddress } from '@polkadot/util-crypto'
import { expect, it } from 'vitest'
import { readTrail, dayMs, maxLinks, sharedActivity } from '../src/mcp/payment-discovery.js'
import { paymentSource } from '../src/mcp/payment-source.js'
import { trailContacts } from '../src/mcp/trail-contacts.js'
import { graph, deposit, recipient, seed, sender, payment, other, start } from './trail-fixture.js'

it('requires distinct in-window peers on both sides of a busy EVM wallet', async () => {
  const address = (n: number) => '0x' + n.toString(16).padStart(40, '0')
  const anchor = address(200)
  const peer = (i: number, at: number) => ({
    anchor,
    peer: address(i),
    first_seen_timestamp: at,
    last_seen_timestamp: start + dayMs,
  })
  const old = Array.from({ length: maxLinks + 1 }, (_, i) => peer(i + 1, start - 1))
  const reader = graph([])
  reader.receiptWindow = {
    start,
    endExclusive: start + dayMs,
    finalHeight: 8,
    finalHash: '0x' + 'b'.repeat(64),
  }
  let probes = 0
  let outbound = [peer(90, start), peer(91, start + 1)]
  reader.checkedRead = async (queries, network) => {
    probes++
    expect(network).toBe('ethereum')
    expect(queries).toHaveLength(2)
    for (const { query } of queries)
      expect(query).toContain('AND f.first_seen_timestamp >= ' + start)
    return new Map(
      queries.map(({ id, query }) => [
        id,
        query.includes(']->(b:') ? outbound : [peer(92, start), peer(93, start)],
      ])
    )
  }
  const check = () => sharedActivity(anchor, 'ethereum', reader, old, old)
  expect(await check()).toBe(true)
  outbound = [peer(90, start), peer(90, start + 1)]
  expect(await check()).toBe(false)
  outbound = [peer(90, start), peer(91, start + dayMs)]
  expect(await check()).toBe(false)
  expect(await sharedActivity(anchor, 'ethereum', reader, old.slice(1), old)).toBe(false)
  expect(await sharedActivity(anchor, 'ethereum', reader, old, [...old].reverse())).toBe(false)
  expect(probes).toBe(3)
})

const wallet = (i: number) => encodeAddress(new Uint8Array(32).fill(i), 42)
const day = Date.UTC(2025, 0, 2)
const lead = wallet(92)
const secondDeposit = wallet(93)
const value = '9007199254740993'
const destinations = Array.from({ length: maxLinks }, (_, i) =>
  payment(103 + i, recipient, wallet(10 + i), i === 0 ? '9007199254740992' : '1')
)
const ledger = [
  seed,
  payment(101, other, recipient, '1'),
  ...destinations,
  payment(200, recipient, lead, value),
  payment(201, recipient, secondDeposit, '2'),
  payment(202, lead, deposit, '12'),
  payment(203, lead, deposit, '23'),
  payment(204, deposit, sender, '4'),
]
async function review(missing?: number, tie = false, unnamed?: string) {
  const transfers = ledger.map((p) =>
    tie && p.block_height === 103 ? { ...p, raw_amount: value } : p
  )
  const profiles = {
    [secondDeposit]: { roles: ['exchange_deposit'], name: 'Market' },
    ...(unnamed ? { [unnamed]: { roles: ['exchange_deposit'] } } : {}),
  }
  const provider = graph(transfers, transfers, {}, profiles)
  provider.receiptWindow = {
    start: start - 1000,
    endExclusive: day + dayMs,
    finalHeight: 10000,
    finalHash: '0x' + 'b'.repeat(64),
  }
  const source = paymentSource('bittensor', provider)
  const [picked] = (await source.transaction(seed.tx_id))!
  const recorded = transfers.filter((p) => p.block_height !== missing)
  const batch = provider.graphQueryBatch
  provider.graphQueryBatch = async (args) => {
    const continued = args.queries.find((q) => q.query.includes('AND f.first_seen_timestamp >='))
    const resume = continued?.query.match(/AND f\.first_seen_timestamp >= (\d+)/)
    const page = transfers.filter(
      (p) =>
        p.from_address !== recipient ||
        (resume ? p.block_timestamp >= Number(resume[1]) : p.block_height <= 200)
    )
    return graph(recorded, page, {}, profiles).graphQueryBatch(args)
  }
  const trail = await readTrail(picked, [], source, {})
  expect(trail?.kind).toBe('page')
  if (trail?.kind !== 'page') throw Error('missing trail')
  expect(trail.allRows.map((p) => p.reason)).toEqual(['SHARED_ACTIVITY'])
  expect(trail.limited).toBe(false)
  const info = (await trailContacts(
    trail.allRows,
    'bittensor',
    trail.checkedPayments,
    provider,
    provider
  ))!.related
  provider.graphQueryBatch = batch
  return info
}
it('stops at shared activity and separately proves the largest later recipient and deposits to the same venue', async () => {
  const info = await review()
  expect(info.shared_follow_up).toEqual([
    {
      wallet: recipient,
      recipients: maxLinks + 2,
      day: '2025-01-02',
      basis: 'largest_native_recipient',
      outcome: 'deposit',
      source_attribution: 'unknown',
    },
  ])
  expect(info.extra_receipts.map((r) => r.block_height)).toEqual([200, 201, 202, 203])
  expect(info.exchange_links).toBe(2)
  expect(info.links_without_receipts).toBe(0)
  expect(info.unchecked_wallets).toBe(0)
})
it('does not rank partial or tied follow-up payments', async () => {
  const absent = await review(114)
  expect(absent.shared_follow_up?.[0].outcome).toBe('incomplete')
  expect(absent.extra_receipts).toEqual([])
  const tied = await review(undefined, true)
  expect(tied.shared_follow_up?.[0].outcome).toBe('no_unique_recipient')
  expect(tied.extra_receipts).toEqual([])
})

it('keeps an unnamed direct or onward deposit unresolved', async () => {
  for (const address of [lead, secondDeposit, deposit]) {
    const info = await review(undefined, false, address)
    expect(info.shared_follow_up?.[0].outcome).toBe('incomplete')
    expect(info.extra_receipts).toEqual([])
  }
})
