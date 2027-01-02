import { expect, it } from 'vitest'
import { toEventSelector } from 'viem'
import { handleAmlMoneyTrail, type EvidenceReader } from '../src/mcp/aml-money-trail.js'
import { evidenceBody } from '../src/mcp/result/payments.js'
import { adapters, entryRouter } from '../src/mcp/across-router.js'
import { hostedMoneyTrail, type HostedSession } from '../src/mcp/hosted-trail.js'
import { runMoneyTrail } from '../src/mcp/trail-case.js'
import { settlement } from '../src/mcp/result/settlement.js'

const networks = ['ethereum', 'robinhood', 'bittensor_evm'] as const
const hex = (n: number) => '0x' + n.toString(16)
const word = (n: number) => '0x' + n.toString(16).padStart(64, '0')
const [sender, recipient, deposit, exchange, other, token, sibling, router] = Array.from(
  { length: 8 },
  (_, i) => '0x' + String(i + 1).repeat(40)
)
const tx_hash = word(100)
const start = Date.UTC(2025, 0, 1, 23, 59, 50)
const topic = (a: string) => '0x' + a.slice(2).padStart(64, '0')
const signature = toEventSelector('Transfer(address,address,uint256)')
type Transfer = [from: string, to: string, amount: number, contract?: string]

function receipt(block: number, ...transfers: Transfer[]) {
  const block_timestamp = start + (block - 100) * 12000
  const hash = word(block)
  const slot = { blockHash: word(1000 + block), blockNumber: hex(block), transactionIndex: '0x3' }
  const [payer, receiver, amount, contract] = transfers[0]
  // The token sender differs from the transaction signer and the called contract.
  const call = contract
    ? { from: other, to: router, value: '0x0' }
    : { from: payer, to: receiver, value: hex(amount) }
  const facts = transfers.map(([from, to, n, asset], i) => ({
    tx_id: hash,
    block_height: block,
    block_timestamp,
    from_address: from,
    to_address: to,
    event_index: asset ? i + 1 : 0,
    edge_index: 0,
    raw_amount: String(n),
    kind: asset ? 'token' : 'native',
    asset_contract: asset ?? 'native',
    asset_symbol: 'ETH',
    decimals: asset ? 6 : 18,
    token_standard: asset ? 'ERC20' : '',
    token_id: '',
    evidence_state: 'RAW_CAPTURED_V1',
  }))
  const logs = transfers.flatMap(([from, to, n, asset], i) =>
    asset
      ? [
          {
            ...slot,
            transactionHash: hash,
            logIndex: hex(i + 1),
            removed: false,
            address: asset,
            topics: [signature, topic(from), topic(to)],
            data: word(n),
          },
        ]
      : []
  )
  return {
    facts,
    block_timestamp,
    tx_key: block * 1048576 + 3,
    source: {
      tx_hash: hash,
      block_hash: slot.blockHash,
      transaction: { ...slot, ...call, hash },
      receipt: {
        ...slot,
        transactionHash: hash,
        from: call.from,
        to: call.to,
        status: '0x1',
        logs,
        gasUsed: '0x5208',
        effectiveGasPrice: '0x1',
      },
      trace_available: true,
      trace: { ...call, type: 'CALL' },
    },
  }
}
type Receipt = ReturnType<typeof receipt>

