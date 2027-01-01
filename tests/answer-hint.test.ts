import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ANSWER_HINT, FLOW_GAP_HINT, withAnswerHint, withAnswerHintResult } from '../src/mcp/answer-hint.js'
import { installToolLogging } from '../src/mcp/proxy.js'
import { CHECKED_TOOLS, SHORT_ANSWER_SENTENCE, answerFormatSentence, pointerPattern, isCheckedTool, reportsFindings, verdictOf, withAnswerFormat } from '../src/mcp/result/answer.js'
import { OFFERED_INVESTIGATION_TOOLS, type InvestigationTool } from '../src/mcp/result/core.js'
import { checkReply } from '../src/mcp/result/tools.js'
import { readPackagedSkillRules } from '../src/skill-refresh.js'
import { fitRecording, rawRecordings } from './helpers/recorded-replies.js'

describe('the answer hint on every graph reply', () => {
  it('fills an empty hint and keeps one the server set', () => {
    const empty = { schema: 'chain-insights.result.v1', tool: 'graph_query', hint: null, facts: { query: { results: [] } } }
    expect((withAnswerHint(empty) as { hint: string }).hint).toBe(ANSWER_HINT)
    const set = { ...empty, hint: 'server says so' }
    expect(withAnswerHint(set)).toBe(set)
    const notGraph = { facts: undefined }
    expect(withAnswerHint(notGraph)).toBe(notGraph)
  })

  it('keeps the JSON text block equal to the structured content', () => {
    const structuredContent = { schema: 'chain-insights.result.v1', tool: 'graph_query_batch', hint: null, facts: { queries: [] } }
    const result = { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent, isError: false }
    const out = withAnswerHintResult(result)
    expect(JSON.parse(out.content[0].text as string)).toEqual(out.structuredContent)
    expect((out.structuredContent as { hint: string }).hint).toBe(ANSWER_HINT)
    const prose = { content: [{ type: 'text', text: 'rows below' }], structuredContent, isError: false }
    expect(withAnswerHintResult(prose).content).toEqual(prose.content)
  })

  it('explains a hosted gap even on a host without skill files', () => {
    const member = { flow_gaps: [{ label: 'FlowGap', attachment: 'HAS_FLOW_GAP' }] }
    for (const facts of [{ query: member }, { queries: [member] }]) {
      const structuredContent = { facts, hint: 'Hosted evidence.' }
      const result = { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent }
      const out = withAnswerHintResult(result)
      expect(out.structuredContent.hint).toBe(`Hosted evidence. ${FLOW_GAP_HINT}`)
      expect(JSON.parse(out.content[0].text)).toEqual(out.structuredContent)
    }
  })

  it('names the two rules and nothing else', () => {
    expect(ANSWER_HINT).toMatch(/every address in full/)
    expect(ANSWER_HINT).toMatch(/tokens worth about N USD/)
    expect(ANSWER_HINT).toMatch(/asks for shorter ones/)
    expect(ANSWER_HINT).toMatch(/never draw/)
    expect(ANSWER_HINT.length).toBeLessThan(400)
  })
})

