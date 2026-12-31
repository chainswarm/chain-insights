import { describe, expect, it } from 'vitest'
import {
  traceSelectedPayments,
  observedMovements,
  exposureContacts,
  type PaymentChoice,
  type TraceAsset,
  type TraceInput,
  type TraceReceipt,
} from '../src/investigation/payments/index.js'

const asset: TraceAsset = { network: 'bittensor', symbol: 'TAO', contract: 'native', decimals: 9 }
function receipt(block: number, from: string, to: string, raw: string): TraceReceipt {
  const tx = block + '-1'
  return {
    network: 'bittensor',
    block,
    position: 1,
    tx,
    version: 'sample',
    time: 1000 * block,
    state: 'complete',
    movements: [
      {
        key: ['bittensor', tx, 2, 0],
        from,
        to,
        asset,
        raw,
        proof: tx + '.2.0',
        destination: { kind: 'wallet' },
      },
    ],
  }
}
const seed = receipt(2, 'sender', 'recipient', '9007199254740993')
const payout = receipt(3, 'recipient', 'next', '9007199254740994')
const selected = seed.movements[0].key
const input: TraceInput = {
  receipts: [seed, payout],
  selected: [selected],
  openings: ['recipient', 'next'].map((account) => ({
    account,
    asset,
    raw: account === 'recipient' ? '2' : '0',
    proof: 'prior',
  })),
  coverage: [{ network: 'bittensor', block: 3, version: 'sample', kind: 'complete' }],
}
describe('exact receipt allocation', () => {
  it('pins the entire EVM page, including unread transfers, revision and starting ledger', () => {
    const data = structuredClone(input)
    const network = 'ethereum'
    for (const r of data.receipts) {
      r.network = network
      for (const p of r.movements) {
        p.key = [network, r.tx, p.key[2], p.key[3]]
        p.asset = { ...p.asset, network }
      }
    }
    data.selected = [data.receipts[0].movements[0].key]
    data.coverage[0].network = network
    for (const p of data.openings) p.asset = { ...p.asset, network }
    data.ledgerRange = {
      network,
      start: { block: 2, hash: 'first' },
      end: { block: 3, hash: 'last' },
      digest: 'one',
    }
    const previous = { input: data, result: traceSelectedPayments({ input: data, limit: 1 }) }
    expect(previous.result.status).toBe('continue')
    for (const change of [
      (c: TraceInput) => {
        c.coverage[0].version = 'two'
      },
      (c: TraceInput) => {
        c.ledgerRange!.network = 'robinhood'
      },
      (c: TraceInput) => {
        c.ledgerRange!.digest = 'two'
      },
      (c: TraceInput) => {
        c.receipts[1].movements[0].raw = '1'
      },
    ]) {
      const current = structuredClone(data)
      change(current)
      const result = traceSelectedPayments({ input: current, previous, limit: 1 })
      expect(result).toMatchObject({
        status: 'waiting',
        processed: 1,
        legs: previous.result.legs,
        checked: previous.result.checked,
        gaps: ['Saved payment evidence changed.'],
      })
    }
    expect(traceSelectedPayments({ input: data, previous, limit: 1 })).toEqual(
      traceSelectedPayments({ input: data, limit: 2 })
    )
  })
  it('resumes at a whole transaction and consumes earlier money first', () => {
    const result = traceSelectedPayments({ input, limit: 1 })
    expect(result.status).toBe('continue')
    const done = traceSelectedPayments({ input, limit: 1, previous: { input, result } })
    expect(done).toEqual(traceSelectedPayments({ input, limit: 32 }))
    expect(done.legs.map((l) => l.share)).toEqual(['9007199254740993', '9007199254740992'])
    expect(done.open.map((l) => l.raw).sort()).toEqual(['1', '9007199254740992'])
  })
  it('retains the payment as observed when its opening balance is unknown', () => {
    const partial = { ...input, openings: [] }
    const result = traceSelectedPayments({ input: partial, limit: 32 })
    expect(result.status).toBe('waiting')
    expect(result.legs.map((l) => l.key)).toEqual([selected])
    expect(observedMovements(partial, new Set()).map((m) => m.payment.key)).toEqual([
      payout.movements[0].key,
    ])
  })
  it('shows contacts without counting selected payments or walking through services', () => {
    const receipts = [seed, payout, receipt(4, 'next', 'end', '1')].map((r): PaymentChoice => ({
      ...r.movements[0],
      time: r.time,
      block: r.block,
    }))
    const base = {
      receipts,
      account: 'recipient',
      cutoff: receipts[0],
      exclude: [selected],
      services: new Set<string>(),
    }
    const contacts = exposureContacts(base)
    expect(contacts.contacts.map((x) => x.payments.length)).toEqual([1, 2])
    expect(exposureContacts({ ...base, services: new Set(['next']) }).contacts).toHaveLength(1)
    expect(
      exposureContacts({ ...base, exclude: [selected, payout.movements[0].key] }).contacts
    ).toEqual([])
  })
})