function graph(
  network: string,
  data: Receipt[],
  receiptOnly = false,
  omitPeers = false
): EvidenceReader {
  const endpoint = network === 'bittensor_evm' ? 'bittensor' : network
  const facts = data.flatMap((r) => r.facts)
  const profile = (address: string) => {
    const role =
      address === deposit ? 'exchange_deposit' : address === exchange ? 'exchange_hot_wallet' : null
    return { address, roles: role ? [role] : [], name: role ? 'Market' : null }
  }
  function lookup(query: string) {
    if (query.includes(':Head'))
      return [{ block_height: 1500, block_timestamp: start + 1400 * 12000 }]
    if (query.includes(':Transaction'))
      return data
        .filter((r) => query.includes(r.source.tx_hash))
        .map(({ source, tx_key, block_timestamp, facts }) =>
          query.includes('t.transfer_evidence')
            ? {
                network: endpoint,
                tx_id: source.tx_hash,
                tx_index: Number(source.transaction.transactionIndex),
                tx_key,
                block_height: Number(source.transaction.blockNumber),
                block_hash: source.block_hash,
                block_timestamp,
                status: source.receipt.status === '0x1' ? 'success' : 'reverted',
                from_address: source.transaction.from,
                to_address: source.transaction.to,
                value: BigInt(source.transaction.value).toString(),
                transfer_evidence: {
                  transfers: facts
                    .filter((r) => r.kind === 'token')
                    .map((r) => ({
                      asset: r.asset_contract,
                      raw_amount: r.raw_amount,
                      log_index: r.event_index,
                      from_address: r.from_address,
                      to_address: r.to_address,
                    })),
                },
              }
            : {
                block_timestamp,
                tx_key,
                dex_source: { ...source, network: endpoint },
              }
        )
    if (query.includes(':SWEPT')) {
      const last = facts.find((r) => r.from_address === deposit && r.to_address === exchange)
      return last
        ? [
            {
              hot_wallet: exchange,
              hot_wallet_role: 'hot_wallet',
              sweep_count: 1,
              sweep_asset: last.asset_contract,
              sweep_raw: last.raw_amount,
              first_seen_height: last.block_height,
              last_seen_height: last.block_height,
              first_seen_timestamp: last.block_timestamp,
              last_seen_timestamp: last.block_timestamp,
            },
          ]
        : []
    }
    const [address, to] = [...query.matchAll(/address:"(\w+)"/g)].map((m) => m[1])
    const contracts = query.includes(':TRANSFERRED') && query.includes('b:Contract')
    if (contracts || query.includes(':FLOWED_TO')) {
      if (omitPeers && !contracts) return []
      const outgoing = query.includes(']->(b:')
      const pairs = new Map<string, number[]>()
      for (const { from_address: f, to_address: t, block_timestamp: at } of facts) {
        if (f === '0x' + '0'.repeat(40)) continue
        if (address !== (outgoing ? f : t)) continue
        const peer = outgoing ? t : f
        if (contracts && peer !== router) continue
        pairs.set(peer, [...(pairs.get(peer) ?? []), at])
      }
      return [...pairs].map(([peer, times]) => ({
        ...profile(peer),
        peer,
        anchor: address,
        tx_count: times.length,
        first_seen_timestamp: Math.min(...times),
        last_seen_timestamp: Math.max(...times),
      }))
    }
    if (query.includes(':TRANSFER'))
      return facts.filter(
        (r) =>
          query.includes(new Date(r.block_timestamp).toISOString().slice(0, 10)) &&
          (address ? r.from_address === address && r.to_address === to : query.includes(r.tx_id))
      )
    return [profile(address)]
  }
  return {
    graphQueryBatch: async ({ network: requested, queries }) => ({
      structuredContent: {
        facts: {
          subject: { network: endpoint },
          batch: { billed_units: queries.length * 5 },
          queries: queries.map(({ id, query }) => ({
            id,
            query,
            ok: requested === endpoint && (!receiptOnly || query.startsWith('USE chain')),
            results: lookup(query),
            truncated: false,
          })),
        },
      },
    }),
  }
}
async function body(reader: EvidenceReader, args: object) {
  const result = await handleAmlMoneyTrail(args, reader)
  expect(result.isError).not.toBe(true)
  return evidenceBody.parse(result.structuredContent.body)
}

it('checks the complete transfer pair for another asset at the time of a sweep', async () => {
  async function check(pair: Receipt) {
    const reader = graph('ethereum', [
      receipt(100, [sender, recipient, 100]),
      receipt(101, [recipient, deposit, 90]),
      pair,
    ])
    let data: unknown
    const request = (args: object) =>
      runMoneyTrail(
        { network: 'ethereum', tx_hash, ...args },
        async () => ({
          ...reader,
          endpoint: 'reader',
          usage: async () => 5000,
          close: async () => {},
        }),
        async (_id, fn) =>
          fn({
            read: async () => data,
            write: async (v) => {
              data = v
            },
          }),
        { start, endExclusive: start + 36000, finalHeight: 102, finalHash: word(1102) }
      )
    const base = evidenceBody.parse((await request({})).structuredContent.body)
    const more = await request({ view: 'exchanges', continuation: base.detail.first_page })
    const full = evidenceBody.parse(more.structuredContent.body)
    const link = full.detail.related!.links.find(
      (l) => l.from_address === deposit && l.to_address === exchange
    )!
    expect(link.receipts).toBe(1)
    return link.sweep_receipts
  }
  const coin: Transfer = [deposit, exchange, 80]
  const other: Transfer = [deposit, exchange, 80, token]
  expect(await check(receipt(102, coin))).toHaveLength(1)
  expect(await check(receipt(102, coin, other))).toEqual([])
  const incomplete = receipt(102, coin, other)
  incomplete.source.receipt.logs = []
  expect(await check(incomplete)).toEqual([])
})

