import { describe, expect, it } from 'vitest'
import {
  traceCrossings,
  type CrossingStep,
  type CrossingSend,
} from '../src/investigation/payments/crossings.js'
import type { TraceReceipt, TraceAsset, TracePayment } from '../src/investigation/payments/types.js'

const native: TraceAsset = { network: 'bittensor', symbol: 'TAO', contract: 'native', decimals: 9 }
const evm: TraceAsset = { ...native, network: 'bittensor_evm', decimals: 18 }
const wrapped: TraceAsset = { ...evm, contract: 'wrapped', symbol: 'wTAO' }
const eth: TraceAsset = { ...wrapped, network: 'ethereum', contract: 'token' }
const side: TraceAsset = { ...eth, network: 'robinhood' }

function payment(
  asset: TraceAsset,
  tx: string,
  from: string,
  to: string,
  raw: string,
  event = 0
): TracePayment {
  return {
    key: [asset.network, tx, event, 0],
    from,
    to,
    asset,
    raw,
    proof: tx,
    destination: { kind: 'wallet' },
  }
}
function receipt(block: number, ...movements: TracePayment[]): TraceReceipt {
  const [network, tx] = movements[0].key
  return {
    network,
    tx,
    block,
    time: block,
    position: 0,
    version: 'v',
    state: 'complete',
    movements,
  }
}
function fixture(): CrossingStep {
  const root = payment(native, '1-0', 'victim', 'alice', '7')
  const transfer = payment(native, '2-0', 'alice', 'custody', '10')
  const received = payment(evm, '2-0', 'issuer', 'alice', '10000000000')
  const wrap = payment(evm, 'wrap', 'alice', 'wrapper', received.raw)
  const minted = payment(wrapped, 'wrap', 'wrapper', 'alice', received.raw, 1)
  const sent = payment(wrapped, 'send', 'alice', 'gateway', received.raw)
  const delivered = payment(eth, 'receive', 'gateway', 'bob', '101')
  const forward = payment(eth, 'forward', 'bob', 'gateway', '101')
  const arrived = payment(side, 'receive', 'gateway', 'bob', '101')
  const trade = payment(side, 'trade', 'bob', 'pool', '101')
  const payout = payment(
    { ...side, symbol: 'USD', contract: 'stable' },
    'trade',
    'pool',
    'bob',
    '9007199254740993',
    1
  )
  const links: [CrossingSend['kind'], TracePayment, TracePayment, string][] = [
    ['handover', transfer, received, '0'],
    ['wrap', wrap, minted, '0'],
    ['bridge', sent, delivered, '7'],
    ['bridge', forward, arrived, '0'],
    ['swap', trade, payout, '0'],
  ]
  const receipts = [
    receipt(1, root),
    receipt(2, transfer),
    receipt(2, received),
    receipt(3, wrap, minted),
    receipt(4, sent),
    receipt(5, delivered),
    receipt(6, forward),
    receipt(7, arrived),
    receipt(8, trade, payout),
  ]
  const events = links.map(([kind], i) => ({
    message: String(i),
    protocol: kind,
    emitter: 'origin',
    proof: 'receipt',
  }))
  return {
    input: {
      selected: [root.key],
      receipts,
      openings: [root, ...links.map((l) => l[2])].map((p) => ({
        asset: p.asset,
        account: p.to,
        raw: p === root ? '3' : '0',
        proof: 'before',
      })),
      coverage: [native, evm, eth, side].map(({ network }) => ({
        network,
        kind: 'complete',
        block: 8,
        version: 'v',
      })),
    },
    limit: 32,
    sends: links.map(([kind, input, output, feeRaw], i) => ({
      ...events[i],
      kind,
      input: input.key,
      recipient: output.to,
      outputAsset: output.asset,
      deliveredRaw: output.raw,
      feeRaw,
    })),
    deliveries: links.map(([, input, output], i) => ({
      ...events[i],
      origin: input.key[0],
      output: output.key,
    })),
  }
}

