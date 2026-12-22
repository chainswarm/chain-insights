import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  addressCardFault,
  packagedAddressCardPath,
  readPackagedAddressCard,
  type AddressCardDocument,
  type LoadedAddressCard,
} from '../src/mcp/address-card.js'
import { handleAmlAddressRisk, rowRisk, type AmlAddressRiskResult } from '../src/mcp/address-risk.js'
import {
  labelReasonsOf,
  maliciousLabelEntriesOf,
  maliciousLabelsOf,
  splitMaliciousLabel,
} from '../src/mcp/malicious-labels.js'
import {
  reasonOf,
  caseJudgementReasonOf,
  CARD_EDITION_BY_VERSION,
  NEXT_CARD_VERSION,
  cardEditionOf,
  readingEditionOf,
  wordsFor,
  type CardDictionaries,
} from '../src/mcp/risk-word.js'
import type { Member } from '../src/mcp/token-lookup.js'
import { repoRoot } from './dex-registry.js'
import { readV2 } from './helpers/v2-reply.js'

// A card of version 5 gives each malicious label the level of its kind's
// severity, and names its labels in malicious_labels
// (<malicious_kind>|<level>|<labeler>|<case>|<uncertain_points>|<path_certainty>|<shown_level>|<value>).
// It is read by registry/address-card-v5.json. A card of version 4 is read by
// registry/address-card-next.json, which stays as it is: running installs read it.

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

// The packaged guide adds reading instructions. The dictionary from "version"
// onward must still match the exact bytes shipped in 0.119.0.
const NEXT_FILE_SHA256 = '8e73ce69f01c9ee522e75b029f3b2b71007f5207a9f513784308a96365c0fa5e'
const NEXT_DICTIONARY_SHA256 = '4f2f9064459b2b2cb41464076a972689e30088f29d16812b4cb1307628888643'

const DUST_SENDER = {
  card_version: '5',
  evidence: ['malicious:ADDRESS_POISONING'],
  categories: ['malicious'],
  case_judgements: ['malicious|poisoning|scammer|case-d'],
  malicious_labels: ['dust_farm|low|evidence:dust-farm|case-d||||ADDRESS_POISONING'],
  risk_level: null,
  risk_score: null,
}
const SANDWICHER = {
  card_version: '5',
  evidence: ['malicious:sandwicher'],
  categories: ['malicious'],
  case_judgements: ['malicious|mev|sandwicher|list:data:sandwich-rule'],
  malicious_labels: ['mev|medium|data:sandwich-rule|list:data:sandwich-rule||||sandwicher'],
  risk_level: 'LOW',
  risk_score: 0.1,
}
const MULE_BEHIND_ONE_POINT = {
  card_version: '5',
  evidence: ['malicious:LAUNDERED'],
  categories: ['malicious'],
  case_judgements: ['malicious|stolen|mule|case-t'],
  malicious_labels: ['theft|critical|evidence:trace|case-t|1|0.5|medium|LAUNDERED'],
  risk_level: 'LOW',
  risk_score: 0.05,
}
const MULE_ON_A_SAFE_TRAIL = {
  ...MULE_BEHIND_ONE_POINT,
  malicious_labels: ['theft|critical|evidence:trace|case-t|0|1|critical|LAUNDERED'],
}