it('retains the exact raw transfer from a receipt-only endpoint without assuming a token scale', async () => {
  const receiptOnly = graph('ethereum', [receipt(100, [sender, recipient, 7, token])], true)
  const reply = await body(receiptOnly, { network: 'ethereum', tx_hash })
  expect(reply.detail).toMatchObject({
    state: 'waiting',
    sender,
    recipient,
    direction: 'forward',
    continuation: null,
    reported_victim: null,
    reported_scammer: null,
  })
  expect(reply.rows).toMatchObject([
    {
      asset_contract: token,
      amount: '7',
      raw_amount: '7',
      raw_units: true,
      event_index: 1,
      edge_index: 0,
    },
  ])
  expect(reply.rows[0]).not.toHaveProperty('decimals')
  for (const transfer of [
    receipt(100, [sender, recipient, 7, token]),
    receipt(100, [sender, recipient, 7]),
  ]) {
    const [leg] = transfer.facts
    transfer.facts.push({
      ...leg,
      kind: 'internal',
      from_address: recipient,
      to_address: other,
      asset_contract: 'native',
      event_index: 2,
      edge_index: 0,
      token_standard: 'NATIVE',
      decimals: 18,
    })
    const reader = graph('ethereum', [transfer])
    const args = { network: 'ethereum', tx_hash }
    const menu = await body(reader, args)
    expect(menu.detail.state).toBe('choose')
    expect(menu.rows).toHaveLength(1)
    // Select the receipt position offered to the caller. The warehouse
    // uses edge zero for both an ordinary token transfer and native value.
    expect(menu.rows[0].edge_index).toBe(leg.kind === 'native' ? 1 : 0)
    const exact = await body(reader, {
      ...args,
      event_index: leg.event_index,
      edge_index: menu.rows[0].edge_index,
    })
    expect(exact.detail).toMatchObject({ state: 'waiting', sender, recipient })
  }
})

it('finds a contract debit by its dated transfer link and counts the receipt once', async () => {
  for (const network of ['robinhood', 'ethereum']) {
    const paid = receipt(100, [sender, router, 200])
    Object.assign(paid.facts[0], { raw_amount: null, evidence_state: 'LEGACY_NORMALIZED_ONLY' })
    for (const omitPeers of [true, false]) {
      const read = graph(network, [paid], false, omitPeers)
      const result = await body(read, { network, victim: sender, day: '2025-01-01' })
      expect(result.rows).toHaveLength(1)
      expect(result.rows[0]).toMatchObject({
        from_address: sender,
        to_address: router,
        tx_id: tx_hash,
        event_index: 0,
        edge_index: 1,
        raw_amount: '200',
      })
      expect(result.detail.crossing).toBeUndefined()
    }
  }
})

