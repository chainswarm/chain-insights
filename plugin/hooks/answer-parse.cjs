// The one parser of an answer in the answer.v1 form: its parts (each heading
// and the text under it), the items of a part (its list lines), and the pointer
// of an Evidence item (one backticked token in the exact form, right after the
// bullet, and nowhere else). The Stop hook judges with it; the eval graders'
// patterns are built from the same scope (answer-scope.json, written from
// src/mcp/result/answer.ts) and tested against it. Pure; never throws.
'use strict'
const SCOPE = require('./answer-scope.json')

/** A part's name in any letter case, its space any run of blanks: the same as answer.ts. */
function caseless(name) {
  return Array.from(String(name), (char) => (/[A-Za-z]/.test(char) ? `[${char.toLowerCase()}${char.toUpperCase()}]` : char === ' ' ? '[ \\t]+' : char)).join('')
}

/**
 * The heading pattern of the given parts, built from the scope's one template
 * (scope.heading_template, written from src/mcp/result/answer.ts): any
 * heading level, bold inside or not, a note after the name, any letter case.
 * A bold line such as **Evidence notes** opens nothing. The grader scripts
 * build theirs here too. One capture group, the name as written.
 */
function headingOf(names) {
  return SCOPE.heading_template.replace('{names}', names.map(caseless).join('|'))
}

const HEADING = new RegExp(SCOPE.heading, 'gm')

/** The part a heading names, in the scope's own spelling. */
function partNamed(written) {
  const key = String(written).toLowerCase().replace(/\s+/g, ' ')
  return SCOPE.parts.find((part) => part.toLowerCase() === key) || written
}
const BULLET = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\S/
const POINTER_AT_START = new RegExp(`${SCOPE.pointer_item_start}(${SCOPE.pointer})`)
const MORE_LINE = /^[ \t]*(?:[-*+]|\d+[.)])?[ \t]*(?:\*\*)?and\s+[\d,.]+\s+more\b/i
const NONE_LINE = new RegExp(`^[\\s*.:-]*(?:[-*+][ \\t]+)?${SCOPE.none_word}\\b`)

/** The spans [start, end) of every closed fenced block (``` or ~~~): its fence lines and what they hold. A fence that never closes is no block. */
function closedFences(text) {
  const spans = []
  for (const match of String(text).matchAll(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm)) spans.push([match.index, match.index + match[0].length])
  return spans
}

/** The parts of an answer: each heading in order, with the text under it. A heading inside a closed fenced block opens no part. */
function partsOf(answer) {
  const text = String(answer)
  const fences = closedFences(text)
  const found = []
  for (const match of text.matchAll(HEADING)) {
    if (fences.some(([start, end]) => match.index >= start && match.index < end)) continue
    found.push({ name: partNamed(match[1]), start: match.index, headingEnd: match.index + match[0].length })
  }
  return found.map((part, index) => {
    const end = index + 1 < found.length ? found[index + 1].start : text.length
    return { name: part.name, text: text.slice(part.headingEnd, end) }
  })
}

/** The text of a part past its heading's own marks (`**`, `.`, `:`): empty when the part holds nothing. */
function contentOf(text) {
  return String(text).replace(/^[\s*.:\-—]+/, '').trim()
}

/** The list lines of a part: its items. */
function itemsOf(text) {
  return String(text).split('\n').filter((line) => BULLET.test(line))
}

/** The pointer of an Evidence item: the backticked token right after its bullet, or null. Never one found mid-line. */
function pointerOf(item) {
  const match = POINTER_AT_START.exec(String(item))
  return match ? match[1] : null
}

/** An item that stands for the rest past the bound: "and N more". */
function isMoreLine(line) {
  return MORE_LINE.test(String(line))
}

/** A part or an item that says it holds nothing: the word for none. */
function isNone(text) {
  return NONE_LINE.test(String(text))
}

/**
 * The Evidence items that name no pointer: each list item that is no "and N
 * more" line and no "None", or, when the part has no list, its text unless it
 * is "None".
 */
function unpointedEvidence(text) {
  const items = itemsOf(text)
  if (items.length === 0) {
    const content = contentOf(text)
    return content === '' || isNone(content) ? [] : [content]
  }
  return items.filter((item) => !isMoreLine(item) && !isNone(item.replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/, '')) && pointerOf(item) === null)
}

/**
 * The pattern source of a field name as an answer may write it: any letter
 * case (`Rules_Word`), and each underscore bare or Markdown-escaped
 * (`rules\_word`). No boundary and no flag: a grader matches it inside a
 * longer column name too (`to_malicious_claims`), as its plain words did, and
 * beside words that keep their case.
 */
function fieldNameBody(name) {
  return Array.from(String(name), (char) => {
    if (char === '_') return '\\\\?_'
    if (/[A-Za-z]/.test(char)) return `[${char.toLowerCase()}${char.toUpperCase()}]`
    return char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }).join('')
}

/** The hook's form of a field name: fieldNameBody, and never inside a longer name. */
function fieldNameSource(name) {
  return `(?<![A-Za-z0-9_\\\\])${fieldNameBody(name)}(?![A-Za-z0-9_])`
}

/**
 * The field names that stand in the answer's words: each name (one with an
 * underscore) found in its prose. Inline code is words, as the graders read
 * it. Never a finding:
 *   - the pointer that starts an Evidence item;
 *   - a closed fenced block (a query the user asked to see); a fence that
 *     never closes exempts nothing;
 *   - under Next actions, an argument name of a call (`argumentNames`), never
 *     a result field;
 *   - a name the user wrote in the turn's question (`question`), in any
 *     spelling: the answer may say what the user asked about.
 */
function fieldNamesInWords(answer, names, options) {
  const question = String((options && options.question) || '')
  const argumentNames = new Set((options && options.argumentNames) || [])
  const text = String(answer)
  let words = text
  for (const [start, end] of closedFences(text).reverse()) words = words.slice(0, start) + words.slice(end)
  let next = ''
  for (const part of partsOf(words)) {
    if (part.name === 'Next actions') {
      next += part.text
      words = words.replace(part.text, '\n')
    } else if (part.name === 'Evidence') {
      const cleared = part.text.split('\n').map((line) => {
        const pointer = BULLET.test(line) ? pointerOf(line) : null
        return pointer === null ? line : line.replace(pointer, '')
      }).join('\n')
      words = words.replace(part.text, cleared)
    }
  }
  return [...new Set(names)].filter((name) => {
    if (!String(name).includes('_')) return false
    const pattern = new RegExp(fieldNameSource(name))
    if (pattern.test(question)) return false
    return pattern.test(words) || (pattern.test(next) && !argumentNames.has(name))
  })
}

module.exports = { closedFences, headingOf, partsOf, contentOf, itemsOf, pointerOf, isMoreLine, isNone, unpointedEvidence, fieldNameBody, fieldNameSource, fieldNamesInWords }
