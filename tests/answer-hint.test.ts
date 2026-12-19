import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { ANSWER_HINT, FLOW_GAP_HINT, withAnswerHint, withAnswerHintResult } from '../src/mcp/answer-hint.js'
import { installToolLogging } from '../src/mcp/proxy.js'
import { RISK_TOOLS, answerFormatSentence, withAnswerFormat } from '../src/mcp/result/answer.js'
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
  const PARTS = /\bSummary\b|\bVerdict\b|\bEvidence\b|\bLimits\b|Next actions/
  const fitted = rawRecordings()
    .map((rec) => ({ rec, fit: fitRecording(rec) }))
    .flatMap(({ rec, fit }) => (fit.ok ? [{ tool: rec.tool, file: rec.file, reply: fit.reply }] : []))
  const asResult = (reply: Record<string, unknown>) => ({ content: [{ type: 'text', text: JSON.stringify(reply, null, 2) }], structuredContent: reply })

  it('names the four parts and the Evidence bound in every recorded reply with CIA_ANSWER_HINT=on', () => {
    const missing: string[] = []
    for (const { tool, file, reply } of fitted) {
      const shaped = withAnswerFormat(asResult(reply), tool, { answer_hint: 'on', evidence_max: 10 })
      const hint = String(shaped.structuredContent.hint)
      const ok = ['Summary', 'Evidence', 'Limits', 'Next actions', 'at most 10 items'].every((word) => hint.includes(word))
      if (!ok || hint.includes('Verdict') !== (RISK_TOOLS as readonly string[]).includes(tool)) missing.push(file)
      expect(JSON.parse(shaped.content[0]!.text)).toEqual(shaped.structuredContent)
      expect(checkReply(tool, shaped.structuredContent)).toEqual({ ok: true })
    }
    console.log(`answer_hint=on replies=${fitted.length} without_parts=${missing.length}`)
    expect(fitted.length).toBeGreaterThan(70)
    expect(missing).toEqual([])
  })

  it('with CIA_ANSWER_HINT=off, no hint of any recorded reply names a part', () => {
    const naming = fitted.filter(({ tool, reply }) => {
      const shaped = withAnswerFormat(asResult(reply), tool, { answer_hint: 'off', evidence_max: 10 })
      return PARTS.test(String(shaped.structuredContent.hint ?? ''))
    })
    console.log(`answer_hint=off replies=${fitted.length} naming_parts=${naming.length}`)
    expect(naming.map((item) => item.file)).toEqual([])
  })

  it('names the bound the setting gives, and a pointer as a row number, never a row key or a hash', () => {
    const sentence = answerFormatSentence('graph_query', 25)
    expect(sentence).toContain('at most 25 items')
    expect(sentence).toContain('the row number')
    expect(sentence).not.toMatch(/row key|hash|cursor/i)
  })

  it('leaves a text block of words as it is: the rules, the help', () => {
    const reply = { schema: 'chain-insights.result.v2', tool: 'meta_rules', hint: null, body: { kind: 'text', text: 'Rules.' } }
    const shaped = withAnswerFormat({ content: [{ type: 'text', text: 'Rules.' }], structuredContent: reply }, 'meta_rules', { answer_hint: 'on', evidence_max: 10 })
    expect(shaped.content).toEqual([{ type: 'text', text: 'Rules.' }])
    expect(String(shaped.structuredContent.hint)).toContain('Summary')
  })

  it('meta_rules returns the full rule: the parts, the Verdict tools, the bound and the pointer', () => {
    const rules = readPackagedSkillRules(join(import.meta.dirname, '..', 'skills'))
    expect(rules).toContain('## Answer format (answer.v1)')
    for (const word of ['**Summary.**', '**Verdict.**', '**Evidence.**', '**Limits.**', '**Next actions.**', 'CIA_ANSWER_EVIDENCE_MAX', 'the three risk screens']) {
      expect(rules).toContain(word)
    }
  })

  it('the proxy wrapper puts the sentence in, or leaves it out with off', async () => {
    const run = async (answer_hint: 'on' | 'off') => {
      const handlers: Array<(args: unknown, extra: unknown) => Promise<unknown>> = []
      const server = { registerTool: (_name: string, _config: unknown, handler: (args: unknown, extra: unknown) => Promise<unknown>) => void handlers.push(handler) }
      const logger = { filePath: '', info: async () => {}, error: async () => {} }
      installToolLogging(server as never, logger as never, { call: async () => {} } as never, { answer_hint, evidence_max: 7 })
      const reply = fitted.find((item) => item.tool === 'aml_token_risk')?.reply
      ;(server.registerTool as (name: string, config: unknown, handler: () => Promise<unknown>) => void)('aml_token_risk', {}, async () => asResult(reply ?? {}))
      return (await handlers[0]!({}, {})) as { structuredContent: { hint: string | null } }
    }
    expect(String((await run('on')).structuredContent.hint)).toMatch(/Verdict .*at most 7 items/)
    expect(String((await run('off')).structuredContent.hint ?? '')).not.toMatch(PARTS)
  })
})
