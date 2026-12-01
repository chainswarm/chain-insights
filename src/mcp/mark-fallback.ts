/**
 * A risk word never hides a mark.
 *
 * The graph may carry a judgement mark on an address (`:Scam`, `:Poisoned`,
 * `:Sanctioned`) while the address has no card (no card version, no card
 * entry) and the model has no score. The answer would read `unscored` beside
 * a sanctions listing. Here the mark speaks instead: the word is the level
 * the frozen card dictionary (registry/address-card.json, the one every proxy
 * reads) gives the mark's word, the highest among the marks present;
 * `set_by` is `mark`, and the mark and its claims are the reasons.
 *
 * The fallback is used only while nothing else speaks. A card that is present
 * keeps its word, unscored included (a copied-name token carries `:Scam` and a
 * card that judged it a record), and a model that scores keeps its word. No
 * card and no mark stays `unscored`.
 *
 * Pure: no read, no clock. The claims come from the marks read of
 * aml_address_risk (`markClaimsQuery`); every other answer passes none.
 */

import { assertReadAddress } from './address-read.js'
import type { AddressCardWord } from './address-card.js'
import {
  RISK_LEVELS,
  cardWordOf,
  levelRank,
  type Reason,
  type RiskLevel,
} from './risk-word.js'
import { strings } from './row-values.js'

/** The judgement marks that speak when no card does, in the order an answer lists them. */
export const FALLBACK_MARKS = ['Sanctioned', 'Scam', 'Poisoned'] as const
export type FallbackMark = (typeof FALLBACK_MARKS)[number]

/**
 * The card word of each mark: the word the frozen dictionary's `marks` entry
 * of that mark names for it (`Poisoned` is written for `poisoning`). Its
 * level in the frozen `words` is the level the mark gives.
 */
export const MARK_CARD_WORD: Record<FallbackMark, string> = {
  Sanctioned: 'sanctioned',
  Scam: 'scam',
  Poisoned: 'poisoning',
}

/** A mark with the level the frozen dictionary gives it. */
export interface LeveledMark {
  mark: FallbackMark
  level: Exclude<RiskLevel, 'none'>
}

/**
 * The marks that speak, each with its level from the frozen card words. A
 * mark whose word the dictionary does not hold, or holds with no level above
 * none, does not speak.
 */
export function leveledMarksOf(
  marks: readonly FallbackMark[],
  frozenWords: readonly AddressCardWord[]
): LeveledMark[] {
  const leveled: LeveledMark[] = []
  for (const mark of marks) {
    const level = cardWordOf(MARK_CARD_WORD[mark], frozenWords)?.level
    if (typeof level !== 'string' || !(RISK_LEVELS as readonly string[]).includes(level)) continue
    if (level === 'none') continue
    leveled.push({ mark, level: level as LeveledMark['level'] })
  }
  return leveled
}

/** The highest level among the marks; null when none speaks. */
export function markLevelOf(marks: readonly LeveledMark[]): LeveledMark['level'] | null {
  let best: LeveledMark['level'] | null = null
  for (const { level } of marks) if (best === null || levelRank(level) > levelRank(best)) best = level
  return best
}

/** The one plain sentence of each mark. */
export const MARK_PLAIN: Record<FallbackMark, string> = {
  Sanctioned: 'The graph marks this address as listed on a sanctions list.',
  Scam: 'The graph marks this address as taking part in a scam.',
  Poisoned: 'The graph marks this address as an address-poisoning look-alike.',
}

/** The plain sentence of one claim beside a mark. */
export const MARK_CLAIM_PLAIN = 'A claim the graph wrote beside the mark.'

/** What the answer shows of a fallback: the marks, their claims, and where they came from. */
export interface MarkFallback {
  marks: FallbackMark[]
  risk_claims: string[]
  source: 'graph marks'
}

/** The fallback marks among a node's labels, in FALLBACK_MARKS order, each once. */
export function fallbackMarksOf(nodeLabels: readonly string[]): FallbackMark[] {
  const held = new Set(nodeLabels.map((label) => label.trim().toLowerCase()))
  return FALLBACK_MARKS.filter((mark) => held.has(mark.toLowerCase()))
}

/**
 * The claims of a marks read row: risk_claims (written beside `:Scam`,
 * `:Poisoned` and `:Sanctioned`), then malicious_claims, each once, in order.
 */
export function markClaimsOf(row: Record<string, unknown> | undefined): string[] {
  const claims: string[] = []
  for (const claim of [...strings(row?.risk_claims), ...strings(row?.malicious_claims)]) {
    if (!claims.includes(claim)) claims.push(claim)
  }
  return claims
}

/**
 * The reasons of a fallback: one per mark, its name as the value
 * (`SANCTIONED`), then one per claim.
 */
export function markReasonsOf(marks: readonly LeveledMark[], claims: readonly string[]): Reason[] {
  const top: RiskLevel = markLevelOf(marks) ?? 'none'
  return [
    ...marks.map(({ mark, level }): Reason => ({
      word: 'mark',
      value: mark.toUpperCase(),
      question: 'evidence',
      standing: 'marked',
      level,
      plain: MARK_PLAIN[mark],
    })),
    ...claims.map((claim): Reason => ({
      word: 'claim',
      value: claim,
      question: 'evidence',
      standing: 'marked',
      level: top,
      plain: MARK_CLAIM_PLAIN,
    })),
  ]
}

/**
 * The marks read: the claims lists beside the marks, on the node alone. Sent
 * only when the fallback speaks, apart from the node read, so a server that
 * refuses a claims property never fails the answer.
 */
export function markClaimsQuery(address: string): string {
  assertReadAddress(address)
  return (
    `USE topology MATCH (a:Address {address: "${address}"}) ` +
    'RETURN labels(a) AS node_labels, a.risk_claims AS risk_claims, a.malicious_claims AS malicious_claims LIMIT 1'
  )
}
