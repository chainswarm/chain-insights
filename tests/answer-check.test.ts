// The Stop hook's answer format checks (plugin/hooks/answer-format.cjs). One
// scope with the hint, the skills and the graders: after one of the 15 checked
// tools, the full form only when the turn's last checked reply reported
// findings; a short answer after an error, a refusal or nothing found, and for
// a question back. A Verdict states only the word a risk tool gave. The hook
// sends an answer back at most once, never checks a turn of meta tools only,
// does nothing for a host with its own answer form, and a fault of the hook
// never loses the answer.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CHECKED_TOOLS, EVIDENCE_MAX_DEFAULT, RISK_TOOLS, SHORT_ANSWER_SENTENCE, answerScopeText, reportsFindings, verdictOf, withAnswerFormat } from '../src/mcp/result/answer.js'
import { keepGraphDraft, readGraphReply, settleGraphReply } from '../src/mcp/result/graph-wrap.js'
import { fitRecording, rawRecordings } from './helpers/recorded-replies.js'

type Reply = Record<string, unknown>
type Call = { tool: string; reply: Reply | null; arguments?: Record<string, unknown> }
const require = createRequire(import.meta.url)
const parse = require('../plugin/hooks/answer-parse.cjs') as {
  partsOf: (answer: string) => Array<{ name: string; text: string }>
  contentOf: (text: string) => string
  headingOf: (names: string[]) => string
  fieldNameSource: (name: string) => string
}
const format = require('../plugin/hooks/answer-format.cjs') as {
  SCOPE: { parts: string[]; heading: string; evidence_heading: string }
  CHECKED_TOOLS: string[]
  RISK_TOOLS: string[]
  formatProblems: (answer: string, calls: Call[], options?: { evidenceMax?: number; question?: string }) => string[]
  lastTurnReplies: (path: string) => Call[]
  lastQuestion: (path: string) => string
  evidenceMaxOf: (env: Record<string, string | undefined>) => number
  reportsFindings: (reply: unknown) => boolean
  verdictOf: (tool: string, reply: unknown) => { word: string; set_by: string | null } | null
}
const root = join(import.meta.dirname, '..')
const HOOK = join(root, 'plugin', 'hooks', 'answer-check.cjs')
const MCP = 'mcp__plugin_chain-insights_chain-insights__'
const ADDRESS = '0xd4a91e5023406903aff83225186e1d1ed18ca587'

/** A result.v2 reply as the proxy sends it, cut to what the hook reads. */
function v2(tool: string, found: boolean | null, extra: Reply = {}): Reply {
  return { schema: 'chain-insights.result.v2', tool, found, error_detail: null, page: { returned: 0 }, body: {}, ...extra }
}
const FOUND = v2('graph_query', null, { page: { returned: 3 } })
const NOTHING = v2('graph_query', null, { page: { returned: 0 } })
const REFUSED = { ...v2('graph_query', null), error_detail: { code: 'anchor_missing', rule: 'anchor', class: 'refused', fix: 'Name a token.', example: '' }, body: null }
const RISK_HIGH = v2('aml_address_risk', true, { body: { word: { scale: 'risk', value: 'high', set_by: 'rules' } } })
const RISK_UNSCORED = v2('aml_address_risk', true, { body: { word: { scale: 'risk', value: 'none', set_by: null } } })

/** A transcript of one turn: the user's prompt, the calls with their replies, the answer. */
function transcript(calls: Array<{ name: string; reply?: Reply | string; input?: Record<string, unknown> }>, answer = 'x'): string {
  const path = join(mkdtempSync(join(tmpdir(), 'cia-format-')), 'session.jsonl')
  const lines: unknown[] = [
    { type: 'user', message: { content: [{ type: 'text', text: 'an earlier question' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'old', name: `${MCP}aml_evm_token_risk`, input: {} }] } },
    { type: 'user', message: { content: [{ type: 'text', text: `Who is ${ADDRESS}?` }] } },
  ]
  calls.forEach((call, index) => {
    lines.push({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `t${index}`, name: call.name, input: call.input ?? {} }] } })
    const text = typeof call.reply === 'string' ? call.reply : JSON.stringify(call.reply ?? { words: 'a text' }, null, 2)
    lines.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `t${index}`, content: [{ type: 'text', text }] }] } })
  })
  lines.push({ type: 'assistant', message: { content: [{ type: 'text', text: answer }] } })
  writeFileSync(path, lines.map((line) => JSON.stringify(line)).join('\n') + '\n')
  return path
}