describe('the answer format in every reply\'s hint', () => {
  const PARTS = /\bSummary\b|\bVerdict\b|\bEvidence\b|\bLimits\b|Next actions|one or two plain sentences/
  const fitted = rawRecordings()
    .map((rec) => ({ rec, fit: fitRecording(rec) }))
    .flatMap(({ rec, fit }) => (fit.ok ? [{ tool: rec.tool, file: rec.file, reply: fit.reply }] : []))
  const asResult = (reply: Record<string, unknown>) => ({ content: [{ type: 'text', text: JSON.stringify(reply, null, 2) }], structuredContent: reply })
  const hintOn = (tool: InvestigationTool, reply: Record<string, unknown>) =>
    String(withAnswerFormat(asResult(reply), tool, { answer_hint: 'on', evidence_max: 10 }).structuredContent.hint ?? '')

  it('a reply with findings names the parts and the bound; one with none asks for a short answer; a meta reply and an error get neither', () => {
    const wrong: string[] = []
    const counts = { full: 0, short: 0, none: 0 }
    for (const { tool, file, reply } of fitted) {
      const shaped = withAnswerFormat(asResult(reply), tool, { answer_hint: 'on', evidence_max: 10 })
      const hint = String(shaped.structuredContent.hint ?? '')
      const full = ['Summary', 'Evidence', 'Limits', 'Next actions', 'at most 10 items'].every((word) => hint.includes(word))
      const short = hint.includes(SHORT_ANSWER_SENTENCE)
      const kind = !isCheckedTool(tool) || reply.error_detail !== null ? 'none' : reportsFindings(reply) ? 'full' : 'short'
      counts[kind] += 1
      const ok = kind === 'full' ? full && !short : kind === 'short' ? short && !full : !full && !short && !/Answer under exactly these headings/.test(hint)
      if (!ok) wrong.push(`${file}: ${kind}`)
      // A Verdict is asked for only when a risk tool gave a word.
      if (hint.includes('Verdict') !== (verdictOf(tool, reply) !== null && kind === 'full')) wrong.push(`${file}: verdict`)
      expect(JSON.parse(shaped.content[0]!.text)).toEqual(shaped.structuredContent)
      expect(checkReply(tool, shaped.structuredContent)).toEqual({ ok: true })
    }
    console.log(`answer_hint=on replies=${fitted.length} full=${counts.full} short=${counts.short} none=${counts.none} wrong=${wrong.length}`)
    expect(fitted.length).toBeGreaterThan(70)
    // The recorded replies of the tools not offered yet ask for no format: they count as none.
    expect(counts.full).toBeGreaterThan(15)
    expect(counts.short).toBeGreaterThan(5)
    expect(counts.none).toBeGreaterThan(10)
    expect(wrong).toEqual([])
  })

  it('an error reply carries no answer-format sentence at all, also from a risk tool', () => {
    const errors = fitted.filter(({ reply }) => reply.error_detail !== null)
    expect(errors.length).toBeGreaterThan(5)
    for (const { tool, file, reply } of errors) {
      expect(hintOn(tool, reply), file).not.toMatch(PARTS)
    }
    const refusal = { schema: 'chain-insights.result.v2', tool: 'aml_address_risk', found: null, error_detail: { code: 'invalid_argument' }, page: { returned: 0 }, hint: null, body: null }
    expect(hintOn('aml_address_risk', refusal)).toBe('')
  })

  it('a meta tool\'s hint never says "Answer in parts"', () => {
    for (const { tool, file, reply } of fitted.filter((item) => item.tool.startsWith('meta_'))) {
      expect(hintOn(tool, reply), file).not.toMatch(PARTS)
    }
  })

  it('with CIA_ANSWER_HINT=off, no hint of any recorded reply names a part', () => {
    const naming = fitted.filter(({ tool, reply }) => {
      const shaped = withAnswerFormat(asResult(reply), tool, { answer_hint: 'off', evidence_max: 10 })
      return PARTS.test(String(shaped.structuredContent.hint ?? ''))
    })
    console.log(`answer_hint=off replies=${fitted.length} naming_parts=${naming.length}`)
    expect(naming.map((item) => item.file)).toEqual([])
  })

  it('names the bound the setting gives, the tool\'s word, and the pointer form of the tool, never a row key or a hash', () => {
    const trail = answerFormatSentence(null, 4, 'aml_money_trail')
    expect(trail).toContain('at most 4 items')
    expect(trail).toContain('every saved page')
    expect(trail).toContain('ASCII tree when requested')
    expect(trail).toContain('body.detail.related.links')
    const sentence = answerFormatSentence({ word: 'high', set_by: 'rules' }, 4, 'aml_address_risk')
    expect(sentence).toContain('at most 4 items')
    expect(sentence).toContain('Verdict (the tool\'s word "high", set by rules)')
    // A dedicated tool's item names the tool and the field it read; a graph read's, the result and its row.
    expect(sentence).toContain('`aml_address_risk: body.reasons[0]`')
    expect(answerFormatSentence(null, 10, 'graph_query')).toContain('`cia://result/<id> row 3` from page.resource')
    expect(sentence).toContain('no other heading')
    expect(sentence).toContain('A field name stands only inside a pointer')
    for (const tool of CHECKED_TOOLS) {
      const examples = [...answerFormatSentence(null, 10, tool).matchAll(/`([^`]*)`/g)].map((match) => match[1]!).filter((text) => !text.includes('<'))
      expect(examples.length, tool).toBeGreaterThan(0)
      for (const example of examples) expect(new RegExp(`^${pointerPattern()}$`).test(`\`${example}\``), `${tool}: ${example}`).toBe(true)
    }
    expect(sentence).not.toMatch(/row key|hash|cursor|verdict word/i)
    expect(answerFormatSentence(null, 10)).not.toContain('Verdict')
  })

  it('meta_rules returns the full rule: the scope, the parts, no padding, the bound and the pointer', () => {
    const rules = readPackagedSkillRules(join(import.meta.dirname, '..', 'skills'))
    expect(rules).toContain('## Answer format (answer.v1)')
    for (const word of ['**Summary.**', '**Verdict.**', '**Evidence.**', '**Limits.**', '**Next actions.**', 'CIA_ANSWER_EVIDENCE_MAX', 'No padding.', 'never after a `meta_*` tool']) {
      expect(rules).toContain(word)
    }
  })

  it('every pointer the skills write as an example is a pointer the hook and the graders accept', () => {
    const pointer = new RegExp(`^(?:${pointerPattern()})$`)
    const examples: string[] = []
    for (const skill of ['chain-insights-cypher', 'chain-insights-address-risk']) {
      const text = readFileSync(join(import.meta.dirname, '..', 'skills', skill, 'SKILL.md'), 'utf8')
      const named = new RegExp(`\`((?:cia://result/<id>|${CHECKED_TOOLS.join('|')})(?: rows? \\d+|: [a-z_.\\[\\]0-9]+))\``, 'g')
      for (const match of text.matchAll(named)) examples.push(match[1]!.replace('<id>', 'AbCdEfGhIjKlMnOp'))
    }
    expect(examples.length).toBeGreaterThanOrEqual(5)
    for (const example of examples) expect(pointer.test(`\`${example}\``), example).toBe(true)
  })

  it('the skill names the checked tools by their families, as CHECKED_TOOLS holds them', () => {
    const rules = readPackagedSkillRules(join(import.meta.dirname, '..', 'skills'))
    const families = ['graph_', 'aml_', 'trade_', 'dex_']
    for (const family of families) expect(rules).toContain(`\`${family}*\``)
    const byFamily = OFFERED_INVESTIGATION_TOOLS.filter((tool) => families.some((family) => tool.startsWith(family)))
    expect([...byFamily].sort()).toEqual([...CHECKED_TOOLS].sort())
  })

  it('the proxy wrapper puts the sentence in, or leaves it out with off', async () => {
    const run = async (answer_hint: 'on' | 'off') => {
      const handlers: Array<(args: unknown, extra: unknown) => Promise<unknown>> = []
      const server = { registerTool: (_name: string, _config: unknown, handler: (args: unknown, extra: unknown) => Promise<unknown>) => void handlers.push(handler) }
      const logger = { filePath: '', info: async () => {}, error: async () => {} }
      installToolLogging(server as never, logger as never, { answer_hint, evidence_max: 7 })
      // The recorded risk replies are all unscored: one is given the word high, as a scored address has.
      const recorded = fitted.find((item) => item.tool === 'aml_evm_token_risk' && reportsFindings(item.reply))!
      const body = recorded.reply.body as { word: Record<string, unknown> }
      const reply = { ...recorded.reply, body: { ...body, word: { ...body.word, value: 'high', set_by: 'rules' } } }
      expect(verdictOf('aml_evm_token_risk', reply)).toEqual({ word: 'high', set_by: 'rules' })
      ;(server.registerTool as (name: string, config: unknown, handler: () => Promise<unknown>) => void)('aml_evm_token_risk', {}, async () => asResult(reply))
      return (await handlers[0]!({}, {})) as { structuredContent: { hint: string | null } }
    }
    expect(String((await run('on')).structuredContent.hint)).toMatch(/Verdict .*at most 7 items/)
    expect(String((await run('off')).structuredContent.hint ?? '')).not.toMatch(PARTS)
  })
})
