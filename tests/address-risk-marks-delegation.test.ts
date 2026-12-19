import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { AddressCardDocument, LoadedAddressCard } from '../src/mcp/address-card.js'
import {
  AML_ADDRESS_RISK_DESCRIPTION,
  handleAmlAddressRisk,
  type AddressRiskDependencies,
  type AmlAddressRiskResult,
} from '../src/mcp/address-risk.js'
import {
  DELEGATION_UNDO,
  delegateOf,
  signerFactsOf,
  sinceBlockOf,
} from '../src/mcp/delegation-answer.js'
import type { ExchangeRegistryDocument, LoadedExchangeRegistry } from '../src/mcp/exchange-registry.js'
import {
  FALLBACK_MARKS,
  MARK_CARD_WORD,
  fallbackMarksOf,
  leveledMarksOf,
  markClaimsOf,
  markLevelOf,
} from '../src/mcp/mark-fallback.js'
import { repoRoot } from './dex-registry.js'
import { judgementView } from './helpers/v2-reply.js'

// aml_address_risk: a judgement mark speaks when no card and no model do (the
// mark fallback), and an account that runs an EIP-7702 delegate gets the
// delegation part. No graph is reached: a fake answers each read by its id.

const card: LoadedAddressCard = {
  document: JSON.parse(readFileSync(join(repoRoot, 'registry', 'address-card.json'), 'utf8')) as AddressCardDocument,
  source: 'packaged',
}
const exchanges: LoadedExchangeRegistry = {
  document: JSON.parse(
    readFileSync(join(repoRoot, 'registry', 'exchanges', 'robinhood.json'), 'utf8')
  ) as ExchangeRegistryDocument,
  source: 'packaged',
}

const SUBJECT = '0x31a817802ee183eb8b13167ffe24bd28dcc6f30c'
const DELEGATE = '0xde1e000000000000000000000000000000000001'
const OLD_DELEGATE = '0xde1e000000000000000000000000000000000002'
const PARTNER = '0x9f0000000000000000000000000000000000071a'
const ZERO = '0x0000000000000000000000000000000000000000'

type Answer = Array<Record<string, unknown>> | { ok: false; error?: string }
type Batch = { network: string; queries: Array<{ id: string; query: string }> }

/** An account with no card, no model score and no mark. */
const BARE = { node_labels: ['Address', 'Account'] }

function graph(answers: Record<string, Answer>) {
  const sent: Batch[] = []
  const deps: AddressRiskDependencies = {
    loadAddressCard: async () => card,
    loadExchangeRegistry: async () => exchanges,
    graphQueryBatch: async (batch) => {
      sent.push(batch)
      const queries = batch.queries.map(({ id }) => {
        const answer = answers[id] ?? { ok: false as const, error: `no answer for ${id}` }
        return Array.isArray(answer) ? { id, ok: true, results: answer } : { id, ...answer }
      })
      return { structuredContent: { facts: { queries } } }
    },
    describeFailure: (err) => (err as Error).message,
  }
  return { sent, deps }
}

async function ask(answers: Record<string, Answer>) {
  const g = graph({ in: [], out: [], chain: [{ delegated_to: null }], authorizations: [], ...answers })
  const result = await handleAmlAddressRisk({ network: 'robinhood', address: SUBJECT }, g.deps)
  expect(result.isError).toBe(false)
  return {
    structured: judgementView<AmlAddressRiskResult>(result, 'address'),
    ids: g.sent.map((batch) => batch.queries.map((query) => query.id)),
    sent: g.sent,
  }
}