it('follows the recipient forward and requires a unique successful movement for every reported role', async () => {
  for (const network of networks) {
    const reader = graph(network, [
      receipt(100, [sender, recipient, 12]),
      receipt(101, [recipient, other, 7]),
    ])
    const selected = await body(reader, { network, tx_hash })
    expect(selected.detail).toMatchObject({
      state: 'waiting',
      mode: 'evm-trail',
      direction: 'forward',
      sender,
      recipient,
      reported_victim: null,
      reported_scammer: null,
    })
    expect(selected.rows.map((r) => [r.network, r.tx_id, r.edge_index, r.raw_amount])).toEqual([
      [network, tx_hash, 1, '12'],
      [network, word(101), 1, '7'],
    ])
    for (const roles of [
      { victim: sender },
      { scammer: recipient },
      { tx_hash, victim: sender, scammer: recipient },
    ]) {
      const reported = await body(reader, { network, ...roles, day: '2025-01-01' })
      expect(reported.rows).toEqual(selected.rows)
      expect(reported.detail).toMatchObject({
        tx_hash,
        reported_victim: roles.victim ?? null,
        reported_scammer: roles.scammer ?? null,
      })
    }
    const mixed = graph(network, [
      receipt(100, [sender, recipient, 9, token], [sender, other, 9, sibling]),
    ])
    const choice = await body(mixed, { network, tx_hash, victim: sender })
    expect(choice.detail).toMatchObject({
      state: 'choose',
      sender: null,
      recipient: null,
      continuation: null,
    })
    expect(choice.rows.map((r) => [r.part, r.event_index, r.asset_contract])).toEqual([
      ['choice', 1, token],
      ['choice', 2, sibling],
    ])
    const narrowed = await body(mixed, { network, tx_hash, victim: sender, scammer: recipient })
    expect(narrowed.detail).toMatchObject({ event_index: 1, edge_index: 0, sender, recipient })
    for (const conflict of [
      { victim: other },
      { scammer: router },
      { day: '2025-01-02' },
      { event_index: 2, edge_index: 0, scammer: recipient },
    ]) {
      expect((await handleAmlMoneyTrail({ network, tx_hash, ...conflict }, mixed)).isError).toBe(
        true
      )
    }
    const failed = receipt(100, [sender, recipient, 12])
    failed.source.receipt.status = '0x0'
    for (const unavailable of [
      graph(network, [failed]),
      graph(network, [receipt(100, [sender, recipient, 0])]),
      graph(network === 'ethereum' ? 'robinhood' : 'ethereum', [
        receipt(100, [sender, recipient, 12]),
      ]),
    ]) {
      const result = await body(unavailable, { network, tx_hash })
      expect(result.detail.state).toBe('unavailable')
      expect(result.rows).toEqual([])
    }
  }
})

it('keeps older funds and identical symbols separate across a split, return, merge and exchange sweep', async () => {
  for (const network of networks) {
    const renamed = receipt(102, [recipient, other, 8, token])
    renamed.facts[0].asset_symbol = 'new name'
    const reader = graph(network, [
      receipt(99, [router, recipient, 2, token]),
      receipt(100, [sender, recipient, 14, token]),
      receipt(101, [recipient, deposit, 8, token], [recipient, exchange, 8, sibling]),
      renamed,
      receipt(103, [other, recipient, 1, token]),
      receipt(104, [other, deposit, 7, token]),
      receipt(105, [deposit, exchange, 15, token]),
      receipt(106, [exchange, router, 15, token]),
    ])
    const trace = await body(reader, { network, tx_hash })
    expect(trace.rows.map((r) => [r.block_height, r.asset_contract, r.share_raw])).toEqual([
      [100, token, '14'],
      [101, token, '6'],
      [102, token, '8'],
      [103, token, '1'],
      [104, token, '7'],
      [105, token, '13'],
    ])
    expect(trace.rows[1]).toMatchObject({ reason: 'DEPOSIT_PASSED', exchange: 'Market' })
    expect(trace.rows[3].reason).toBe('ROOT_RETURN')
    const conflicting = structuredClone(renamed)
    conflicting.facts[0].decimals = 7
    const only = await body(
      graph(network, [receipt(100, [sender, recipient, 14, token]), conflicting]),
      { network, tx_hash }
    )
    expect(only.detail.state).toBe('waiting')
    expect(only.rows.map((r) => r.part)).toEqual(['selected'])
    // A payout matching the gross deposit belongs only in the candidate list.
    expect(trace.detail.candidates).toMatchObject([
      { tx_id: word(106), from_address: exchange, to_address: router, raw_amount: '15' },
    ])
    expect(trace.rows[5]).toMatchObject({
      reason: 'EXCHANGE',
      exchange: 'Market',
      allocation: 'estimate',
    })
    expect(trace.rows[5].sources?.map((s) => [s.tx_id, s.share_raw])).toEqual([
      [word(101), '6'],
      [word(104), '7'],
    ])
  }
})

