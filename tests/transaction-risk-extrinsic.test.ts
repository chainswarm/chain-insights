import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { AddressCardDocument } from '../src/mcp/address-card.js'
import { handleAmlTransactionRisk, parseTransactionId } from '../src/mcp/transaction-risk.js'
import { repoRoot } from './dex-registry.js'

// A Bittensor payment is named by its extrinsic, <block>-<index>. The block
// gives the day, and the facts are read by the id and that day. The block and
// transfer rows are the public service's own answer for extrinsic 5913583-11.

const ID = '5913583-11'
const PAYER = '5F4crUnjchQ5moWHe5Vq2QjMpBrp7YJUfg7xt6qpwZYc5k8H'
const PAYEE = '5HVc2cWbj3fZ2NRPaarv9eiHrF6nyDEDsRXkvAcZtZTuCrnK'
const BLOCK = { block_date: '2025-07-03', block_height: 5913583, block_timestamp: 1751517240000 }
const TRANSFER = {
  amount: '320.000000000000000000',
  amount_usd: '108371.42114426',
  asset_contract: 'native',
  asset_symbol: 'TAO',
  edge_index: 0,
  event_index: 36,
  from_address: PAYER,
  kind: 'native',
  price_missing: 0,
  to_address: PAYEE,
}
const node = (address: string, fields = {}) => ({
  address, node_labels: ['Address', 'Account'], card_version: null, identity: null, identities: [], evidence: [],
  judgements: [], risk_level: null, risk_score: null, degree_total: 4, ...fields,
})
const card = (file: string) =>
  JSON.parse(readFileSync(join(repoRoot, 'registry', file), 'utf8')) as AddressCardDocument

type Rows = { block?: unknown[] | string; transfers?: unknown[] | string }

async function ask(args: Record<string, unknown>, { block = [BLOCK], transfers = [TRANSFER] }: Rows = {}) {
  const sent: Array<{ id: string; query: string }> = []
  const answer = (id: string, query: string) => {
    const rows = query.startsWith('USE chain MATCH (b:Block')
      ? block
      : query.includes('[t:TRANSFER]') && query.includes('t.tx_id')
        ? transfers
        : query.includes('a.address IN [')
          ? [node(PAYER, { risk_level: 'HIGH', risk_score: 0.9 }), node(PAYEE)]
          : []
    return typeof rows === 'string' ? { id, ok: false, error: rows } : { id, ok: true, results: rows }
  }
  const reply = await handleAmlTransactionRisk({ network: 'bittensor', tx_hash: ID, ...args }, {
    loadAddressCard: async () => ({ document: card('address-card.json') }) as never,
    loadExchangeRegistry: async () => ({ document: { rows: [] } }) as never,
    graphQueryBatch: async ({ queries }) => {
      sent.push(...queries)
      return { structuredContent: { facts: { queries: queries.map(({ id, query }) => answer(id, query)) } } } as never
    },
    describeFailure: String,
  })
  return { reply: reply as unknown as { isError?: boolean; structuredContent: Record<string, any> }, sent }
}

describe('aml_transaction_risk with a Bittensor extrinsic', () => {
  it('names a transaction by its hash, and by its extrinsic on Bittensor only', () => {
    const hash = `0x${'AB'.repeat(32)}`
    expect(parseTransactionId('robinhood', hash)).toEqual({ kind: 'hash', id: hash.toLowerCase() })
    expect(parseTransactionId('bittensor', hash)?.kind).toBe('hash')
    expect(parseTransactionId('bittensor', ` ${ID} `)).toEqual({ kind: 'extrinsic', id: ID, block: 5913583 })
    expect(parseTransactionId('robinhood', ID)).toBeNull()
    for (const bad of ['', '5913583', '5913583-', '-11', '05-1', '5913583-11"', '5913583-11 OR 1=1', '99999999999-1', null, 5])
      expect(parseTransactionId('bittensor', bad), String(bad)).toBeNull()
  })

  it('reads the day from the block, then the payment by its id and that day', async () => {
    const { reply, sent } = await ask({})
    expect(sent[0]!.query).toBe(
      'USE chain MATCH (b:Block {block_height: 5913583}) RETURN b.block_height, b.block_date, b.block_timestamp'
    )
    const byId = sent.filter(({ query }) => query.includes('t.tx_id'))
    expect(byId).toHaveLength(5)
    for (const { query } of byId) expect(query).toContain(`t.tx_id = "${ID}" AND t.block_date = "2025-07-03"`)
    expect(sent.some(({ query }) => query.includes(':Transaction'))).toBe(false)
    const answer = reply.structuredContent
    expect(answer.found).toBe(true)
    expect(answer.body.word.value).toBe('high')
    const text = JSON.stringify(answer)
    expect(text).toContain(PAYER)
    expect(text).toContain(PAYEE)
    expect(text).toContain('payer')
    // The one who pays need not be the one who signed: the block row names no signer.
    expect(text).not.toContain('"sender"')
  })

  it('checks who paid me when I am the payee, my key with its case as written', async () => {
    const { sent, reply } = await ask({ me: PAYEE })
    expect(sent.filter(({ id }) => id === 'me_in')[0]!.query).toContain(
      `(b:Address {address: "${PAYEE}"}) WHERE t.tx_id = "${ID}" AND t.block_date = "2025-07-03"`
    )
    expect(reply.structuredContent.body.word.value).toBe('high')
    expect((await ask({ me: PAYEE.toLowerCase() })).sent).toHaveLength(0)
  })

  it('says not found for a block above the head or an id with no movement, and never gives a word', async () => {
    const above = await ask({}, { block: 'chain_block_out_of_range: block 5913583 is above the head of the chain node.' })
    const empty = await ask({}, { transfers: [] })
    for (const { reply } of [above, empty]) {
      expect(reply.structuredContent.found).toBe(false)
      expect(JSON.stringify(reply.structuredContent.not_read)).toContain('movements')
      expect(reply.structuredContent.body?.word?.value ?? 'unscored').toBe('unscored')
    }
    expect(above.sent).toHaveLength(1)
  })

  it('never calls a payment missing when a read did not answer', async () => {
    for (const rows of [{ block: 'query_timeout' }, { transfers: 'query_timeout' }]) {
      const { reply } = await ask({}, rows)
      expect(reply.structuredContent.found).not.toBe(false)
      expect(reply.structuredContent.error_detail).not.toBeNull()
    }
  })

  it('asks for version 2 when version 3 is requested for an extrinsic', async () => {
    const { reply, sent } = await ask({ result_version: 3 })
    expect(sent).toHaveLength(0)
    expect(JSON.stringify(reply.structuredContent)).toContain('result_version 2')
  })
})
