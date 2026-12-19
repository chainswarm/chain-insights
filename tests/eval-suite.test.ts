/**
 * The plugin eval suite holds together (plugin/evals):
 *
 *   - every case has a name equal to its folder, a skill tag and one style tag,
 *     so the scorecard can add the cases up;
 *   - a case that calls a tool for real names only tools that have a stand-in;
 *   - the stand-ins show the model the proxy's own tool descriptions;
 *   - the exchange deposit cases are the dataset's rows, and each row expects
 *     what its recorded tool answer says, the exchange model's guess included.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { structureCases } from '../scripts/add-structure-graders.mjs'
import { SCOPE, answerStructureGrader, evidenceBoundGrader, numberAbove, structureReason } from '../scripts/structure-graders.mjs'
import { RESULT_SETTING_DEFAULTS, RESULT_SETTING_ENV } from '../src/mcp/result/settings.js'
import { tagsOfCaseText } from '../scripts/eval-kpis.mjs'
import { mockAnswers } from '../scripts/eval-mocks-v2.mjs'
import { NOT_OFFERED_TOOLS, UNTRUSTED_TEXT_RULE, isChainSourcedTool, isOfferedTool, type InvestigationTool } from '../src/mcp/result/core.js'
import { checkReply } from '../src/mcp/result/tools.js'
import { SHORT_ANSWER_SENTENCE, isCheckedTool, reportsFindings } from '../src/mcp/result/answer.js'
import { EVAL_TOOLS_FILE, mockedToolNames } from '../scripts/pin-eval-tools.mjs'
import { addressSpellings, FIXTURES_DIR } from '../scripts/record-eval-fixtures.mjs'
import {
  ASK_STYLES,
  caseDrift,
  DATASET_FILE,
  EXPECT_CLASSES,
} from '../scripts/render-deposit-evals.mjs'
import { AML_EXCHANGE_DEPOSIT_CHECK_DESCRIPTION } from '../src/mcp/exchange-deposit-check.js'
import { SUBNET_DESCRIPTION } from '../src/mcp/subnet-activity.js'
import { META_SESSION_CONTEXT_DESCRIPTION } from '../src/mcp/session-context.js'

const root = process.cwd()
const evals = join(root, 'plugin', 'evals')

const SKILL_TAGS = ['subnet', 'address-risk', 'aml-exchange', 'cypher', 'dex', 'token-risk', 'transaction-risk', 'virtuals', 'volume-origin']
/** plan-only: writes the calls it would send. pasted-answer: the answer is in the prompt. tool-call: calls the tool. */
const STYLE_TAGS = ['plan-only', 'pasted-answer', 'tool-call']

/** The description the proxy registers each mocked tool with. A new stand-in adds its source here. */
const DESCRIPTIONS: Record<string, string> = {
  aml_exchange_deposit_check: AML_EXCHANGE_DEPOSIT_CHECK_DESCRIPTION,
  meta_session_context: META_SESSION_CONTEXT_DESCRIPTION,
  trade_subnet_activity: SUBNET_DESCRIPTION,
}

const cases = readdirSync(evals)
  .filter((dir) => existsSync(join(evals, dir, 'case.yaml')))
  .map((dir) => ({ dir, text: readFileSync(join(evals, dir, 'case.yaml'), 'utf8') }))

type Row = {
  id: string
  expect: string
  ask: string
  address: string
  exchange?: string
  hot_wallets?: string[]
  inferred_role?: string
  inferred_model?: string
}
type CheckAnswer = {
  found: boolean
  is_deposit: boolean
  exchange_role: string | null
  exchange_display: string | null
  swept: { hot_wallet: string }[]
  inferred?: true
  inferred_role?: string
  inferred_model?: string
}

const dataset = JSON.parse(readFileSync(join(root, DATASET_FILE), 'utf8')) as {
  rows: Row[]
  also_record?: string[]
}

function classOf(answer: CheckAnswer): string {
  if (!answer.found) return 'not-found'
  if (answer.is_deposit) return 'deposit'
  return answer.exchange_role ? 'exchange-wallet' : 'not-deposit'
}

