// The answer format rules of the Stop hook (answer.v1). The scope is read
// from answer-scope.json, written from src/mcp/result/answer.ts, so the
// hook, the hint, the skills and the eval graders hold one rule:
//
//   - Only an answer after one of the 12 checked tools (the investigation
//     tools that are not meta tools) is checked.
//   - The full form (Summary, Evidence, Limits, Next actions, each a heading
//     with something under it) is required only when the turn's last checked
//     reply reported findings. After an error, a refusal or nothing found, or
//     for a question back to the user, one or two plain sentences are right.
//   - A Verdict stands only when a risk tool gave a word, and states that word.
//   - At most CIA_ANSWER_EVIDENCE_MAX Evidence items (the same default), each
//     with a pointer in one of the written forms (scope.pointer), at most 3
//     next actions.
//   - A field name of the turn's replies stands only inside such a pointer,
//     however it is written (rules\_word, Rules_Word); inline code is words.
//     A closed fenced block, an argument name under Next actions and a name
//     the user wrote in the question are no finding: the server's rule says
//     "unless the user asks".
//   - A part starts only at a heading line of the fixed set (scope.heading).
//
// Pointers are not verified here: the hook cannot see the results the proxy
// keeps. Every function is pure apart from lastTurnReplies, which reads the
// transcript; none of them throws.
'use strict'
const fs = require('fs')
const SCOPE = require('./answer-scope.json')
const { partsOf, contentOf, itemsOf, isMoreLine, unpointedEvidence, fieldNamesInWords } = require('./answer-parse.cjs')

const CHECKED_TOOLS = SCOPE.checked_tools
const RISK_TOOLS = SCOPE.risk_tools
const PARTS = SCOPE.parts
const REQUIRED_PARTS = PARTS.filter((part) => part !== 'Verdict')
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

/** The text of a user prompt entry. */
function promptText(entry) {
  const content = entry.message.content
  if (typeof content === 'string') return content
  return content.filter((block) => block && block.type === 'text').map((block) => String(block.text)).join('\n')
}

/** The user's question of the last turn: the text of the last user prompt in the transcript, or ''. Never throws. */
function lastQuestion(transcriptPath) {
  let lines
  try {
    lines = fs.readFileSync(transcriptPath, 'utf8').split('\n')
  } catch {
    return ''
  }
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim()
    if (!line) continue
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (isUserPrompt(entry)) return promptText(entry)
  }
  return ''
}

function isReply(value) {
  return isObject(value) && (value.schema === 'chain-insights.result.v2' || value.schema === 'chain-insights.result.v3')
}

