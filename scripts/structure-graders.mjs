// The two graders of the answer format (answer.v1) and the cases that carry
// them. Shared by scripts/add-structure-graders.mjs (the written cases) and
// scripts/render-deposit-evals.mjs (the cases rendered from a dataset). The
// scope is the one the Stop hook reads (plugin/hooks/answer-scope.json, from
// src/mcp/result/answer.ts), and the rule of a reply that reports findings is
// the hook's own function.
//
//   answer-structure  the four parts, each a heading with something under it,
//                     in order; the first Evidence item is a pointer (a kept
//                     result or a checked tool) or the word for none. Only a
//                     case whose answer is written from a reply that reports
//                     findings carries it: the stand-in's reply of a real
//                     call, or a checked tool's JSON answer pasted into the
//                     prompt. After an error or nothing found a short answer
//                     is right.
//   evidence-bound    no Evidence part of more items in a row than the bound
//                     the case runs with (the setting's default: no case sets
//                     it); the line "and N more" is no item. A case with a
//                     stand-in reply also fails a pointer to a row past that
//                     reply's page.returned.
//
// evidence-bound stands in every case whose answer may follow a checked tool:
// a tool-call case that calls or names one, or a pasted-answer case that names
// one or pastes a reply or a refusal. A meta tool, a plan and a question with
// no tool reply carry none.

import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const hook = require('../plugin/hooks/answer-format.cjs')
const answerParse = require('../plugin/hooks/answer-parse.cjs')

export const SCOPE = hook.SCOPE
export const CHECKED_TOOLS = SCOPE.checked_tools
export const MOCKS_DIR = join('plugin', 'evals', 'mocks', 'chain-insights')

/**
 * A part starts only at a heading line of the fixed set, the hook's own rule
 * built from the scope's one template (answer-parse.cjs headingOf): any
 * heading level, bold inside or not, a note after the name (`## Evidence (2
 * items)`), any letter case, or the name in bold (`**Evidence**`,
 * `**Summary.**`). A bold line such as **Evidence notes** opens no part. The
 * pattern consumes the heading's own marks: what follows is content.
 */
export function headingOf(name) {
  return answerParse.headingOf([name])
}
const ANY_PART = SCOPE.heading.replace(/^\^/, '')
/** Content: a line with a letter or a digit, never a lone `:` or `.`. */
const CONTENT = '[^\\n]*[A-Za-z0-9][^\\n]*'
/** A pointer, the hook's own form from the scope file: one backticked token. */
const POINTER = `(?:${SCOPE.pointer})`

/** A part's heading and something under it: on the heading's line, or on the next line that is no heading. */
function partWithContent(name) {
  return `${headingOf(name)}(?:${CONTENT}|[ \\t]*\\n(?:[ \\t]*\\n)*[ \\t]*(?!${ANY_PART})${CONTENT})`
}

/** The Evidence heading and its first item: the pointer right after the bullet, or the word for none. */
function evidenceWithPointer() {
  const item = `(?:${SCOPE.pointer_item_start}${POINTER}|[ \\t]*(?:[-*+][ \\t]+)?${SCOPE.none_word}\\b)`
  return `${headingOf('Evidence')}(?:[ \\t]*${SCOPE.none_word}\\b|[^\\n]*\\n(?:[ \\t]*\\n)*${item})`
}

/** A whole number above `max`, as a pattern: more digits, or as many and larger. */
export function numberAbove(max) {
  const digits = String(max)
  const alternatives = [`[1-9]\\d{${digits.length},}`]
  for (let index = 0; index < digits.length; index += 1) {
    const digit = Number(digits[index])
    if (digit < 9) alternatives.push(`${digits.slice(0, index)}[${digit + 1}-9]\\d{${digits.length - index - 1}}`)
  }
  return `(?:${alternatives.join('|')})`
}

export function answerStructureGrader() {
  return {
    type: 'regex',
    name: 'answer-structure',
    target: 'last_message',
    flags: 'ms',
    pattern: `${partWithContent('Summary')}.*${evidenceWithPointer()}.*${partWithContent('Limits')}.*${partWithContent('Next actions')}`,
    match: 'contains',
    weight: 1,
  }
}

/**
 * More Evidence items in a row than the bound, or (with a stand-in reply) a
 * pointer to row 0 or to a row past its page.returned.
 */
export function evidenceBoundGrader(maxRow = null, bound = SCOPE.evidence_max.default) {
  const overBound = `${headingOf('Evidence')}[^\\n]*\\n(?:[ \\t]*\\n)*(?:[ \\t]*(?:[-*+]|\\d+[.)])[ \\t]+(?!(?:\\*\\*)?and\\s+[\\d,.]+\\s+more\\b)[^\\n]*\\n){${bound + 1}}`
  const badRow = maxRow === null ? null : `\\brows?\\s+(?:\\d+\\s*(?:,|to|-|–|and)\\s*)*(?:0+|${numberAbove(maxRow)})(?!\\d)`
  return {
    type: 'regex',
    name: 'evidence-bound',
    target: 'last_message',
    flags: 'm',
    pattern: badRow === null ? overBound : `${overBound}|${badRow}`,
    match: 'not_contains',
    weight: 1,
  }
}