describe('aml_address_risk: a mark beats unscored', () => {
  it('a sanctioned address with no card: the dictionary level of the mark (critical), set_by mark, the mark and its claims as reasons', async () => {
    const { structured, ids, sent } = await ask({
      node: [{ node_labels: ['Address', 'Account', 'Sanctioned'] }],
      marks: [{ node_labels: ['Address', 'Account', 'Sanctioned'], risk_claims: ['SANCTIONED'], malicious_claims: ['Lazarus Group'] }],
    })
    expect(ids).toEqual([['node'], ['in', 'out', 'marks', 'chain', 'authorizations']])
    expect(sent[1]!.queries.find((query) => query.id === 'marks')!.query).toBe(
      `USE topology MATCH (a:Address {address: "${SUBJECT}"}) RETURN labels(a) AS node_labels, a.risk_claims AS risk_claims, a.malicious_claims AS malicious_claims LIMIT 1`
    )
    expect(structured.risk).toMatchObject({ word: 'critical', set_by: 'mark', rules_word: 'none', model_word: 'not_scored', score: null })
    expect(structured.risk.reasons.map((reason) => [reason.word, reason.value, reason.level])).toEqual([
      ['mark', 'SANCTIONED', 'critical'],
      ['claim', 'SANCTIONED', 'critical'],
      ['claim', 'Lazarus Group', 'critical'],
    ])
    expect(structured.risk.mark_fallback).toEqual({
      marks: ['Sanctioned'],
      risk_claims: ['SANCTIONED', 'Lazarus Group'],
      source: 'graph marks',
    })
    expect(structured.not_read).toEqual([])
  })

  it('no card and no mark stays unscored, and no marks read is sent', async () => {
    const { structured, ids } = await ask({ node: [BARE] })
    expect(ids).toEqual([['node'], ['in', 'out', 'chain', 'authorizations']])
    expect(structured.risk).toMatchObject({ word: 'unscored', set_by: 'none' })
    expect(structured.risk.mark_fallback).toBeUndefined()
  })

  it('a card that is present keeps its word: a copied-name token with :Scam stays unscored', async () => {
    const { structured, ids } = await ask({
      node: [{ node_labels: ['Address', 'Contract', 'Token', 'Scam'], card_version: '2', identity: 'token', evidence: ['scam:FAKE_TOKEN'] }],
    })
    expect(ids[1]).not.toContain('marks')
    expect(structured.risk).toMatchObject({ word: 'unscored', set_by: 'none' })
  })

  it('a model score keeps its word beside a mark', async () => {
    const { structured, ids } = await ask({
      node: [{ node_labels: ['Address', 'Account', 'Scam'], risk_level: 'MEDIUM', risk_score: 0.5 }],
    })
    expect(ids[1]).not.toContain('marks')
    expect(structured.risk).toMatchObject({ word: 'medium', set_by: 'model' })
  })

  it('a marks read that fails is named; the mark still sets the word', async () => {
    const { structured } = await ask({
      node: [{ node_labels: ['Address', 'Account', 'Poisoned', 'Scam'] }],
      marks: { ok: false, error: 'query_timeout: 10 s' },
    })
    expect(structured.risk).toMatchObject({ word: 'critical', set_by: 'mark' })
    expect(structured.risk.mark_fallback?.marks).toEqual(['Scam', 'Poisoned'])
    expect(structured.not_read).toEqual([{ part: 'mark_claims', code: 'query_timeout', reason: 'query_timeout: 10 s' }])
  })

  it('a partner with a mark and no card is a risky partner', async () => {
    const { structured } = await ask({
      node: [BARE],
      in: [{ address: PARTNER, node_labels: ['Address', 'Account', 'Sanctioned'], tokens_worth_usd: 50 }],
    })
    expect(structured.risk.word).toBe('unscored')
    expect(structured.exposure?.with_risk.map((partner) => [partner.address, partner.risk_word, partner.set_by])).toEqual([
      [PARTNER, 'critical', 'mark'],
    ])
  })

  it('the word is the highest level the frozen dictionary gives the marks present', () => {
    const words = card.document.words
    // Each mark's card word is one the dictionary's marks entry names for that mark.
    for (const mark of FALLBACK_MARKS) {
      const entry = card.document.marks.find((item) => item.name === mark)
      expect(entry?.words, mark).toContain(MARK_CARD_WORD[mark])
    }
    expect(leveledMarksOf(['Sanctioned', 'Scam', 'Poisoned'], words).map((item) => item.level)).toEqual([
      'critical',
      'critical',
      'critical',
    ])
    // A dictionary that lowers one mark: the highest present wins; a mark with no level does not speak.
    const changed = words
      .filter((item) => !(item.value === undefined && ['scam', 'poisoning', 'sanctioned'].includes(item.word)))
      .concat([
        { word: 'scam', question: 'evidence', level: 'high', plain: 'x' },
        { word: 'poisoning', question: 'evidence', level: 'medium', plain: 'x' },
        { word: 'sanctioned', question: 'evidence', level: 'none', plain: 'x' },
      ] as typeof words)
    const leveled = leveledMarksOf(['Sanctioned', 'Scam', 'Poisoned'], changed)
    expect(leveled).toEqual([
      { mark: 'Scam', level: 'high' },
      { mark: 'Poisoned', level: 'medium' },
    ])
    expect(markLevelOf(leveled)).toBe('high')
    expect(markLevelOf([])).toBeNull()
  })

  it('reads the marks and the claims as the graph writes them', () => {
    expect(fallbackMarksOf(['Address', 'sanctioned', 'Scam', 'Victim'])).toEqual(['Sanctioned', 'Scam'])
    expect(markClaimsOf({ risk_claims: ['A', ' '], malicious_claims: ['A', 'B'] })).toEqual(['A', 'B'])
    expect(markClaimsOf(undefined)).toEqual([])
  })
})