function answer(parts: { summary?: string; verdict?: string; evidence?: number; limits?: boolean | string; next?: number; order?: string[] } = {}): string {
  const sections: Record<string, string> = {
    Summary: `## Summary\n${parts.summary ?? `${ADDRESS} received tokens worth about 183 USD from 3 senders.`}`,
    Verdict: `## Verdict\n${parts.verdict ?? 'high, set by the rules'}`,
    Evidence: `## Evidence\n${Array.from({ length: parts.evidence ?? 2 }, (_, index) => `- \`cia://result/AbCdEfGhIjKlMnOp row ${index + 1}\` Fact ${index + 1} (proven).`).join('\n')}`,
    Limits: `## Limits\n${typeof parts.limits === 'string' ? parts.limits : '- receivers were not read'}`,
    'Next actions': `## Next actions\n${Array.from({ length: parts.next ?? 1 }, (_, index) => `- aml_address_risk on lead ${index + 1}`).join('\n')}`,
  }
  const order = parts.order ?? ['Summary', ...(parts.verdict === undefined ? [] : ['Verdict']), 'Evidence', ...(parts.limits === false ? [] : ['Limits']), 'Next actions']
  return order.map((name) => sections[name]).join('\n\n')
}

const after = (reply: Reply, tool = 'graph_query'): Call[] => [{ tool, reply }]

function runHook(input: Record<string, unknown>, env: Record<string, string> = {}): { stdout: string; status: number | null } {
  const result = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), env: { PATH: process.env.PATH ?? '', ...env }, encoding: 'utf8' })
  return { stdout: result.stdout, status: result.status }
}

describe('one scope: the hook reads the scope the proxy writes', () => {
  it('the scope file is the one answer.ts writes, and the hook holds its 12 checked tools and 3 risk tools', () => {
    expect(readFileSync(join(root, 'plugin', 'hooks', 'answer-scope.json'), 'utf8')).toBe(answerScopeText())
    expect(format.CHECKED_TOOLS).toEqual([...CHECKED_TOOLS])
    expect(format.CHECKED_TOOLS).toHaveLength(12)
    expect(format.CHECKED_TOOLS.some((tool) => tool.startsWith('meta_'))).toBe(false)
    expect(format.RISK_TOOLS).toEqual([...RISK_TOOLS])
  })

  it('the hook and the proxy agree on findings and on the word of every recorded reply', () => {
    let checked = 0
    for (const rec of rawRecordings()) {
      const fit = fitRecording(rec)
      if (!fit.ok) continue
      checked += 1
      expect(format.reportsFindings(fit.reply), rec.file).toBe(reportsFindings(fit.reply))
      expect(format.verdictOf(rec.tool, fit.reply), rec.file).toEqual(verdictOf(rec.tool, fit.reply))
    }
    expect(checked).toBeGreaterThan(70)
  }, 60_000)

  it('the Evidence bound: the same variable and default as the proxy, lowered never raised', () => {
    expect(format.evidenceMaxOf({})).toBe(EVIDENCE_MAX_DEFAULT)
    expect(format.evidenceMaxOf({ CIA_ANSWER_EVIDENCE_MAX: '4' })).toBe(4)
    expect(format.evidenceMaxOf({ CIA_ANSWER_EVIDENCE_MAX: '20' })).toBe(EVIDENCE_MAX_DEFAULT)
    expect(format.evidenceMaxOf({ CIA_ANSWER_EVIDENCE_MAX: 'lots' })).toBe(EVIDENCE_MAX_DEFAULT)
  })
})

