import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { AddressCardDocument, AddressCardWord } from '../src/mcp/address-card.js'
import { rowRisk } from '../src/mcp/address-risk.js'
import type { ExchangeEntry } from '../src/mcp/exchange-registry.js'
import { NEXT_CARD_VERSION, type CardDictionaries } from '../src/mcp/risk-word.js'
import type { Member } from '../src/mcp/token-lookup.js'
import {
  CHAIN_READS_PER_BATCH,
  PLAIN_PARTY_LIMIT,
  SCREEN_LIST_LIMIT,
  fullCheckPrefix,
  fullCheckQueries,
  packBatches,
  readTransaction,
  screenQueries,
  transactionReadQueries,
  transactionRiskOf,
  type AmlTransactionRiskResult,
  type Party,
} from '../src/mcp/transaction-risk.js'
import { repoRoot } from './dex-registry.js'

// aml_transaction_risk decides in memory: the parties and the side from the
// transaction's rows, the order of checks from the screen rows, and the word
// from each party's answer. The rows are written here in the shape the graph
// server returns a batch member; no graph is reached.

const words = (file: string): AddressCardWord[] =>
  (JSON.parse(readFileSync(join(repoRoot, 'registry', file), 'utf8')) as AddressCardDocument).words
// One word of level medium, so a labelled contract the model scores higher can be pinned.
const MEDIUM_LABEL: AddressCardWord = {
  word: 'review_label',
  question: 'evidence',
  level: 'medium',
  plain: 'A label of level medium, for this test.',
}
const dictionary: CardDictionaries = {
  frozen: [...words('address-card.json'), MEDIUM_LABEL],
  next: words('address-card-next.json'),
  nextVersion: NEXT_CARD_VERSION,
}
const exchangeRows: ExchangeEntry[] = []

const TX = `0x${'ab'.repeat(32)}`
const ZERO = '0x0000000000000000000000000000000000000000'
const DEAD = '0x000000000000000000000000000000000000dead'
const ME = '0x1e00000000000000000000000000000000000001'
const SENDER = '0x5e00000000000000000000000000000000000002'
const ROUTER = '0x7000000000000000000000000000000000000003'
const TOKEN = '0x7a00000000000000000000000000000000000004'
const PAYER_A = '0xa000000000000000000000000000000000000005'
const PAYER_B = '0xb000000000000000000000000000000000000006'
const SMALL_SCAMMER = '0x5c00000000000000000000000000000000000007'
const POISONER = '0x1e000000000000000000000000000000000000f1'
const UNPRICED = '0x0b00000000000000000000000000000000000008'
const DUST = '0xd000000000000000000000000000000000000009'
const SINK = '0x5100000000000000000000000000000000000010'
const MANAGER = '0x8366a39cc670b4001a1121b8f6a443a643e40951'
const LABELLED = '0xc000000000000000000000000000000000000011'
const MIX_PARTNER = '0x3100000000000000000000000000000000000012'
const plain = (index: number) => `0x9${index.toString(16).padStart(39, '0')}`

const account = (fields: Record<string, unknown> = {}) => ({
  node_labels: ['Address', 'Account'],
  card_version: null,
  identity: null,
  identities: [],
  evidence: [],
  judgements: [],
  risk_level: null,
  risk_score: null,
  degree_total: 12,
  ...fields,
})
const contract = (fields: Record<string, unknown> = {}) =>
  account({ node_labels: ['Address', 'Contract'], ...fields })

const chainRow = (from: string, to: string | null, height = 5_000) => ({
  status: 1,
  from_address: from,
  to_address: to,
  created_contract: null,
  block_height: height,
  block_date: '2026-12-01',
  block_timestamp: 1796083200000,
  value: '0',
  input_selector: '0xa9059cbb',
})
const transfer = (from: string, to: string, usd: number | null, fields: Record<string, unknown> = {}) => ({
  from_address: from,
  to_address: to,
  kind: 'token',
  asset_contract: TOKEN,
  asset_symbol: 'TKN',
  amount: usd === null ? '7' : String(usd),
  amount_usd: usd,
  price_missing: usd === null,
  ...fields,
})
const member = (id: string, results: unknown[], extra: Record<string, unknown> = {}): Member => ({
  id,
  ok: true,
  results,
  ...extra,
})

