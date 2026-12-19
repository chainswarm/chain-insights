import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { AddressCardDocument, LoadedAddressCard } from '../src/mcp/address-card.js'
import type { DexRegistryDocument, LoadedRegistry } from '../src/mcp/dex-registry.js'
import type { ExchangeRegistryDocument, LoadedExchangeRegistry } from '../src/mcp/exchange-registry.js'
import {
  AML_TOKEN_RISK_DESCRIPTION,
  BATCH_LIMIT,
  BATCH_MEMBER_LIMIT,
  handleAmlTokenRisk,
  type AmlTokenRiskResult,
  type TokenRiskDependencies,
} from '../src/mcp/token-risk.js'
import {
  contractPowersOf,
  firstAddersOf,
  holderShareOf,
  holdersQuery,
  liquidityPullOf,
  shareOf,
} from '../src/mcp/token-buy-check.js'
import { repoRoot } from './dex-registry.js'
import { judgementView } from './helpers/v2-reply.js'

// The buy check of aml_evm_token_risk: what the code lets the owner do, whether
// the first liquidity adder took it back out after trading began, and the top
// holders. Facts only: none changes the word. No graph is reached.

const read = <T>(...parts: string[]): T => JSON.parse(readFileSync(join(repoRoot, ...parts), 'utf8')) as T
const card: LoadedAddressCard = { document: read<AddressCardDocument>('registry', 'address-card.json'), source: 'packaged' }
const exchanges: LoadedExchangeRegistry = {
  document: read<ExchangeRegistryDocument>('registry', 'exchanges', 'robinhood.json'),
  source: 'packaged',
}
const dex: LoadedRegistry = { document: read<DexRegistryDocument>('registry', 'robinhood.json'), source: 'packaged', loaded_at_ms: 0 }

const TOKEN = '0x7000000000000000000000000000000000000001'
const FOUNDER = '0x7000000000000000000000000000000000000002'
const POOL = '0x7000000000000000000000000000000000000003'
const POOL2 = '0x7000000000000000000000000000000000000004'
const ADDER = '0x7000000000000000000000000000000000000005'
const LATER = '0x7000000000000000000000000000000000000006'
const HOLDER = (n: number) => `0x71${n.toString(16).padStart(38, '0')}`
const REMOVED_AT = 1791000000000

type Answer = Array<Record<string, unknown>> | { ok: false; error?: string }
type Batch = { network: string; queries: Array<{ id: string; query: string }> }

const provider = (pool: string, address: string, usd: number) => ({
  pool,
  address,
  tokens_worth_usd: usd,
  priced: 1,
  events: 1,
  first_seen_height: 100,
  last_seen_height: 200,
  node_labels: ['Address', 'Account'],
})

/** An unscored token with two pools; a test overrides any read by its id. */
function answers(overrides: Record<string, Answer> = {}): Record<string, Answer> {
  return {
    node: [{ node_labels: ['Address', 'Contract', 'Token'], token_standard: 'ERC20' }],
    in: [],
    out: [],
    deployment: [{ deployer: FOUNDER, tx_origin: FOUNDER, kind: 'direct', tx_id: '0x1', block_timestamp: REMOVED_AT }],
    adders: [],
    removers: [],
    assets: [],
    pools_added: [
      { pool: POOL, providers: 2, added_usd: 900, priced: 2, events: 2 },
      { pool: POOL2, providers: 1, added_usd: 100, priced: 1, events: 1 },
    ],
    pools_removed: [],
    providers_added: [provider(POOL, LATER, 600), provider(POOL, ADDER, 300), provider(POOL2, LATER, 100)],
    providers_removed: [],
    founder_node: [{ node_labels: ['Address', 'Account'] }],
    founder_in: [],
    founder_out: [],
    gas_wallets: [],
    contract: [{ capabilities: ['owner_mint', 'blacklist'], observed: ['owner_minted'] }],
    holders: [
      { holder_address: HOLDER(2), balance_raw: '200', applied_through_height: 5000 },
      { holder_address: HOLDER(1), balance_raw: '9800', applied_through_height: 4990 },
    ],
    first_adders: [
      { pool: POOL, address: LATER, first_seen_height: 150, added_raw: '5000' },
      { pool: POOL, address: ADDER, first_seen_height: 100, added_raw: '1000' },
      { pool: POOL2, address: LATER, first_seen_height: 300, added_raw: '700' },
    ],
    pool0_node: [{ node_labels: ['Address', 'Contract', 'Pool'] }],
    pool0_deployment: [],
    pool1_node: [{ node_labels: ['Address', 'Contract', 'Pool'] }],
    pool1_deployment: [],
    // POOL: the first adder took 900 of its 1000 back at block 400, after the first trade at 120.
    pull0_removal: [{ removed_raw: '900', first_seen_height: 110, last_seen_height: 400 }],
    pull0_trade: [{ first_trade_height: 120 }],
    pull0_time: [{ block_timestamp: REMOVED_AT }],
    // POOL2: its first adder never removed.
    pull1_removal: [],
    pull1_trade: [{ first_trade_height: 310 }],
    ...overrides,
  }
}