describe('conversion evidence', () => {
  it('carries shares and fee remainders between named assets across a saved send', () => {
    const step = fixture()
    const done = traceCrossings(step)
    expect(done.result.status).toBe('caught-up')
    expect(done.edges.map((e) => [e.kind, e.output[0], e.outputShare, e.feeShare])).toEqual([
      ['handover', 'bittensor_evm', '7000000000', '0'],
      ['wrap', 'bittensor_evm', '7000000000', '0'],
      ['bridge', 'ethereum', '71', '5'],
      ['bridge', 'robinhood', '71', '0'],
      ['swap', 'robinhood', String(9007199254740993n - (9007199254740993n * 30n) / 101n), '0'],
    ])
    const page = traceCrossings({ ...step, limit: 5 })
    expect(page.edges).toHaveLength(2)
    const changed = structuredClone(step)
    changed.input.receipts.at(-1)!.version = 'different block'
    const refused = traceCrossings({ ...changed, previous: page })
    expect(refused.result.status).toBe('waiting')
    expect(refused.input).toEqual(page.input)
    expect(refused.result.processed).toBe(page.result.processed)
    expect(traceCrossings({ ...step, previous: page })).toEqual(done)
  })
  it.each(['base', 'robinhood'] as const)('checks a direct CCIP payment to %s', (network) => {
    const step = fixture()
    const asset = { ...side, network }
    const delivered = payment(asset, 'direct', 'pool', 'bob', '101')
    const send = { ...step.sends[2], protocol: 'ccip', outputAsset: asset }
    const delivery = { ...step.deliveries[2], protocol: 'ccip', output: delivered.key }
    const route = {
      ...step,
      input: {
        ...step.input,
        receipts: [...step.input.receipts.slice(0, 5), receipt(5, delivered)],
        openings: [
          ...step.input.openings.slice(0, 3),
          { asset, account: 'bob', raw: '0', proof: 'before' },
        ],
        coverage: [
          ...step.input.coverage.slice(0, 2),
          { network, kind: 'complete' as const, block: 5, version: 'v' },
        ],
      },
      sends: [...step.sends.slice(0, 2), send],
      deliveries: step.deliveries.slice(0, 2),
    }
    const pending = traceCrossings(route)
    expect(pending.result.status).toBe('waiting')
    const done = traceCrossings({
      ...route,
      previous: pending,
      deliveries: [...route.deliveries, delivery],
    })
    expect(done.result.status).toBe('caught-up')
    expect(done.edges.map((e) => e.output[0])).toEqual(['bittensor_evm', 'bittensor_evm', network])
    expect(done.edges.at(-1)).toMatchObject({ outputShare: '71', feeShare: '5' })
    const debitOnly = traceCrossings({
      ...route,
      input: {
        ...route.input,
        openings: route.input.openings.slice(0, -1),
        receipts: route.input.receipts.slice(0, -1),
        coverage: route.input.coverage.slice(0, -1),
      },
    })
    const funded = structuredClone(route.input)
    funded.openings.at(-1)!.raw = '17'
    const arriving = { ...route, input: funded, deliveries: [...route.deliveries, delivery] }
    const resumed = traceCrossings({ ...arriving, previous: debitOnly })
    expect(resumed).toEqual(traceCrossings(arriving))
    expect(
      resumed.result.balances.find((b) => b.account === 'bob' && b.asset.network === network)
        ?.fifo[0]
    ).toEqual({ raw: '17', path: [] })
    const changed = structuredClone(funded)
    changed.openings.at(-1)!.raw = '18'
    expect(
      traceCrossings({ ...arriving, input: changed, previous: resumed }).result.gaps
    ).toContain('Saved crossing evidence changed.')
  })
  it('holds an unresolved send and resumes once after a repeated delivery', () => {
    const step = fixture()
    const delivery = step.deliveries[2]
    const pending = traceCrossings({
      ...step,
      deliveries: step.deliveries.filter((d) => d !== delivery),
    })
    expect(pending.pending.map((p) => p.reason)).toEqual(['awaiting-delivery'])
    expect(pending.result.status).toBe('waiting')
    expect(pending.result.processed).toBe(4)
    expect(
      traceCrossings({
        ...step,
        previous: pending,
        deliveries: [...step.deliveries, { ...delivery }],
      })
    ).toEqual(traceCrossings(step))
  })
  it('withholds ambiguous or mismatched routes and refuses rounding on the native handover', () => {
    const step = fixture()
    const delivery = step.deliveries[2]
    for (const override of [
      { deliveries: [...step.deliveries, { ...delivery, output: step.deliveries[3].output }] },
      { deliveries: step.deliveries.map((d) => (d === delivery ? { ...d, emitter: 'other' } : d)) },
      ...[
        { recipient: 'eve' },
        { deliveredRaw: '100' },
        { outputAsset: side },
        { feeRaw: '-1' },
      ].map((patch) => ({ sends: step.sends.map((s, i) => (i === 2 ? { ...s, ...patch } : s)) })),
      { sends: step.sends.map((s, i) => (i === 0 ? { ...s, feeRaw: '1' } : s)) },
    ]) {
      const held = traceCrossings({ ...step, ...override })
      expect(held.result.status).toBe('waiting')
      expect(held.pending.length).toBeGreaterThan(0)
      expect(held.edges.some((e) => e.kind === 'bridge')).toBe(false)
    }
  })
})