it('pins the report, ledger and block hashes and never splits a transaction across pages', async () => {
  const data = [
    receipt(100, [sender, recipient, 100, token]),
    ...Array.from({ length: 32 }, (_, i) =>
      receipt(101 + i, [recipient, other, 1, token], [recipient, other, 1, token])
    ),
  ]
  for (const network of networks) {
    const reader = graph(network, data)
    const selection = { network, tx_hash, scammer: recipient, event_index: 1, edge_index: 0 }
    const first = await body(reader, selection)
    expect(first.detail.state).toBe('continue')
    expect(first.rows).toHaveLength(63)
    const next = { ...selection, continuation: first.detail.continuation }
    const end = await body(reader, next)
    expect(end.rows.map((r) => [r.tx_id, r.event_index])).toEqual([
      [word(132), 1],
      [word(132), 2],
    ])
    expect(end.detail.continuation).toBeNull()
    const changed = receipt(101, [recipient, other, 1, token], [recipient, other, 1, token])
    const newHash = word(12345)
    changed.source.block_hash = newHash
    for (const record of [
      changed.source.receipt,
      changed.source.transaction,
      ...changed.source.receipt.logs,
    ])
      record.blockHash = newHash
    const replaced = graph(network, [data[0], changed, ...data.slice(2)])
    const fresh = await body(replaced, selection)
    expect(fresh.rows[1].block_hash).toBe(newHash)
    expect(fresh.detail.continuation).not.toBe(first.detail.continuation)
    expect((await handleAmlMoneyTrail(next, replaced)).isError).toBe(true)
    expect((await handleAmlMoneyTrail({ ...next, victim: sender }, reader)).isError).toBe(true)
    const alternate = network === 'ethereum' ? 'robinhood' : 'ethereum'
    expect(
      (await handleAmlMoneyTrail({ ...next, network: alternate }, graph(alternate, data))).isError
    ).toBe(true)
  }
})

it('offers later same-token debits of an issuance recipient across midnight without allocation', async () => {
  const network = 'robinhood'
  const zero = '0x' + '0'.repeat(40)
  const args = { network, tx_hash, event_index: 1, edge_index: 0 }
  const reader = (to: string, unavailable = false) => ({
    ...graph(
      network,
      [
        receipt(99, [to, other, 11, token]),
        receipt(100, [zero, to, 12, token]),
        receipt(101, [to, other, 13, sibling]),
        receipt(102, [to, other, 14, token]),
        receipt(103, [to, other, 15, token]),
      ],
      unavailable
    ),
    bridgeCoverage: async () => [],
    receiptWindow: {
      start: start - 12000,
      endExclusive: start + 36000,
      finalHeight: 102,
      finalHash: word(1102),
    },
  })
  const observed = await body(reader(recipient), args)
  expect(observed.detail).toMatchObject({
    state: 'complete',
    reported_victim: null,
    reported_scammer: null,
    sender: null,
    recipient: null,
    issuances: [{ recipient, raw_amount: '12' }],
    observations: { allocation: 'unknown' },
  })
  expect(observed.rows).toMatchObject([
    {
      part: 'choice',
      from_address: recipient,
      tx_id: word(102),
      raw_amount: '14',
      share_raw: null,
      after: null,
    },
  ])
  expect((await body(reader(deposit), args)).rows).toEqual([])
  expect((await body(reader(recipient, true), args)).detail.state).toBe('waiting')
  const plain = await body({ ...reader(recipient), receiptWindow: undefined }, args)
  expect(plain.rows).toEqual([])
  expect(plain.detail.state).toBe('waiting')
})

it('checks settlement debits without wallet links and leaves an unread pair open', async () => {
  const network = 'robinhood'
  const args = { network, tx_hash, event_index: 1, edge_index: 0 }
  const data = [
    receipt(100, ['0x' + '0'.repeat(40), recipient, 17, token]),
    receipt(101, [recipient, settlement, 11, token]),
    receipt(102, [recipient, settlement, 6, token]),
  ]
  const reader = {
    ...graph(network, data, false, true),
    bridgeCoverage: async () => [],
    receiptWindow: { start, endExclusive: start + 36000, finalHeight: 102, finalHash: word(1102) },
  }
  const result = await body(reader, args)
  expect(result.detail.state).toBe('complete')
  expect(result.rows).toMatchObject([
    { part: 'choice', tx_id: word(101), to_address: settlement, raw_amount: '11' },
    { part: 'choice', tx_id: word(102), to_address: settlement, raw_amount: '6' },
  ])
  const broken: EvidenceReader = {
    ...reader,
    graphQueryBatch: async (input) => {
      if (input.queries.some((q) => q.query.includes(':TRANSFER') && q.query.includes(settlement)))
        return { isError: true, content: [] }
      return reader.graphQueryBatch(input)
    },
  }
  expect((await body(broken, args)).detail.state).toBe('waiting')
})