/** The tool reply in a tool result's text, or null. */
function replyOfResult(block) {
  const content = block && block.content
  const texts = typeof content === 'string' ? [content] : Array.isArray(content) ? content.filter((b) => b && b.type === 'text').map((b) => String(b.text)) : []
  for (const text of texts) {
    try {
      const parsed = JSON.parse(text)
      if (isReply(parsed)) return parsed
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
          const call = { tool, reply: null, arguments: isObject(block.input) ? block.input : {} }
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

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function at(value, path) {
  return path.reduce((node, key) => (isObject(node) ? node[key] : undefined), value)
}

/** Rows returned where the scope's findings rule counts them (scope.findings.rows). */
function returnsRows(value) {
  const rows = at(value, SCOPE.findings.rows)
  return typeof rows === 'number' && rows > 0
}

/**
 * The same rule as reportsFindings in src/mcp/result/answer.ts, read from the
 * scope (scope.findings): a batch counts the rows of its members that have no
 * error, never its top page, which counts members.
 */
function reportsFindings(reply) {
  if (!isReply(reply)) return false
  if (reply.error_detail !== null && reply.error_detail !== undefined) return false
  if (reply.found === true) return true
  if (reply.found !== null) return false
  const members = at(reply, SCOPE.findings.members)
  if (Array.isArray(members)) {
    return members.some((member) => isObject(member) && (member[SCOPE.findings.member_error] ?? null) === null && returnsRows(member))
  }
  return returnsRows(reply)
}

/** The same rule as verdictOf in src/mcp/result/answer.ts: the word a risk tool gave, or null. */
function verdictOf(tool, reply) {
  if (!RISK_TOOLS.includes(tool) || !reportsFindings(reply) || !reply.body || typeof reply.body !== 'object') return null
  const word = reply.body.word
  if (!word || typeof word.value !== 'string' || SCOPE.no_words.includes(word.value)) return null
  return { word: word.value, set_by: typeof word.set_by === 'string' ? word.set_by : null }
}

/**
 * The field names of the turn's replies: every key with an underscore, at any
 * depth, but the argument names of a call (`arguments`), which a next action
 * may name. Bounded, so a large reply costs little.
 */
function fieldNamesOf(replies) {
  const names = new Set()
  const stack = replies.filter(isObject)
  let seen = 0
  while (stack.length > 0 && seen < 20000) {
    const node = stack.pop()
    seen += 1
    if (Array.isArray(node)) {
      for (const child of node) if (typeof child === 'object' && child !== null) stack.push(child)
      continue
    }
    for (const [key, child] of Object.entries(node)) {
      if (key.includes('_')) names.add(key)
      if (key !== 'arguments' && typeof child === 'object' && child !== null) stack.push(child)
    }
  }
  return [...names]
}

/**
 * The argument names of the turn: the keys of each call's arguments, and of
 * every `arguments` object in the replies (a suggested next call). A next
 * action may name these; a result field it may not.
 */
function argumentNamesOf(calls) {
  const names = new Set()
  const stack = []
  for (const call of calls) {
    if (isObject(call.arguments)) for (const key of Object.keys(call.arguments)) names.add(key)
    if (isObject(call.reply)) stack.push(call.reply)
  }
  let seen = 0
  while (stack.length > 0 && seen < 20000) {
    const node = stack.pop()
    seen += 1
    for (const [key, child] of Object.entries(node)) {
      if (key === 'arguments' && isObject(child)) for (const name of Object.keys(child)) names.add(name)
      if (Array.isArray(child)) for (const item of child) if (isObject(item)) stack.push(item)
      if (isObject(child)) stack.push(child)
    }
  }
  return [...names]
}

function listItems(text) {
  return itemsOf(text).filter((line) => !isMoreLine(line)).length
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
    problems.push('verdict_outside_risk: a Verdict states only the word a risk tool gave (aml_address_risk, aml_evm_token_risk, aml_transaction_risk); no tool gave one here, so drop it and give the facts in Evidence.')
  } else if (verdictPart && verdict && !new RegExp(`\\b${verdict.word.replace(/[^A-Za-z0-9_]/g, '.')}\\b`, 'i').test(verdictPart.text)) {
    problems.push(`verdict_not_the_tools_word: the Verdict states the tool's word, "${verdict.word}", and who set it.`)
  }
  const evidence = parts.find((part) => part.name === 'Evidence')
  if (evidence && listItems(evidence.text) > evidenceMax) {
    problems.push(`evidence_over_bound: Evidence holds at most ${evidenceMax} items; keep the strongest and end with one line "and N more" with its resource or call.`)
  }
  if (evidence) {
    // Each item starts with its pointer: one backticked token right after the bullet, never one found mid-line.
    const unpointed = unpointedEvidence(evidence.text)
    if (unpointed.length > 0) {
      problems.push(`evidence_without_pointer: ${unpointed.length} Evidence item(s) do not start with a pointer. Start each item, right after the bullet, with one token in backticks: \`cia://result/<id> row 3\`, \`graph_query row 3\`, or for a dedicated tool the tool and the field it read, \`aml_address_risk: body.reasons[0]\`.`)
    }
  }
  // A field name stands only inside an Evidence pointer: escaped (rules\_word) or in any case (Rules_Word) it is the same name.
  const named = fieldNamesInWords(answer, fieldNamesOf(checked.map((call) => call.reply)), {
    question: options && options.question,
    argumentNames: argumentNamesOf(checked),
  })
  if (named.length > 0) {
    problems.push(`field_name_in_words: ${named.join(', ')}. A field name stands only inside the pointer that starts an Evidence item; say what it means in plain words everywhere else.`)
  }
  const next = parts.find((part) => part.name === 'Next actions')
  if (next && listItems(next.text) > SCOPE.next_actions_max) problems.push(`next_actions_over_3: Next actions holds at most ${SCOPE.next_actions_max} items, each naming a tool.`)
  return problems
}

module.exports = { CHECKED_TOOLS, RISK_TOOLS, SCOPE, evidenceMaxOf, formatChecksOn, formatProblems, lastQuestion, lastTurnReplies, chainInsightsTool, reportsFindings, verdictOf }
