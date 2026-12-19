import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { AddressCardDocument, LoadedAddressCard } from '../src/mcp/address-card.js'
import {
  AML_ADDRESS_RISK_DESCRIPTION,
  addressNodeQuery,
  handleAmlAddressRisk,
  rowRisk,
  type AmlAddressRiskResult,
} from '../src/mcp/address-risk.js'
import { bodyOf, isKnownBodySide, twinReasonPlain } from '../src/mcp/body-risk.js'
import { partyOf } from '../src/mcp/pool-risk.js'
import { NEXT_CARD_VERSION, type CardDictionaries } from '../src/mcp/risk-word.js'
import type { Member } from '../src/mcp/token-lookup.js'
import { repoRoot } from './dex-registry.js'
import { judgementView } from './helpers/v2-reply.js'

// The body of an address is the risk of the one holder behind the address and
// its twin, the address of the same holder on the other side of the network.
// It raises the word when it is above the address's own; it never lowers it.

const readCard = (file: string): LoadedAddressCard => ({
  document: JSON.parse(readFileSync(join(repoRoot, 'registry', file), 'utf8')) as AddressCardDocument,
  source: 'packaged',
})
const frozen = readCard('address-card.json')
const next = readCard('address-card-next.json')
const v5 = readCard('address-card-v5.json')
const dictionaries: CardDictionaries = {
  frozen: frozen.document.words,
  next: next.document.words,
  severity: v5.document.words,
  nextVersion: NEXT_CARD_VERSION,
}

const TWIN = '5Fq9ZxkTwinAddressOfTheSameHolder0000000000000001'
const ADDRESS = '0x2222222222222222222222222222222222222222'

/** A low address: its model reads low, no label. Its twin reads critical. */
const LOW_WITH_CRITICAL_TWIN = {
  card_version: '5',
  risk_level: 'LOW',
  risk_score: 0.1,
  body_level: 'critical',
  body_score: 0.97,
  body_confirmed: true,
  body_set_by_side: 'substrate',
  body_twin_address: TWIN,
}

/** A sandwicher (medium by its own label) whose body reads low. */
const MEDIUM_WITH_LOW_BODY = {
  card_version: '5',
  evidence: ['malicious:sandwicher'],
  categories: ['malicious'],
  case_judgements: ['malicious|mev|sandwicher|list:data:sandwich-rule'],
  malicious_labels: ['mev|medium|data:sandwich-rule|list:data:sandwich-rule||||sandwicher'],
  risk_level: 'LOW',
  risk_score: 0.1,
  body_level: 'low',
  body_score: 0.2,
  body_confirmed: false,
  body_set_by_side: 'evm',
  body_twin_address: TWIN,
}

const ok = (id: string, results: unknown[]): Member => ({ id, ok: true, results })

async function answerOf(row: Record<string, unknown>): Promise<AmlAddressRiskResult> {
  const result = await handleAmlAddressRisk(
    { network: 'robinhood', address: ADDRESS },
    {
      loadAddressCard: async () => frozen,
      loadAddressCardNext: async () => next,
      loadAddressCardV5: async () => v5,
      loadExchangeRegistry: async () => {
        throw new Error('no registry in this test')
      },
      graphQueryBatch: async (batch) => ({
        structuredContent: {
          facts: {
            queries: batch.queries.map(({ id }) =>
              ok(id, id === 'node' ? [{ ...row, node_labels: ['Address', 'Account'], degree_total: 3 }] : [])
            ),
          },
        },
      }),
      describeFailure: (err) => (err as Error).message,
    }
  )
  expect(result.isError).toBe(false)
  return judgementView<AmlAddressRiskResult>(result, 'address')
}

