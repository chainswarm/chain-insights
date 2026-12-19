/**
 * The results kept on this machine for the life of the proxy process: the
 * rows of a reply beyond its page, the graph server's raw text of every graph
 * read, and the drawn answers of the browser view. One store, so the view and
 * the data door read the same entry.
 *
 *   keep(entry)  ──▶ id, or not kept (one entry above the byte bound)
 *   get(id)      ──▶ the entry, or undefined (never kept, or dropped)
 *
 * Bounded by entries (`CIA_RESULT_STORE_MAX`) and by bytes
 * (`CIA_RESULT_STORE_MAX_BYTES`): the oldest entries drop first until a new
 * one fits. Nothing here is written to disk or sent anywhere.
 */

import { createHash, randomBytes } from 'node:crypto'
import { ROWS_SCHEMA, type Column } from './core.js'

type Row = Record<string, unknown>

/** A drawn answer of the browser view: the tool, its arguments and the result the page draws. */
export interface ViewEntry {
  readonly toolName: string
  readonly arguments: unknown
  readonly result: unknown
}

/** The rows of one result, as the data doors serve them. */
export interface KeptRows {
  readonly tool: string
  readonly network: string | null
  readonly through_block: number | null
  readonly columns: readonly Column[]
  /** Whether the server named the columns' meanings, or sent none. */
  readonly columns_source: 'server' | 'none'
  readonly rows: readonly Row[]
  /** The rows the server did not send: the result was cut by the server, so the kept rows are not all. */
  readonly cut_by_server: boolean
}

/** What one entry holds: rows, the server's raw text, a drawn answer, or several of them. */
export interface EntryParts {
  readonly rows?: KeptRows
  /** The graph server's text blocks, unchanged. */
  readonly raw?: readonly string[]
  readonly view?: ViewEntry
}

export interface KeptEntry extends EntryParts {
  readonly id: string
  readonly bytes: number
  /** `sha256:` and the hex digest of the rows; null when the entry holds no rows. */
  readonly digest: string | null
  /** The hex SHA-256 of the raw blocks joined by LF; null when the entry holds no raw text. */
  readonly raw_sha256: string | null
}

export type KeepOutcome = { readonly kept: true; readonly entry: KeptEntry } | { readonly kept: false }

export interface StoreLimits {
  readonly maxEntries: number
  readonly maxBytes: number
}

/** A fresh result id: 12 random bytes, URL-safe base64 (16 characters). */
export function newResultId(): string {
  return randomBytes(12).toString('base64url')
}

export const RESULT_ID_PATTERN = /^[A-Za-z0-9_-]{16}$/

/** Sorts every key, deeply; lists keep their order. */
function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys)
  if (typeof value !== 'object' || value === null) return value
  const record = value as Row
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, sortedKeys(record[key])])
  )
}

/**
 * The digest of rows: `sha256:` and the hex SHA-256 of the rows, each row as
 * JSON with sorted keys, the lines sorted bytewise and joined by LF. The order
 * of the rows and of their keys does not change it.
 */
export function rowsDigest(rows: readonly Row[]): string {
  const lines = rows.map((row) => JSON.stringify(sortedKeys(row)))
  lines.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
  return `sha256:${createHash('sha256').update(lines.join('\n'), 'utf8').digest('hex')}`
}

/** The raw text a resource read returns: the server's blocks joined by LF. */
export function rawText(blocks: readonly string[]): string {
  return blocks.join('\n')
}

/** The hex SHA-256 of the raw text. */
export function rawSha256(blocks: readonly string[]): string {
  return createHash('sha256').update(rawText(blocks), 'utf8').digest('hex')
}

/**
 * What the heap holds for one byte of JSON when it holds the value as objects:
 * every row is an object with its own header, and every number a boxed value.
 * Measured: 50 answers of 10,000 rows counted at their JSON size held 1.2 to
 * 1.5 times that on the heap. A text is held at its own size.
 */
export const OBJECT_HEAP_FACTOR = 2

/** The heap one entry holds, so the byte cap bounds the real heap: objects at twice their JSON, text at its size. */
function bytesOf(parts: EntryParts): number {
  let bytes = 0
  if (parts.rows) bytes += OBJECT_HEAP_FACTOR * (Buffer.byteLength(JSON.stringify(parts.rows.rows)) + Buffer.byteLength(JSON.stringify(parts.rows.columns)))
  if (parts.raw) bytes += Buffer.byteLength(rawText(parts.raw))
  if (parts.view) bytes += OBJECT_HEAP_FACTOR * Buffer.byteLength(JSON.stringify(parts.view))
  return bytes
}

/** The document both data doors serve for one kept result. */
export function rowsDocument(entry: KeptEntry): Row | null {
  if (!entry.rows) return null
  const { tool, network, through_block, columns, rows } = entry.rows
  return {
    schema: ROWS_SCHEMA,
    id: entry.id,
    tool,
    network,
    through_block,
    columns,
    rows,
    count: rows.length,
    digest: entry.digest,
  }
}

export class ResultStore {
  private readonly entries = new Map<string, KeptEntry>()
  private bytes = 0

  constructor(private readonly limits: StoreLimits) {}

  /**
   * Keeps one entry, the oldest dropped first until it fits. An entry above
   * the byte bound alone is not kept, and nothing is dropped for it.
   */
  keep(parts: EntryParts, id: string = newResultId()): KeepOutcome {
    const bytes = bytesOf(parts)
    if (bytes > this.limits.maxBytes) return { kept: false }
    this.drop(id)
    const entry: KeptEntry = {
      ...parts,
      id,
      bytes,
      digest: parts.rows ? rowsDigest(parts.rows.rows) : null,
      raw_sha256: parts.raw ? rawSha256(parts.raw) : null,
    }
    while (this.entries.size > 0 && (this.entries.size >= this.limits.maxEntries || this.bytes + bytes > this.limits.maxBytes)) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.drop(oldest)
    }
    this.entries.set(id, entry)
    this.bytes += bytes
    return { kept: true, entry }
  }

  /**
   * Adds a drawn answer to an entry, or keeps it alone: the browser view and
   * the data doors then read the same id.
   */
  attachView(id: string, view: ViewEntry): KeepOutcome {
    const entry = this.entries.get(id)
    const parts: EntryParts = entry ? { ...(entry.rows ? { rows: entry.rows } : {}), ...(entry.raw ? { raw: entry.raw } : {}), view } : { view }
    return this.keep(parts, id)
  }

  get(id: string): KeptEntry | undefined {
    return this.entries.get(id)
  }

  get size(): number {
    return this.entries.size
  }

  /** The bytes the kept entries hold. */
  get heldBytes(): number {
    return this.bytes
  }

  private drop(id: string): void {
    const entry = this.entries.get(id)
    if (!entry) return
    this.entries.delete(id)
    this.bytes -= entry.bytes
  }
}
