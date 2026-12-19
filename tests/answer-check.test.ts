// The Stop hook's answer format checks (plugin/hooks/answer-format.cjs):
// after one of the 15 investigation tools that are not meta tools, the four
// parts in order, a Verdict only after a risk tool, the bounds, and a Summary
// that never opens with a verdict word. It sends an answer back at most once,
// never checks a turn of meta tools only, does nothing for a host with its own
// answer form, and a fault of the hook never loses the answer.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CHECKED_TOOLS, RISK_TOOLS } from '../src/mcp/result/answer.js'

const require = createRequire(import.meta.url)
const format = require('../plugin/hooks/answer-format.cjs') as {
  CHECKED_TOOLS: string[]
  RISK_TOOLS: string[]
  formatProblems: (answer: string, tools: string[], options?: { evidenceMax?: number }) => string[]
  lastTurnTools: (path: string) => string[]
  evidenceMaxOf: (env: Record<string, string | undefined>) => number
}
const root = join(import.meta.dirname, '..')
const HOOK = join(root, 'plugin', 'hooks', 'answer-check.cjs')
const MCP = 'mcp__plugin_chain-insights_chain-insights__'
const ADDRESS = '0xd4a91e5023406903aff83225186e1d1ed18ca587'

/** A transcript of one turn: the user's prompt, then the tool calls of the answer. */
function transcript(tools: string[], answer = 'x'): string {
  const dir = mkdtempSync(join(tmpdir(), 'cia-format-'))
  const path = join(dir, 'session.jsonl')
  const lines = [
    { type: 'user', message: { content: [{ type: 'text', text: 'an earlier question' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: `${MCP}aml_token_risk`, input: {} }] } },
    { type: 'user', message: { content: [{ type: 'text', text: `Who is ${ADDRESS}?` }] } },
    ...tools.map((name) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input: {} }] } })),
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'the reply' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: answer }] } },
  ]
  writeFileSync(path, lines.map((line) => JSON.stringify(line)).join('\n') + '\n')
  return path
}

function answer(parts: { summary?: string; verdict?: string; evidence?: number; limits?: boolean; next?: number; order?: string[] } = {}): string {
  const sections: Record<string, string> = {
    Summary: `## Summary\n${parts.summary ?? `${ADDRESS} received tokens worth about 183 USD from 3 senders.`}`,
    Verdict: `## Verdict\n${parts.verdict ?? 'low, set by the rules'}`,
    Evidence: `## Evidence\n${Array.from({ length: parts.evidence ?? 2 }, (_, index) => `- Fact ${index + 1} (proven): cia://result/AbCdEfGhIjKlMnOp row ${index + 1}`).join('\n')}`,
    Limits: '## Limits\n- receivers were not read',
    'Next actions': `## Next actions\n${Array.from({ length: parts.next ?? 1 }, (_, index) => `- aml_address_risk on lead ${index + 1}`).join('\n')}`,
  }
  const order = parts.order ?? ['Summary', ...(parts.verdict === undefined ? [] : ['Verdict']), 'Evidence', ...(parts.limits === false ? [] : ['Limits']), 'Next actions']
  return order.map((name) => sections[name]).join('\n\n')
}

/** A transcript whose last line is the JSON value null: reading it fails inside the hook. */
function nullLine(): string {
  const path = join(mkdtempSync(join(tmpdir(), 'cia-format-')), 'session.jsonl')
  writeFileSync(path, `${JSON.stringify({ type: 'user', message: { content: 'hello' } })}\nnull\n`)
  return path
}

function runHook(input: Record<string, unknown>, env: Record<string, string> = {}): { stdout: string; status: number | null } {
  const result = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), env: { PATH: process.env.PATH ?? '', ...env }, encoding: 'utf8' })
  return { stdout: result.stdout, status: result.status }
}

