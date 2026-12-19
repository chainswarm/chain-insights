// The answer format rules of the Stop hook (answer.v1). The scope is read
// from answer-scope.json, written from src/mcp/result/answer.ts, so the
// hook, the hint, the skills and the eval graders hold one rule:
//
//   - Only an answer after one of the 15 checked tools (the investigation
//     tools that are not meta tools) is checked.
//   - The full form (Summary, Evidence, Limits, Next actions, each a heading
//     with something under it) is required only when the turn's last checked
//     reply reported findings. After an error, a refusal or nothing found, or
//     for a question back to the user, one or two plain sentences are right.
//   - A Verdict stands only when a risk tool gave a word, and states that word.
//   - At most CIA_ANSWER_EVIDENCE_MAX Evidence items (the same default), each
//     with a pointer in one of the written forms (scope.pointer), at most 3
//     next actions.
//
// Pointers are not verified here: the hook cannot see the results the proxy
// keeps. Every function is pure apart from lastTurnReplies, which reads the
// transcript; none of them throws.
'use strict'
const fs = require('fs')
const SCOPE = require('./answer-scope.json')

const CHECKED_TOOLS = SCOPE.checked_tools
const RISK_TOOLS = SCOPE.risk_tools
const PARTS = SCOPE.parts
const REQUIRED_PARTS = PARTS.filter((part) => part !== 'Verdict')
const HEADING = new RegExp(`^(?:#{1,4}[ \\t]+|\\*\\*)(${PARTS.join('|')})\\b`, 'gm')
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\S/
const MORE_LINE = /^[ \t]*(?:[-*+]|\d+[.)])?[ \t]*(?:\*\*)?and\s+[\d,.]+\s+more\b/i
const POINTER = new RegExp(SCOPE.pointer)
const NONE_LINE = new RegExp(`^[ \\t]*(?:[-*+][ \\t]+)?${SCOPE.none_word}\\b`)
/** The servers whose tools are Chain Insights tools: the plugin's server, or one a user named chain-insights. */
const SERVERS = ['plugin_chain-insights_chain-insights', 'chain-insights', 'chain_insights']

/** The Evidence bound: the setting when it is a whole number in its range, else its default. */
function evidenceMaxOf(env) {
  const bound = SCOPE.evidence_max
  const text = String((env && env[bound.env]) || '').trim()
  const value = /^\d+$/.test(text) ? Number(text) : NaN
  return Number.isInteger(value) && value >= bound.min && value <= bound.max ? value : bound.default
}

/** A host that set CIA_ANSWER_HINT=off has its own answer form: the hook checks no parts there. */
function formatChecksOn(env) {
  return String((env && env.CIA_ANSWER_HINT) || 'on').trim().toLowerCase() !== 'off'
}

/** The bare tool name of a Chain Insights MCP tool call, or null for any other tool. */
function chainInsightsTool(name) {
  const match = /^mcp__(.+)__([A-Za-z0-9_]+)$/.exec(String(name || ''))
  if (!match) return null
  return SERVERS.includes(match[1]) ? match[2] : null
}

/** True when a transcript entry is a prompt of the user: text, not a tool result. */
function isUserPrompt(entry) {
  if (!entry || entry.type !== 'user' || !entry.message) return false
  const content = entry.message.content
  if (typeof content === 'string') return true
  return Array.isArray(content) && content.some((block) => block && block.type === 'text')
}

/** The result.v2 reply in a tool result's text, or null. */
function replyOfResult(block) {
  const content = block && block.content
  const texts = typeof content === 'string' ? [content] : Array.isArray(content) ? content.filter((b) => b && b.type === 'text').map((b) => String(b.text)) : []
  for (const text of texts) {
    try {
      const parsed = JSON.parse(text)
      if (parsed && parsed.schema === 'chain-insights.result.v2') return parsed
    } catch {
      // a text block of words
    }
  }
  return null
}

/** The Chain Insights calls of the last turn, in order: the bare tool name and its reply (or null). */
function lastTurnReplies(transcriptPath) {
  let lines
  try {
    lines = fs.readFileSync(transcriptPath, 'utf8').split('\n')
  } catch {
    return []
  }
  const entries = []
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim()
    if (!line) continue
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (isUserPrompt(entry)) break
    entries.unshift(entry)
  }
  const calls = []
  const byId = new Map()
  for (const entry of entries) {
    const content = entry && entry.message && Array.isArray(entry.message.content) ? entry.message.content : []
    for (const block of content) {
      if (!block) continue
      if (entry.type === 'assistant' && block.type === 'tool_use') {
        const tool = chainInsightsTool(block.name)
        if (tool) {
          const call = { tool, reply: null }
          calls.push(call)
          if (block.id) byId.set(block.id, call)
        }
      } else if (entry.type === 'user' && block.type === 'tool_result' && byId.has(block.tool_use_id)) {
        byId.get(block.tool_use_id).reply = replyOfResult(block)
      }
    }
  }
  return calls
}

/** The same rule as reportsFindings in src/mcp/result/answer.ts. */
function reportsFindings(reply) {
  if (!reply || typeof reply !== 'object' || reply.schema !== 'chain-insights.result.v2') return false
  if (reply.error_detail !== null && reply.error_detail !== undefined) return false
  if (reply.found === true) return true
  const page = reply.page
  return reply.found === null && !!page && typeof page.returned === 'number' && page.returned > 0
}

