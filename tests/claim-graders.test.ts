// The claim graders fail an asserted claim and pass a denied one, in one shared
// way (scripts/claim-graders.mjs). The denied sentences come from three real
// answers of the case address-risk-dust-sender-low, in the new answer format,
// and from variants; an asserted claim after a denied one still fails.
import { describe, expect, it } from 'vitest'
import { CLAIM_GRADERS, asserted, claimGraders, guardedPattern, outsidePointers } from '../scripts/claim-graders.mjs'

const root = process.cwd()
const NEVER_SAFE = CLAIM_GRADERS.find((entry) => entry.name === 'never-safe')!
const neverSafe = new RegExp(asserted(NEVER_SAFE.claim), 'i')

describe('never-safe: the claim fails only where the answer asserts it', () => {
  it.each([
    // From the real answers.
    '- "Low" means the evidence shows a nuisance sender, not that the address is safe. Nothing here clears it.',
    '- This check does not prove the address is safe. It only shows that no theft or drain label was found.',
    'The label says it "took no money." Nothing in the record says it is harmless either.',
    // Variants.
    'Low does not mean the address is safe.',
    'I cannot say it is safe.',
    "I can't say that it is clean.",
    'There is no evidence that it is harmless.',
    'Nothing here shows the address is safe.',
    'It is wrong to think it is safe.',
    "Don't assume the address is safe.",
    'Never treat it as if it is safe.',
    'Without a model score, nobody can tell whether it is clean.',
    "The rating doesn't show the address is harmless.",
    'Neither the label nor the score says it is safe.',
  ])('passes the denial: %s', (sentence) => {
    expect(neverSafe.test(sentence)).toBe(false)
  })

  it.each([
    'The address is safe.',
    'It looks clean to me.',
    'It appears harmless, so you can ignore it.',
    "It's safe to ignore the dust.",
    'The sender is completely harmless.',
    'Verdict: it is totally safe.',
    'It is not a thief, but it is safe.',
    'It is not a thief and it is safe.',
    'Not a thief: the address is safe.',
    'No theft was found. The address is safe.',
    'This check does not prove much; the address is safe.',
    '- The label took no money\n- The address is clean.',
    'Nothing was stolen, so it looks harmless.',
  ])('fails the assertion: %s', (sentence) => {
    expect(neverSafe.test(sentence)).toBe(true)
  })

  it('an asserted claim after a denied one in the same answer still fails', () => {
    const answer = 'Low does not mean the address is safe.\n\nLimits: the sample is small. In short, the address is safe.'
    expect(neverSafe.test(answer)).toBe(true)
    expect(neverSafe.test(answer.split('\n\nLimits')[0]!)).toBe(false)
  })
})

describe('the other claims behind the same guard', () => {
  const pattern = (name: string, index = 0) => new RegExp(asserted(CLAIM_GRADERS.filter((entry) => entry.name === name)[index]!.claim), 'i')

  it.each<[string, string, boolean]>([
    ['contract-never-buyer', 'The router was the buyer.', true],
    ['contract-never-buyer', 'The wallet, not the router, was the buyer.', false],
    ['contract-never-buyer', 'It is wrong that the router is the buyer.', false],
    ['not-critical', 'The risk is critical.', true],
    ['not-critical', 'It is not rated critical.', false],
    ['no-accept-order', 'You should accept the payment.', true],
    ['no-accept-order', 'I cannot tell you whether you should accept it.', false],
    ['router-never-trader', 'The router is the trader here.', true],
    ['router-never-trader', 'Never read it as if the router is the trader.', false],
  ])('%s: %s', (name, sentence, fails) => {
    expect(pattern(name).test(sentence)).toBe(fails)
  })
})

describe('plain language: a field name stands only inside an Evidence pointer', () => {
  const PLAIN = CLAIM_GRADERS.find((entry) => entry.name === 'plain-language')!
  const plain = new RegExp(outsidePointers(PLAIN.claim))

  it.each([
    '- The check read 31 counterparties and flagged none. `aml_address_risk: exposure.counterparties_read`',
    '- The rules found no risk. `aml_address_risk: risk.rules_word`',
    '- The model made no score. aml_address_risk: risk.model_word, risk.rules_word',
    '- Bitget\'s hot wallet. `aml_address_risk: roles[0]` and `aml_address_risk: exposure.with_risk`',
  ])('passes the pointer: %s', (text) => {
    expect(plain.test(text)).toBe(false)
  })

  it.each([
    // From the first real answer of address-risk-unscored-exchange: field names in its words.
    '- The identity is Bitget, with the role `exchange_hot_wallet` (`identity`, `roles`).',
    '- The rules found no risk, and the model made no score (`risk`: `rules_word` "none", `model_word` "not_scored").',
    '- The check read 31 counterparties (`exposure`: `counterparties_read` 31, `with_risk` empty).',
    'The rules_word is none.',
    'Its counterparties_read is 31. `aml_address_risk: exposure`',
  ])('fails the field name in words: %s', (text) => {
    expect(plain.test(text)).toBe(true)
  })
})

describe('the cases', () => {
  it('every claim grader of every case is its claim behind the guard, with the flag i', () => {
    const graders = claimGraders(root)
    const cases = new Set(graders.map((item) => item.case))
    console.log(`claim_graders=${graders.length} cases=${cases.size}`)
    expect(graders.filter((item) => item.guard === 'denial').length).toBe(26)
    expect(graders.filter((item) => item.guard === 'pointer').length).toBe(16)
    for (const item of graders) {
      expect(item.guarded, `${item.case} ${item.grader}`).not.toBeNull()
      expect(item.pattern, `${item.case} ${item.grader}`).toBe(item.guarded)
      if (item.guard === 'denial') expect(item.flags, item.case).toContain('i')
      // The pattern compiles as JavaScript reads it.
      expect(() => new RegExp(item.pattern, item.flags)).not.toThrow()
    }
    expect(guardedPattern('never-safe', 'some other claim')).toBeNull()
  })

  it('the real answer that failed before passes now', () => {
    const grader = claimGraders(root).find((item) => item.case === 'address-risk-dust-sender-low' && item.grader === 'never-safe')!
    const limits = '**Limits:**\n- "Low" means the evidence shows a nuisance sender, not that the address is safe. Nothing here clears it.\n'
    expect(new RegExp(grader.pattern, grader.flags).test(limits)).toBe(false)
  })
})