async function call(given: Record<string, Answer>) {
  const sent: Batch[] = []
  const deps: TokenRiskDependencies = {
    loadAddressCard: async () => card,
    loadExchangeRegistry: async () => exchanges,
    loadDexRegistry: async () => dex,
    graphQueryBatch: async (batch) => {
      sent.push(batch)
      const queries = batch.queries.map(({ id }) => {
        const answer = given[id] ?? { ok: false as const, error: `no answer for ${id}` }
        return Array.isArray(answer) ? { id, ok: true, results: answer } : { id, ...answer }
      })
      return { structuredContent: { facts: { queries } } }
    },
    describeFailure: (err) => (err as Error).message,
  }
  const result = await handleAmlTokenRisk({ network: 'robinhood', address: TOKEN }, deps)
  expect(result.isError).toBe(false)
  expect(sent.length).toBeLessThanOrEqual(BATCH_LIMIT)
  for (const batch of sent) expect(batch.queries.length).toBeLessThanOrEqual(BATCH_MEMBER_LIMIT)
  return { structured: judgementView<AmlTokenRiskResult>(result, 'address'), sent }
}

describe('aml_evm_token_risk: the buy check', () => {
  it('a classified token with pools and holders: owner powers, the liquidity pull per pool, the top holders', async () => {
    const { structured, sent } = await call(answers())
    expect(structured.contract).toEqual({ capabilities: ['owner_mint', 'blacklist'], observed: ['owner_minted'], classified: true })
    expect(structured.liquidity_pull).toEqual([
      {
        pool: POOL,
        first_adder: ADDER,
        added_raw: '1000',
        removed_raw: '900',
        removed_share: 0.9,
        first_trade_height: 120,
        last_removal_height: 400,
        removed_after_first_trade_utc: '2026-10-03 04:00:00 UTC',
      },
      {
        pool: POOL2,
        first_adder: LATER,
        added_raw: '700',
        removed_raw: '0',
        removed_share: 0,
        first_trade_height: 310,
        last_removal_height: null,
        removed_after_first_trade_utc: null,
      },
    ])
    expect(structured.holders).toEqual({
      top: [
        { address: HOLDER(1), balance_raw: '9800' },
        { address: HOLDER(2), balance_raw: '200' },
      ],
      through_block: 4990,
    })
    expect(structured.not_read).toEqual([])
    // A fact never moves the word: an unscored token whose owner can mint stays unscored.
    expect(structured.risk).toMatchObject({ word: 'unscored', set_by: 'none' })
    const all = sent.flatMap((batch) => batch.queries)
    expect(all.find((query) => query.id === 'holders')!.query).toBe(holdersQuery(TOKEN))
    expect(all.find((query) => query.id === 'pull0_time')!.query).toBe(
      'USE chain MATCH (b:Block {block_height: 400}) RETURN b.block_timestamp AS block_timestamp'
    )
  })

  it('no holder row yet: holders is absent and not_read names holders with code not_filled, never an empty list', async () => {
    const { structured } = await call(answers({ holders: [] }))
    expect('holders' in structured).toBe(false)
    expect(structured.not_read).toEqual([expect.objectContaining({ part: 'holders', code: 'not_filled' })])
  })

  it('the holder fill height from Head: the reason names it, and a listed holders part holds it', async () => {
    const empty = await call(answers({ holders: [], holders_head: [{ holders_through_block: 7000 }] }))
    expect(empty.structured.not_read).toEqual([
      expect.objectContaining({ part: 'holders', code: 'not_filled', reason: expect.stringContaining('through block 7000') }),
    ])
    const listed = await call(answers({ holders_head: [{ holders_through_block: 7000 }] }))
    expect(listed.structured.holders?.through_block).toBe(7000)
    expect(listed.structured.not_read).toEqual([])
  })

  it('the holder read refused by an older server: holders is absent and not_read names holders', async () => {
    const { structured } = await call(answers({ holders: { ok: false, error: 'facts_no_anchor: Holder is not served' } }))
    expect('holders' in structured).toBe(false)
    expect(structured.not_read.map((entry) => entry.part)).toEqual(['holders'])
    expect(structured.contract?.classified).toBe(true)
    expect(structured.liquidity_pull).toHaveLength(2)
  })

  it('a contract not classified yet says so; a refused Contract read is named', async () => {
    const unclassified = await call(answers({ contract: [] }))
    expect(unclassified.structured.contract).toEqual({ capabilities: [], observed: [], classified: false })
    const refused = await call(answers({ contract: { ok: false, error: 'query_timeout' } }))
    expect('contract' in refused.structured).toBe(false)
    expect(refused.structured.not_read.map((entry) => entry.part)).toEqual(['contract'])
  })

  it('the first adders read fails: no liquidity_pull, and no pull read is sent', async () => {
    const { structured, sent } = await call(answers({ first_adders: { ok: false, error: 'family_behind' } }))
    expect('liquidity_pull' in structured).toBe(false)
    expect(structured.not_read).toEqual([{ part: 'liquidity_pull', code: 'family_behind', reason: 'family_behind' }])
    expect(sent.flatMap((batch) => batch.queries).some((query) => query.id.startsWith('pull'))).toBe(false)
  })

  it('a pull read that fails is named with its pool; its share stays null', async () => {
    const { structured } = await call(answers({ pull0_removal: { ok: false, error: 'query_timeout' } }))
    expect(structured.liquidity_pull?.[0]).toMatchObject({ pool: POOL, removed_share: null, removed_after_first_trade_utc: null })
    // In result.v2 the pool a part concerns is the part's address.
    expect(structured.not_read).toEqual([{ part: 'liquidity_pull', code: 'query_timeout', reason: 'query_timeout', address: POOL }])
  })

  it('the rules of the parts, row by row', () => {
    const adder = { address: ADDER, added_raw: '1000' }
    // Every removal came before the pool first traded: nothing was pulled after it.
    expect(
      liquidityPullOf({ pool: POOL, adder, removal: { removed_raw: '1000', last_seen_height: 50 }, firstTradeHeight: 60, removalUtc: 'x' })
    ).toMatchObject({ removed_share: 0, removed_after_first_trade_utc: null })
    // The pool never traded, or its first trade is not known.
    expect(liquidityPullOf({ pool: POOL, adder, removal: undefined, firstTradeHeight: null, removalUtc: null }).removed_share).toBeNull()
    expect(shareOf('1', '0')).toBeNull()
    expect(shareOf('123456789012345678901234567890', '123456789012345678901234567890')).toBe(1)
    expect(firstAddersOf([{ pool: POOL, address: 'bad', first_seen_height: 1 }]).size).toBe(0)
    expect(contractPowersOf([])).toEqual({ capabilities: [], observed: [], classified: false })
    // The top-10 share only when the supply is known.
    const rows = [{ holder_address: HOLDER(1), balance_raw: '98', applied_through_height: 1 }]
    expect(holderShareOf(rows, '100')).toEqual({ top: [{ address: HOLDER(1), balance_raw: '98' }], top10_share: 0.98, through_block: 1 })
    expect('top10_share' in holderShareOf(rows, null)).toBe(false)
  })

  it('the description says each part in plain words and never calls a fact a scam', () => {
    for (const phrase of ['owner can mint', 'liquidity pulled', 'top holders', 'never call it a scam', 'none of which changes risk.word']) {
      expect(AML_TOKEN_RISK_DESCRIPTION).toContain(phrase)
    }
  })
})