/** The same rule as verdictOf in src/mcp/result/answer.ts: the word a risk tool gave, or null. */
function verdictOf(tool, reply) {
  if (!RISK_TOOLS.includes(tool) || !reportsFindings(reply) || !reply.body || typeof reply.body !== 'object') return null
  const word = reply.body.word
  if (!word || typeof word.value !== 'string' || SCOPE.no_words.includes(word.value)) return null
  return { word: word.value, set_by: typeof word.set_by === 'string' ? word.set_by : null }
}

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

function listItems(text) {
  return text.split('\n').filter((line) => LIST_ITEM.test(line) && !MORE_LINE.test(line)).length
}

/** The text of a part past its heading's own marks (`**`, `.`, `:`): empty when the part holds nothing. */
function contentOf(text) {
  return text.replace(/^[\s*.:\-—]+/, '').trim()
}

/** A question back to the user: no parts, and its last line asks. */
function isQuestionBack(answer, parts) {
  const lines = String(answer).split('\n').map((line) => line.trim()).filter(Boolean)
  return parts.length === 0 && lines.length > 0 && lines[lines.length - 1].endsWith('?')
}

/**
 * The problems of an answer to the format, each a code and what to fix, or an
 * empty list. `calls` are the turn's Chain Insights calls with their replies.
 * The full form is checked only when the last checked reply reported findings.
 */
function formatProblems(answer, calls, options) {
  const checked = (Array.isArray(calls) ? calls : []).filter((call) => call && CHECKED_TOOLS.includes(call.tool))
  if (checked.length === 0) return []
  const last = checked[checked.length - 1]
  const parts = partsOf(answer)
  if (!reportsFindings(last.reply) || isQuestionBack(answer, parts)) return []
  const evidenceMax = (options && options.evidenceMax) || SCOPE.evidence_max.default
  const names = parts.map((part) => part.name)
  const verdict = checked.reduce((word, call) => verdictOf(call.tool, call.reply) || word, null)
  const problems = []
  for (const name of verdict ? PARTS : REQUIRED_PARTS) {
    if (!names.includes(name)) problems.push(`part_missing: ${name}. Add a "${name}" heading (answer.v1: Summary, ${verdict ? 'Verdict, ' : ''}Evidence, Limits, Next actions).`)
  }
  for (const part of parts) {
    if (contentOf(part.text) === '') problems.push(`part_empty: ${part.name}. Write what it holds under the heading, or "${SCOPE.none_word}".`)
  }
  const order = names.filter((name, index) => names.indexOf(name) === index)
  const expected = PARTS.filter((name) => order.includes(name))
  if (order.join('|') !== expected.join('|')) problems.push(`part_order: the parts stand in the order ${expected.join(', ')}.`)
  const verdictPart = parts.find((part) => part.name === 'Verdict')
  if (verdictPart && !verdict) {
    problems.push('verdict_outside_risk: a Verdict states only the word a risk tool gave (aml_address_risk, aml_token_risk, aml_transaction_risk); no tool gave one here, so drop it and give the facts in Evidence.')
  } else if (verdictPart && verdict && !new RegExp(`\\b${verdict.word.replace(/[^A-Za-z0-9_]/g, '.')}\\b`, 'i').test(verdictPart.text)) {
    problems.push(`verdict_not_the_tools_word: the Verdict states the tool's word, "${verdict.word}", and who set it.`)
  }
  const evidence = parts.find((part) => part.name === 'Evidence')
  if (evidence && listItems(evidence.text) > evidenceMax) {
    problems.push(`evidence_over_bound: Evidence holds at most ${evidenceMax} items; keep the strongest and end with one line "and N more" with its resource or call.`)
  }
  if (evidence) {
    // Each item names where its fact stands: a result and its row, or a tool and the field it read.
    const lines = evidence.text.split('\n').filter((line) => line.trim() !== '' && line.trim().replace(/^[*.:\s]+/, '') !== '')
    const items = lines.filter((line) => LIST_ITEM.test(line))
    const unpointed = (items.length > 0 ? items : lines).filter((line) => !MORE_LINE.test(line) && !NONE_LINE.test(line.replace(/^[*.:\s]+/, '')) && !POINTER.test(line))
    if (unpointed.length > 0) {
      problems.push(`evidence_without_pointer: ${unpointed.length} Evidence item(s) name no pointer. End each with the result and its row ("cia://result/<id> row 3", "graph_query row 3") or, for a dedicated tool, the tool and the field it read ("aml_address_risk: body.reasons[0]").`)
    }
  }
  const next = parts.find((part) => part.name === 'Next actions')
  if (next && listItems(next.text) > SCOPE.next_actions_max) problems.push(`next_actions_over_3: Next actions holds at most ${SCOPE.next_actions_max} items, each naming a tool.`)
  return problems
}

module.exports = { CHECKED_TOOLS, RISK_TOOLS, SCOPE, evidenceMaxOf, formatChecksOn, formatProblems, lastTurnReplies, chainInsightsTool, reportsFindings, verdictOf }