/** The members of the first batch: the chain row and the facts rows by hash, and me's rows when me is given. */
function firstBatch(
  chain: Record<string, unknown> | null,
  transfers: unknown[],
  me: string | null,
  extra: Record<string, unknown> = {}
): Map<string, Member> {
  const ids = transactionReadQueries(TX, me).map(({ id }) => id)
  const members = new Map<string, Member>(ids.map((id) => [id, member(id, [])]))
  members.set('chain', member('chain', chain ? [chain] : []))
  members.set('transfer', member('transfer', transfers, extra))
  if (me) {
    const rows = transfers as Array<{ from_address: string; to_address: string }>
    members.set('me_out', member('me_out', rows.filter((row) => row.from_address === me)))
    members.set('me_in', member('me_in', rows.filter((row) => row.to_address === me)))
  }
  return members
}

/** Adds the screen reads, 25 parties to a read, each row with its address. */
function withScreens(
  members: Map<string, Member>,
  me: string | null,
  nodes: Record<string, Record<string, unknown>>
): string[] {
  const read = readTransaction(TX, me, members)
  if ('failure' in read) throw new Error(read.failure)
  const addresses = read.parties.map((party) => party.address)
  for (const { id, addresses: chunk } of screenQueries(addresses)) {
    const rows = chunk.filter((address) => nodes[address]).map((address) => ({ address, ...nodes[address] }))
    members.set(id, member(id, rows))
  }
  return addresses
}

const answer = (
  members: Map<string, Member>,
  me: string | null,
  warehouseThrough: number | null = null
): AmlTransactionRiskResult => {
  const built = transactionRiskOf({
    network: 'robinhood',
    txHash: TX,
    me,
    members,
    dictionary,
    exchangeRows,
    warehouseThrough,
    reads: { batches: 0, queries: 0 },
  })
  if ('failure' in built) throw new Error(built.failure)
  return built.result
}
const partyOf = (result: AmlTransactionRiskResult, address: string): Party => {
  const party = result.parties.find((entry) => entry.address === address)
  if (!party) throw new Error(`${address} is not a party`)
  return party
}

