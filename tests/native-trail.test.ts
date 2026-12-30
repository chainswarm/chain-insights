import { describe, expect, it } from 'vitest'
import {
  decideNativeTrail,
  nativeTransferKey,
  type NativeTransfer,
  type NativeWalkInput,
} from '../src/investigation/payments/native-trail.js'

function move(block: number, from: string, to: string, raw: string, event = 1): NativeTransfer {
  return {
    block,
    position: 3,
    event,
    edge: 0,
    from,
    to,
    raw,
    time: block * 12000,
    usdE8: '2100000000',
  }
}
const root = move(100, 'victim', 'root', '9007199254740993')
function fixture(payments: NativeTransfer[]): NativeWalkInput {
  const transfers = [root, ...payments]
  const wallets = new Map(
    [...new Set(transfers.flatMap((t) => [t.from, t.to]))].map(
      (address) => [address, { roles: [], firstFunded: 1, senders: 1, degree: 4 }] as const
    )
  )
  return {
    seed: { kind: 'report', drain: root },
    head: 801,
    transfers,
    wallets,
    complete: new Set(wallets.keys()),
  }
}
describe('native reported theft', () => {
  it('spends older funds first, follows an outside deposit and stops at its exchange', () => {
    const input = fixture([
      move(99, 'other', 'relay', '7'),
      move(104, 'deposit', 'service', '18'),
      move(102, 'relay', 'deposit', '18'),
      move(101, 'root', 'relay', '15'),
      move(103, 'relay', 'relay', '5'),
      move(99, 'fund', 'root', '8', 2),
      move(100, 'root', 'past', '8', 0),
    ])
    input.wallets.set('deposit', {
      roles: ['deposit'],
      name: 'Market',
      firstFunded: 102,
      senders: 2,
      degree: 2,
    })
    input.wallets.set('service', {
      roles: ['exchange'],
      name: 'Market',
      firstFunded: 1,
      senders: 200,
      degree: 30000,
    })
    const trail = decideNativeTrail(input)
    expect(trail.steps.map((s) => [s.payment.to, s.share, s.reason])).toEqual([
      ['relay', '15', 'FRESH_WALLET'],
      ['deposit', '11', 'DEPOSIT_PASSED'],
      ['service', '11', 'EXCHANGE'],
    ])
    expect(trail.open).toContainEqual({ address: 'relay', raw: '4' })
    expect(trail.through).toBe(501)
    expect(trail.needs).toEqual([])
    expect(nativeTransferKey(trail.steps[2].payment)).toBe('104-3.1.0')
  })
  it('follows a return to a reached wallet, protects the victim and holds the last 300 blocks', () => {
    const input = fixture([
      move(101, 'root', 'a', '44'),
      move(102, 'a', 'b', '33'),
      move(103, 'b', 'a', '20'),
      move(104, 'a', 'victim', '5'),
      move(105, 'a', 'root', '2'),
      move(502, 'a', 'far', '3'),
    ])
    input.wallets.set('a', {
      roles: ['subnet', 'subnet_dissolved'],
      firstFunded: 101,
      senders: 2,
      degree: 6,
    })
    expect(decideNativeTrail(input).steps.map((s) => s.reason)).toEqual([
      'SUBNET_DISSOLVED',
      'FRESH_WALLET',
      'FRESH_WALLET',
      'PROTECTION',
      'ROOT_RETURN',
    ])
    input.complete.delete('a')
    const held = decideNativeTrail(input)
    expect(held.needs).toContain('a')
    expect(held.through).toBeNull()
  })
})

it('merges receipts once and keeps the order of mixed lots through a split', () => {
  const a = move(101, 'root', 'a', '9')
  const b = move(102, 'root', 'a', '6')
  const input = fixture([
    b,
    a,
    a,
    move(103, 'a', 'b', '13'),
    move(104, 'b', 'c', '6'),
    move(105, 'b', 'd', '7'),
  ])
  const openings = new Map([...input.wallets.keys()].map((k) => [k, '0']))
  openings.set('a', '4')
  const trail = decideNativeTrail({ ...input, openings })
  expect(trail.steps.map((s) => s.share)).toEqual(['9', '6', '9', '2', '7'])
  expect(trail.open).toContainEqual({ address: 'a', raw: '6' })
  openings.delete('a')
  expect(decideNativeTrail({ ...input, openings }).steps.map((s) => s.share)).toEqual(['9', '6'])
  expect(
    decideNativeTrail({ ...input, transfers: [...input.transfers, { ...a, raw: '10' }] }).through
  ).toBeNull()
})

it('keeps possible withdrawals separate and withholds ambiguous matches', () => {
  const candidate = move(102, 'service', 'payee', '99')
  const input = fixture([
    move(101, 'root', 'deposit', '100'),
    candidate,
    move(105, 'deposit', 'service', '100'),
    move(106, 'service', 'payee', '98'),
    move(402, 'service', 'payee', '99'),
  ])
  input.wallets.set('deposit', { roles: ['deposit'] })
  input.wallets.set('service', { roles: ['hot_wallet'] })
  const trail = decideNativeTrail(input)
  expect(trail.candidates).toEqual([candidate])
  expect(trail.cluster).toEqual(['root'])
  const second = move(401, 'service', 'payee', '100')
  const ambiguous = decideNativeTrail({ ...input, transfers: [second, ...input.transfers] })
  expect(ambiguous.candidates).toEqual([])
  expect(ambiguous.ambiguities).toEqual([[candidate, second]])
})

it('withholds a later share when earlier spending disproves the opening balance', () => {
  const trail = decideNativeTrail(
    fixture([move(99, 'root', 'past', '8'), move(101, 'root', 'out', '5')])
  )
  expect(trail.steps).toEqual([])
  expect(trail.needs).toContain('root')
  expect(trail.through).toBeNull()
})

it('keeps principal through a Root stake and treats excess rao as untraced', () => {
  const input = fixture([move(101, 'root', 'owner', '9'), move(104, 'owner', 'end', '11')])
  const stake = { owner: 'owner', hotkey: 'validator', position: 0, event: 3 }
  const result = decideNativeTrail({
    ...input,
    stakes: [
      { ...stake, side: 'stake', raw: '9', block: 102, time: 102 * 12000 },
      { ...stake, side: 'unstake', raw: '11', block: 103, time: 103 * 12000 },
    ],
  })
  expect(result.steps.map((s) => s.share)).toEqual(['9', '9'])
  expect(result.steps[1].after.to).toBe('owner')
})