it('waits for the full net delivery, then splits once across lots and restores each delivery', () => {
  const a = payment(eth, 'a', 'sender', 'alice', '3')
  const b = payment(eth, 'b', 'sender', 'alice', '7')
  const sent = payment(eth, 'send', 'alice', 'gateway', '10')
  const refund = payment(eth, 'send', 'gateway', 'alice', '1', 1)
  const part = payment(side, 'first', 'issuer', 'bob', '5')
  const rest = payment(side, 'second', 'issuer', 'bob', '3')
  const event = { protocol: 'bridge', message: 'id', emitter: 'gateway', proof: 'event' }
  const first = { ...event, origin: eth.network, output: part.key }
  const last = { ...first, output: rest.key, proof: 'last' }
  const step: CrossingStep = {
    sends: [
      {
        ...event,
        kind: 'bridge',
        input: sent.key,
        refund: refund.key,
        amountBasis: 'same-units',
        outputAsset: side,
        recipient: 'bob',
        deliveredRaw: '8',
        feeRaw: '1',
      },
    ],
    deliveries: [first],
    input: {
      selected: [a.key, b.key],
      receipts: [receipt(1, a), receipt(2, b), receipt(3, sent, refund), receipt(4, part)],
      openings: [a, part].map((p) => ({
        asset: p.asset,
        account: p.to,
        raw: '0',
        proof: 'before',
      })),
      coverage: [eth, side].map(({ network }) => ({
        network,
        kind: 'complete',
        version: 'v',
        block: 5,
      })),
    },
    limit: 8,
  }
  const pending = traceCrossings(step)
  expect(pending.pending).toMatchObject([
    { receivedRaw: '5', outstandingRaw: '3', outputs: [part.key] },
  ])
  expect(pending.result.processed).toBe(2)
  expect(pending.edges).toEqual([])
  const complete = {
    ...step,
    input: { ...step.input, receipts: [...step.input.receipts, receipt(5, rest)] },
    deliveries: [last, first, { ...first }],
  }
  const done = traceCrossings({ ...complete, previous: pending })
  expect(done.result.status).toBe('caught-up')
  expect(done.result.open.map((p) => p.raw)).toEqual(['1', '8'])
  const lots = done.result.balances.find((p) => p.account === 'bob')!.fifo
  expect(
    [a, b].map((p) =>
      lots.filter((l) => l.path[0][1] === p.key[1]).reduce((sum, l) => sum + Number(l.raw), 0)
    )
  ).toEqual([2, 6])
  expect(done.edges.map((e) => [e.inputShare, e.outputShare, e.feeShare, e.refundShare])).toEqual([
    ['10', '5', '1', '1'],
    ['0', '3', '0', '0'],
  ])
  expect(traceCrossings({ ...complete, previous: done })).toEqual(done)
  const secondLot = traceCrossings({ ...complete, input: { ...complete.input, selected: [b.key] } })
  expect(secondLot.result.open.map((p) => p.raw)).toEqual(['1', '6'])
  expect(secondLot.edges.map((e) => e.feeShare)).toEqual(['1', '0'])
  const page = traceCrossings({ ...complete, limit: 4 })
  expect(traceCrossings({ ...complete, previous: page })).toEqual(done)
  for (const conflict of [
    { ...complete, deliveries: [first, last, { ...last, proof: 'other' }] },
    {
      ...complete,
      input: {
        ...complete.input,
        receipts: [...complete.input.receipts, receipt(5, payment(side, 'other', 'x', 'y', '1'))],
      },
    },
    { ...complete, sends: [{ ...step.sends[0], message: 'other' }] },
    { ...complete, sends: [{ ...step.sends[0], feeRaw: '0' }] },
  ]) {
    expect(traceCrossings(conflict).result.status).toBe('waiting')
    expect(traceCrossings({ ...conflict, previous: pending }).pending).toEqual(pending.pending)
    expect(traceCrossings({ ...conflict, previous: done }).result.checked).toEqual(
      done.result.checked
    )
  }
})

