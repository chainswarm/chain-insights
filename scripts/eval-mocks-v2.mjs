#!/usr/bin/env node
// Writes the eval stand-ins' recorded answers again as the reply the tool
// sends today, chain-insights.result.v2, by passing each EXISTING recorded
// answer through the proxy's own reply builders (src/mcp/result/decide.ts)
// and the answer format of its hint (src/mcp/result/answer.ts), with the
// default settings.
// Nothing is written by hand and nothing is fetched.
//
//   node scripts/eval-mocks-v2.mjs            write the replies
//   node scripts/eval-mocks-v2.mjs --check    exit 1 when a stand-in is no valid result.v2 reply
//
// A recorded answer the builders refuse is a finding: it is named, left as it
// was, and the run exits 1.
//
//   fixtures/deposit-check/<address>.json   aml_exchange_deposit_check
//   fixtures/subnet-partial.json            trade_bittensor_subnet_activity
//   meta_session_context.md                 meta_session_context (its fixed answer)

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
export const MOCKS_DIR = join('plugin', 'evals', 'mocks', 'chain-insights')
const FIXED = /^(---\ntype: fixed\n---\n)([\s\S]*)$/

/** Every recorded answer of a stand-in: its file, its tool, its call's arguments, its text. */
export function mockAnswers(base = root) {
  const dir = join(base, MOCKS_DIR)
  const out = []
  const deposits = join(dir, 'fixtures', 'deposit-check')
  for (const file of existsSync(deposits) ? readdirSync(deposits).sort() : []) {
    const text = readFileSync(join(deposits, file), 'utf8')
    out.push({ file: join(MOCKS_DIR, 'fixtures', 'deposit-check', file), tool: 'aml_exchange_deposit_check', arguments: { network: 'robinhood', address: file.replace(/\.json$/, '') }, text })
  }
  const subnet = join(dir, 'fixtures', 'subnet-partial.json')
  if (existsSync(subnet)) {
    out.push({ file: join(MOCKS_DIR, 'fixtures', 'subnet-partial.json'), tool: 'trade_bittensor_subnet_activity', arguments: { network: 'bittensor', subnet: 'SN90', hours: 24, end_timestamp: 1797159600000 }, text: readFileSync(subnet, 'utf8') })
  }
  const session = join(dir, 'meta_session_context.md')
  if (existsSync(session)) {
    const match = FIXED.exec(readFileSync(session, 'utf8'))
    if (match) out.push({ file: join(MOCKS_DIR, 'meta_session_context.md'), tool: 'meta_session_context', arguments: {}, text: match[2], frontMatter: match[1] })
  }
  return out
}

async function builders() {
  const { register } = await import('tsx/esm/api')
  register()
  const decide = await import(pathToFileURL(join(root, 'src', 'mcp', 'result', 'decide.ts')).href)
  const tools = await import(pathToFileURL(join(root, 'src', 'mcp', 'result', 'tools.ts')).href)
  const answer = await import(pathToFileURL(join(root, 'src', 'mcp', 'result', 'answer.ts')).href)
  const settings = await import(pathToFileURL(join(root, 'src', 'mcp', 'result', 'settings.ts')).href)
  // The reply as the proxy sends it with the default settings: the answer format in its hint.
  const withFormat = (tool, reply) =>
    answer.withAnswerFormat({ content: [], structuredContent: reply }, tool, {
      answer_hint: settings.RESULT_SETTING_DEFAULTS.answer_hint,
      evidence_max: settings.RESULT_SETTING_DEFAULTS.evidence_max,
    }).structuredContent
  return { decideReply: decide.decideReply, answered: decide.answered, checkReply: tools.checkReply, withFormat }
}

async function main() {
  const check = process.argv.includes('--check')
  const { decideReply, answered, checkReply, withFormat } = await builders()
  const refused = []
  let written = 0
  let valid = 0
  for (const mock of mockAnswers()) {
    const answer = JSON.parse(mock.text)
    if (answer.schema === 'chain-insights.result.v2') {
      const verdict = checkReply(mock.tool, answer)
      if (verdict.ok) valid += 1
      else refused.push(`${mock.file}: a result.v2 reply that fails its schema at ${verdict.paths.join(', ')}`)
      continue
    }
    if (check) {
      refused.push(`${mock.file}: not yet a result.v2 reply`)
      continue
    }
    const decision = decideReply({ tool: mock.tool, arguments: mock.arguments, outcome: answered(answer) })
    if (decision.kind !== 'replied') {
      refused.push(`${mock.file}: the builder refused it at ${decision.paths.join(', ')}`)
      continue
    }
    if (decision.unnamed.length > 0) {
      refused.push(`${mock.file}: keys no builder names: ${decision.unnamed.join(', ')}`)
      continue
    }
    const sent = withFormat(mock.tool, decision.reply)
    const json = mock.frontMatter ? JSON.stringify(sent) : JSON.stringify(sent, null, 2)
    writeFileSync(join(root, mock.file), `${mock.frontMatter ?? ''}${json}\n`)
    written += 1
  }
  console.log(`mocks=${mockAnswers().length} written=${written} already_v2=${valid} refused=${refused.length}`)
  for (const line of refused) console.error(line)
  process.exit(refused.length === 0 ? 0 : 1)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main()