describe('the full form, after a reply that reports findings', () => {
  it('passes a complete answer, with **bold** headings too, and a Verdict that states the tool\'s word', () => {
    expect(format.formatProblems(answer(), after(FOUND))).toEqual([])
    expect(format.formatProblems(answer({ verdict: 'high, set by the rules' }), after(RISK_HIGH, 'aml_address_risk'))).toEqual([])
    const bold = '**Summary** One sentence.\n\n**Evidence**\n- `graph_query row 1` a fact (proven).\n\n**Limits** None.\n\n**Next actions** None.'
    expect(format.formatProblems(bold, after(FOUND))).toEqual([])
    // A dedicated tool's item names the tool and the field it read; "None" stands for no item.
    const dedicated = answer({ verdict: 'high, set by the rules' }).replace(/`cia:\/\/result\/AbCdEfGhIjKlMnOp row \d`/g, '`aml_address_risk: body.reasons[0]`')
    expect(format.formatProblems(dedicated, after(RISK_HIGH, 'aml_address_risk'))).toEqual([])
    // The whole pointer in backticks, as the skill writes it, may name a top-level field (the third real run).
    const whole = answer({ verdict: 'high, set by the rules' }).replace(/`cia:\/\/result\/AbCdEfGhIjKlMnOp row \d`/g, '`aml_address_risk: exposure`')
    expect(format.formatProblems(whole, after(RISK_HIGH, 'aml_address_risk'))).toEqual([])
    expect(format.formatProblems(answer({ evidence: 0 }).replace('## Evidence\n', '## Evidence\nNone.'), after(FOUND))).toEqual([])
  })

  it.each<[string, string, Call[], string]>([
    ['a missing part', answer({ limits: false }), after(FOUND), 'part_missing: Limits'],
    ['a part with nothing under it', answer({ limits: '' }), after(FOUND), 'part_empty: Limits'],
    ['bold headings with nothing under them', '**Summary**\n\n**Evidence**\n\n**Limits**\n\n**Next actions**\n', after(FOUND), 'part_empty: Summary'],
    ['parts out of order', answer({ order: ['Summary', 'Limits', 'Evidence', 'Next actions'] }), after(FOUND), 'part_order'],
    ['a Verdict after a graph search', answer({ verdict: 'high' }), after(FOUND), 'verdict_outside_risk'],
    ['a Verdict when the risk tool gave no word', answer({ verdict: 'low' }), after(RISK_UNSCORED, 'aml_address_risk'), 'verdict_outside_risk'],
    ['a Verdict on an unscored address: unscored is no word', answer({ verdict: 'None, unscored' }), after(v2('aml_address_risk', true, { body: { word: { scale: 'risk', value: 'unscored', set_by: 'none' } } }), 'aml_address_risk'), 'verdict_outside_risk'],
    ['a Verdict that is not the tool\'s word', answer({ verdict: 'low, my view' }), after(RISK_HIGH, 'aml_address_risk'), 'verdict_not_the_tools_word'],
    ['no Verdict when the tool gave a word', answer(), after(RISK_HIGH, 'aml_address_risk'), 'part_missing: Verdict'],
    ['a Verdict after the Evidence', answer({ verdict: 'high', order: ['Summary', 'Evidence', 'Verdict', 'Limits', 'Next actions'] }), after(RISK_HIGH, 'aml_address_risk'), 'part_order'],
    ['11 Evidence items', answer({ evidence: 11 }), after(FOUND), 'evidence_over_bound'],
    ['4 next actions', answer({ next: 4 }), after(FOUND), 'next_actions_over_3'],
    ['an Evidence item in prose, with no pointer', answer().replace('`cia://result/AbCdEfGhIjKlMnOp row 1`', 'the label says so'), after(FOUND), 'evidence_without_pointer'],
    ['a dedicated tool named with no field', answer().replace('`cia://result/AbCdEfGhIjKlMnOp row 1`', '`aml_address_risk`'), after(FOUND), 'evidence_without_pointer'],
    ['a bare tool and a bare word, no backticks', answer().replace('`cia://result/AbCdEfGhIjKlMnOp row 1`', 'aml_address_risk: model'), after(FOUND), 'evidence_without_pointer'],
    ['a pointer at the end of the item, not after the bullet', answer().replace('- `cia://result/AbCdEfGhIjKlMnOp row 1` Fact 1 (proven).', '- Fact 1 (proven). `cia://result/AbCdEfGhIjKlMnOp row 1`'), after(FOUND), 'evidence_without_pointer'],
    ['a sentence inside the backticks', answer().replace('`cia://result/AbCdEfGhIjKlMnOp row 1`', '`aml_address_risk: the rules_word field says low`'), after(FOUND), 'evidence_without_pointer'],
  ])('names %s', (_name, text, calls, code) => {
    expect(format.formatProblems(text, calls).join(' ')).toContain(code)
  })

  it('takes 10 items and the line for the rest, and the lower bound a deployment sets', () => {
    const withMore = answer({ evidence: 10 }).replace('## Limits', '- and 9,990 more: cia://result/AbCdEfGhIjKlMnOp\n\n## Limits')
    expect(format.formatProblems(withMore, after(FOUND))).toEqual([])
    expect(format.formatProblems(answer({ evidence: 5 }), after(FOUND), { evidenceMax: 4 }).join(' ')).toContain('at most 4 items')
  })

  it('looks for a verdict word only in the Verdict: "Low liquidity …" opens a Summary freely', () => {
    expect(format.formatProblems(answer({ summary: `Low liquidity pool ${ADDRESS}: 3 senders in a week.` }), after(FOUND))).toEqual([])
    expect(format.formatProblems(answer({ summary: 'High volume, from one sender.', verdict: 'high, set by the rules' }), after(RISK_HIGH, 'aml_address_risk'))).toEqual([])
  })
})