describe('which dictionary reads a card, by card_version', () => {
  it('the closed table: 3 frozen, 4 next, 5 severity', () => {
    expect(CARD_EDITION_BY_VERSION).toEqual({ 3: 'frozen', 4: 'next', 5: 'severity' })
    for (const [version, edition] of Object.entries(CARD_EDITION_BY_VERSION)) {
      expect(cardEditionOf({ card_version: version })).toBe(edition)
      expect(cardEditionOf({ card_version: Number(version) })).toBe(edition)
    }
    expect(wordsFor({ card_version: '3' }, dictionaries)).toBe(dictionaries.frozen)
    expect(wordsFor({ card_version: '4' }, dictionaries)).toBe(dictionaries.next)
    expect(wordsFor({ card_version: '5' }, dictionaries)).toBe(dictionaries.severity)
  })

  it('a version the table does not hold keeps the rule it had', () => {
    expect(cardEditionOf({ card_version: '2' })).toBe('frozen')
    expect(cardEditionOf({ card_version: '6' })).toBe('next')
    expect(cardEditionOf({ categories: ['malicious'] })).toBe('next')
    expect(cardEditionOf({ evidence: ['scam:FAKE_TOKEN'] })).toBe('frozen')
  })

  it('a card of version 5 is read by the next words when the severity words did not load', () => {
    expect(readingEditionOf({ card_version: '5' }, { ...dictionaries, severity: null })).toBe('next')
    expect(readingEditionOf({ card_version: '5' }, { ...dictionaries, severity: null, next: null })).toBe('frozen')
  })

  it('a plain malicious label never speaks of a sanctions list, a sanctioned one still does', () => {
    const words = v5.document.words
    for (const entry of ['malicious', 'malicious:Some reported name']) {
      const reason = reasonOf(entry, words, true)
      expect(reason?.plain).toBe('Named as a malicious actor on an imported list.')
      expect(reason?.level).toBe('critical')
    }
    const judged = (type: string) =>
      caseJudgementReasonOf({ category: 'malicious', type, role: null, case: 'list:x' }, words, true)
    expect(judged('sanctioned')?.plain).toBe('On a legal sanctions list.')
    expect(judged('')?.plain).toBe('Named as a malicious actor on an imported list.')
    const [sanctioned, deception] = labelReasonsOf(
      maliciousLabelEntriesOf([
        'sanctioned|critical|data:ofac-sanctions|list:x||||A Name',
        'deception|high|data:csv-seeds|list:y||||Another Name',
      ]),
      words
    )
    expect(sanctioned).toMatchObject({ level: 'critical', plain: 'On a legal sanctions list.' })
    expect(deception).toMatchObject({ level: 'high', plain: 'Named as a malicious actor on an imported list.' })
  })

  it('a suspected lookalike is not confirmed and sets no level, a malicious one keeps its words', () => {
    const words = v5.document.words
    for (const value of ['ADDRESS_POISONING', 'INBOUND_IMPERSONATION']) {
      const suspect = reasonOf(`suspect:${value}`, words, true)
      expect(suspect).toMatchObject({ word: 'suspect', question: 'judgement', level: 'none' })
      expect(suspect?.plain).toMatch(/Not confirmed\.$/)
      expect(reasonOf(`malicious:${value}`, words, true)).toMatchObject({ word: 'malicious', level: 'critical' })
    }
  })

  it('the packaged severity words are valid, and the version 4 dictionary stays byte for byte', () => {
    expect(addressCardFault(v5.document)).toBeNull()
    expect(v5.document.version).toBe('5')
    expect(packagedAddressCardPath('severity')).toMatch(/registry[\\/]address-card-v5\.json$/)
    expect(readPackagedAddressCard(packagedAddressCardPath('severity'))?.version).toBe('5')
    const bytes = readFileSync(join(repoRoot, 'registry', 'address-card-next.json'))
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(NEXT_FILE_SHA256)
    const start = bytes.indexOf('  "version": "4",')
    expect(start).toBeGreaterThan(0)
    expect(createHash('sha256').update(bytes.subarray(start)).digest('hex')).toBe(NEXT_DICTIONARY_SHA256)
  })
})

describe('a card of version 5: the word follows the kind of each malicious label', () => {
  it('a dust sender reads low, and is said to be a nuisance sender, not a thief', () => {
    const risk = rowRisk(DUST_SENDER, dictionaries)
    expect(risk).toMatchObject({ word: 'low', rules_word: 'low', set_by: 'rules', unknown_words: [] })
    expect(risk.reasons).toHaveLength(1)
    expect(risk.reasons[0]).toMatchObject({
      word: 'malicious',
      value: 'ADDRESS_POISONING',
      level: 'low',
      malicious_kind: 'dust_farm',
    })
    expect(risk.reasons[0]!.plain).toMatch(/nuisance sender, not a thief/)
    expect(risk.reasons[0]!.trail).toBeUndefined()
  })

  it('the same dust sender on a card of version 4 keeps its level of that version', () => {
    const { malicious_labels: _labels, ...card } = DUST_SENDER
    expect(rowRisk({ ...card, card_version: '4' }, dictionaries).word).toBe('critical')
  })

  it('a sandwicher reads medium, its kind mev', () => {
    const risk = rowRisk(SANDWICHER, dictionaries)
    expect(risk).toMatchObject({ word: 'medium', rules_word: 'medium', model_word: 'low', set_by: 'rules' })
    expect(risk.reasons[0]).toMatchObject({ value: 'sandwicher', level: 'medium', malicious_kind: 'mev' })
  })

  it('a mule behind one uncertain point reads medium, and says why', () => {
    const risk = rowRisk(MULE_BEHIND_ONE_POINT, dictionaries)
    expect(risk).toMatchObject({ word: 'medium', set_by: 'rules' })
    const reason = risk.reasons[0]!
    expect(reason).toMatchObject({
      value: 'LAUNDERED',
      level: 'medium',
      malicious_kind: 'theft',
      trail: { uncertain_points: 1, path_certainty: 0.5, shown_level: 'medium' },
    })
    expect(reason.plain).toMatch(/one point the trace could not see through/)
    expect(reason.plain).toMatch(/shown medium instead of critical/)
  })

  it('a mule on a safe trail keeps critical', () => {
    expect(rowRisk(MULE_ON_A_SAFE_TRAIL, dictionaries).word).toBe('critical')
  })

  it('a dust sender that is also a mule takes the highest', () => {
    const card = {
      ...DUST_SENDER,
      evidence: ['malicious:ADDRESS_POISONING', 'malicious:LAUNDERED'],
      malicious_labels: [...DUST_SENDER.malicious_labels, 'theft|critical|evidence:trace|case-t||||LAUNDERED'],
    }
    expect(rowRisk(card, dictionaries).word).toBe('critical')
  })

  it('a high model word still raises a low label: the word is the higher of the two', () => {
    expect(rowRisk({ ...DUST_SENDER, risk_level: 'HIGH', risk_score: 0.9 }, dictionaries)).toMatchObject({
      word: 'high',
      set_by: 'model',
    })
  })
})