it('allows separate complete pair pages while refusing a clipped individual pair', async () => {
  const network = 'ethereum'
  const args = { network, tx_hash, event_index: 1, edge_index: 0 }
  const open = receipt(100, ['0x' + '0'.repeat(40), recipient, 17, token])
  const many = Array.from({ length: 99 }, (_, i) =>
    receipt(101 + i, [recipient, settlement, 1, sibling])
  )
  const opened = new Set<string>()
  const read = (to: string) => {
    const source = graph(network, [open, ...many, receipt(200, [recipient, to, 2, token])])
    return body(
      {
        ...source,
        graphQueryBatch(input) {
          for (const { query } of input.queries) {
            if (query.includes(':Transaction'))
              for (const [hash] of query.matchAll(/0x[0-9a-f]{64}/g)) opened.add(hash)
          }
          return source.graphQueryBatch(input)
        },
        bridgeCoverage: async () => [],
        receiptWindow: {
          start,
          endExclusive: start + 101 * 12000,
          finalHeight: 200,
          finalHash: word(1200),
        },
      },
      args
    )
  }
  const complete = await read(other)
  expect(complete.detail.state).toBe('complete')
  expect(opened).toEqual(new Set([word(100), word(200)]))
  expect(complete.rows).toMatchObject([{ part: 'choice', tx_id: word(200), raw_amount: '2' }])
  expect((await read(settlement)).detail.state).toBe('waiting')
})

it('keeps a mint open when another contact claims the same token position', async () => {
  const network = 'ethereum'
  const mint = receipt(100, ['0x' + '0'.repeat(40), recipient, 17, token])
  const debit = receipt(101, [recipient, settlement, 10, token])
  const point = graph(network, [mint, debit])
  for (const otherPair of [
    receipt(100, [recipient, other, 11, sibling]),
    receipt(100, [other, recipient, 11, sibling]),
    receipt(101, [recipient, other, 11, sibling]),
    receipt(101, [other, recipient, 11, sibling]),
  ]) {
    for (const contacts of [
      [debit, otherPair],
      [otherPair, debit],
    ]) {
      const pairs = graph(network, contacts)
      const read = () =>
        body(
          {
            ...point,
            graphQueryBatch(input) {
              // Only the pair index disagrees. The full transaction and
              // the receipt both prove the single settlement debit.
              const index = input.queries.some(
                ({ query }) =>
                  query.includes(':FLOWED_TO') ||
                  (query.includes(':TRANSFER') && query.includes('address:"'))
              )
              return (index ? pairs : point).graphQueryBatch(input)
            },
            bridgeCoverage: async () => [],
            receiptWindow: {
              start,
              endExclusive: start + 24000,
              finalHeight: 101,
              finalHash: word(1101),
            },
          },
          { network, tx_hash, event_index: 1, edge_index: 0 }
        )
      otherPair.facts[0].event_index = 1
      expect((await read()).detail.state).toBe('waiting')
      otherPair.facts[0].event_index = 2
      expect((await read()).detail.state).toBe('complete')
    }
  }
})

