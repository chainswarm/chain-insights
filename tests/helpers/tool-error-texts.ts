// Every error text the tools can answer with today, read from the source.
//
// A text is collected where the source writes it as a literal: the first
// argument of a tool's `failedWith(...)` (before the result format, `errorResult(...)`), an `error:` or `failure:` value, a
// thrown DexRegistryError or GraphSchemaError, a throw of the subnet read, a
// `*_TEXT` constant, and the failure texts of proxy.ts and rate-limit.ts.
// Each `${...}` becomes the word `value`. A `failedWith` argument that is
// no literal is listed as an expression, so a test can require each to be
// known: a new error text can then never pass unseen.

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..', '..')
const MCP = join(root, 'src', 'mcp')

export const PLACEHOLDER = 'value'

export interface SourceText {
  readonly file: string
  readonly line: number
  /** The text, each interpolation replaced by PLACEHOLDER. */
  readonly text: string
  /** The raw template, with its interpolations as written. */
  readonly raw: string
}

export interface SourceExpression {
  readonly file: string
  readonly line: number
  readonly expression: string
}

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split('\n').length
}

/** The end of a `${...}` that starts at `start` (just after `${`). */
function interpolationEnd(source: string, start: number): number {
  let depth = 1
  let i = start
  while (i < source.length && depth > 0) {
    const char = source[i]
    if (char === '{') depth += 1
    else if (char === '}') depth -= 1
    else if (char === '`' || char === "'" || char === '"') {
      i = literalEnd(source, i)
      continue
    }
    i += 1
  }
  return i
}

/** The index just past the string or template literal that opens at `start`. */
function literalEnd(source: string, start: number): number {
  const quote = source[start]
  let i = start + 1
  while (i < source.length) {
    const char = source[i]
    if (char === '\\') {
      i += 2
      continue
    }
    if (quote === '`' && char === '$' && source[i + 1] === '{') {
      i = interpolationEnd(source, i + 2)
      continue
    }
    if (char === quote) return i + 1
    i += 1
  }
  return i
}

/** The text of one literal, with every interpolation replaced. */
function literalText(literal: string): { text: string; raw: string } {
  const body = literal.slice(1, -1)
  if (literal[0] !== '`') return { text: body.replace(/\\(.)/g, '$1'), raw: body }
  let text = ''
  let i = 0
  while (i < body.length) {
    if (body[i] === '\\') {
      text += body[i + 1] ?? ''
      i += 2
    } else if (body[i] === '$' && body[i + 1] === '{') {
      const end = interpolationEnd(body, i + 2)
      text += PLACEHOLDER
      i = end
    } else {
      text += body[i]
      i += 1
    }
  }
  return { text, raw: body }
}

/**
 * The literal concatenation that starts at `start` (`'a' + `b${x}``), or null
 * when the expression there is not a literal.
 */
function literalAt(source: string, start: number): { text: string; raw: string; end: number } | null {
  let i = start
  const skipSpace = (): void => {
    while (i < source.length && /\s/.test(source[i] ?? '')) i += 1
  }
  skipSpace()
  if (!['`', "'", '"'].includes(source[i] ?? '')) return null
  let text = ''
  let raw = ''
  for (;;) {
    const end = literalEnd(source, i)
    const part = literalText(source.slice(i, end))
    text += part.text
    raw += part.raw
    i = end
    skipSpace()
    if (source[i] !== '+') break
    i += 1
    skipSpace()
    if (!['`', "'", '"'].includes(source[i] ?? '')) return null
  }
  skipSpace()
  return { text, raw, end: i }
}

/** The argument of a call that opens at `start` (just after `(`), as written. */
function argumentAt(source: string, start: number): string {
  let depth = 1
  let i = start
  while (i < source.length && depth > 0) {
    const char = source[i]
    if (char === '(') depth += 1
    else if (char === ')') depth -= 1
    else if (char === '`' || char === "'" || char === '"') {
      i = literalEnd(source, i)
      continue
    }
    i += 1
  }
  return source.slice(start, i - 1).replace(/\s+/g, ' ').trim()
}

function toolFiles(): string[] {
  return readdirSync(MCP)
    .filter((name) => name.endsWith('.ts') && name !== 'view-server.ts')
    .sort()
}