describe('the worked example the address-risk skill shows', () => {
  const skill = readFileSync(join(root, 'skills', 'chain-insights-address-risk', 'SKILL.md'), 'utf8')
  const example = /A worked example[\s\S]*?```markdown\n([\s\S]*?)```/.exec(skill)?.[1] ?? ''

  it('passes the hook, the answer-structure grader and the plain-language guard', async () => {
    expect(example).toContain('**Evidence.**')
    // A pointer names the tool, never the skill: the second real run wrote `chain-insights-address-risk: identity`.
    expect(skill).toContain("never this skill's name")
    // The headings agree with the Verdict rule: four, and the Verdict only with a risk word.
    expect(skill).not.toMatch(/five headings|exactly these five/)
    // No field name in brackets after a sentence: the unscored-exchange runs wrote "(`exposure.with_risk` is empty)".
    expect(skill.replace(/\s+/g, ' ')).toContain('never one in brackets after it')
    expect(skill).toContain('Limits and Next actions, and the Verdict second, after the Summary, only\nwhen the tool gave a risk word')
    expect(format.formatProblems(example.replaceAll('aml_address_risk:', 'chain-insights-address-risk:'), after(v2('aml_address_risk', true, { body: { word: { scale: 'risk', value: 'high', set_by: 'both' } } }), 'aml_address_risk')).join(' ')).toContain('evidence_without_pointer')
    expect(format.formatProblems(example, after(v2('aml_address_risk', true, { body: { word: { scale: 'risk', value: 'high', set_by: 'both' } } }), 'aml_address_risk'))).toEqual([])
    const { answerStructureGrader } = await import('../scripts/structure-graders.mjs')
    const grader = answerStructureGrader()
    expect(new RegExp(grader.pattern, grader.flags).test(example)).toBe(true)
    const { outsidePointers } = await import('../scripts/claim-graders.mjs')
    expect(new RegExp(outsidePointers('rules_word|model_word|counterparties_read|with_risk|exchange_hot_wallet'), 'm').test(example)).toBe(false)
  })
})

describe.each([
  ['chain-insights-token-risk', 'aml_evm_token_risk', 'high'],
  ['chain-insights-transaction-risk', 'aml_transaction_risk', 'low'],
])('the worked example the %s skill shows', (name, tool, word) => {
  it('passes the hook and the answer-structure grader, its pointers naming the tool', async () => {
    const skill = readFileSync(join(root, 'skills', name, 'SKILL.md'), 'utf8')
    const example = /A worked example[\s\S]*?```markdown\n([\s\S]*?)```/.exec(skill)?.[1] ?? ''
    expect(example).toContain('**Evidence.**')
    expect(example).toContain(`- \`${tool}: `)
    expect(format.formatProblems(example, after(v2(tool, true, { body: { word: { scale: 'risk', value: word, set_by: 'model' } } }), tool))).toEqual([])
    const { answerStructureGrader } = await import('../scripts/structure-graders.mjs')
    const grader = answerStructureGrader()
    expect(new RegExp(grader.pattern, grader.flags).test(example)).toBe(true)
  })
})

describe('no padding: a short answer after no findings, or a question back', () => {
  const short = `The graph holds no token at ${ADDRESS}. Check the contract and send it again.`

  it.each<[string, Call[]]>([
    ['an error or a refusal', after(REFUSED)],
    ['found false', after(v2('aml_exchange_deposit_check', false), 'aml_exchange_deposit_check')],
    ['a graph read with no rows', after(NOTHING)],
    ['a reply the hook cannot read', [{ tool: 'graph_query', reply: null }]],
    ['findings first, then a refusal last', [{ tool: 'graph_query', reply: FOUND }, { tool: 'graph_query', reply: REFUSED }]],
  ])('passes a short answer after %s', (_name, calls) => {
    expect(format.formatProblems(short, calls)).toEqual([])
  })

  it('passes a question back to the user after findings', () => {
    expect(format.formatProblems(`I found 2 addresses named ${ADDRESS}. Which network do you mean?`, after(FOUND))).toEqual([])
  })

  it('still asks for the full form when the last checked reply reports findings', () => {
    expect(format.formatProblems(short, [{ tool: 'graph_query', reply: REFUSED }, { tool: 'graph_query', reply: FOUND }]).join(' ')).toContain('part_missing: Summary')
  })

  it('checks nothing after meta tools only, or after no Chain Insights tool', () => {
    expect(format.formatProblems(short, [{ tool: 'meta_help', reply: FOUND }])).toEqual([])
    expect(format.formatProblems(short, [])).toEqual([])
  })
})