it('keeps a token handoff separate from a prior issuance to its sender and stops at custody', async () => {
  const network = 'ethereum'
  const zero = '0x' + '0'.repeat(40)
  const data = [
    receipt(100, [zero, recipient, 4, token]),
    receipt(101, [zero, sender, 5, token]),
    receipt(102, [sender, recipient, 2, token]),
    receipt(103, [zero, exchange, 8, token]),
    receipt(104, [exchange, recipient, 8, token]),
    receipt(105, [zero, sender, 7, token]),
    receipt(106, [recipient, other, 1, token]),
  ]
  const reply = await body(
    {
      ...graph(network, data),
      bridgeCoverage: async () => [],
      receiptWindow: {
        start,
        endExclusive: start + 84000,
        finalHeight: 106,
        finalHash: word(1106),
      },
    },
    { network, tx_hash, event_index: 1, edge_index: 0 }
  )
  expect(reply.detail).toMatchObject({
    state: 'complete',
    related: { total_extra_receipts: 2, exchange_links: 1 },
    incoming_issuances: [{ tx_id: word(101), recipient: sender }],
  })
  expect(reply.rows).toMatchObject([{ part: 'choice', tx_id: word(106) }])
  // An inconsistent sender mint leaves the prior history open. Its
  // recipient's separate later transfer is still a checked observation.
  data[1].facts[0].raw_amount = '6'
  const partial = await body(
    {
      ...graph(network, data),
      bridgeCoverage: async () => [],
      receiptWindow: {
        start,
        endExclusive: start + 84000,
        finalHeight: 106,
        finalHash: word(1106),
      },
    },
    { network, tx_hash, event_index: 1, edge_index: 0 }
  )
  expect(partial.detail.state).toBe('waiting')
  expect(partial.rows).toEqual(reply.rows)
  expect(partial.detail.incoming_issuances).toBeUndefined()
})

it('discovers separate incoming issuances for a reached wallet only through matching logs', async () => {
  const network = 'ethereum'
  const args = { network, tx_hash, event_index: 1, edge_index: 0 }
  const zero = '0x' + '0'.repeat(40)
  const reached = receipt(100, [sender, recipient, 4, token])
  const issue = receipt(101, [zero, recipient, 17, sibling])
  const reader = () => ({
    ...graph(network, [
      reached,
      issue,
      receipt(102, [zero, other, 19, sibling]),
      receipt(103, [zero, recipient, 20, sibling]),
    ]),
    bridgeCoverage: async () => [],
    receiptWindow: { start, endExclusive: start + 36000, finalHeight: 102, finalHash: word(1102) },
  })
  const result = await body(reader(), args)
  expect(result.detail).toMatchObject({
    state: 'complete',
    incoming_issuances: [
      { tx_id: word(101), recipient, asset_contract: sibling, raw_amount: '17', log_index: 1 },
    ],
  })
  expect(result.rows).toMatchObject([{ part: 'selected', tx_id: tx_hash, raw_amount: '4' }])
  issue.facts[0].raw_amount = '18'
  const conflict = await body(reader(), args)
  expect(conflict.detail.state).toBe('waiting')
  expect(conflict.detail.incoming_issuances).toBeUndefined()
})

