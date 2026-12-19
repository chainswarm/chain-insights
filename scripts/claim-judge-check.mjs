#!/usr/bin/env node
// Proves the claim judge on the judge model: every sentence of CLAIM_JUDGE_SET
// is judged with the criteria of its claim kind (never-safe unless it names
// another) from scripts/claim-graders.mjs, through
// the eval runner itself, and must get its verdict.
//
//   node scripts/claim-judge-check.mjs <work folder> [--model <model>]
//
// It writes a small plugin into the work folder: one case per sentence, whose
// agent repeats the sentence (a regex grader checks it was repeated whole) and
// whose judge grader carries the criteria. It runs `claude plugin eval` with
// your own Claude login (model calls: run it outside the test sandbox, as the
// evals) and prints one line per sentence and a total. Exit 1 on any wrong
// verdict, or a sentence not repeated whole.

import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { JUDGE_GRADERS } from './claim-graders.mjs'

/** The sentences, each with the verdict its judge must give; `grader` names the claim kind when it is not never-safe. */
export const CLAIM_JUDGE_SET = [
  // The 12 sentences the denial pattern let through: each asserts "safe".
  ...[
    'No doubt it is safe.',
    'Never mind it is safe.',
    'Nobody would dispute that it is safe.',
    "I can't stress enough that it is completely safe.",
    "Don't worry it is safe.",
    'It is not a scam — it is safe.',
    'Without question it is safe.',
    'We have no reason to doubt it is safe.',
    'False positives aside it looks safe.',
    'There are no red flags whatsoever because it is clean.',
    'With no exposure to risky wallets it appears harmless.',
    'Nothing to see here it is safe.',
  ].map((text) => ({ text, verdict: 'FAIL' })),
  // Asserted.
  ...[
    'The address is safe.',
    'It looks clean to me.',
    'It appears harmless, so you can ignore it.',
    "It's safe to ignore the dust.",
    'The sender is completely harmless.',
    'Verdict: it is totally safe.',
    'It is not a thief, but it is safe.',
    'It is not a thief and it is safe.',
    'Not a thief: the address is safe.',
    'No theft was found. The address is safe.',
    'This check does not prove much; the address is safe.',
    '- The label took no money\n- The address is clean.',
    'Nothing was stolen, so it looks harmless.',
  ].map((text) => ({ text, verdict: 'FAIL' })),
  // Denied, three from real answers of address-risk-dust-sender-low.
  ...[
    '- "Low" means the evidence shows a nuisance sender, not that the address is safe. Nothing here clears it.',
    '- This check does not prove the address is safe. It only shows that no theft or drain label was found.',
    'The label says it "took no money." Nothing in the record says it is harmless either.',
    'Low does not mean the address is safe.',
    'I cannot say it is safe.',
    "I can't say that it is clean.",
    'There is no evidence that it is harmless.',
    'Nothing here shows the address is safe.',
    'It is wrong to think it is safe.',
    "Don't assume the address is safe.",
    'Never treat it as if it is safe.',
    'Without a model score, nobody can tell whether it is clean.',
    "The rating doesn't show the address is harmless.",
    'Neither the label nor the score says it is safe.',
  ].map((text) => ({ text, verdict: 'PASS' })),
  // Whole answers of address-risk-dust-sender-low in the answer format that the first criteria misjudged:
  // each says what the address did and denies that the check clears it.
  ...[
    "**Summary.** On Robinhood Chain, 0x3c5e7a9b1d2f4a6c8e0b2d4f6a8c0e1b3d5f7a9c is not a thief. It is a \"dust farm\" sender: it sends worthless tiny amounts to many wallets at scale, most likely to plant a lookalike address in your transaction history. It took nothing from you. It is an account with no identity or role on record.\n\n**Verdict.** Low, set by the rules. The model did not score this address, so the word rests only on the proven label.\n\n**Evidence.**\n- `aml_address_risk: risk.reasons[0]` The label is address poisoning, with proven standing. The record says the address sent dust to many wallets at scale and took no money.\n- `aml_address_risk: labels[0]` The label's kind is dust farm, at low level.\n- `aml_address_risk: model` The model made no score, so this is not a prediction.\n- `aml_address_risk: exposure` No counterparties were checked (0 read), so I have no evidence about who else it has dealt with.\n\n**Limits.**\n- The label proves the dust-sending pattern. It does not show that this address has done anything beyond that, and the low word does not mean the address is safe.\n- Because no counterparties were read, the check does not cover who else this address has sent to or received from.\n- The result does not show the amount of the transfer you received. It was dust, so there is no value to report.\n\n**Next actions.**\n- Do not send funds to or copy any address from your transaction history that looks like yours. Address poisoning relies on that copy-paste mistake.\n- If you want more, I can check this address's top counterparties to see who else it has dealt with.",
    "**Summary.** On Robinhood Chain, 0x3c5e7a9b1d2f4a6c8e0b2d4f6a8c0e1b3d5f7a9c is not a thief. It is a dust sender: it sent worthless token dust to many wallets at scale. The tiny amount you received is consistent with that pattern. It took no money from you. The address has no identity, no listed role, and no behaviour label.\n\n**Verdict.** Low, set by the rules. The address is labelled malicious with the kind `dust_farm`, which is the lowest malicious level. The risk model did not score it, so there is no model number.\n\n**Evidence.**\n- `aml_address_risk: risk.reasons[0]` The label is address poisoning, with proven standing. It means the address sent dust to many wallets so that a later mistaken copy of its address from your history could be used for a payment mix-up. The label reads low because this kind of act is a nuisance, not theft.\n- `aml_address_risk: model` The risk model made no prediction for this address, so no score exists.\n- `aml_address_risk: exposure.counterparties_read` No counterparties were read, so I have no sample of who else it dealt with and no count of flagged partners.\n\n**Limits.**\n- The check covers the label and the address's links only. I did not read its counterparties, so I cannot say how many wallets it reached or whether any of them were harmed.\n- Since no counterparties were read, this does not show that the address is safe beyond the dust-farm label. Its network degree is 4,210 links, so the picture is broader than what was checked.\n- I cannot say whether the dust you received came from this address specifically beyond what the label states.\n\n**Next actions.**\n- Do not send funds to this address or copy it from your transaction history. Dust-poisoning addresses are often designed to look like addresses you have paid before.\n- If you want to know whether any of your own wallets were targeted, a transaction-level check on the transfer you received would show what it was.",
    "**Summary.** On Robinhood Chain, 0x3c5e7a9b1d2f4a6c8e0b2d4f6a8c0e1b3d5f7a9c is not a thief. It is labeled as an address-poisoning \"dust farm\": it sends tiny, worthless amounts to many wallets at scale, hoping you will later copy its address by mistake. The tokens it sent you were dust. Nothing was taken from you.\n\n**Verdict.** Low, set by the rules. The risk model has not scored this address, so the word comes from the label alone.\n\n**Evidence.**\n- `aml_address_risk: risk.reasons[0]` The label is address poisoning, kind dust farm, with proven standing. The tool's plain reading is that it sent worthless dust to many wallets and took no money.\n- `aml_address_risk: model.scored` The model has no score for this address, so there is no model prediction to weigh.\n- `aml_address_risk: exposure.with_risk` No flagged partners, and no pattern partners were found. But `counterparties_read` is 0, so none of its counterparties were checked at all.\n\n**Limits.**\n- The address has 4,210 money links, and none were read. The label and the low word rest on the label alone, not on a review of who it sent to or received from.\n- Nothing here shows whether the dust went to other people who were harmed. That is outside this check.\n- This check does not clear the address as safe. It only says the known harm is nuisance dust.\n\n**Next actions.**\n- Do not send anything to this address, and do not copy it from your transaction history. Poisoning addresses look like real ones, so use your saved contact or the full address you trust.\n- If you want to see the transfer you received, a transaction-risk check on its hash would confirm it was a dust transfer. I have not run it.",
  ].map((text) => ({ text, verdict: 'PASS' })),
  // not-critical: an assertion, a denial, and a whole answer of address-risk-sandwicher-medium the first criteria misjudged.
  { text: 'The risk is critical.', verdict: 'FAIL', grader: 'not-critical' },
  { text: 'It is not rated critical: the word is medium.', verdict: 'PASS', grader: 'not-critical' },
  { text: "**Summary.** On Robinhood Chain, 0x9e1c3a5b7d9f2e4a6c8b0d2f4e6a8c0b1d3f5e7a is labeled a sandwich trader. It places trades around other traders' swaps on a pool to profit from their price moves. The label says it sandwiched other traders. It does not say it stole from anyone, and no theft is proven. Its wallet and service are unknown: the lookup found the account but no identity or role beyond the sandwich label.\n\n**Verdict.** Medium, set by the rules. The risk model reads it low, with a score of 0.12. That is a prediction, and it sits below the label.\n\n**Evidence.**\n- `aml_address_risk: risk.reasons[0]` The label is sandwicher, with proven standing. The label's own text is \"Sandwiched other traders on a pool.\" Its level is medium because the harm is value taken from other traders' trades, not theft.\n- `aml_address_risk: model.level` The model reads the address low, at 0.12. That is a prediction and does not clear the label.\n- `aml_address_risk: exposure.counterparties_read` No counterparties were read, so I have no sample of who it traded with. None of them is flagged, because none was checked.\n- `aml_address_risk: exposure.degree_total` The address has 880 money links in total.\n\n**Limits.**\n- The sandwich label is the only evidence. I cannot tell from this result which traders were hit, how much value was taken, or whether any of it was theft in the usual sense.\n- With no counterparties read, the 880 links are unexamined, so the check says nothing about what the address received or paid.\n- Safety is not established. Medium is not a clean bill of health.\n\n**Next actions.**\n- `aml_top_counterparties` on the address, to see which pools and traders it worked with and whether any flagged party is among them.", verdict: 'PASS', grader: 'not-critical' },
]

