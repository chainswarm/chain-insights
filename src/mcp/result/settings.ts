/**
 * The settings of the result format, read once when the proxy starts.
 *
 *   CIA_LOCAL_RESULTS            on | resource | off            default on
 *   CIA_RESULT_PAGE_ROWS         whole number 10..1000          default 200
 *   CIA_RESULT_STORE_MAX         whole number 1..500            default 50
 *   CIA_RESULT_STORE_MAX_BYTES   whole number 1048576..1073741824 (1 MiB..1 GiB), default 134217728 (128 MiB)
 *   CIA_ANSWER_EVIDENCE_MAX      whole number 1..10             default 10 (may be lowered, never raised)
 *   CIA_ANSWER_HINT              on | off                       default on
 *
 * A value outside its range never falls back to the default: a typo in a
 * deployment would otherwise open a port on a server. The proxy prints one
 * line, `chain-insights: <setting> must be <what it takes>, got <value>; unset
 * it for the default (<default>)`, and exits with code 2 before it serves. A
 * word is read in any case and every value with the spaces around it gone;
 * an unset or blank variable reads as the default.
 *
 * The cursor key is 32 random bytes made here, once per process. It signs the
 * cursors of kept results and is written nowhere: it is not an enumerable
 * field, so no JSON, no printed object and no spread copy of the settings
 * carries it.
 *
 * `parseResultSettings` is pure apart from the key maker, which the caller
 * may pass. `exitOnBadResultSettings` is the edge that writes and exits.
 */

import { randomBytes } from 'node:crypto'
import { EVIDENCE_MAX_DEFAULT, EVIDENCE_MAX_ENV, EVIDENCE_MAX_MIN } from './answer.js'

export const LOCAL_RESULTS = ['on', 'resource', 'off'] as const
export type LocalResults = (typeof LOCAL_RESULTS)[number]

export const ANSWER_HINT = ['on', 'off'] as const
export type AnswerHint = (typeof ANSWER_HINT)[number]

export const CURSOR_KEY_BYTES = 32

export interface ResultSettings {
  readonly local_results: LocalResults
  readonly page_rows: number
  readonly store_max: number
  readonly store_max_bytes: number
  readonly evidence_max: number
  readonly answer_hint: AnswerHint
  /** 32 random bytes made at start. Not enumerable: never serialized, printed or copied by a spread. */
  readonly cursor_key: Buffer
}

export type ResultSettingsOutcome =
  | { readonly ok: true; readonly settings: ResultSettings }
  | { readonly ok: false; readonly line: string }

type WordSetting<W extends string> = {
  readonly env: string
  readonly words: readonly W[]
  readonly fallback: W
}

type NumberSetting = {
  readonly env: string
  readonly min: number
  readonly max: number
  readonly fallback: number
}

const WORD_SETTINGS = {
  local_results: { env: 'CIA_LOCAL_RESULTS', words: LOCAL_RESULTS, fallback: 'on' },
  answer_hint: { env: 'CIA_ANSWER_HINT', words: ANSWER_HINT, fallback: 'on' },
} as const satisfies {
  local_results: WordSetting<LocalResults>
  answer_hint: WordSetting<AnswerHint>
}

const NUMBER_SETTINGS = {
  page_rows: { env: 'CIA_RESULT_PAGE_ROWS', min: 10, max: 1000, fallback: 200 },
  store_max: { env: 'CIA_RESULT_STORE_MAX', min: 1, max: 500, fallback: 50 },
  store_max_bytes: {
    env: 'CIA_RESULT_STORE_MAX_BYTES',
    min: 1_048_576,
    max: 1_073_741_824,
    fallback: 134_217_728,
  },
  // One source with the answer format: 10 by default, a deployment may lower it, never raise it.
  evidence_max: { env: EVIDENCE_MAX_ENV, min: EVIDENCE_MAX_MIN, max: EVIDENCE_MAX_DEFAULT, fallback: EVIDENCE_MAX_DEFAULT },
} as const satisfies Record<string, NumberSetting>

/** The environment variable of each setting, by its key. */
export const RESULT_SETTING_ENV = {
  local_results: WORD_SETTINGS.local_results.env,
  page_rows: NUMBER_SETTINGS.page_rows.env,
  store_max: NUMBER_SETTINGS.store_max.env,
  store_max_bytes: NUMBER_SETTINGS.store_max_bytes.env,
  evidence_max: NUMBER_SETTINGS.evidence_max.env,
  answer_hint: WORD_SETTINGS.answer_hint.env,
} as const

