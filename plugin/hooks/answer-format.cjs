// The answer format rules of the Stop hook (answer.v1): after one of the 15
// Chain Insights investigation tools that are not meta tools, an answer holds
// Summary, Evidence, Limits and Next actions as headings, in this order, with
// a Verdict second only after one of the three risk tools. The tool lists
// match src/mcp/result/answer.ts (a test holds them equal).
//
// Every function here is pure apart from lastTurnTools, which reads the
// transcript; none of them throws.
'use strict'
const fs = require('fs')

/** The investigation tools that are not meta tools: an answer after one of them is checked. */
const CHECKED_TOOLS = [
  'graph_query',
  'graph_query_batch',
  'aml_address_risk',
  'aml_token_risk',
  'aml_transaction_risk',
  'aml_exchange_deposit_check',
  'aml_deployer_screen',
  'trade_volume_origin',
  'trade_smart_flow',
  'trade_token_smart_money',
  'trade_wallet_record',
  'trade_subnet_activity',
  'aml_top_counterparties',
  'aml_bridge_top_wallets',
  'dex_decode_transaction',
]

/** The tools whose answer has a Verdict. */
const RISK_TOOLS = ['aml_address_risk', 'aml_token_risk', 'aml_transaction_risk']

const PARTS = ['Summary', 'Evidence', 'Limits', 'Next actions']
const VERDICT_WORDS = ['critical', 'high', 'medium', 'low', 'safe', 'clean', 'scam']
const HEADING = /^(?:#{1,4}[ \t]+|\*\*)(Summary|Verdict|Evidence|Limits|Next actions)\b/gm
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\S/
const MORE_LINE = /^[ \t]*(?:[-*+]|\d+[.)])?[ \t]*(?:\*\*)?and\s+[\d,.]+\s+more\b/i
const EVIDENCE_MAX_DEFAULT = 10

/** The Evidence bound: CIA_ANSWER_EVIDENCE_MAX when it is a whole number from 1 to 50, else 10. */
function evidenceMaxOf(env) {
  const text = String((env && env.CIA_ANSWER_EVIDENCE_MAX) || '').trim()
  const value = /^\d+$/.test(text) ? Number(text) : NaN
  return Number.isInteger(value) && value >= 1 && value <= 50 ? value : EVIDENCE_MAX_DEFAULT
}

/** A host that set CIA_ANSWER_HINT=off has its own answer form: the hook checks no parts there. */
function formatChecksOn(env) {
  return String((env && env.CIA_ANSWER_HINT) || 'on').trim().toLowerCase() !== 'off'
}

/** The bare tool name of a Chain Insights MCP tool call, or null for any other tool. */
function chainInsightsTool(name) {
  const match = /^mcp__(.+)__([A-Za-z0-9_]+)$/.exec(String(name || ''))
  if (!match) return null
  return /chain[-_]insights/i.test(match[1]) ? match[2] : null
}

/** True when a transcript entry is a prompt of the user: text, not a tool result. */
function isUserPrompt(entry) {
  if (!entry || entry.type !== 'user' || !entry.message) return false
  const content = entry.message.content
  if (typeof content === 'string') return true
  return Array.isArray(content) && content.some((block) => block && block.type === 'text')
}

/** The Chain Insights tools the last turn of a transcript (JSONL) called, by bare name. */
function lastTurnTools(transcriptPath) {
  let lines
  try {
    lines = fs.readFileSync(transcriptPath, 'utf8').split('\n')
  } catch {
    return []
  }
  const tools = []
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
    const content = entry && entry.type === 'assistant' && entry.message && Array.isArray(entry.message.content) ? entry.message.content : []
    for (const block of content) {
      const tool = block && block.type === 'tool_use' ? chainInsightsTool(block.name) : null
      if (tool) tools.push(tool)
    }
  }
  return tools
}

/** The parts of an answer: each heading in order, with the text under it. */
function partsOf(answer) {
  const found = []
  for (const match of String(answer).matchAll(HEADING)) found.push({ name: match[1], start: match.index, headingEnd: match.index + match[0].length })
  return found.map((part, index) => {
    const end = index + 1 < found.length ? found[index + 1].start : String(answer).length
    return { name: part.name, text: String(answer).slice(part.headingEnd, end) }
  })
}

function listItems(text) {
  return text.split('\n').filter((line) => LIST_ITEM.test(line) && !MORE_LINE.test(line)).length
}

/** The first word of a Summary, past the heading's own marks (`**`, `.`, `:`). */
function firstWord(text) {
  const words = text.replace(/^[\s*.:\-—]+/, '').match(/[A-Za-z]+/)
  return words ? words[0].toLowerCase() : ''
}

/**
 * The problems of an answer to the format, each a code and what to fix, or an
 * empty list. `tools` are the Chain Insights tools the turn called. Nothing is
 * checked when the turn called none of the 15 checked tools.
 */
function formatProblems(answer, tools, options) {
  const called = Array.isArray(tools) ? tools : []
  if (!called.some((tool) => CHECKED_TOOLS.includes(tool))) return []
  const evidenceMax = (options && options.evidenceMax) || EVIDENCE_MAX_DEFAULT
  const parts = partsOf(answer)
  const names = parts.map((part) => part.name)
  const problems = []
  for (const name of PARTS) {
    if (!names.includes(name)) problems.push(`part_missing: ${name}. Add a "${name}" heading (answer.v1: Summary, Evidence, Limits, Next actions).`)
  }
  const order = names.filter((name, index) => names.indexOf(name) === index)
  const expected = ['Summary', 'Verdict', 'Evidence', 'Limits', 'Next actions'].filter((name) => order.includes(name))
  if (order.join('|') !== expected.join('|')) problems.push(`part_order: the parts stand in the order ${expected.join(', ')}.`)
  if (names.includes('Verdict') && !called.some((tool) => RISK_TOOLS.includes(tool))) {
    problems.push('verdict_outside_risk: a Verdict follows only aml_address_risk, aml_token_risk or aml_transaction_risk; drop it and give the facts in Evidence.')
  }
  const evidence = parts.find((part) => part.name === 'Evidence')
  if (evidence && listItems(evidence.text) > evidenceMax) {
    problems.push(`evidence_over_bound: Evidence holds at most ${evidenceMax} items; keep the strongest and end with one line "and N more" with its resource or call.`)
  }
  const next = parts.find((part) => part.name === 'Next actions')
  if (next && listItems(next.text) > 3) problems.push('next_actions_over_3: Next actions holds at most 3 items, each naming a tool.')
  const summary = parts.find((part) => part.name === 'Summary')
  if (summary && VERDICT_WORDS.includes(firstWord(summary.text))) {
    problems.push(`summary_opens_with_verdict: open the Summary with the subject and what was found, never with "${firstWord(summary.text)}".`)
  }
  return problems
}

module.exports = { CHECKED_TOOLS, RISK_TOOLS, evidenceMaxOf, formatChecksOn, formatProblems, lastTurnTools, chainInsightsTool }