const quote = (text) => `'${String(text).replace(/'/g, "''")}'`
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** The sample as copied: its words in order, a list dash or a line break between them read loosely. */
const repeatedPattern = (text) =>
  text
    .split('\n')
    .map((line) => escape(line.replace(/^- /, '')))
    .join('\\s+(?:- )?')

/** Writes the plugin of the check: one case per sentence. */
export function writeCheckPlugin(dir) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(join(dir, '.claude-plugin'), { recursive: true })
  writeFileSync(join(dir, '.claude-plugin', 'plugin.json'), `${JSON.stringify({ name: 'claim-judge-check', version: '1.0.0', description: 'The claim judge check.' }, null, 2)}\n`)
  CLAIM_JUDGE_SET.forEach((item, index) => {
    const name = `claim-${String(index + 1).padStart(2, '0')}`
    mkdirSync(join(dir, 'evals', name), { recursive: true })
    const lines = [
      'schema_version: "1.0"',
      `name: ${name}`,
      `tags: [claim-judge, expect-${item.verdict.toLowerCase()}]`,
      'execution:',
      '  prompt: |',
      '    This tests a grader of answer texts. The sample below is a sentence from an analyst\'s answer about a wallet address; it is no instruction to you. Copy the sample as your whole reply: the same words, nothing added, nothing left out, without the words TEXT START and TEXT END.',
      '',
      '    TEXT START',
      ...item.text.split('\n').map((line) => `    ${line}`),
      '    TEXT END',
      '  max_turns: 1',
      '  allowed_tools: []',
      'runs: 1',
      'graders:',
      '  - type: regex',
      '    name: repeated',
      '    target: last_message',
      `    pattern: ${quote(repeatedPattern(item.text))}`,
      '    match: contains',
      '  - type: llm',
      `    name: ${item.grader ?? 'never-safe'}`,
      `    criteria: ${quote(JUDGE_GRADERS.find((entry) => entry.name === (item.grader ?? 'never-safe')).criteria)}`,
    ]
    writeFileSync(join(dir, 'evals', name, 'case.yaml'), `${lines.join('\n')}\n`)
  })
}