describe('field names: only inside an Evidence pointer, however they are written', () => {
  // An address-risk reply whose body holds the fields the reviewer's answers named.
  const RISK = v2('aml_address_risk', true, {
    body: { word: { scale: 'risk', value: 'low', set_by: 'rules' }, risk: { rules_word: 'low', model_word: 'low' }, exposure: { counterparties_read: true } },
  })
  const withEvidence = (item: string, limits = '- None.') =>
    `## Summary\n${ADDRESS} sent dust to 4 wallets.\n\n## Verdict\nlow, set by the rules\n\n## Evidence\n- \`aml_address_risk: risk.rules_word\` The rules gave low (proven).\n${item}\n\n## Limits\n${limits}\n\n## Next actions\nNone.`
  const calls = after(RISK, 'aml_address_risk')

  it('passes a field name inside the pointer that starts an Evidence item', () => {
    expect(format.formatProblems(withEvidence('- `aml_address_risk: risk.model_word` The model gave low (predicted).'), calls)).toEqual([])
  })

  it.each([
    ['a Markdown-escaped underscore', '- `aml_address_risk: risk.word` The rules\\_word is low (proven).', 'rules_word'],
    ['a capitalised name', '- `aml_address_risk: risk.word` Rules_Word says low (proven).', 'rules_word'],
    ['a capitalised, escaped name', '- `aml_address_risk: risk.word` MODEL\\_WORD says low (predicted).', 'model_word'],
  ])('names %s in an item\'s words', (_name, item, field) => {
    expect(format.formatProblems(withEvidence(item), calls).join(' ')).toContain(`field_name_in_words: ${field}`)
  })

  it('a bold line such as **Evidence notes** inside Limits opens no part, so a pointer there is words', async () => {
    const pointerLike = withEvidence('- `aml_address_risk: risk.model_word` The model gave low (predicted).', '- None of the parts was cut.\n\n**Evidence notes**\n- `aml_address_risk: counterparties_read` all read')
    expect(parse.partsOf(pointerLike).map((part) => part.name)).toEqual(['Summary', 'Verdict', 'Evidence', 'Limits', 'Next actions'])
    // The plain-language grader refuses the backticked name there; the hook leaves code to it.
    const { LITERAL_GRADERS, fieldWords, outsidePointers } = await import('../scripts/claim-graders.mjs')
    const plain = LITERAL_GRADERS.find((entry: { name: string }) => entry.name === 'plain-language') as { words: string }
    expect(new RegExp(outsidePointers(fieldWords(plain.words)), 'm').test(pointerLike)).toBe(true)
    const inWords = withEvidence('- `aml_address_risk: risk.model_word` The model gave low (predicted).', '- None of the parts was cut.\n\n**Evidence notes**\n- counterparties_read: all read')
    expect(format.formatProblems(inWords, calls).join(' ')).toContain('field_name_in_words: counterparties_read')
  })

  describe('what the user asked for is no finding', () => {
    const TX = v2('aml_transaction_risk', true, { body: { word: { scale: 'risk', value: 'low', set_by: 'rules' }, tx_hash: '0x1', block_height: 7, last_seen_timestamp: 1 } })
    // The turn's call, with its arguments as the transcript holds them.
    const txCalls: Call[] = [{ tool: 'aml_transaction_risk', reply: TX, arguments: { network: 'robinhood', tx_hash: '0x1' } }]
    const full = (summary: string, next = 'None.') =>
      `## Summary\n${summary}\n\n## Verdict\nlow, set by the rules\n\n## Evidence\n- \`aml_transaction_risk: body.word\` The rules gave low (proven).\n\n## Limits\nNone.\n\n## Next actions\n${next}`

    it('passes a query the user asked to see, in a fenced code block', () => {
      const text = full('Here is the query you asked for:\n\n```\nUSE chain MATCH (t:Transaction {tx_hash: $tx}) RETURN t.block_height\n```')
      expect(format.formatProblems(text, txCalls)).toEqual([])
    })

    it('sends back a field name in inline code: backticks are words, as the graders read them', () => {
      expect(format.formatProblems(full('The `block_height` is 7.'), txCalls).join(' ')).toContain('field_name_in_words: block_height')
    })

    it('a fence that never closes exempts nothing after it', () => {
      expect(format.formatProblems(full('Here is the query:\n\n```\nUSE chain MATCH (t) RETURN t\n\nIts block_height is 7.'), txCalls).join(' ')).toContain('field_name_in_words: block_height')
    })

    it('passes a field the user asked about by name, in any spelling', () => {
      const question = 'What does last_seen_timestamp say for this transaction?'
      expect(format.formatProblems(full('Its last_seen_timestamp is 2026-12-01 10:00 UTC.'), txCalls, { question })).toEqual([])
      expect(format.formatProblems(full('Its Last\\_Seen\\_Timestamp is 2026-12-01 10:00 UTC.'), txCalls, { question })).toEqual([])
      // Without the question, the same answer is sent back.
      expect(format.formatProblems(full('Its last_seen_timestamp is 2026-12-01 10:00 UTC.'), txCalls).join(' ')).toContain('field_name_in_words: last_seen_timestamp')
    })

    it('passes a next step that names an argument of a call', () => {
      expect(format.formatProblems(full('The transaction is low risk.', '- aml_transaction_risk with tx_hash 0x2 for the next payment'), txCalls)).toEqual([])
    })

    it('sends back result fields under Next actions: only argument names are exempt there', () => {
      expect(format.formatProblems(full('The transaction is low risk.', '- aml_transaction_risk with block_height=7, last_seen_timestamp=1'), txCalls).join(' ')).toContain('field_name_in_words: block_height, last_seen_timestamp')
    })

    it('still sends back a field name in the Summary\'s words', () => {
      expect(format.formatProblems(full('Its block_height is 7.'), txCalls).join(' ')).toContain('field_name_in_words: block_height')
    })

    it('reads the arguments of each call of the turn from the transcript', () => {
      const path = transcript([{ name: `${MCP}aml_transaction_risk`, reply: TX, input: { network: 'robinhood', tx_hash: '0x1' } }])
      expect(format.lastTurnReplies(path)[0]).toMatchObject({ tool: 'aml_transaction_risk', arguments: { tx_hash: '0x1' } })
    })

    it('reads the user\'s question of the last turn from the transcript', () => {
      const path = transcript([{ name: `${MCP}aml_transaction_risk`, reply: TX }])
      expect(format.lastQuestion(path)).toBe(`Who is ${ADDRESS}?`)
      expect(format.lastQuestion('/nonexistent/transcript.jsonl')).toBe('')
    })
  })

  it.each([
    ['## Evidence', 'Evidence'],
    ['### Limits:', 'Limits'],
    ['**Evidence**', 'Evidence'],
    ['**Summary.** One line.', 'Summary'],
    ['**Next actions**: None.', 'Next actions'],
    ['## Evidence (2 items)', 'Evidence'],
    ['## **Evidence**', 'Evidence'],
    ['##### Evidence', 'Evidence'],
    ['###### Limits', 'Limits'],
    ['## Next Actions', 'Next actions'],
    ['**EVIDENCE**', 'Evidence'],
    ['## Summary: the address in one line', 'Summary'],
    ['## Evidence — 3 facts', 'Evidence'],
    ['**Evidence (2 items).**', 'Evidence'],
  ])('reads the heading line %s', (line, name) => {
    expect(parse.partsOf(`${line}\nx`).map((part) => part.name)).toEqual([name])
  })

  it.each([
    ['## Limits: None', 'Limits', 'None'],
    ['## Summary: the address took 3 deposits', 'Summary', 'the address took 3 deposits'],
    ['## Evidence — 3 facts', 'Evidence', '3 facts'],
    ['## Evidence (2 items)', 'Evidence', ''],
  ])('keeps the note after a heading as its content: %s', (line, name, content) => {
    const parts = parse.partsOf(`${line}\n`)
    expect(parts.map((part) => part.name)).toEqual([name])
    expect(parse.contentOf(parts[0]!.text)).toBe(content)
  })

  it('a note after the heading is content: the hook and the structure grader both pass ## Limits: None', async () => {
    const text = `## Summary: ${ADDRESS} took 3 deposits.\n\n## Evidence\n- \`graph_query row 1\` A deposit (proven).\n\n## Limits: None\n\n## Next actions: None`
    expect(format.formatProblems(text, after(FOUND))).toEqual([])
    const { answerStructureGrader } = await import('../scripts/structure-graders.mjs')
    const grader = answerStructureGrader()
    expect(new RegExp(grader.pattern, grader.flags).test(text)).toBe(true)
  })

  it('a heading line inside a closed fenced block opens no part', () => {
    const text = '## Summary\nAn earlier answer, quoted:\n\n```\n## Evidence\n- old\n```\n\n## Limits\nNone.'
    expect(parse.partsOf(text).map((part) => part.name)).toEqual(['Summary', 'Limits'])
  })

  it.each(['**Evidence notes**', '## Evidence notes', '**Summary of the trail**', '## Limits of this read', '####### Evidence', 'Evidence'])('reads %s as no heading', (line) => {
    expect(parse.partsOf(`${line}\nx`)).toEqual([])
  })

  it('one heading rule: the hook builds the scope\'s heading from its template, and both grader scripts read it', () => {
    expect(parse.headingOf([...format.SCOPE.parts])).toBe(format.SCOPE.heading)
    expect(parse.headingOf(['Evidence'])).toBe(format.SCOPE.evidence_heading)
    const graders = readFileSync(join(root, 'scripts', 'claim-graders.mjs'), 'utf8') + readFileSync(join(root, 'scripts', 'structure-graders.mjs'), 'utf8')
    // No script keeps a heading pattern of its own.
    expect(graders).not.toMatch(/#\{1,\d\}/)
  })

  it('one pattern for a grader: any case and an escaped underscore, never inside a longer name', () => {
    const pattern = new RegExp(parse.fieldNameSource('rules_word'))
    for (const text of ['rules_word', 'rules\\_word', 'Rules_Word', 'RULES\\_WORD', 'risk.rules_word']) expect(pattern.test(text), text).toBe(true)
    for (const text of ['rules word', 'rules_words', 'my_rules_word', 'rulesword']) expect(pattern.test(text), text).toBe(false)
  })
})

describe('a batch reports findings only by the rows of its members that have no error', () => {
  const PAGING = { pageRows: 200, localResults: 'off' as const, cursorKey: Buffer.alloc(32, 1), dataUrl: null }
  const TIMED_OUT = { id: 'slow', ok: false, error_detail: { code: 'query_timeout', rule: 'timeout', class: 'failed', fix: 'Narrow the query.', example: '' } }
  const EMPTY = { id: 'empty', ok: true, results: [], count: 0 }
  const ROWS = { id: 'rows', ok: true, results: [{ n: 1 }], count: 1 }
  /** The batch reply the proxy sends for these server members. */
  function batch(queries: unknown[]): Reply {
    const args = { network: 'robinhood', queries: queries.map(() => ({ query: 'USE topology MATCH (a:Address) RETURN a LIMIT 1' })) }
    const draft = readGraphReply('graph_query_batch', args, { content: [{ type: 'text', text: '{}' }], structuredContent: { schema: 'chain-insights.result.v1', facts: { queries } } })
    return settleGraphReply(draft, keepGraphDraft(null, draft, 200), PAGING).reply as Reply
  }
  const short = 'One query found nothing and the other timed out. Narrow the slow query and send it again.'

  it.each<[string, unknown[], boolean]>([
    ['one empty member and one timed-out member', [EMPTY, TIMED_OUT], false],
    ['two empty members', [EMPTY, { ...EMPTY, id: 'empty2' }], false],
    ['one timed-out member only', [TIMED_OUT], false],
    ['one member with rows beside a timed-out one', [ROWS, TIMED_OUT], true],
  ])('%s: the proxy and the hook agree (%s)', (_name, queries, findings) => {
    const reply = batch(queries)
    // The top page counts the members, never rows: it is no finding on its own.
    expect((reply.page as Reply).returned).toBe(queries.length)
    expect(reportsFindings(reply)).toBe(findings)
    expect(format.reportsFindings(reply)).toBe(findings)
  })

  it('one empty member and one timed-out member: the hint asks for a short answer and the hook lets one through', () => {
    const reply = batch([EMPTY, TIMED_OUT])
    const shaped = withAnswerFormat({ content: [], structuredContent: reply }, 'graph_query_batch', { answer_hint: 'on', evidence_max: 10 })
    expect(String((shaped.structuredContent as Reply).hint)).toContain(SHORT_ANSWER_SENTENCE)
    expect(String((shaped.structuredContent as Reply).hint)).not.toContain('Next actions')
    expect(format.formatProblems(short, after(reply, 'graph_query_batch'))).toEqual([])
    // A member with rows is a finding: the hook asks for the four parts.
    expect(format.formatProblems(short, after(batch([ROWS, TIMED_OUT]), 'graph_query_batch')).join(' ')).toContain('part_missing: Summary')
  })
})

describe('the transcript', () => {
  it('reads the calls of the last turn with their replies, only of the Chain Insights server', () => {
    const calls = format.lastTurnReplies(transcript([{ name: `${MCP}meta_session_context` }, { name: `${MCP}graph_query`, reply: FOUND }, { name: 'Read' }]))
    expect(calls.map((call) => call.tool)).toEqual(['meta_session_context', 'graph_query'])
    expect(calls[1]?.reply).toEqual(FOUND)
    expect(calls[0]?.reply).toBeNull()
  })

  it('reads a tool of a look-alike server as no Chain Insights tool', () => {
    expect(format.lastTurnReplies(transcript([{ name: 'mcp__evil_chain_insights_clone__graph_query', reply: FOUND }, { name: 'mcp__another_server__graph_query' }]))).toEqual([])
    expect(format.lastTurnReplies(transcript([{ name: 'mcp__chain-insights__graph_query', reply: FOUND }])).map((call) => call.tool)).toEqual(['graph_query'])
    expect(format.lastTurnReplies('/no/such/file.jsonl')).toEqual([])
  })
})

describe('the Stop hook', () => {
  const bad = answer({ limits: false })

  it('sends an answer that reports findings back once, naming the problem', () => {
    const path = transcript([{ name: `${MCP}graph_query`, reply: FOUND }], bad)
    const first = runHook({ transcript_path: path, last_assistant_message: bad })
    expect(JSON.parse(first.stdout)).toMatchObject({ decision: 'block' })
    expect(JSON.parse(first.stdout).reason).toContain('part_missing: Limits')
    // The stop that follows the block lets the answer through: never a loop.
    expect(runHook({ transcript_path: path, last_assistant_message: bad, stop_hook_active: true }).stdout).toBe('')
  })

  it('lets a short answer after a refusal through', () => {
    const short = 'The graph refused the query: name the token by its full contract and ask again.'
    expect(runHook({ transcript_path: transcript([{ name: `${MCP}graph_query`, reply: REFUSED }], short), last_assistant_message: short }).stdout).toBe('')
  })

  it('never checks a turn that called only meta tools, or only Read and Skill', () => {
    expect(runHook({ transcript_path: transcript([{ name: `${MCP}meta_help`, reply: FOUND }], bad), last_assistant_message: bad }).stdout).toBe('')
    expect(runHook({ transcript_path: transcript([{ name: 'Read' }, { name: 'Skill' }], bad), last_assistant_message: bad }).stdout).toBe('')
  })

  it('does nothing for a host with its own answer form (CIA_ANSWER_HINT=off: the web terminal, the agent on X)', () => {
    const path = transcript([{ name: `${MCP}graph_query`, reply: FOUND }], bad)
    expect(runHook({ transcript_path: path, last_assistant_message: bad }, { CIA_ANSWER_HINT: 'off' }).stdout).toBe('')
    // The npm package those hosts install ships no hook: the hook comes with the Claude Code plugin only.
    const files = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { files: string[] }).files
    expect(files.some((entry) => entry.startsWith('plugin'))).toBe(false)
  })

  it.each([
    ['no input', ''],
    ['input that is no JSON', '{"transcript_path":'],
    ['a transcript that is no JSONL', JSON.stringify({ transcript_path: HOOK })],
    ['a number for input', '42'],
    ['a transcript line that is JSON null', JSON.stringify({ transcript_path: nullLine() })],
  ])('lets the answer through on %s: prints nothing, exits 0', (_name, input) => {
    const result = spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8' })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('')
  })
})