describe('malicious_labels entries, checked at the edge', () => {
  it('splits the eight fields, the value last and whole', () => {
    expect(splitMaliciousLabel('sanctioned|critical|data:ofac-sanctions|list:data:ofac-sanctions||||A|B')).toEqual({
      kind: 'malicious',
      malicious_kind: 'sanctioned',
      value: 'A|B',
      level: 'critical',
      case: 'list:data:ofac-sanctions',
    })
  })

  it('leaves out an entry it cannot read, so the card entry answers', () => {
    for (const entry of [
      'unknown_kind|low|x|c||||V',
      'theft|none|x|c||||V',
      'theft|critical|x|c|one|0.5|medium|V',
      'theft|critical|x|c|1|1.5|medium|V',
      'theft|critical|x|c',
    ]) {
      expect(splitMaliciousLabel(entry)).toBeNull()
    }
    const risk = rowRisk({ ...MULE_BEHIND_ONE_POINT, malicious_labels: ['theft|critical|x|c|one|0.5|medium|LAUNDERED'] }, dictionaries)
    expect(risk.word).toBe('critical')
  })

  it('the answer lists each label once, the highest first', () => {
    expect(
      maliciousLabelsOf([
        'dust_farm|low|evidence:dust-farm|case-d||||ADDRESS_POISONING',
        'theft|critical|evidence:trace|case-t|1|0.5|medium|LAUNDERED',
        'theft|critical|evidence:trace|case-u|1|0.5|medium|LAUNDERED',
      ]).map((label) => [label.malicious_kind, label.level, label.trail?.shown_level ?? null])
    ).toEqual([
      ['theft', 'critical', 'medium'],
      ['dust_farm', 'low', null],
    ])
  })
})

const ok = (id: string, results: unknown[]): Member => ({ id, ok: true, results })

describe('aml_address_risk passes the labels through', () => {
  it('the answer of a mule behind one uncertain point carries its label, its kind and its trail', async () => {
    const address = '0x1111111111111111111111111111111111111111'
    const result = await handleAmlAddressRisk(
      { network: 'robinhood', address },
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
                ok(id, id === 'node' ? [{ ...MULE_BEHIND_ONE_POINT, node_labels: ['Address', 'Account'], degree_total: 3 }] : [])
              ),
            },
          },
        }),
        describeFailure: (err) => (err as Error).message,
      }
    )
    expect(result.isError).toBe(false)
    const { body, detail } = readV2<Pick<AmlAddressRiskResult, 'labels' | 'risk'>>(result)
    expect(body.word).toMatchObject({ scale: 'risk', value: 'medium', set_by: 'rules' })
    expect(detail.risk).toMatchObject({ card_version: '5' })
    expect(detail.labels).toEqual([
      {
        kind: 'malicious',
        malicious_kind: 'theft',
        value: 'LAUNDERED',
        level: 'critical',
        trail: expect.objectContaining({ uncertain_points: 1, path_certainty: 0.5, shown_level: 'medium' }),
      },
    ])
  })

  it('a card that names no malicious label has no labels', async () => {
    const result = rowRisk({ card_version: '5', identity: 'exchange' }, dictionaries)
    expect(result.reasons.every((reason) => reason.malicious_kind === undefined)).toBe(true)
  })
})