it('keeps an earlier router payment separate from a forward walk and binds a payout-only revision', async () => {
  const network = 'ethereum'
  const wallet = recipient
  const { adapter, token: asset } = adapters[network]
  const prior = receipt(100, [wallet, entryRouter, 5])
  const paid = receipt(101, [adapter, wallet, 0])
  Object.assign(paid.source, { trace_available: false, trace: null })
  Object.assign(paid.source.transaction, {
    native_calls: [{ call_index: 17, from_address: adapter, to_address: wallet, raw_amount: '19' }],
  })
  Object.assign(paid.facts[0], {
    kind: 'internal',
    event_index: 17,
    edge_index: 0,
    token_standard: 'NATIVE',
    raw_amount: '19',
  })
  const source = graph(network, [prior, paid], false, true)
  const window = { start, endExclusive: start + 13000, finalHeight: 101, finalHash: word(1101) }
  const selection = { network, tx_hash: word(101), event_index: 17, edge_index: 2 }
  const queries: string[] = []
  let state: unknown
  const open = (point: boolean): HostedSession => ({
    scope: {
      owner: 'caller',
      caseId: 'private',
      branch: 'payout',
      parent: 'verified-order',
      direction: 'forward',
      cutoff: new Date(window.endExclusive).toISOString(),
      window,
      budget: 5000,
      ...(point && { payoutOnly: true as const }),
    },
    revision: 0,
    load: async () => state,
    async replace(_prior, next) {
      state = next
      return true
    },
    connect: async () => ({
      endpoint: 'reader',
      usage: async () => 5000,
      close: async () => {},
      bridgeCoverage: async () => [
        {
          chain_id: '1',
          counterpart_chain_id: '4663',
          protocol: 'ACROSS',
          direction: 'OUTBOUND',
          emitter: other,
          version: 'spokepool-bytes32-events',
          decoder_digest: word(10),
          start,
          end_exclusive: window.endExclusive,
          first: 100,
          last: 101,
          final_height: 101,
          final_hash: window.finalHash,
          canonical_logs: 1,
          matched_logs: 1,
          reconciled: true,
          assets: [
            {
              input: { contract: asset, decimals: 18 },
              output: { contract: adapters.robinhood.token, decimals: 18 },
            },
          ],
        },
      ],
      async graphQueryBatch(input) {
        queries.push(...input.queries.map((q) => q.query))
        const answer = await source.graphQueryBatch(input)
        const facts = answer.structuredContent!.facts as Record<string, unknown>
        facts.batch = { billed_units: 5 * input.queries.length }
        return answer
      },
    }),
  })
  const session = open(true)
  await expect(hostedMoneyTrail({ ...selection, payoutOnly: true }, open(false))).rejects.toThrow()
  await expect(
    hostedMoneyTrail(selection, { ...session, scope: { ...session.scope, parent: null } })
  ).rejects.toThrow()
  const first = await hostedMoneyTrail(selection, session)
  const point = evidenceBody.parse(first.reply.structuredContent.body)
  expect(point.detail.state).toBe('complete')
  expect(point.detail.related).toBeUndefined()
  expect(point.rows).toMatchObject([
    { part: 'selected', from_address: adapter, to_address: wallet, raw_amount: '19' },
  ])
  expect(queries.length).toBeGreaterThan(0)
  expect(queries.every((q) => q.includes(word(101)))).toBe(true)
  const saved = { ...selection, view: 'saved', continuation: point.detail.first_page }
  session.revision = first.revision
  const count = queries.length
  await hostedMoneyTrail(saved, session)
  expect(queries).toHaveLength(count)
  await expect(
    hostedMoneyTrail(saved, { ...open(false), revision: first.revision })
  ).rejects.toThrow()
  await expect(hostedMoneyTrail({ ...saved, view: 'exchanges' }, session)).rejects.toThrow()
  state = undefined
  const normal = await hostedMoneyTrail(selection, open(false))
  const result = evidenceBody.parse(normal.reply.structuredContent.body)
  expect(result.rows).toMatchObject([{ part: 'selected', tx_id: word(101) }])
  expect(result.detail.related?.extra_receipts).toMatchObject([
    { tx_id: word(100), from_address: wallet, to_address: entryRouter, raw_amount: '5' },
  ])
  expect(result.detail.related?.links).toContainEqual(
    expect.objectContaining({
      basis: 'transfer',
      from_address: wallet,
      to_address: entryRouter,
      receipts: 1,
    })
  )
})

it('matches indexed native calls by position and both parties without a trace or a rounded amount', async () => {
  const network = 'ethereum'
  const first = receipt(100, [sender, recipient, 0])
  const exact = {
    call_index: 17,
    from_address: sender,
    to_address: recipient,
    raw_amount: '9007199254740993123',
  }
  const row = first.facts[0]
  Object.assign(row, {
    kind: 'internal',
    event_index: 17,
    edge_index: 0,
    token_standard: 'NATIVE',
    decimals: null,
    raw_amount: null,
    evidence_state: 'LEGACY_NORMALIZED_ONLY',
  })
  Object.assign(first.source, { trace_available: false, trace: null })
  const reader = (calls: (typeof exact)[]) => {
    Object.assign(first.source.transaction, { native_calls: calls })
    return {
      ...graph(network, [first]),
      receiptWindow: { start, endExclusive: start + 1000, finalHeight: 100, finalHash: word(1100) },
    }
  }
  const input = { network, tx_hash, event_index: 17, edge_index: 2 }
  const observed = await body(reader([exact]), input)
  expect(observed.detail).toMatchObject({
    state: 'complete',
    observations: { allocation: 'unknown' },
  })
  expect(observed.rows).toMatchObject([
    {
      part: 'selected',
      movement_kind: 'internal',
      amount: '9.007199254740993123',
      raw_amount: exact.raw_amount,
    },
  ])
  for (const broken of [
    [],
    [exact, exact],
    [{ ...exact, call_index: 18 }],
    [{ ...exact, from_address: other }],
    [{ ...exact, to_address: other }],
  ]) {
    const reply = await body(reader(broken), input)
    expect(reply.rows).toEqual([])
    expect(reply.detail.state).not.toBe('complete')
  }
})