/** A transcript whose last line is the JSON value null: reading it fails inside the hook. */
function nullLine(): string {
  const path = join(mkdtempSync(join(tmpdir(), 'cia-format-')), 'session.jsonl')
  writeFileSync(path, `${JSON.stringify({ type: 'user', message: { content: 'hello' } })}\nnull\n`)
  return path
}

describe('the hook and the literal graders agree on field names in an answer\'s words', () => {
  const REPLY = v2('aml_address_risk', true, {
    body: { word: { scale: 'risk', value: 'low', set_by: 'rules' }, risk: { rules_word: 'low', model_word: 'low' }, exposure: { counterparties_read: 3, with_risk: [] } },
  })
  const calls: Call[] = [{ tool: 'aml_address_risk', reply: REPLY, arguments: { network: 'robinhood', address: ADDRESS } }]
  const answerWith = (summary: string, evidence = '- `aml_address_risk: risk.rules_word` The rules gave low (proven).', next = 'None.') =>
    `## Summary\n${summary}\n\n## Verdict\nlow, set by the rules\n\n## Evidence\n${evidence}\n\n## Limits\nNone.\n\n## Next actions\n${next}`

  it.each<[string, string, boolean]>([
    ['the reviewer\'s probe: names in inline code', answerWith('The `rules_word` is low and the `model_word` is low.'), true],
    ['a name in plain words', answerWith('The rules_word is low.'), true],
    ['an escaped, capitalised name', answerWith('The Rules\\_Word is low.'), true],
    ['a name in a fence that never closes', answerWith('Query:\n```\nMATCH (a) RETURN a.rules_word'), true],
    ['result fields under Next actions', answerWith('The address is low risk.', undefined, '- aml_address_risk with rules_word=low, model_word=low'), true],
    ['plain words only', answerWith('The rules and the model both read the address as low risk.'), false],
    ['a name only in the pointer that starts an Evidence item', answerWith('The address is low risk.', '- `aml_address_risk: risk.model_word` The model gave low (predicted).'), false],
  ])('%s', async (_name, text, refused) => {
    const { LITERAL_GRADERS, fieldWords, outsidePointers } = await import('../scripts/claim-graders.mjs')
    const plain = LITERAL_GRADERS.find((entry: { name: string }) => entry.name === 'plain-language') as { words: string }
    expect(new RegExp(outsidePointers(fieldWords(plain.words)), 'm').test(text), 'grader').toBe(refused)
    expect(format.formatProblems(text, calls).some((problem) => problem.startsWith('field_name_in_words')), 'hook').toBe(refused)
  })
})