const LITERAL_SITES: ReadonlyArray<{ readonly site: RegExp; readonly files?: (name: string) => boolean; readonly scope?: string }> = [
  { site: /\berror:\s*/g },
  { site: /\bfailure:\s*/g },
  { site: /new (?:DexRegistryError|GraphSchemaError)\(\s*/g },
  // A throw becomes the reply's text where the tool lets it out: the subnet read, the
  // session tool, and the argument check of the decoder (`pin`; its other throws are
  // caught and become source_unavailable).
  { site: /throw new Error\(\s*/g, files: (name) => ['subnet-activity.ts', 'session-context.ts'].includes(name) },
  { site: /throw new Error\(\s*/g, files: (name) => name === 'dex-transaction.ts', scope: 'function pin(' },
  { site: /\b[A-Z_]+_TEXT\s*=\s*/g, files: (name) => name === 'flows.ts' },
]

/** Failure texts of the proxy and its rate limit, by the words they hold. */
const PROXY_FILES = new Set(['proxy.ts', 'rate-limit.ts'])
const PROXY_WORDS =
  /^(?:\$\{[^}]*\}\. Restart|MCP call failed: |Network capabilities failed: |Chain Insights Graph (?:is not connected|setup unavailable) at|Missing required argument|Payment required for|\$\{toolName\} was not run:)/

export function sourceErrorTexts(): { texts: SourceText[]; expressions: SourceExpression[] } {
  const texts: SourceText[] = []
  const expressions: SourceExpression[] = []
  for (const name of toolFiles()) {
    const file = `src/mcp/${name}`
    const source = readFileSync(join(MCP, name), 'utf8')
    for (const match of source.matchAll(/\b(?:errorResult|failedWith)\(/g)) {
      const index = match.index ?? 0
      if (/function\s+$/.test(source.slice(Math.max(0, index - 12), index))) continue
      const start = index + match[0].length
      const literal = literalAt(source, start)
      const argument = argumentAt(source, start)
      if (literal !== null && literal.end >= start + argument.length - 1) {
        texts.push({ file, line: lineOf(source, index), text: literal.text, raw: literal.raw })
      } else {
        expressions.push({ file, line: lineOf(source, index), expression: argument })
        // A ternary of literals: each branch is a text too.
        for (const branch of argument.matchAll(/[`'"][^`'"]*(?:\$\{[^}]*\}[^`'"]*)*[`'"]/g)) {
          const part = literalText(branch[0])
          if (/^[a-z_]+: |^[A-Z]/.test(part.text)) texts.push({ file, line: lineOf(source, index), text: part.text, raw: part.raw })
        }
      }
    }
    for (const { site, files, scope } of LITERAL_SITES) {
      if (files && !files(name)) continue
      const from = scope === undefined ? 0 : source.indexOf(scope)
      const to = scope === undefined ? source.length : source.indexOf('\n}\n', from)
      if (from < 0 || to < 0) throw new Error(`${file}: no ${scope ?? 'scope'}`)
      for (const match of source.slice(0, to).matchAll(site)) {
        const index = match.index ?? 0
        if (index < from) continue
        const literal = literalAt(source, index + match[0].length)
        if (literal) texts.push({ file, line: lineOf(source, index), text: literal.text, raw: literal.raw })
      }
    }
    if (PROXY_FILES.has(name)) {
      for (const match of source.matchAll(/[`'"]/g)) {
        const index = match.index ?? 0
        const end = literalEnd(source, index)
        const part = literalText(source.slice(index, end))
        if (PROXY_WORDS.test(part.raw)) {
          texts.push({ file, line: lineOf(source, index), text: part.text, raw: part.raw })
        }
      }
    }
  }
  return { texts: texts.filter((item) => item.text.trim() !== ''), expressions }
}

// A leading `${toolName}` names the tool, not a cause.
const CAUSE_SLOT = /^(?=\$\{(?!toolName\}))|(?:failed|was sent): (?=\$\{)/

/**
 * The templates whose interpolation is the cause of a failure: the slot at
 * the start, or right after `failed: ` or `was sent: `. A test puts each known
 * cause in it.
 */
export function isCauseTemplate(item: SourceText): boolean {
  return CAUSE_SLOT.test(item.raw)
}

/** One template with its cause slot filled. */
export function withCause(item: SourceText, cause: string): string {
  const match = CAUSE_SLOT.exec(item.raw)
  if (!match) return item.text
  const open = (match.index ?? 0) + match[0].length
  const close = interpolationEnd(item.raw, open + 2)
  const before = literalText(`\`${item.raw.slice(0, open)}\``).text
  const rest = literalText(`\`${item.raw.slice(close)}\``).text
  return `${before}${cause}${rest}`
}
