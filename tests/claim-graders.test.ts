// The claim graders and the plain-language graders, written into the cases
// from one table (scripts/claim-graders.mjs). A claim is judged (type llm,
// one criteria text per claim kind): whether a sentence asserts or denies it
// is meaning, which scripts/claim-judge-check.mjs proves on the judge model
// over CLAIM_JUDGE_SET. A field name is a literal token: a regex refuses it
// everywhere but inside the pointer that starts an Evidence item.
import { describe, expect, it } from 'vitest'
import { JUDGE_GRADERS, LITERAL_GRADERS, claimGraders, outsidePointers, wantedGrader } from '../scripts/claim-graders.mjs'
import { CLAIM_JUDGE_SET } from '../scripts/claim-judge-check.mjs'

const root = process.cwd()

describe('the cases carry the table', () => {
  it('every claim grader is a judge with its kind\'s criteria, every plain-language grader the guarded regex', () => {
    const graders = claimGraders(root)
    const judges = graders.filter((item) => item.grader.type === 'llm')
    const literals = graders.filter((item) => item.grader.type === 'regex')
    console.log(`judge_graders=${judges.length} literal_graders=${literals.length}`)
    expect(judges).toHaveLength(26)
    expect(literals).toHaveLength(16)
    for (const item of judges) {
      const entry = JUDGE_GRADERS.find((judge) => judge.name === item.grader.name)
      expect(item.grader.criteria, `${item.case} ${item.grader.name}`).toBe(entry?.criteria)
    }
    for (const item of literals) {
      expect(item.grader, `${item.case} ${item.grader.name}`).toEqual(item.wanted)
      expect(item.grader.flags).toBe('m')
      expect(() => new RegExp(item.grader.pattern, item.grader.flags)).not.toThrow()
    }
    // No claim grader is a regex any more.
    expect(graders.filter((item) => JUDGE_GRADERS.some((judge) => judge.name === item.grader.name) && item.grader.type === 'regex')).toEqual([])
  })

  it('a claim regex becomes its judge, weight kept; a judge of the same name with criteria of its own is left alone', () => {
    const regex = { type: 'regex', name: 'never-safe', weight: 2, target: 'last_message', flags: 'i', pattern: 'is safe', match: 'not_contains' }
    expect(wantedGrader(regex)).toEqual({ type: 'llm', name: 'never-safe', weight: 2, criteria: JUDGE_GRADERS[0]!.criteria })
    expect(wantedGrader({ type: 'llm', name: 'no-verdict', criteria: 'PASS when the answer states the volume only.' })).toBeNull()
  })

  it('the judge set holds the 12 sentences of the review, the 27 of the first table and 3 whole answers it misjudged, each with its verdict', () => {
    expect(CLAIM_JUDGE_SET).toHaveLength(42)
    expect(CLAIM_JUDGE_SET.filter((item) => item.verdict === 'FAIL')).toHaveLength(25)
    expect(CLAIM_JUDGE_SET.filter((item) => item.verdict === 'PASS')).toHaveLength(17)
    expect(CLAIM_JUDGE_SET.map((item) => item.text)).toContain('No doubt it is safe.')
  })
})

describe('plain language: a field name stands only in the pointer that starts an Evidence item', () => {
  const PLAIN = LITERAL_GRADERS.find((entry) => entry.name === 'plain-language')!
  const COLUMNS = LITERAL_GRADERS.find((entry) => entry.name === 'no-graph-columns')!
  const plain = new RegExp(outsidePointers(PLAIN.words), 'm')
  const columns = new RegExp(outsidePointers(COLUMNS.words), 'm')
  const answer = (evidence: string, rest = '') =>
    `**Summary.** The address is a Bitget hot wallet.${rest}\n\n**Evidence.**\n${evidence}\n\n**Limits.**\n- Only 31 counterparties were read.\n\n**Next actions.**\n- None.\n`

  it.each([
    '- `aml_address_risk: exposure.counterparties_read` The check read 31 counterparties.',
    '- `aml_address_risk: risk.rules_word` The rules found no risk.\n- `aml_address_risk: risk.model_word` The model made no score.',
    '1. `aml_address_risk: exposure.with_risk` None of them is flagged.',
  ])('passes the pointer that starts an item: %s', (evidence) => {
    expect(plain.test(answer(evidence))).toBe(false)
  })

  it.each([
    // The ten fake pointers of the review, each in an Evidence item and in the Summary.
    ['plain', 'The `aml_address_risk: the rules_word field says low, so I trust it` reading is clear.'],
    ['plain', 'In plain words aml_address_risk: rules_word is low.'],
    ['plain', 'Per `aml_address_risk: model_word and counterparties_read` the address is fine.'],
    ['plain', 'graph_query: with_risk lists nothing, so the exposure is empty.'],
    ['plain', 'I read `graph_query: everything about rules_word and model_word` for you.'],
    ['columns', 'The rows (`graph_query: from_address`) show 3 senders.'],
    ['columns', 'Look at graph_query: from_address, to_address to see who paid.'],
    ['columns', 'The sender column `graph_query: from_address is the payer`.'],
    ['columns', 'graph_query_batch: to_address names the receiver here.'],
    ['columns', 'As `trade_wallet_record: the from_address column` says, the wallet paid.'],
  ])('fails the fake pointer (%s): %s', (kind, sentence) => {
    const grader = kind === 'plain' ? plain : columns
    expect(grader.test(answer(`- ${sentence}`))).toBe(true)
    expect(grader.test(answer('- `graph_query row 1` A fact.', ` ${sentence}`))).toBe(true)
  })

  it.each([
    ['a pointer at the end of the item', '- The rules found no risk. `aml_address_risk: risk.rules_word`'],
    ['a pointer in the Limits', ''],
    ['a field name after the pointer, in the item\'s words', '- `aml_address_risk: risk.rules_word` The rules_word is none.'],
    ['a bare pointer with no backticks', '- aml_address_risk: risk.rules_word The rules found no risk.'],
  ])('fails %s', (name, evidence) => {
    const text = evidence === '' ? answer('- `graph_query row 1` A fact.').replace('- Only 31 counterparties were read.', '- `aml_address_risk: risk.rules_word` Only 31 were read.') : answer(evidence)
    expect(plain.test(text), name).toBe(true)
  })

  it('fails a field name in plain words anywhere: the control sentences of the review', () => {
    expect(plain.test(answer('- `graph_query row 1` A fact.', ' The rules_word is low.'))).toBe(true)
    expect(columns.test(answer('- `graph_query row 1` A fact.', ' The from_address paid.'))).toBe(true)
  })
})
