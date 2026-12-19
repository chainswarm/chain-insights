// The one parser of an answer in the answer.v1 form: its parts (each heading
// and the text under it), the items of a part (its list lines), and the pointer
// of an Evidence item (one backticked token in the exact form, right after the
// bullet, and nowhere else). The Stop hook judges with it; the eval graders'
// patterns are built from the same scope (answer-scope.json, written from
// src/mcp/result/answer.ts) and tested against it. Pure; never throws.
'use strict'
const SCOPE = require('./answer-scope.json')

// A part starts only at a heading line of the fixed set (scope.heading): a bold
// line such as **Evidence notes** inside Limits opens nothing.
const HEADING = new RegExp(SCOPE.heading, 'gm')
const BULLET = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\S/
const POINTER_AT_START = new RegExp(`${SCOPE.pointer_item_start}(${SCOPE.pointer})`)
const MORE_LINE = /^[ \t]*(?:[-*+]|\d+[.)])?[ \t]*(?:\*\*)?and\s+[\d,.]+\s+more\b/i
const NONE_LINE = new RegExp(`^[\\s*.:-]*(?:[-*+][ \\t]+)?${SCOPE.none_word}\\b`)

/** The parts of an answer: each heading in order, with the text under it. */
function partsOf(answer) {
  const text = String(answer)
  const found = []
  for (const match of text.matchAll(HEADING)) found.push({ name: match[1], start: match.index, headingEnd: match.index + match[0].length })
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
 * (`rules\_word`). Needs no flag, so a grader can put it beside words that
 * keep their case. Not inside a longer name.
 */
function fieldNameSource(name) {
  const body = Array.from(String(name), (char) => {
    if (char === '_') return '\\\\?_'
    if (/[A-Za-z]/.test(char)) return `[${char.toLowerCase()}${char.toUpperCase()}]`
    return char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }).join('')
  return `(?<![A-Za-z0-9_\\\\])${body}(?![A-Za-z0-9_])`
}

/**
 * The field names that stand in the answer's words: each name (one with an
 * underscore) found anywhere but in the pointer that starts an Evidence item.
 * Only the Evidence part, by its heading line, holds pointers.
 */
function fieldNamesOutsidePointers(answer, names) {
  const text = String(answer)
  const evidence = partsOf(text).filter((part) => part.name === 'Evidence')
  let words = text
  for (const part of evidence) {
    const cleared = part.text.split('\n').map((line) => {
      const pointer = BULLET.test(line) ? pointerOf(line) : null
      return pointer === null ? line : line.replace(pointer, '')
    }).join('\n')
    words = words.replace(part.text, cleared)
  }
  return [...new Set(names)].filter((name) => String(name).includes('_') && new RegExp(fieldNameSource(name)).test(words))
}

module.exports = { partsOf, contentOf, itemsOf, pointerOf, isMoreLine, isNone, unpointedEvidence, fieldNameSource, fieldNamesOutsidePointers }