it('requires the checked token and local order to unwrap before a reverse native handover', () => {
  const burn = payment(wrapped, 'unwrap', 'alice', 'wrapper', '1000000000', 5)
  const issued = payment(evm, 'unwrap', 'wrapper', 'alice', burn.raw, 1)
  issued.key = [evm.network, 'unwrap', 1, 2]
  const debit = payment(evm, 'debit', 'alice', 'gateway', burn.raw)
  const credit = payment(native, 'credit', 'issuer', 'bob', '1')
  const wrap = { protocol: 'wrap', message: 'burn', emitter: 'wrapper', proof: 'burn event' }
  const handover = {
    protocol: 'handover',
    message: 'release',
    emitter: 'gateway',
    proof: 'handover event',
  }
  const step: CrossingStep = {
    sends: [
      {
        ...wrap,
        kind: 'unwrap',
        input: burn.key,
        recipient: 'alice',
        outputAsset: evm,
        feeRaw: '0',
        deliveredRaw: issued.raw,
        orderProof: 'ordered',
        wrappedContract: wrapped.contract,
      },
      {
        ...handover,
        kind: 'handover',
        input: debit.key,
        recipient: 'bob',
        outputAsset: native,
        feeRaw: '0',
        deliveredRaw: '1',
      },
    ],
    deliveries: [
      { ...wrap, origin: evm.network, output: issued.key },
      { ...handover, origin: evm.network, output: credit.key },
    ],
    input: {
      selected: [burn.key],
      receipts: [receipt(1, burn, issued), receipt(2, debit), receipt(3, credit)],
      openings: [issued, credit].map((p) => ({
        asset: p.asset,
        account: p.to,
        raw: '0',
        proof: 'before',
      })),
      coverage: [evm, native].map(({ network }) => ({
        network,
        kind: 'complete',
        version: 'v',
        block: 3,
      })),
    },
    limit: 3,
  }
  expect(traceCrossings(step).edges.map((e) => e.outputShare)).toEqual([burn.raw, '1'])
  for (const patch of [
    { wrappedContract: 'other' },
    { orderProof: undefined },
    { kind: 'wrap' as const },
    { kind: 'wrap' as const, wrappedContract: undefined },
  ]) {
    expect(
      traceCrossings({ ...step, sends: [{ ...step.sends[0], ...patch }, step.sends[1]] }).result
        .status
    ).toBe('waiting')
  }
})