describe('the body raises the word, never lowers it', () => {
  it('a low address with a critical twin reads critical, raised by the twin, with the reason', async () => {
    const answer = await answerOf(LOW_WITH_CRITICAL_TWIN)
    expect(answer.risk).toMatchObject({ word: 'critical', raised_by: 'twin', model_word: 'low' })
    const reason = answer.risk.reasons.find((r) => r.word === 'twin')
    expect(reason).toMatchObject({ value: TWIN, question: 'body', level: 'critical' })
    expect(answer.body).toEqual({
      level: 'critical',
      score: 0.97,
      confirmed: true,
      set_by_side: 'substrate',
      twin_address: TWIN,
      raised_by: 'twin',
      reason:
        `Raised by its twin address ${TWIN}: the two addresses belong to one holder, and the twin reads critical.`,
    })
  })

  it('an address whose own level is higher keeps its word and shows the block without raised_by', async () => {
    const answer = await answerOf(MEDIUM_WITH_LOW_BODY)
    expect(answer.risk.word).toBe('medium')
    expect(answer.risk.raised_by).toBeUndefined()
    expect(answer.risk.reasons.some((r) => r.word === 'twin')).toBe(false)
    expect(answer.body).toEqual({
      level: 'low',
      score: 0.2,
      confirmed: false,
      set_by_side: 'evm',
      twin_address: TWIN,
    })
  })

  it('a body equal to the word changes nothing', () => {
    const risk = rowRisk({ ...MEDIUM_WITH_LOW_BODY, body_level: 'medium' }, dictionaries)
    expect(risk.word).toBe('medium')
    expect(risk.raised_by).toBeUndefined()
  })

  it('no body fields, no block and the word of the address alone', async () => {
    const own = Object.fromEntries(
      Object.entries(LOW_WITH_CRITICAL_TWIN).filter(([field]) => !field.startsWith('body_'))
    )
    const answer = await answerOf(own)
    expect(answer.body).toBeUndefined()
    expect(answer.risk.word).toBe('low')
    expect(answer.risk.raised_by).toBeUndefined()
  })

  it('a broken body_level leaves the block out and raises nothing', async () => {
    const answer = await answerOf({ ...LOW_WITH_CRITICAL_TWIN, body_level: 'severe' })
    expect(answer.body).toBeUndefined()
    expect(answer.risk.word).toBe('low')
  })

  it('a body with no twin is shown and raises nothing: the body is then the address itself', () => {
    const row = { ...LOW_WITH_CRITICAL_TWIN, body_twin_address: null }
    expect(bodyOf(row)).toMatchObject({ level: 'critical', twin_address: null })
    expect(rowRisk(row, dictionaries).word).toBe('low')
  })

  it('an unscored address is raised too: any body level outranks unscored', () => {
    const risk = rowRisk({ ...LOW_WITH_CRITICAL_TWIN, risk_level: null, risk_score: null, body_level: 'low' }, dictionaries)
    expect(risk).toMatchObject({ word: 'low', raised_by: 'twin' })
  })

  it('the reason writes the twin address in full', () => {
    const hex = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01'
    const body = bodyOf({ ...LOW_WITH_CRITICAL_TWIN, body_twin_address: hex })
    expect(body?.twin_address).toBe(hex.toLowerCase())
    expect(twinReasonPlain(body!.twin_address!, 'high')).toContain(hex.toLowerCase())
    expect(twinReasonPlain(TWIN, 'high')).toContain(` ${TWIN}:`)
  })
})

describe('the body fields, checked at the edge', () => {
  it.each([
    ['a score above 1', { body_score: 1.5 }],
    ['a score as text', { body_score: '0.5' }],
    ['a confirmed that is no boolean', { body_confirmed: 'yes' }],
    ['no side', { body_set_by_side: null }],
    ['a side that is no short word', { body_set_by_side: 'the other side' }],
    ['a twin that is no address', { body_twin_address: 'not an address!' }],
  ])('%s leaves the block out', (_name, broken) => {
    expect(bodyOf({ ...LOW_WITH_CRITICAL_TWIN, ...broken })).toBeNull()
    expect(rowRisk({ ...LOW_WITH_CRITICAL_TWIN, ...broken }, dictionaries).word).toBe('low')
  })

  it('reads the level and the side without case, and knows the two side words', () => {
    const body = bodyOf({ ...LOW_WITH_CRITICAL_TWIN, body_level: 'HIGH', body_set_by_side: 'EVM' })
    expect(body).toMatchObject({ level: 'high', set_by_side: 'evm' })
    expect(isKnownBodySide('substrate')).toBe(true)
    expect(isKnownBodySide('evm')).toBe(true)
    expect(isKnownBodySide('other')).toBe(false)
  })

  it('the node read asks for the five body properties', () => {
    const query = addressNodeQuery(ADDRESS)
    for (const field of ['body_level', 'body_score', 'body_confirmed', 'body_set_by_side', 'body_twin_address']) {
      expect(query).toContain(`a.${field} AS ${field}`)
    }
  })

  it('the description says how to read a word raised by the twin', () => {
    expect(AML_ADDRESS_RISK_DESCRIPTION).toMatch(/raised by its twin address/)
  })
})

describe('a party of a pool or token answer carries its body', () => {
  it('a low party with a critical twin reads critical and shows the block', () => {
    const party = partyOf('adder', ADDRESS, LOW_WITH_CRITICAL_TWIN, dictionaries)
    expect(party.risk).toMatchObject({ word: 'critical', raised_by: 'twin' })
    expect(party.body).toMatchObject({ level: 'critical', raised_by: 'twin', twin_address: TWIN })
  })
})