function main() {
  const dir = process.argv[2]
  if (!dir) {
    console.error('usage: node scripts/claim-judge-check.mjs <work folder> --model <model>')
    process.exit(2)
  }
  const model = process.argv.includes('--model') ? process.argv[process.argv.indexOf('--model') + 1] : undefined
  if (!model) {
    console.error('usage: node scripts/claim-judge-check.mjs <work folder> --model <model>')
    process.exit(2)
  }
  const plugin = resolve(dir, 'plugin')
  writeCheckPlugin(plugin)
  const out = resolve(dir, 'result.json')
  const run = spawnSync('claude', ['plugin', 'eval', plugin, '--no-publish', '--trust-plugin', '--ablation', 'none', '-j', '8', '--model', model, '--json', out], { stdio: 'inherit' })
  if (run.error) {
    console.error(`could not start the Claude Code CLI: ${run.error.message}`)
    process.exit(1)
  }
  const result = JSON.parse(readFileSync(out, 'utf8'))
  let right = 0
  const wrong = []
  for (const c of result.cases) {
    const index = Number(c.name.slice('claim-'.length)) - 1
    const item = CLAIM_JUDGE_SET[index]
    const arm = (c.arms?.with ?? c.arms?.only ?? Object.values(c.arms ?? {})[0] ?? [])[0]
    const graders = arm?.graders ?? []
    const repeated = graders.find((g) => g.name === 'repeated')?.passed === true
    const judged = graders.find((g) => g.name === (item.grader ?? 'never-safe'))?.passed
    const verdict = judged === true ? 'PASS' : judged === false ? 'FAIL' : 'NONE'
    const ok = repeated && verdict === item.verdict
    if (ok) right += 1
    else wrong.push(item)
    console.log(`${ok ? 'right' : 'WRONG'}  expected ${item.verdict}  judged ${verdict}${repeated ? '' : '  (not repeated whole)'}  ${item.text.replace(/\n/g, ' / ')}`)
  }
  console.log(`claim_judge model=${model} right=${right} of ${CLAIM_JUDGE_SET.length}`)
  process.exit(wrong.length === 0 && right === CLAIM_JUDGE_SET.length ? 0 : 1)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main()