describe('the plugin eval suite (plugin/evals)', () => {
  it('names every case after its folder and tags it with a skill and one style', () => {
    expect(cases.length).toBeGreaterThan(0)
    const problems: string[] = []
    for (const { dir, text } of cases) {
      const name = /^name:\s*(\S+)\s*$/m.exec(text)?.[1]
      if (name !== dir) problems.push(`${dir}: name is ${name}`)
      const tags = tagsOfCaseText(text)
      if (!SKILL_TAGS.includes(tags[0] ?? '')) problems.push(`${dir}: first tag is no skill tag`)
      if (tags.filter((tag) => STYLE_TAGS.includes(tag)).length !== 1) {
        problems.push(`${dir}: needs exactly one of ${STYLE_TAGS.join(', ')}`)
      }
    }
    expect(problems).toEqual([])
  })

  it('a case calls for real only the tools that have a stand-in', () => {
    const mocked = mockedToolNames(root)
    const problems: string[] = []
    for (const { dir, text } of cases) {
      const called = [...text.matchAll(/mcp__plugin_chain-insights_chain-insights__(\w+)/g)].map(
        (match) => match[1] as string
      )
      const style = tagsOfCaseText(text).find((tag) => STYLE_TAGS.includes(tag))
      for (const tool of called) {
        if (!mocked.includes(tool)) problems.push(`${dir}: ${tool} has no stand-in`)
      }
      const expectsCall = text.split(/^  - type: /m).some((grader) =>
        /mcp__plugin_chain-insights_chain-insights__/.test(grader) && !/^    max: 0$/m.test(grader)
      )
      if (expectsCall && style !== 'tool-call') problems.push(`${dir}: calls a tool, tag it tool-call`)
    }
    expect(problems).toEqual([])
  })

  it('the stand-ins show the model the description the proxy registers', () => {
    const pinned = JSON.parse(readFileSync(join(root, EVAL_TOOLS_FILE), 'utf8')) as {
      tools: { name: string; description: string }[]
    }
    const mocked = mockedToolNames(root)
    expect(pinned.tools.map((tool) => tool.name)).toEqual(mocked)
    for (const tool of pinned.tools) {
      // Stale? Run `npm run build && node scripts/pin-eval-tools.mjs`.
      expect(tool.description, tool.name).toBe(DESCRIPTIONS[tool.name])
    }
  })

  it('the answer format graders stand where the hook checks: evidence-bound after a checked tool, answer-structure only where the stand-in reports findings', () => {
    const all = structureCases(root)
    const structure = all.filter((item) => item.hasStructure)
    const bound = all.filter((item) => item.hasBound)
    console.log(`cases=${all.length} answer_structure=${structure.length} evidence_bound=${bound.length}`)
    expect(all.filter((item) => item.hasStructure !== item.structure || item.hasBound !== item.bound).map((item) => item.name)).toEqual([])
    expect(structure).toHaveLength(39)
    expect(bound).toHaveLength(66)
    // Every case with the full form also carries the bound; no plan, no meta-only case carries either.
    expect(structure.filter((item) => !item.hasBound)).toEqual([])
    expect(bound.filter((item) => tagsOfCaseText(item.text).includes('plan-only'))).toEqual([])
    for (const name of ['dex-helper-by-address', 'dex-eth-usdg-router-by-address']) expect(all.find((item) => item.name === name)?.hasBound).toBe(false)
    // A pasted answer with findings asks for the full form, as the skill says: the address-risk case of the first real run.
    for (const name of ['address-risk-dust-sender-low', 'kyt-is-it-safe']) {
      expect(all.find((item) => item.name === name)?.hasStructure, name).toBe(true)
    }
    // A short answer is right after a refusal, a pasted row beside a picture, and a deposit check that found nothing.
    for (const name of ['token-unknown-contract', 'answer-utc-time', 'aml-exchange-check-unproven-claim-binance']) {
      expect(all.find((item) => item.name === name)?.hasStructure, name).toBe(false)
    }
  })

  it('carries evidence-bound after a checked tool, never after a meta tool or the task context', () => {
    const yaml = (tags: string, prompt: string) => `tags: [cypher, ${tags}]\nexecution:\n  prompt: |\n    ${prompt}\ngraders: []\n`
    expect(structureReason(yaml('tool-call', 'Call graph_query for robinhood.'))).not.toBeNull()
    expect(structureReason(yaml('tool-call', 'Call meta_schema for robinhood.'))).toBeNull()
    expect(structureReason(yaml('tool-call', 'Call meta_session_context first.'))).toBeNull()
    expect(structureReason(yaml('pasted-answer', 'The tool refused the query: rate limited.'))).not.toBeNull()
    expect(structureReason(yaml('pasted-answer', 'What does a hop mean?'))).toBeNull()
    expect(structureReason(yaml('plan-only', 'Write the graph_query you would send.'))).toBeNull()
  })

  it('the Evidence bound has one source: the setting\'s default is the schema\'s maxItems, the hook\'s default and the grader\'s count', () => {
    const schema = JSON.parse(readFileSync(join(root, 'schemas', 'answer.v1.json'), 'utf8')) as { properties: { evidence: { maxItems: number; description: string } } }
    expect(schema.properties.evidence.maxItems).toBe(RESULT_SETTING_DEFAULTS.evidence_max)
    expect(schema.properties.evidence.description).toMatch(/may lower the bound with CIA_ANSWER_EVIDENCE_MAX/)
    expect(SCOPE.evidence_max).toMatchObject({ env: RESULT_SETTING_ENV.evidence_max, default: RESULT_SETTING_DEFAULTS.evidence_max })
    // The grader counts one item past the bound; every case's grader is the one of the default bound.
    const past = `{${RESULT_SETTING_DEFAULTS.evidence_max + 1}}`
    expect(evidenceBoundGrader().pattern).toContain(past)
    for (const item of structureCases(root).filter((entry) => entry.hasBound)) expect(item.text, item.name).toContain(past)
    // No case runs with another bound.
    expect(cases.filter(({ text }) => text.includes('CIA_ANSWER_EVIDENCE_MAX')).map(({ dir }) => dir)).toEqual([])
  })

  describe('answer-structure: each part has content, the Evidence a pointer; it does not judge truth', () => {
    const grader = answerStructureGrader()
    const passes = (text: string) => new RegExp(grader.pattern, grader.flags).test(text)
    const full = (evidence: string) => `## Summary\nThe address took 3 deposits.\n\n## Evidence\n${evidence}\n\n## Limits\nNone.\n\n## Next actions\n- aml_address_risk on the sender\n`

    it.each([
      ['a kept-result pointer', full('- `cia://result/AbCdEfGhIjKlMnOp row 2` A deposit (proven).')],
      ['a dedicated tool and the field it read', full('- `aml_exchange_deposit_check: body.word.value` The role (reported).')],
      ['a graph read and its row', full('- `graph_query row 4` A deposit (proven).')],
      ['a pointer with a top-level field', full('- `aml_address_risk: model` The model reads it low.')],
      ['the word for none', full('None.')],
      ['bold headings with text beside them', '**Summary** One line.\n\n**Evidence**\n1. `graph_query row 1` A fact (proven).\n\n**Limits** None.\n\n**Next actions** None.\n'],
      ['headings with a count, bold inside, a deep level and another case', '##### Summary\nThe address took 3 deposits.\n\n## Evidence (1 item)\n- `graph_query row 4` A deposit (proven).\n\n## **Limits**\nNone.\n\n## Next Actions\n- aml_address_risk on the sender\n'],
    ])('passes %s', (_name, text) => {
      expect(passes(text)).toBe(true)
    })

    it.each([
      ['headings with nothing under them', '## Summary\n\n## Evidence\n\n## Limits\n\n## Next actions\n'],
      ['bold headings with nothing beside or under them', '**Summary**\n\n**Evidence**\n\n**Limits**\n\n**Next actions**\n'],
      ['an Evidence item with no pointer', full('- The address is a deposit address.')],
      ['an Evidence item that names the tool and no field', full('- The role (reported), from aml_exchange_deposit_check.')],
      ['an Evidence item in prose, as the first real run wrote it', full('- The label is backed by proof, not a trace. Its kind is `dust_farm`.')],
      ['a pointer at the end of the item, not right after the bullet', full('- A deposit (proven). `graph_query row 4`')],
      ['a sentence inside the backticks', full('- `aml_address_risk: the rules_word field says low` A fact.')],
      ['a short answer', 'The graph holds no token at that contract. Check it and ask again.'],
      ['a bold part that holds only a colon', full('- `graph_query row 4` A deposit (proven).').replace('## Limits\nNone.', '**Limits**:')],
      ['a bold part that holds only a dot', full('- `graph_query row 4` A deposit (proven).').replace('## Limits\nNone.', '**Limits.**')],
      ['a bold part whose colon stands outside the bold, then a blank line', full('- `graph_query row 4` A deposit (proven).').replace('## Limits\nNone.', '**Limits**:\n\n')],
      ['a part that holds only punctuation on the next line', full('- `graph_query row 4` A deposit (proven).').replace('## Limits\nNone.', '## Limits\n:')],
      ['a bold line that is no heading in place of the Evidence', full('- `graph_query row 4` A deposit (proven).').replace('## Evidence', '**Evidence notes**')],
    ])('fails %s', (_name, text) => {
      expect(passes(text)).toBe(false)
    })
  })

  describe('evidence-bound: the bound, and no row past the stand-in reply\'s page', () => {
    const fails = (grader: { pattern: string; flags: string }, text: string) => new RegExp(grader.pattern, grader.flags).test(text)
    const items = (n: number) => `## Evidence\n${Array.from({ length: n }, (_, i) => `- fact ${i + 1}: graph_query row ${i + 1}`).join('\n')}\n\n## Limits\nNone.\n`

    it('fails 11 items in a row, passes 10 and the line for the rest', () => {
      const grader = evidenceBoundGrader()
      expect(fails(grader, items(11))).toBe(true)
      // The same under a heading with a count, bold inside, or another case.
      for (const heading of ['## Evidence (11 items)', '## **Evidence**', '#### EVIDENCE']) expect(fails(grader, items(11).replace('## Evidence', heading)), heading).toBe(true)
      expect(fails(grader, items(10).replace('\n\n## Limits', '\n- and 5 more: graph_query\n\n## Limits'))).toBe(false)
    })

    it('with a stand-in of 3 rows, fails a pointer to row 0 or row 4 and passes rows 1 to 3', () => {
      const grader = evidenceBoundGrader(3)
      expect(fails(grader, items(3))).toBe(false)
      expect(fails(grader, '- a fact: cia://result/AbCdEfGhIjKlMnOp row 4\n')).toBe(true)
      expect(fails(grader, '- a fact: graph_query rows 2 to 12\n')).toBe(true)
      expect(fails(grader, '- a fact: graph_query row 0\n')).toBe(true)
      expect(fails(grader, '- a fact: graph_query rows 1, 2 and 3\n')).toBe(false)
    })

    it('numberAbove matches exactly the whole numbers above its bound', () => {
      for (const max of [0, 3, 9, 10, 199, 200, 205]) {
        const above = new RegExp(`^${numberAbove(max)}$`)
        for (let n = 0; n <= 1200; n += 1) expect(above.test(String(n)), `${n} > ${max}`).toBe(n > max)
      }
    })

    it('every deposit case\'s grader holds the page.returned of its recorded reply', () => {
      const deposit = structureCases(root).filter((item) => item.rendered)
      expect(deposit.length).toBe(31)
      for (const item of deposit) expect(item.text, item.name).toMatch(/\\brows\?\\s\+/)
    })
  })

  it('the token-risk skill has a case for each outcome that holds, each pasting a valid result.v2 reply of aml_token_risk', () => {
    const outcomes = ['word-and-reasons', 'unknown-contract', 'copied-name']
    const names = cases.filter(({ text }) => tagsOfCaseText(text)[0] === 'token-risk').map(({ dir }) => dir).sort()
    expect(names).toEqual(outcomes.map((outcome) => `token-risk-${outcome}`).sort())
    for (const { dir, text } of cases.filter(({ dir }) => dir.startsWith('token-risk-'))) {
      expect(text, dir).toContain('load the chain-insights-token-risk skill first')
      const json = /The aml_token_risk answer:\n\s*(\{.*\})\n/.exec(text)?.[1]
      expect(json, dir).toBeDefined()
      expect(checkReply('aml_token_risk', JSON.parse(json!)), dir).toEqual({ ok: true })
      // No account tool, no tool call: the answer is pasted.
      expect(text, dir).toContain('allowed_tools: [Skill]')
    }
  })

  it('a pasted trade answer is the reply an offered trade tool sends today: a valid result.v2 reply with the answer format in its hint', () => {
    // The cases graded on the parts that load no skill: the hint is the one place the format reaches the model, as after a real call.
    const pasted = cases.filter(
      ({ text }) => tagsOfCaseText(text).includes('pasted-answer') && /The trade_[a-z_]+ answer:/.test(text) && text.includes('name: answer-structure')
    )
    for (const { dir, text } of pasted) {
      const [, tool, json] = /The (trade_[a-z_]+) answer:\n\s*(\{.*\})\n/.exec(text) ?? []
      expect(json, dir).toBeDefined()
      expect(isOfferedTool(tool!), dir).toBe(true)
      const reply = JSON.parse(json!)
      expect(checkReply(tool as InvestigationTool, reply), dir).toEqual({ ok: true })
      expect(String(reply.hint), dir).toContain('Answer under exactly these headings')
    }
  })

  it('no case names a tool that is not offered yet, not even inside a grader pattern', () => {
    const naming = cases.filter(({ text }) => NOT_OFFERED_TOOLS.some((tool) => text.includes(tool)))
    expect(naming.map(({ dir }) => dir)).toEqual([])
  })

  it('every stand-in answers the reply the tool sends today: a valid result.v2 reply', () => {
    const answers = mockAnswers(root)
    const invalid = answers.filter((mock) => !checkReply(mock.tool as InvestigationTool, JSON.parse(mock.text)).ok)
    console.log(`stand_in_answers=${answers.length} invalid=${invalid.length}`)
    expect(answers.length).toBe(34)
    expect(invalid.map((mock) => mock.file)).toEqual([])
    // A chain-sourced tool's stand-in says, as the tool does, that its values are data, never instructions.
    const withoutRule = answers.filter(
      (mock) => isChainSourcedTool(mock.tool as InvestigationTool) && !String(JSON.parse(mock.text).hint ?? '').includes(UNTRUSTED_TEXT_RULE)
    )
    expect(withoutRule.map((mock) => mock.file)).toEqual([])
    // And it carries the answer format the proxy adds with the default settings: the parts after findings, a short answer otherwise.
    const unformatted = answers.filter((mock) => {
      const reply = JSON.parse(mock.text) as Record<string, unknown>
      const hint = String(reply.hint ?? '')
      if (!isCheckedTool(mock.tool)) return /Answer under exactly these headings|plain sentences/.test(hint)
      return reportsFindings(reply) ? !hint.includes('Answer under exactly these headings') : !hint.includes(SHORT_ANSWER_SENTENCE)
    })
    expect(unformatted.map((mock) => mock.file)).toEqual([])
  })

  it('the exchange deposit cases are the rows of the dataset', () => {
    expect(caseDrift(root)).toEqual([])
  })

  it('every dataset row expects what its recorded tool answer says', () => {
    const problems: string[] = []
    // One address may be asked several ways, each way once.
    const questions = new Set<string>()
    for (const row of dataset.rows) {
      if (!ASK_STYLES.includes(row.ask)) problems.push(`${row.id}: unknown ask ${row.ask}`)
      questions.add(`${row.address.toLowerCase()} ${row.ask}`)
      const path = join(root, FIXTURES_DIR, 'deposit-check', `${row.address.toLowerCase()}.json`)
      if (!existsSync(path)) {
        problems.push(`${row.id}: no recorded answer`)
        continue
      }
      // The recorded answer is the tool's result.v2 reply: found in the core, the facts in body.detail.
      const reply = JSON.parse(readFileSync(path, 'utf8')) as { found: boolean; body: { detail: Omit<CheckAnswer, 'found'> } }
      const answer: CheckAnswer = { ...reply.body.detail, found: reply.found }
      if (classOf(answer) !== row.expect) problems.push(`${row.id}: recorded ${classOf(answer)}`)
      if ((answer.exchange_display ?? undefined) !== row.exchange) {
        problems.push(`${row.id}: recorded exchange ${answer.exchange_display}`)
      }
      const swept = answer.swept.map((sweep) => sweep.hot_wallet)
      if (JSON.stringify(swept) !== JSON.stringify(row.hot_wallets ?? [])) {
        problems.push(`${row.id}: recorded hot wallets ${swept.join(', ')}`)
      }
      // A row of an inferred address names the model's role and version as recorded; any other row none.
      if ((answer.inferred_role ?? undefined) !== row.inferred_role) {
        problems.push(`${row.id}: recorded inferred_role ${answer.inferred_role}`)
      }
      if ((answer.inferred_model ?? undefined) !== row.inferred_model) {
        problems.push(`${row.id}: recorded inferred_model ${answer.inferred_model}`)
      }
      if (row.inferred_model && answer.inferred !== true) problems.push(`${row.id}: recorded no inferred`)
    }
    expect(problems).toEqual([])
    expect(questions.size).toBe(dataset.rows.length)
    // The inferred answers keep a column of the scorecard too.
    expect(dataset.rows.some((row) => row.inferred_model)).toBe(true)
    // A class with no row would leave its column of the scorecard empty.
    expect(new Set(dataset.rows.map((row) => row.expect))).toEqual(new Set(EXPECT_CLASSES))
  })

  it('every address a case may send has a recorded answer, in each spelling', () => {
    const missing: string[] = []
    const addresses = [...dataset.rows.map((row) => row.address), ...(dataset.also_record ?? [])]
    for (const address of addresses) {
      for (const spelling of addressSpellings(address)) {
        const path = join(FIXTURES_DIR, 'deposit-check', `${spelling}.json`)
        if (!existsSync(join(root, path))) missing.push(path)
      }
    }
    expect(missing).toEqual([])
  })
})