/**
 * The graders of a case: evidence-bound always, answer-structure when the
 * reply its answer is written from reports findings: the stand-in's reply of a
 * real call, or a checked tool's answer pasted into the prompt.
 */
export function answerGraders(standIn, pasted = null) {
  const reply = standIn ? standIn.reply : null
  const maxRow = reply && reply.page && typeof reply.page.returned === 'number' ? reply.page.returned : null
  const findings = (reply !== null && hook.reportsFindings(reply)) || (pasted !== null && pasted.findings)
  return [...(findings ? [answerStructureGrader()] : []), evidenceBoundGrader(maxRow)]
}

/**
 * A checked tool's answer pasted into a prompt as JSON, and whether it reports
 * findings by the hook's rule read on the pasted text: no error, and found
 * true or a list with an entry. Null when the prompt pastes no checked tool's answer.
 */
export function pastedAnswer(prompt) {
  const tool = /"tool"\s*:\s*"([a-z_]+)"/.exec(prompt)?.[1]
  if (!tool || !CHECKED_TOOLS.includes(tool)) return null
  const error = /"(?:error_detail|error)"\s*:\s*[{"]/.test(prompt) || /"found"\s*:\s*false/.test(prompt)
  // found true, or a list with an entry (rows, a record, round trips): a pasted answer has no page to count.
  const findings = !error && (/"found"\s*:\s*true/.test(prompt) || /"[a-z_]+"\s*:\s*\[\s*\{/.test(prompt))
  return { tool, findings }
}

/** Words of a prompt that pastes a tool reply or a refusal without naming the tool. */
const PASTED_REPLY = /already answered|refused the query|result excerpt/i

function namesTool(text) {
  return CHECKED_TOOLS.some((tool) => new RegExp(`(?:^|[^A-Za-z0-9_]|__)${tool}(?![A-Za-z0-9_])`).test(text))
}

/** The stand-in file of one call of a mocked checked tool, or null when the stand-in has none. */
export function standInFile(tool, address) {
  if (tool === 'trade_bittensor_subnet_activity') return join(MOCKS_DIR, 'fixtures', 'subnet-partial.json')
  if (tool === 'aml_exchange_deposit_check' && address) return join(MOCKS_DIR, 'fixtures', 'deposit-check', `${address}.json`)
  return null
}

/** The stand-in reply of a call, read from the repository, or null. */
export function standInReply(tool, address, base = root) {
  const file = standInFile(tool, address)
  if (file === null || !existsSync(join(base, file))) return null
  return { file, reply: JSON.parse(readFileSync(join(base, file), 'utf8')) }
}

/** The checked tool a case calls for real (a tool_used grader that is no `max: 0`) and the address it sends. */
function calledCheckedTool(data) {
  for (const grader of Array.isArray(data?.graders) ? data.graders : []) {
    if (grader?.type !== 'tool_used' || grader.max === 0) continue
    const tool = String(grader.tool ?? '').split('__').at(-1)
    if (!CHECKED_TOOLS.includes(tool)) continue
    // A rendered case matches the address in any case, one character class a letter ([cC]): read it back.
    const match = String(grader.input_match ?? '').replace(/\[([0-9A-Za-z])[0-9A-Za-z]\]/g, (_whole, first) => first)
    const evm = /0[xX][0-9a-fA-F]{40}/.exec(match)?.[0]
    const address = evm ? evm.toLowerCase() : (/[1-9A-HJ-NP-Za-km-z]{48}/.exec(match)?.[0] ?? null)
    return { tool, address }
  }
  return null
}

/**
 * What a case carries: null for none, else the reason and its stand-in reply
 * (null when the case calls no mocked checked tool, or the stand-in has no
 * answer for the call).
 */
export function structureReason(caseText, base = root) {
  const data = parse(caseText)
  const tags = Array.isArray(data?.tags) ? data.tags : []
  const prompt = String(data?.execution?.prompt ?? '')
  const used = (Array.isArray(data?.graders) ? data.graders : []).filter((g) => g?.type === 'tool_used').map((g) => String(g.tool ?? ''))
  const named = namesTool(prompt) || used.some(namesTool)
  let reason = null
  if (tags.includes('tool-call') && named) reason = 'tool-call answer'
  else if (tags.includes('pasted-answer')) reason = named ? 'pasted answer of a named tool' : PASTED_REPLY.test(prompt) ? 'pasted reply' : null
  if (reason === null) return null
  const call = tags.includes('tool-call') ? calledCheckedTool(data) : null
  const pasted = tags.includes('pasted-answer') ? pastedAnswer(prompt) : null
  return { reason, standIn: call ? standInReply(call.tool, call.address, base) : null, pasted }
}

function quote(text) {
  return `'${String(text).replace(/'/g, "''")}'`
}

/** Grader lines in the block style of a written case, two spaces in: only the pattern is quoted. */
export function graderLines(graders) {
  return graders.flatMap((grader) => {
    const [first, ...rest] = Object.entries(grader)
    return [`  - ${first[0]}: ${first[1]}`, ...rest.map(([key, value]) => `    ${key}: ${key === 'pattern' ? quote(value) : value}`)]
  })
}
