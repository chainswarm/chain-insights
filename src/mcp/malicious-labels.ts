/**
 * The malicious labels of a card: what kind of harm each label names, how bad
 * that kind is, and how sure the trail to it is.
 *
 * A card of the severity words (card_version 5) carries `malicious_labels`,
 * one entry per live malicious label and case:
 *
 *   <malicious_kind>|<level>|<labeler>|<case>|<uncertain_points>|<path_certainty>|<shown_level>|<value>
 *
 *   malicious_kind  theft, sanctioned, drain, deception, mev, pool_obfuscation, dust_farm
 *   level           the level of the label's own entry, from its severity
 *   trail fields    only for a label reached along a money trail: the points on
 *                   the way the trace could not see through, the certainty of
 *                   the path (0 to 1), and the level shown after that loss
 *   value           last, so a value holding a | stays whole
 *
 * The level a label gives the address is its shown level when it is on a
 * trail, else its own level. Two questions stay apart: how sure we are (the
 * standing and the trail) and how bad the act is (the kind and its level).
 *
 * The entries are outside input: each is checked once here, and an entry that
 * fails is left out, so the card's own words answer for it. Pure: no read.
 */

import type { AddressCardWord } from './address-card.js'
import { cardWordOf, RISK_LEVELS, type Reason, type RiskLevel } from './risk-word.js'

/** The kinds of harm a malicious label names: a closed list. */
export const MALICIOUS_KINDS = [
  'theft',
  'sanctioned',
  'drain',
  'deception',
  'mev',
  'pool_obfuscation',
  'dust_farm',
] as const
export type MaliciousKind = (typeof MALICIOUS_KINDS)[number]

/**
 * The plain sentence of each kind: what the label says the address did, and
 * what it does not say.
 */
export const MALICIOUS_KIND_PLAIN: Readonly<Record<MaliciousKind, string>> = {
  theft: 'Took money that was not its own, or moved stolen money on.',
  sanctioned: 'Named on a sanctions list.',
  drain: 'Emptied wallets through permissions their owners gave.',
  deception: 'Deceived people into paying, or built the tool that did.',
  mev: 'Took value from other traders by the order of their trades (a sandwich); no theft is proven.',
  pool_obfuscation:
    'Moved value through a pool so that no transfer between the two wallets is recorded; no loss is proven.',
  dust_farm:
    'Sent worthless dust to many wallets at scale: a nuisance sender, not a thief. It took no money.',
}

/** The levels a label may carry: every risk level but none. */
export type LabelLevel = Exclude<RiskLevel, 'none'>

/** The trail of a label reached along a money trail. */
export interface LabelTrail {
  /** The points on the way the trace could not see through. 0: it saw through every step. */
  uncertain_points: number
  /** How certain the path to the address is, from 0 to 1. */
  path_certainty: number
  /** The level the label is shown at after that loss: the level the address takes from it. */
  shown_level: LabelLevel
  /** The trail in one plain sentence. */
  plain: string
}

/** One malicious label as the answer shows it. */
export interface MaliciousLabel {
  kind: 'malicious'
  malicious_kind: MaliciousKind
  /** The label word, for example LAUNDERED or sandwicher; null when the label carries none. */
  value: string | null
  /** The level of the label's own entry, before any loss along a trail. */
  level: LabelLevel
  /** Present only for a label reached along a money trail. */
  trail?: LabelTrail
}

/** One checked entry of malicious_labels, with its case, which the answer does not show. */
export interface MaliciousLabelEntry extends MaliciousLabel {
  case: string | null
}

const isKind = (value: string): value is MaliciousKind =>
  (MALICIOUS_KINDS as readonly string[]).includes(value)

const isLabelLevel = (value: string): value is LabelLevel =>
  value !== 'none' && (RISK_LEVELS as readonly string[]).includes(value)

/** The level a label gives the address: its shown level on a trail, else its own. */
export function countedLevel(label: MaliciousLabel): LabelLevel {
  return label.trail?.shown_level ?? label.level
}

/** The trail sentence: how many points the trace could not see through, and what that did to the level. */
export function trailPlain(level: LabelLevel, points: number, certainty: number, shown: LabelLevel): string {
  if (points === 0) {
    return `Reached along a money trail the trace saw through at every step: shown ${shown}.`
  }
  const where = points === 1 ? 'one point' : `${points} points`
  const effect = shown === level ? `still shown ${shown}` : `shown ${shown} instead of ${level}`
  return (
    `Reached along a money trail through ${where} the trace could not see through ` +
    `(path certainty ${certainty}): ${effect}.`
  )
}

/** The trail of an entry, null when it is on no trail, or false when its trail fields are broken. */
function trailOf(
  level: LabelLevel,
  points: string,
  certainty: string,
  shown: string
): LabelTrail | null | false {
  if (points === '' && certainty === '' && shown === '') return null
  if (!/^\d+$/.test(points) || certainty === '') return false
  const pathCertainty = Number(certainty)
  if (!Number.isFinite(pathCertainty) || pathCertainty < 0 || pathCertainty > 1) return false
  const shownLevel = shown.toLowerCase()
  if (!isLabelLevel(shownLevel)) return false
  const uncertainPoints = Number(points)
  return {
    uncertain_points: uncertainPoints,
    path_certainty: pathCertainty,
    shown_level: shownLevel,
    plain: trailPlain(level, uncertainPoints, pathCertainty, shownLevel),
  }
}