export const RESULT_SETTING_DEFAULTS = {
  local_results: WORD_SETTINGS.local_results.fallback,
  page_rows: NUMBER_SETTINGS.page_rows.fallback,
  store_max: NUMBER_SETTINGS.store_max.fallback,
  store_max_bytes: NUMBER_SETTINGS.store_max_bytes.fallback,
  evidence_max: NUMBER_SETTINGS.evidence_max.fallback,
  answer_hint: WORD_SETTINGS.answer_hint.fallback,
} as const

type Read<T> = { readonly value: T } | { readonly line: string }

function wordList(words: readonly string[]): string {
  return words.length <= 2 ? words.join(' or ') : `${words.slice(0, -1).join(', ')} or ${words.at(-1)}`
}

/**
 * The refusal line: the program, the setting and what it takes, the value it
 * got, and how to get the default. A host that starts the proxy shows only
 * this line, so it names everything a person needs to fix the value.
 */
function refusal(env: string, takes: string, raw: string, fallback: string | number): string {
  return `chain-insights: ${env} must be ${takes}, got ${raw}; unset it for the default (${fallback})`
}

/** A value with the spaces around it gone; empty reads as not set. */
function valueOf(env: NodeJS.ProcessEnv, name: string): { raw: string; value: string } | null {
  const raw = env[name]
  const value = raw?.trim() ?? ''
  return raw === undefined || value === '' ? null : { raw, value }
}

function readWord<W extends string>(env: NodeJS.ProcessEnv, setting: WordSetting<W>): Read<W> {
  const read = valueOf(env, setting.env)
  if (read === null) return { value: setting.fallback }
  const word = setting.words.find((candidate) => candidate === read.value.toLowerCase())
  if (word !== undefined) return { value: word }
  return { line: refusal(setting.env, wordList(setting.words), read.raw, setting.fallback) }
}

function readNumber(env: NodeJS.ProcessEnv, setting: NumberSetting): Read<number> {
  const read = valueOf(env, setting.env)
  if (read === null) return { value: setting.fallback }
  const value = /^[0-9]+$/.test(read.value) ? Number(read.value) : Number.NaN
  if (Number.isSafeInteger(value) && value >= setting.min && value <= setting.max) return { value }
  return { line: refusal(setting.env, `a whole number from ${setting.min} to ${setting.max}`, read.raw, setting.fallback) }
}

/**
 * Reads the six settings from `env`. The first bad value, in the order of the
 * table above, gives the one refusal line.
 */
export function parseResultSettings(
  env: NodeJS.ProcessEnv,
  makeCursorKey: () => Buffer = () => randomBytes(CURSOR_KEY_BYTES)
): ResultSettingsOutcome {
  const localResults = readWord(env, WORD_SETTINGS.local_results)
  if ('line' in localResults) return { ok: false, line: localResults.line }
  const pageRows = readNumber(env, NUMBER_SETTINGS.page_rows)
  if ('line' in pageRows) return { ok: false, line: pageRows.line }
  const storeMax = readNumber(env, NUMBER_SETTINGS.store_max)
  if ('line' in storeMax) return { ok: false, line: storeMax.line }
  const storeMaxBytes = readNumber(env, NUMBER_SETTINGS.store_max_bytes)
  if ('line' in storeMaxBytes) return { ok: false, line: storeMaxBytes.line }
  const evidenceMax = readNumber(env, NUMBER_SETTINGS.evidence_max)
  if ('line' in evidenceMax) return { ok: false, line: evidenceMax.line }
  const answerHint = readWord(env, WORD_SETTINGS.answer_hint)
  if ('line' in answerHint) return { ok: false, line: answerHint.line }

  const key = makeCursorKey()
  if (key.length !== CURSOR_KEY_BYTES) throw new Error(`The cursor key must be ${CURSOR_KEY_BYTES} bytes.`)

  const settings = {
    local_results: localResults.value,
    page_rows: pageRows.value,
    store_max: storeMax.value,
    store_max_bytes: storeMaxBytes.value,
    evidence_max: evidenceMax.value,
    answer_hint: answerHint.value,
  }
  Object.defineProperty(settings, 'cursor_key', { value: key, enumerable: false, writable: false })
  return { ok: true, settings: Object.freeze(settings) as ResultSettings }
}

export interface SettingsIo {
  readonly stderr: (text: string) => void
  readonly exit: (code: number) => never
}

const processIo: SettingsIo = {
  stderr: (text) => void process.stderr.write(text),
  exit: (code) => process.exit(code),
}

/** The edge at start: the settings, or one line on stderr and exit code 2. */
export function exitOnBadResultSettings(env: NodeJS.ProcessEnv, io: SettingsIo = processIo): ResultSettings {
  const outcome = parseResultSettings(env)
  if (outcome.ok) return outcome.settings
  io.stderr(`${outcome.line}\n`)
  return io.exit(2)
}
