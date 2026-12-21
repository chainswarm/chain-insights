/**
 * The body of an address: the risk of the one holder behind it, read across
 * the address and its twin, the address of the same holder on the other side
 * of the same network.
 *
 * A card of version 5 may carry five body properties on the Address node:
 *
 *   body_level         low | medium | high | critical; absent when no body is known
 *   body_score         the body's score, 0 to 1
 *   body_confirmed     true when the tie between the two addresses is confirmed
 *   body_set_by_side   which side of the network set the level: a short word
 *                      (substrate or evm today), read as text
 *   body_twin_address  the twin's address; absent when the address has no twin
 *
 * The properties are outside input: they are checked once here. A broken or
 * missing field leaves the whole block out, so the address's own words answer
 * alone. Pure: no read.
 *
 * The rule: the body never lowers a word. When the body level is above the
 * word the address's own labels and score give, and the address has a twin,
 * the body level is the word, raised by the twin, with one plain reason.
 */

import { levelRank, riskWordRank, type Reason, type RiskWord } from './risk-word.js'
import { textOrNull } from './row-values.js'

/** The levels a body may carry: a body is known only with a level above none. */
export const BODY_LEVELS = ['low', 'medium', 'high', 'critical'] as const
export type BodyLevel = (typeof BODY_LEVELS)[number]

/** The side words the graph writes today. Another short word is read as it is. */
export const BODY_SIDES = ['substrate', 'evm'] as const

/** Who raised the word above the address's own: its twin. */
export type RaisedBy = 'twin'

/** The body block of an answer. */
export interface BodyBlock {
  level: BodyLevel
  /** The body's score, from 0 to 1. */
  score: number
  /** True when the tie between the address and its twin is confirmed. */
  confirmed: boolean
  /** Which side of the network set the body level, as the graph writes it (substrate or evm). */
  set_by_side: string
  /** The twin's address, in full; null when the address has no twin. */
  twin_address: string | null
  /** Present only when the body level raised the word above the address's own. */
  raised_by?: RaisedBy
  /** With raised_by: the one plain sentence that says why. */
  reason?: string
}

/** A side word: short, lower case letters, digits, _ or -. */
const SIDE_TEXT = /^[a-z][a-z0-9_-]{0,31}$/
/** A twin address: letters and digits only, as long as an address of either side may be. */
const TWIN_TEXT = /^[0-9A-Za-z]{20,66}$/
const HEX_ADDRESS = /^0x[0-9a-fA-F]{40}$/

const isBodyLevel = (value: string): value is BodyLevel =>
  (BODY_LEVELS as readonly string[]).includes(value)

/** True for a side word the graph is known to write. */
export function isKnownBodySide(side: string): boolean {
  return (BODY_SIDES as readonly string[]).includes(side)
}

/**
 * The body of one node row, checked, or null: no body_level, or any field
 * broken (a level outside the list, a score outside 0..1, a confirmed that is
 * no boolean, a side that is no short word, a twin that is no address).
 */
export function bodyOf(row: Record<string, unknown> | undefined): BodyBlock | null {
  if (!row) return null
  const levelText = textOrNull(row.body_level)?.toLowerCase() ?? null
  if (levelText === null || !isBodyLevel(levelText)) return null
  const score = row.body_score
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 1) return null
  if (typeof row.body_confirmed !== 'boolean') return null
  const side = textOrNull(row.body_set_by_side)?.toLowerCase() ?? null
  if (side === null || !SIDE_TEXT.test(side)) return null
  let twin: string | null = null
  if (row.body_twin_address !== undefined && row.body_twin_address !== null) {
    const text = typeof row.body_twin_address === 'string' ? row.body_twin_address.trim() : ''
    if (text !== '') {
      if (!TWIN_TEXT.test(text)) return null
      twin = HEX_ADDRESS.test(text) ? text.toLowerCase() : text
    }
  }
  return {
    level: levelText,
    score,
    confirmed: row.body_confirmed,
    set_by_side: side,
    twin_address: twin,
  }
}

/** The reason sentence of a word raised by the twin, the twin's address written in full. */
export function twinReasonPlain(twin: string, level: BodyLevel): string {
  return (
    `Raised by its twin address ${twin}: the two addresses belong to one holder, ` +
    `and the twin reads ${level}.`
  )
}

/** The body raises the word only above it, and only through a twin. */
type RaisingBody = Pick<BodyBlock, 'level' | 'twin_address'>
export function raisesWord(word: RiskWord, body: RaisingBody): boolean {
  return body.twin_address !== null && levelRank(body.level) > riskWordRank(word)
}

/**
 * A risk with the body applied: when the body raises the word, the word is
 * the body level, raised_by is twin and one reason says why. Otherwise the
 * risk is unchanged. The body never lowers a word.
 */
export function withBody<T extends { word: RiskWord; reasons: Reason[] }>(
  risk: T,
  body: RaisingBody | null
): T & { raised_by?: RaisedBy } {
  if (body === null || !raisesWord(risk.word, body)) return risk
  const twin = body.twin_address as string
  const reason: Reason = {
    word: 'twin',
    value: twin,
    question: 'body',
    level: body.level,
    plain: twinReasonPlain(twin, body.level),
  }
  return { ...risk, word: body.level, raised_by: 'twin' as const, reasons: [...risk.reasons, reason] } as T & {
    raised_by?: RaisedBy
  }
}

/** The body block an answer shows: raised_by and the reason only when the twin raised the word. */
export function bodyBlockOf(body: BodyBlock | null, raisedBy: RaisedBy | undefined): BodyBlock | null {
  if (body === null) return null
  if (raisedBy !== 'twin' || body.twin_address === null) return body
  return { ...body, raised_by: 'twin', reason: twinReasonPlain(body.twin_address, body.level) }
}

/** The columns of the body, on the node `v`. */
export function bodyColumns(v: string): string {
  return (
    `${v}.body_level AS body_level, ${v}.body_score AS body_score, ${v}.body_confirmed AS body_confirmed, ` +
    `${v}.body_set_by_side AS body_set_by_side, ${v}.body_twin_address AS body_twin_address`
  )
}

/**
 * How a host reads the body: the one text every host reads, in the
 * description of every risk tool that shows it.
 */
export const BODY_RULE =
  'body, when present, is the risk of the one holder behind the address and its twin (the address of the same holder on the other side of the network): level, score, confirmed, set_by_side and twin_address. ' +
  'When the body level is above the address\'s own word, the word is the body level, risk.raised_by is twin, and body.reason says so: report it as "raised by its twin address" with the twin written in full. The body never lowers a word.'

/** The body rule of a tool whose parties carry the address answer: one sentence. */
export const TWIN_RAISE_RULE =
  'A party\'s word may be raised by its twin, the address of the same holder on the other side of the network: its risk.raised_by is twin and its body block gives the twin and the reason; say "raised by its twin address" and write the twin in full.'
