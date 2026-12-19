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
import { tagsOfCaseText } from '../scripts/eval-kpis.mjs'
import { structureReason } from '../scripts/structure-graders.mjs'
import { mockAnswers } from '../scripts/eval-mocks-v2.mjs'
import { UNTRUSTED_TEXT_RULE, isChainSourcedTool, type InvestigationTool } from '../src/mcp/result/core.js'
import { checkReply } from '../src/mcp/result/tools.js'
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

const SKILL_TAGS = ['subnet', 'address-risk', 'aml-exchange', 'cypher', 'dex', 'transaction-risk', 'virtuals', 'volume-origin']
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

  it('the answer format graders stand in exactly the 68 cases whose answer follows an investigation tool', () => {
    const all = structureCases(root)
    const carrying = all.filter((item) => item.has)
    console.log(`cases=${all.length} carrying_answer_structure=${carrying.length}`)
    expect(carrying).toHaveLength(68)
    expect(all.filter((item) => item.has !== item.should).map((item) => item.name)).toEqual([])
    // A plan writes no answer: no plan-only case carries them.
    expect(carrying.filter((item) => tagsOfCaseText(item.text).includes('plan-only'))).toEqual([])
    for (const item of carrying) {
      expect(item.text, item.name).toMatch(/\n    name: evidence-bound\n/)
    }
  })

  it('carries the graders after any investigation tool but the task context, a meta tool too', () => {
    const yaml = (tags: string, prompt: string) => `tags: [cypher, ${tags}]\nexecution:\n  prompt: |\n    ${prompt}\ngraders: []\n`
    expect(structureReason(yaml('tool-call', 'Call meta_schema for robinhood.'))).not.toBeNull()
    expect(structureReason(yaml('tool-call', 'Call meta_session_context first.'))).toBeNull()
    expect(structureReason(yaml('pasted-answer', 'The tool refused the query: rate limited.'))).not.toBeNull()
    expect(structureReason(yaml('pasted-answer', 'What does a hop mean?'))).toBeNull()
    expect(structureReason(yaml('plan-only', 'Write the graph_query you would send.'))).toBeNull()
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