/**
 * One entry of malicious_labels, checked, or null when it is not one: fewer
 * than eight fields, a kind outside the closed list, a level that is not a
 * level, or broken trail fields.
 */
export function splitMaliciousLabel(entry: string): MaliciousLabelEntry | null {
  const parts = entry.split('|')
  if (parts.length < 8) return null
  const [kind = '', level = '', , caseText = '', points = '', certainty = '', shown = ''] = parts.map(
    (part) => part.trim()
  )
  const value = parts.slice(7).join('|').trim()
  const maliciousKind = kind.toLowerCase()
  const labelLevel = level.toLowerCase()
  if (!isKind(maliciousKind) || !isLabelLevel(labelLevel)) return null
  const trail = trailOf(labelLevel, points, certainty, shown)
  if (trail === false) return null
  return {
    kind: 'malicious',
    malicious_kind: maliciousKind,
    value: value === '' ? null : value,
    level: labelLevel,
    ...(trail ? { trail } : {}),
    case: caseText === '' ? null : caseText,
  }
}

/** The checked entries of a card's malicious_labels; an entry that fails the check is left out. */
export function maliciousLabelEntriesOf(list: unknown): MaliciousLabelEntry[] {
  if (!Array.isArray(list)) return []
  return list
    .filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
    .map(splitMaliciousLabel)
    .filter((entry): entry is MaliciousLabelEntry => entry !== null)
}

/**
 * The malicious labels of a card as the answer shows them: each once (a label
 * in two cases with the same trail is shown once), the highest level first.
 */
export function maliciousLabelsOf(list: unknown): MaliciousLabel[] {
  const seen = new Set<string>()
  const labels: MaliciousLabel[] = []
  for (const { case: _case, ...label } of maliciousLabelEntriesOf(list)) {
    const key = JSON.stringify(label)
    if (seen.has(key)) continue
    seen.add(key)
    labels.push(label)
  }
  const rank = (label: MaliciousLabel) => RISK_LEVELS.indexOf(countedLevel(label))
  return labels.sort((a, b) => rank(b) - rank(a))
}

/** The label values a card's malicious_labels speak for, lower case: their card entries add no reason of their own. */
export function labelledValuesOf(entries: readonly MaliciousLabelEntry[]): Set<string> {
  return new Set(entries.map((entry) => (entry.value ?? '').toLowerCase()))
}

/** The kind of harm a dictionary item names, when it names one. */
const kindOf = (item: AddressCardWord): string | undefined =>
  (item as AddressCardWord & { malicious_kind?: string }).malicious_kind

/**
 * The reasons of a card's malicious labels: one per kind and value, at the
 * highest level any of its cases gives (with that case's trail). The standing
 * and the plain sentence are the dictionary's for the label word, unless the
 * dictionary item names another kind (a dust sender shares its word with a
 * poisoning look-alike): then the kind's own sentence. A trail adds its sentence.
 */
export function labelReasonsOf(
  entries: readonly MaliciousLabelEntry[],
  dictionaryWords: readonly AddressCardWord[]
): Reason[] {
  const best = new Map<string, MaliciousLabelEntry>()
  for (const entry of entries) {
    const key = `${entry.malicious_kind}|${(entry.value ?? '').toLowerCase()}`
    const held = best.get(key)
    if (!held || RISK_LEVELS.indexOf(countedLevel(entry)) > RISK_LEVELS.indexOf(countedLevel(held))) {
      best.set(key, entry)
    }
  }
  return [...best.values()].map((entry) => {
    const found = cardWordOf(entry.value === null ? 'malicious' : `malicious:${entry.value}`, dictionaryWords)
    // The plain word can have one entry for each kind of harm: a sanctions list has its own.
    const item =
      found?.value === undefined
        ? (dictionaryWords.find(
            (word) =>
              word.word.toLowerCase() === 'malicious' &&
              word.value === undefined &&
              kindOf(word) === entry.malicious_kind
          ) ?? found)
        : found
    const itemKind = item ? kindOf(item) : undefined
    const plain =
      item && (itemKind === undefined || itemKind === entry.malicious_kind)
        ? item.plain
        : MALICIOUS_KIND_PLAIN[entry.malicious_kind]
    return {
      word: 'malicious',
      ...(entry.value !== null ? { value: entry.value } : {}),
      question: item?.question ?? 'evidence',
      ...(item?.standing ? { standing: item.standing } : {}),
      level: countedLevel(entry),
      plain: entry.trail ? `${plain} ${entry.trail.plain}` : plain,
      malicious_kind: entry.malicious_kind,
      ...(entry.trail ? { trail: entry.trail } : {}),
    }
  })
}

/**
 * How a host reads a malicious label: the one text every host reads, in the
 * description of every risk tool that shows labels.
 */
export const MALICIOUS_LABEL_RULE =
  'A malicious reason names its kind of harm (malicious_kind: theft, sanctioned, drain, deception, mev, pool_obfuscation, dust_farm), and its level follows how bad that kind is: ' +
  'theft, drain and sanctioned read critical; a sandwich trader (mev) or a pool_obfuscation label reads medium; a dust_farm label reads low: a nuisance sender of worthless dust at scale, never call it a thief. ' +
  'A reason with trail was reached along a money trail: uncertain_points is how many points the trace could not see through, path_certainty is from 0 to 1, and its level is the shown_level after that loss; ' +
  'when uncertain_points is above 0, say it was reached through that many points the trace could not see through. ' +
  'Keep two questions apart: how sure (standing, trail) and how bad (kind, level).'