describe('aml_address_risk: the delegate an account runs now', () => {
  it('an account on an unguarded delegate: the delegate, since when, what it lets anyone do, the signer facts and the undo', async () => {
    const { structured, ids, sent } = await ask({
      node: [{ ...BARE, card_version: '2', behaviour: 'REPLAYABLE_AUTHORIZATION' }],
      chain: [{ delegated_to: DELEGATE.toUpperCase().replace('0X', '0x'), is_contract: true }],
      authorizations: [
        // Not eligible: left out even if the read let it through.
        { delegate: DELEGATE, block_height: 950, eligibility: 'ineligible_chain', recovery_status: 'recovered' },
        { delegate: OLD_DELEGATE, block_height: 920, eligibility: 'eligible_envelope', recovery_status: 'recovered' },
        { delegate: DELEGATE, block_height: 900, eligibility: 'eligible_envelope', recovery_status: 'recovered' },
        { delegate: DELEGATE, block_height: 800, eligibility: 'eligible_envelope', recovery_status: 'recovered' },
      ],
      delegate: [{ capabilities: ['unguarded_call', 'plain_storage'], observed: [] }],
    })
    expect(ids).toEqual([['node'], ['in', 'out', 'chain', 'authorizations'], ['delegate']])
    expect(sent[1]!.queries.find((query) => query.id === 'chain')!.query).toBe(
      `USE chain MATCH (a:Address {address: "${SUBJECT}"}) RETURN a.delegated_to AS delegated_to, a.is_contract AS is_contract`
    )
    expect(sent[1]!.queries.find((query) => query.id === 'authorizations')!.query).toBe(
      `USE topology MATCH (a:Address {address: "${SUBJECT}"})-[s:SIGNED_AUTHORIZATION]->(r:EvmAuthorizationRequest) ` +
        'WHERE r.eligibility = "eligible_envelope" AND r.recovery_status = "recovered" ' +
        'RETURN r.delegate AS delegate, r.block_height AS block_height, r.eligibility AS eligibility, r.recovery_status AS recovery_status ' +
        'ORDER BY r.block_height DESC LIMIT 25'
    )
    expect(sent[2]!.queries[0]!.query).toBe(
      `USE facts MATCH (c:Contract {address: "${DELEGATE}"}) RETURN c.capabilities AS capabilities, c.observed AS observed`
    )
    expect(structured.delegation).toEqual({
      delegate: DELEGATE,
      since_block: 900,
      delegate_capabilities: ['unguarded_call', 'plain_storage'],
      delegate_classified: true,
      signer_facts: ['REPLAYABLE_AUTHORIZATION'],
      undo: DELEGATION_UNDO,
    })
    // A fact never sets the word.
    expect(structured.risk).toMatchObject({ word: 'unscored', set_by: 'none' })
    expect(structured.not_read).toEqual([])
  })

  it('a revoked delegation (to the zero address) or none: no delegation part and no third call', async () => {
    for (const delegatedTo of [ZERO, null, '0x']) {
      const { structured, ids } = await ask({ node: [BARE], chain: [{ delegated_to: delegatedTo }] })
      expect(ids, String(delegatedTo)).toHaveLength(2)
      expect('delegation' in structured).toBe(false)
    }
  })

  it('a delegate not classified yet, and reads that fail, are said so', async () => {
    const unclassified = await ask({
      node: [BARE],
      chain: [{ delegated_to: DELEGATE }],
      authorizations: { ok: false, error: 'query_timeout: 10 s' },
      delegate: [],
    })
    expect(unclassified.structured.delegation).toMatchObject({
      since_block: null,
      delegate_capabilities: [],
      delegate_classified: false,
    })
    expect(unclassified.structured.not_read.map((entry) => entry.part)).toEqual(['delegation_since'])

    const refused = await ask({ node: [BARE], chain: [{ delegated_to: DELEGATE }], delegate: { ok: false, error: 'facts_no_anchor' } })
    expect(refused.structured.delegation?.delegate_classified).toBe(false)
    expect(refused.structured.not_read.map((entry) => entry.part)).toEqual(['delegate_capabilities'])

    const noChain = await ask({ node: [BARE], chain: { ok: false, error: 'node unavailable' } })
    expect('delegation' in noChain.structured).toBe(false)
    expect(noChain.structured.not_read.map((entry) => entry.part)).toEqual(['delegation'])
  })

  it('a token or a pool gets no delegation read', async () => {
    for (const labels of [['Address', 'Contract', 'Token'], ['Address', 'Contract', 'Pool']]) {
      const { ids } = await ask({ node: [{ node_labels: labels }] })
      expect(ids).toEqual([['node'], ['in', 'out']])
    }
  })

  it('the rules of the part, row by row', () => {
    expect(delegateOf({ delegated_to: ZERO })).toBeNull()
    expect(delegateOf({ delegated_to: 'nope' })).toBeNull()
    expect(delegateOf({ delegated_to: DELEGATE })).toBe(DELEGATE)
    // The newest block whose delegate is the one it runs, whatever came after it.
    expect(sinceBlockOf([{ delegate: OLD_DELEGATE, block_height: 10 }, { delegate: DELEGATE, block_height: 5 }], DELEGATE)).toBe(5)
    expect(sinceBlockOf([{ delegate: DELEGATE, block_height: 5, recovery_status: 'failed' }], DELEGATE)).toBeNull()
    expect(sinceBlockOf([], DELEGATE)).toBeNull()
    expect(signerFactsOf({ behaviour: 'DEX_TRADER_BOT', evidence: ['delegation:REDELEGATION_STORAGE_CLASH'] })).toEqual([
      'REDELEGATION_STORAGE_CLASH',
    ])
  })

  it('the description says each new part in plain words and never calls a fact a scam', () => {
    for (const phrase of [
      'set_by mark',
      'delegation',
      'any caller can make it call any address with its value',
      'a signed delegation to the zero address removes it',
      'never a scam',
    ]) {
      expect(AML_ADDRESS_RISK_DESCRIPTION).toContain(phrase)
    }
  })
})
