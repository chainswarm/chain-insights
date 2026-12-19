// The two graders of the answer format (answer.v1) and the cases that carry
// them. Shared by scripts/add-structure-graders.mjs (the written cases) and
// scripts/render-deposit-evals.mjs (the cases rendered from a dataset).
//
//   answer-structure  the four headings Summary, Evidence, Limits, Next
//                     actions, in this order, in the last message
//   evidence-bound    no Evidence part of 11 list items in a row; the line
//                     "and N more" is no item
//
// A case carries them when its answer follows an investigation tool: a
// tool-call case that calls one (or names one), or a pasted-answer case that
// names one or pastes a reply or a refusal. A plan, a question with no tool
// reply, and a case that only reports the task context carry none.

import { parse } from 'yaml'

const HEADING = '(?:#{1,4}[ \\t]+|\\*\\*)'

export const STRUCTURE_GRADERS = [
  {
    type: 'regex',
    name: 'answer-structure',
    target: 'last_message',
    flags: 'ms',
    pattern: `^${HEADING}Summary\\b.*^${HEADING}Evidence\\b.*^${HEADING}Limits\\b.*^${HEADING}Next actions\\b`,
    match: 'contains',
    weight: 1,
  },
  {
    type: 'regex',
    name: 'evidence-bound',
    target: 'last_message',
    flags: 'm',
    pattern: `^${HEADING}Evidence\\b[^\\n]*\\n(?:[ \\t]*\\n)*(?:[ \\t]*(?:[-*+]|\\d+[.)])[ \\t]+(?!(?:\\*\\*)?and\\s+[\\d,.]+\\s+more\\b)[^\\n]*\\n){11}`,
    match: 'not_contains',
    weight: 1,
  },
]

/** The investigation tools whose answer has the four parts: every one but the task context. */
export const ANSWERING_TOOLS = [
  'graph_query', 'graph_query_batch', 'meta_schema', 'meta_rules', 'meta_help', 'meta_network_capabilities',
  'meta_dex_lookup', 'meta_exchange_lookup', 'meta_token_lookup', 'aml_address_risk', 'aml_token_risk',
  'aml_transaction_risk', 'aml_exchange_deposit_check', 'aml_deployer_screen', 'trade_volume_origin',
  'trade_smart_flow', 'trade_token_smart_money', 'trade_wallet_record', 'trade_subnet_activity',
  'aml_top_counterparties', 'aml_bridge_top_wallets', 'dex_decode_transaction',
]

/** Words of a prompt that pastes a tool reply or a refusal without naming the tool. */
const PASTED_REPLY = /already answered|refused the query|result excerpt/i

function namesTool(text) {
  return ANSWERING_TOOLS.some((tool) => new RegExp(`(?:^|[^A-Za-z0-9_]|__)${tool}(?![A-Za-z0-9_])`).test(text))
}

/** Why a case carries the two graders, or null when it carries none. */
export function structureReason(caseText) {
  const data = parse(caseText)
  const tags = Array.isArray(data?.tags) ? data.tags : []
  const prompt = String(data?.execution?.prompt ?? '')
  const used = (Array.isArray(data?.graders) ? data.graders : []).filter((g) => g?.type === 'tool_used').map((g) => String(g.tool ?? ''))
  const named = namesTool(prompt) || used.some(namesTool)
  if (tags.includes('tool-call')) return named ? 'tool-call answer' : null
  if (tags.includes('pasted-answer')) return named ? 'pasted answer of a named tool' : PASTED_REPLY.test(prompt) ? 'pasted reply' : null
  return null
}

function quote(text) {
  return `'${String(text).replace(/'/g, "''")}'`
}

/** The grader lines in the block style of a written case, two spaces in: only the pattern is quoted. */
export function structureGraderLines() {
  return STRUCTURE_GRADERS.flatMap((grader) => {
    const [first, ...rest] = Object.entries(grader)
    return [`  - ${first[0]}: ${first[1]}`, ...rest.map(([key, value]) => `    ${key}: ${key === 'pattern' ? quote(value) : value}`)]
  })
}