describe('aml_transaction_risk', () => {
  it('takes the parties from the chain row and the facts rows, leaves mint and burn out, and picks the side from me', () => {
    // The sender calls the router; the router mints, pays me and burns.
    const members = firstBatch(
      chainRow(SENDER, ROUTER),
      [
        transfer(ZERO, PAYER_A, 40),
        transfer(PAYER_A, ME, 40),
        transfer(PAYER_B, DEAD, 5),
      ],
      ME
    )
    const read = readTransaction(TX, ME, members)
    if ('failure' in read) throw new Error(read.failure)
    expect(read.found).toBe(true)
    expect(read.direction).toBe('received')
    expect(read.side_checked).toBe('input')
    const addresses = read.parties.map((party) => party.address)
    // The zero and dead addresses are a mint and a burn, never a party; me is never checked.
    expect(addresses).not.toContain(ZERO)
    expect(addresses).not.toContain(DEAD)
    expect(addresses).not.toContain(ME)
    expect(read.movements.map((movement) => movement.mint_or_burn)).toEqual(['mint', null, 'burn'])
    const roles = Object.fromEntries(read.parties.map((party) => [party.address, party.roles]))
    expect(roles[SENDER]).toEqual(['sender'])
    expect(roles[ROUTER]).toEqual(['called'])
    expect(roles[TOKEN]).toEqual(['asset'])
    expect(roles[PAYER_A]).toEqual(['payer', 'payee'])
    expect(roles[PAYER_B]).toEqual(['payer'])
    expect(read.me_counterparties).toEqual([PAYER_A])

    // Every party is screened, 25 addresses to a read: 40 parties are 2 reads.
    const forty = Array.from({ length: 40 }, (_, index) => plain(index))
    expect(screenQueries(forty)).toHaveLength(2)
    expect(SCREEN_LIST_LIMIT).toBe(25)
  })

  it('orders the checks: risk first with no cap, then dust dropped, then the top 20 by USD; a hub gets no partner reads', () => {
    const plains = Array.from({ length: 35 }, (_, index) => plain(index))
    const members = firstBatch(
      chainRow(SENDER, ROUTER),
      [
        transfer(SMALL_SCAMMER, SINK, 0.4),
        transfer(POISONER, ME, 0, { amount: '0' }),
        ...plains.map((address, index) => transfer(address, SINK, 10 + index)),
        transfer(UNPRICED, SINK, null),
        transfer(DUST, SINK, 0.2),
        transfer(MANAGER, ME, 3),
      ],
      ME
    )
    const nodes: Record<string, Record<string, unknown>> = {
      [SENDER]: account(),
      [SMALL_SCAMMER]: account({ card_version: '2', evidence: ['scam'] }),
      [POISONER]: account(),
      [MANAGER]: contract({ risk_level: 'HIGH', risk_score: 0.8, degree_total: 9_000_000 }),
      ...Object.fromEntries(plains.map((address) => [address, account()])),
    }
    withScreens(members, ME, nodes)
    // A hub's full check is the rest of a direct call: no partner read.
    const hubIds = fullCheckQueries(MANAGER, nodes[MANAGER], dictionary).map(({ id }) => id)
    expect(hubIds).not.toContain(`${fullCheckPrefix(MANAGER)}in`)
    expect(hubIds).not.toContain(`${fullCheckPrefix(MANAGER)}out`)
    const plainIds = fullCheckQueries(SENDER, nodes[SENDER], dictionary).map(({ id }) => id)
    expect(plainIds).toContain(`${fullCheckPrefix(SENDER)}in`)
    // Every full check reads its account row on the chain, 2 node calls of the
    // 3 a host serves one caller a second: one such read to a batch.
    const fullReads = plains.flatMap((address) => fullCheckQueries(address, nodes[address], dictionary))
    const chainIds = new Set(plains.map((address) => `${fullCheckPrefix(address)}chain`))
    const batches = packBatches(fullReads)
    expect(CHAIN_READS_PER_BATCH).toBe(1)
    expect(Math.max(...batches.map((batch) => batch.filter(({ id }) => chainIds.has(id)).length))).toBe(1)
    expect(batches.flat()).toHaveLength(fullReads.length)

    const result = answer(members, ME)
    const reason = (address: string) => partyOf(result, address).full_check_reason
    expect(reason(SENDER)).toBe('sender')
    // A malicious case on 0.40 USD is risk, whatever the amount.
    expect(reason(SMALL_SCAMMER)).toBe('risk')
    // A zero-value transfer to me from an unlabelled look-alike.
    expect(reason(POISONER)).toBe('counterparty_of_me')
    expect(reason(MANAGER)).toBe('counterparty_of_me')
    expect(partyOf(result, MANAGER).answer?.exposure?.hub).toBe(true)
    // 35 plain parties that are not dust: the 20 that moved the most get the full check.
    const top = plains.filter((address) => partyOf(result, address).check === 'full')
    expect(top).toHaveLength(PLAIN_PARTY_LIMIT)
    expect(top).toEqual(plains.slice(15))
    expect(plains.slice(0, 15).every((address) => partyOf(result, address).check === 'screen')).toBe(true)
    // An unpriced amount is not dust; under 1 USD in total is.
    expect(partyOf(result, UNPRICED).dust).toBe(false)
    expect(partyOf(result, DUST).dust).toBe(true)
    expect(partyOf(result, DUST).check).toBe('screen')
    // The other side is screened only.
    expect(partyOf(result, SINK).side).toBe('output')
    expect(partyOf(result, SINK).check).toBe('screen')
    // A full check's word is the screen's word: the same rule as aml_address_risk.
    for (const party of result.parties.filter((entry) => entry.answer)) {
      expect(party.answer!.risk.word).toBe(party.screen.word)
    }
  })

  it('raises the word by an account and by a label, never by a model score of a contract; touches and cuts change no word', () => {
    // No me: both sides are checked. A swap passes the pool manager, scored high by the model alone,
    // and a contract carries a medium label that the model scores high.
    const swap = firstBatch(chainRow(SENDER, ROUTER), [
      transfer(SENDER, MANAGER, 300),
      transfer(MANAGER, LABELLED, 290),
    ], null)
    withScreens(swap, null, {
      [SENDER]: account(),
      [MANAGER]: contract({ risk_level: 'HIGH', risk_score: 0.8, degree_total: 9_000_000 }),
      [LABELLED]: contract({ card_version: '2', evidence: ['review_label'], risk_level: 'HIGH', risk_score: 0.8 }),
    })
    const swapped = answer(swap, null)
    expect(swapped.side_checked).toBe('both')
    expect(partyOf(swapped, MANAGER).screen.word).toBe('high')
    expect(partyOf(swapped, LABELLED).screen).toMatchObject({ word: 'high', set_by: 'model' })
    expect(swapped.risk).toMatchObject({ word: 'medium', raised_by: LABELLED, set_by: 'rules' })

    // me received from a malicious payer and from a plain payer funded by a mixer withdrawer.
    // The read by hash was cut at 200 rows.
    const paid = firstBatch(
      chainRow(SENDER, ROUTER),
      [transfer(PAYER_A, ME, 50), transfer(PAYER_B, ME, 20)],
      ME,
      { truncated: true }
    )
    const payerBRow = account({ risk_level: 'LOW', risk_score: 0.1 })
    withScreens(paid, ME, {
      [SENDER]: account(),
      [PAYER_A]: account({
        card_version: '4',
        evidence: ['malicious:ADDRESS_POISONING'],
        categories: ['malicious'],
        case_judgements: ['malicious|poisoning|scammer|'],
        is_malicious: true,
      }),
      [PAYER_B]: payerBRow,
    })
    const prefix = fullCheckPrefix(PAYER_B)
    paid.set(`${prefix}in`, member(`${prefix}in`, [
      {
        address: MIX_PARTNER,
        node_labels: ['Address', 'Account'],
        card_version: '2',
        judgements: ['suspect:MIXER_WITHDRAWER'],
        risk_level: 'HIGH',
        tokens_worth_usd: 900,
        tx_count: 2,
      },
    ]))
    paid.set(`${prefix}out`, member(`${prefix}out`, []))
    const received = answer(paid, ME)
    expect(received.side_checked).toBe('input')
    expect(received.risk).toMatchObject({ word: 'critical', raised_by: PAYER_A, raised_by_role: 'payer' })
    expect(received.touches.malicious.map((touch) => [touch.address, touch.step])).toEqual([[PAYER_A, 0]])
    expect(received.touches.mixer).toEqual([
      expect.objectContaining({ address: MIX_PARTNER, step: 1, via: PAYER_B }),
    ])
    // The touch changes no word: the payer keeps the word its own row gives.
    expect(partyOf(received, PAYER_B).screen.word).toBe(rowRisk(payerBRow, dictionary).word)
    expect(partyOf(received, PAYER_B).answer?.risk.word).toBe('low')
    expect(received.movements_truncated).toBe(true)
    expect(received.not_read).toContainEqual(expect.objectContaining({ part: 'TRANSFER', code: 'truncated' }))

    // A read that stops at its own LIMIT says truncated false: a full page of 200 rows is a cut.
    const fullPage = Array.from({ length: 200 }, (_, i) =>
      transfer(PAYER_A, `0x${(i + 1).toString(16).padStart(40, '0')}`, 0)
    )
    const crowded = readTransaction(TX, null, firstBatch(chainRow(SENDER, ROUTER), fullPage, null, { truncated: false }))
    if ('failure' in crowded) throw new Error(crowded.failure)
    expect(crowded.movements_truncated).toBe(true)

    // A transaction newer than the warehouse: the parties come from the chain row, and movements is named.
    const fresh = firstBatch(chainRow(SENDER, ROUTER, 9_000), [], null)
    withScreens(fresh, null, {})
    const behind = answer(fresh, null, 8_000)
    expect(behind.parties.map((party) => party.address)).toEqual([SENDER, ROUTER])
    expect(behind.not_read).toContainEqual(expect.objectContaining({ part: 'movements', code: 'warehouse_behind' }))
    expect(behind.risk.word).toBe('unscored')
  })
})

it('rejects a changed block hash and keeps contract predictions out of the transaction word', async () => {
  const { handleAmlTransactionRisk } = await import('../src/mcp/transaction-risk.js')
  const {
    riskSample: { key, network, source, values, score, wallet },
  } = await import('./helpers/risk-view.js')
  const args = { network, tx_hash: '0x' + key, result_version: 3 }
  const read = (deps: ReturnType<typeof source>) =>
    handleAmlTransactionRisk(
      args,
      deps as import('../src/mcp/transaction-risk.js').TransactionRiskDependencies
    )
  expect((await read(source({}, true))).isError).toBe(true)
  const result = await read(
    source({
      facts: { ...values.facts, kind: 'contract' },
      address: { ...wallet, marks: [], peak: { ...score, score: 0.9, level: 'HIGH' } },
    })
  )
  expect(result.structuredContent).toMatchObject({
    body: { word: { value: 'unscored' }, parties: [{ risk: { word: 'high' } }] },
  })
})