describe('the format checks', () => {
  it('names the same 15 checked tools and 3 risk tools as the proxy', () => {
    expect([...format.CHECKED_TOOLS].sort()).toEqual([...CHECKED_TOOLS].sort())
    expect(format.CHECKED_TOOLS).toHaveLength(15)
    expect([...format.RISK_TOOLS].sort()).toEqual([...RISK_TOOLS].sort())
  })

  it('passes a complete answer, with **bold** headings too, and a Verdict after a risk tool', () => {
    expect(format.formatProblems(answer(), ['trade_smart_flow'])).toEqual([])
    expect(format.formatProblems(answer({ verdict: 'high, set by the rules' }), ['aml_address_risk'])).toEqual([])
    const bold = '**Summary** One sentence.\n\n**Evidence**\n- a fact (proven): graph_query row 1\n\n**Limits** None.\n\n**Next actions** None.'
    expect(format.formatProblems(bold, ['graph_query'])).toEqual([])
  })

  it.each([
    ['a missing part', answer({ limits: false }), ['graph_query'], 'part_missing: Limits'],
    ['parts out of order', answer({ order: ['Summary', 'Limits', 'Evidence', 'Next actions'] }), ['graph_query'], 'part_order'],
    ['a Verdict after a graph search', answer({ verdict: 'high' }), ['graph_query'], 'verdict_outside_risk'],
    ['a Verdict after the Evidence', answer({ verdict: 'high', order: ['Summary', 'Evidence', 'Verdict', 'Limits', 'Next actions'] }), ['aml_token_risk'], 'part_order'],
    ['11 Evidence items', answer({ evidence: 11 }), ['graph_query'], 'evidence_over_bound'],
    ['4 next actions', answer({ next: 4 }), ['graph_query'], 'next_actions_over_3'],
    ['a Summary that opens with a verdict word', answer({ summary: 'Critical: the address took stolen funds.' }), ['aml_address_risk'], 'summary_opens_with_verdict'],
  ])('names %s', (_name, text, tools, code) => {
    expect(format.formatProblems(text, tools).join(' ')).toContain(code)
  })

  it('takes 10 items and the line for the rest, and the bound the setting gives', () => {
    expect(format.formatProblems(`${answer({ evidence: 10 })}`.replace('## Limits', '- and 9,990 more: cia://result/AbCdEfGhIjKlMnOp\n\n## Limits'), ['graph_query'])).toEqual([])
    expect(format.formatProblems(answer({ evidence: 12 }), ['graph_query'], { evidenceMax: 20 })).toEqual([])
    expect(format.evidenceMaxOf({ CIA_ANSWER_EVIDENCE_MAX: '20' })).toBe(20)
    expect(format.evidenceMaxOf({ CIA_ANSWER_EVIDENCE_MAX: 'lots' })).toBe(10)
  })

  it('checks nothing after meta tools only, or after no Chain Insights tool', () => {
    expect(format.formatProblems('The tools can screen an address.', ['meta_help'])).toEqual([])
    expect(format.formatProblems('The tools can screen an address.', ['meta_help', 'meta_session_context', 'meta_rules'])).toEqual([])
    expect(format.formatProblems('Here is the file.', [])).toEqual([])
  })

  it('reads the tools of the last turn only, and only of the Chain Insights server', () => {
    expect(format.lastTurnTools(transcript([`${MCP}meta_session_context`, `${MCP}graph_query`, 'Read']))).toEqual(['graph_query', 'meta_session_context'])
    expect(format.lastTurnTools(transcript(['mcp__another_server__graph_query', 'Skill']))).toEqual([])
    expect(format.lastTurnTools('/no/such/file.jsonl')).toEqual([])
  })
})

describe('the Stop hook', () => {
  const bad = answer({ limits: false })

  it('sends an answer after an investigation tool back once, naming the problem', () => {
    const path = transcript([`${MCP}graph_query`], bad)
    const first = runHook({ transcript_path: path, last_assistant_message: bad })
    expect(JSON.parse(first.stdout)).toMatchObject({ decision: 'block' })
    expect(JSON.parse(first.stdout).reason).toContain('part_missing: Limits')
    // The stop that follows the block lets the answer through: never a loop.
    expect(runHook({ transcript_path: path, last_assistant_message: bad, stop_hook_active: true }).stdout).toBe('')
  })

  it('never checks a turn that called only meta tools, or only Read and Skill', () => {
    expect(runHook({ transcript_path: transcript([`${MCP}meta_help`], bad), last_assistant_message: bad }).stdout).toBe('')
    expect(runHook({ transcript_path: transcript(['Read', 'Skill'], bad), last_assistant_message: bad }).stdout).toBe('')
  })

  it('does nothing for a host with its own answer form (CIA_ANSWER_HINT=off: the web terminal, the agent on X)', () => {
    const path = transcript([`${MCP}graph_query`], bad)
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
