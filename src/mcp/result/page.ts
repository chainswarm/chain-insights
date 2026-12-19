/**
 * The page of a graph reply and the cursor that reads on.
 *
 * A cursor is `c1.<id>.<offset>.<tag>`: the id of a result kept on this
 * machine, the offset of the next row, and the first 16 hex of an
 * HMAC-SHA-256 of `<id>.<offset>` under a 32-byte key made when the proxy
 * starts. It holds no query, so a cursor can never send one: reading on reads
 * the store, at no cost. A cursor this process did not make (another process,
 * one changed character, text found inside returned data) fails its tag. A
 * cursor of a dropped result finds nothing. Both are refused.
 *
 * Everything here is pure; the key comes from the settings.
 */

import { createHmac, timingSafeEqual } from 'node:crypto'
import { CURSOR_PATTERN } from './core.js'

export const CURSOR_VERSION = 'c1'

/** The refusal of a cursor that reads nothing: the rule and the fix the error object carries. */
export const CURSOR_RULE = 'cursor'
/** The fix of a call that sends a cursor and a query together. */
export const CURSOR_WITH_QUERY_FIX =
  'Send the cursor alone to read the next rows of the kept result, at no cost. Send the query alone, with no cursor, to ask a new one.'
export const CURSOR_FIX = 'The rest is not kept. Reading it is a new paid query: send a narrower query or a count.'

function tagOf(key: Buffer, id: string, offset: number): string {
  return createHmac('sha256', key).update(`${id}.${offset}`).digest('hex').slice(0, 16)
}

/** The cursor of the rows from `offset` on, in the kept result `id`. */
export function makeCursor(key: Buffer, id: string, offset: number): string {
  return `${CURSOR_VERSION}.${id}.${offset}.${tagOf(key, id, offset)}`
}

/** The kept result and the offset a cursor names, when this process made it; else null. */
export function readCursor(key: Buffer, cursor: unknown): { readonly id: string; readonly offset: number } | null {
  if (typeof cursor !== 'string' || !CURSOR_PATTERN.test(cursor)) return null
  const [, id = '', offsetText = '', tag = ''] = cursor.split('.')
  const offset = Number(offsetText)
  if (!Number.isSafeInteger(offset) || offset < 0 || String(offset) !== offsetText) return null
  const expected = Buffer.from(tagOf(key, id, offset))
  const got = Buffer.from(tag)
  return got.length === expected.length && timingSafeEqual(got, expected) ? { id, offset } : null
}

/** One page of rows from `offset`: the rows, and whether more follow. */
export function sliceRows<T>(rows: readonly T[], offset: number, pageRows: number): { readonly rows: T[]; readonly more: boolean } {
  const page = rows.slice(offset, offset + pageRows)
  return { rows: page, more: offset + page.length < rows.length }
}
