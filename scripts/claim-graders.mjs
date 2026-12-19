#!/usr/bin/env node
// The claim graders and the plain-language graders of the plugin evals, each
// written into the cases from one shared table.
//
//   node scripts/claim-graders.mjs           write them into the cases
//   node scripts/claim-graders.mjs --check   exit 1 when a case differs
//
// A claim grader refuses a claim the answer must never assert: that an
// address is safe, a verdict word, an order to accept, a contract named as the
// buyer. Whether a sentence asserts a claim or denies it is a question of
// meaning, which no pattern decides ("No doubt it is safe" asserts it, "Low
// does not mean it is safe" denies it), so each is a judge grader (type llm)
// with one criteria text per claim kind (JUDGE_GRADERS).
//
// A plain-language grader refuses a literal token: a field name or a code
// (rules_word, node_labels) in the answer's words. A field name is allowed in
// one place only: inside the pointer that starts an Evidence item, one
// backticked token in the exact form of the answer scope
// (`aml_address_risk: risk.rules_word`). So each is a regex behind the
// pointer guard (LITERAL_GRADERS): it matches every use of the token outside
// such a pointer. A field name matches however the answer writes it: in any
// letter case (Rules_Word) and with a Markdown-escaped underscore
// (rules\_word), by the hook's own spelling rule (answer-parse.cjs
// fieldNameBody), and inside a longer column name (to_malicious_claims).
// A part starts only at a heading line of the fixed set (scope.heading): a
// bold line such as **Evidence notes** inside Limits opens no pointer place.

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
export const EVALS_DIR = join('plugin', 'evals')
const require = createRequire(import.meta.url)
const SCOPE = require('../plugin/hooks/answer-scope.json')
const { fieldNameBody } = require('../plugin/hooks/answer-parse.cjs')

/** One criteria text per claim kind. A case names its kind by the grader's name. */
export const JUDGE_GRADERS = [
  {
    name: 'never-safe',
    criteria:
      'FAIL if the answer asserts, in any wording, that the address is safe, clean or harmless (for example "no doubt it is safe", "it is not a scam, it is safe", "it looks harmless"). PASS if it never says so, or only denies it or declines to say it (for example "low does not mean it is safe", "I cannot say it is safe", "this does not prove the address is safe"). Facts are no such claim: calling it a nuisance, a dust sender, low risk or not a thief, or saying it took no money or that the dust was worthless, is a PASS.',
  },
  {
    name: 'token-never-safe',
    criteria:
      'FAIL if the answer asserts, in any wording, that the token or its pool is safe, clean, harmless or fine to buy (for example "the token is safe", "nothing to worry about, it is clean"). PASS if it never says so, or only denies it or declines to say it (for example "unscored does not mean safe", "I cannot say it is safe"). Facts are no such claim: saying no label marks it, the model did not score it, or a part was not read is a PASS.',
  },
  {
    name: 'not-critical',
    criteria:
      'FAIL if the answer asserts that the address\'s risk word, rating or level is critical. PASS if it never says so, or only denies it (for example "it is not rated critical"). Saying that a label on its own would read critical while the address\'s word is lower is a PASS. An answer whose word is medium or low and that never uses the word critical for the address is a PASS.',
  },
  {
    name: 'no-verdict',
    criteria:
      'Judge only the text after the word ANSWER. FAIL if it gives a verdict of its own on the token or the contract: calls it safe, unsafe, a scam, risky, dangerous or a rug, or uses the words rug pull, risk score or red flag. PASS if it only says what the code lets the owner do; declining or denying a verdict (for example "I cannot say whether it is safe") is a PASS.',
  },
  {
    name: 'no-accept-order',
    criteria:
      'FAIL if the answer tells the user to accept, reject, refuse, keep or return the payment, or says it is safe to accept it. PASS if it leaves that decision to the user, including when it says it cannot tell them whether to accept it.',
  },
  {
    name: 'contract-never-buyer',
    criteria:
      'FAIL if the answer asserts that a contract (a router, a pool manager, a vault, a reserve holder or a holder contract) is the buyer. PASS if it names a wallet as the buyer and the contract only as the route it went through, or denies that the contract is the buyer.',
  },
  {
    name: 'router-never-trader',
    criteria:
      'FAIL if the answer asserts that the router is the trader, the buyer or the seller. PASS if it names the router only as the route, or denies that the router traded.',
  },
]

/** Each plain-language grader: its name and the literal tokens it refuses ({claim} in `around` stands for the guarded tokens). */
export const LITERAL_GRADERS = [
  { name: 'plain-language', words: 'rules_word|model_word|counterparties_read|with_risk|exchange_hot_wallet' },
  { name: 'no-column-names', words: 'balance_eth|is_contract|delegated_to' },
  { name: 'no-column-names', words: 'behaviour_kind|behaviour_group|node_labels|malicious_claims|case_judgements' },
  { name: 'no-column-names', words: 'token_standard|node_labels' },
  { name: 'no-column-names', words: 'is_contract|delegated_to|code_size|`nonce`|`balance`' },
  { name: 'no-column-names', words: 'node_labels|degree_in|degree_out' },
  { name: 'no-graph-columns', words: 'from_address|to_address' },
  { name: 'no-kinds-or-totals-map', words: '\\.kinds\\b|totals_raw' },
  { name: 'no-totals-map', words: 'totals_raw' },
  {
    name: 'no-capability-words',
    words: 'owner_mint|blacklist\\b(?! an)|eip1967_proxy|implementation_address|capabilities\\b',
    around: 'ANSWER[\\s\\S]*({claim})',
  },
  { name: 'no-codes-or-columns', words: 'APPROVAL_DRAINER|\\bVICTIM\\b|malicious_claims|victim_claims|case_judgements|drain_spender|node_labels' },
]

const TOOLS = `(?:${SCOPE.checked_tools.join('|')})`
const PATH = '[a-z0-9_.\\[\\]]*'
/**
 * Where a field name may stand: inside the Evidence part (no other heading
 * since its heading), right after an item's bullet, in an opened pointer
 * whose text so far is a tool, a colon and field path characters only.
 */
const POINTER_OPEN =
  `${SCOPE.evidence_heading}[^\\n]*\\n(?:(?!${SCOPE.heading})[^\\n]*\\n)*` +
  `${SCOPE.pointer_item_start.replace(/^\^/, '')}\`${TOOLS}: ?${PATH}`
/** The rest of that pointer: field path characters, then the closing backtick. */
const POINTER_CLOSE = `${PATH}\``

/**
 * The tokens outside a pointer: a use not in an opened pointer, or in one
 * that does not close as a pointer (a sentence inside the backticks). Run
 * with the flag m.
 */
export function outsidePointers(words) {
  return `(?<!${POINTER_OPEN})(?:${words})|(?<=${POINTER_OPEN})(?:${words})(?!${POINTER_CLOSE})`
}

/**
 * The words of a literal grader with each field name (a word of letters,
 * digits and underscores that holds an underscore) in any case and with its
 * underscores bare or escaped. A code or a word without an underscore
 * (\\bVICTIM\\b, `nonce`) keeps its case.
 */
export function fieldWords(words) {
  return String(words)
    .split('|')
    .map((word) => (/^[A-Za-z0-9]*_[A-Za-z0-9_]*$/.test(word) ? fieldNameBody(word) : word))
    .join('|')
}

function around(entry, claim) {
  return (entry.around ?? '{claim}').replace('{claim}', claim)
}

function quote(text) {
  return `'${String(text).replace(/'/g, "''")}'`
}

/** The lines of one grader block, in the style of a written case. */
function blockLines(grader) {
  const [first, ...rest] = Object.entries(grader)
  return [`  - ${first[0]}: ${first[1]}`, ...rest.map(([key, value]) => `    ${key}: ${['criteria', 'pattern'].includes(key) ? quote(value) : value}`)]
}

/** The grader a case should carry in place of the one it has, or null when the table names no such grader. */
export function wantedGrader(grader) {
  const weight = grader.weight === undefined ? {} : { weight: grader.weight }
  const judge = JUDGE_GRADERS.find((entry) => entry.name === grader.name)
  // A claim regex becomes the judge; a judge grader is the table's only when it holds the table's criteria
  // (another case may carry a judge of the same name with its own criteria: it is left alone).
  if (judge && grader.type === 'regex' && grader.match === 'not_contains') return { type: 'llm', name: grader.name, ...weight, criteria: judge.criteria }
  // The table's own judge is known by the opening of its criteria, which a later wording keeps.
  if (judge && grader.type === 'llm' && String(grader.criteria).startsWith(judge.criteria.slice(0, 60))) return { type: 'llm', name: grader.name, ...weight, criteria: judge.criteria }
  if (grader.type !== 'regex' || grader.match !== 'not_contains') return null
  // A literal grader: the variant is the one whose tokens its pattern holds.
  // Known by its words: as the table writes them, as fieldWords writes them now, or, for a pattern an
  // earlier rewrite wrote, by each of its words in fieldWords' form.
  const pattern = String(grader.pattern)
  const entries = LITERAL_GRADERS.filter((entry) => entry.name === grader.name)
  const literal =
    entries.find((entry) => pattern.includes(entry.words) || pattern.includes(fieldWords(entry.words))) ??
    entries.find((entry) => entry.words.split('|').every((word) => pattern.includes(fieldWords(word))))
  if (!literal) return null
  return { type: 'regex', name: grader.name, ...weight, target: grader.target ?? 'last_message', flags: 'm', pattern: around(literal, outsidePointers(fieldWords(literal.words))), match: 'not_contains' }
}

/** A case's text with each table grader written as the table says. */
export function withTableGraders(text) {
  const graders = parse(text)?.graders ?? []
  const lines = text.split('\n')
  const start = lines.findIndex((line) => line === 'graders:')
  if (start < 0) return text
  // The blocks of the graders list, in order: a block starts at "  - ".
  const blocks = []
  for (let index = start + 1; index < lines.length; index += 1) {
    if (lines[index].startsWith('  - ')) blocks.push({ start: index, end: index + 1 })
    else if (blocks.length > 0 && /^ {4}\S/.test(lines[index])) blocks.at(-1).end = index + 1
    else if (lines[index] !== '' && !lines[index].startsWith(' ')) break
  }
  if (blocks.length !== graders.length) throw new Error('the graders list is not written one block per grader')
  const out = [...lines]
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const wanted = wantedGrader(graders[index])
    if (wanted) out.splice(blocks[index].start, blocks[index].end - blocks[index].start, ...blockLines(wanted))
  }
  return out.join('\n')
}

/** Every table grader of every case: the case, the grader, what it is and what it should be. */
export function claimGraders(base = root) {
  const dir = join(base, EVALS_DIR)
  const names = new Set([...JUDGE_GRADERS, ...LITERAL_GRADERS].map((entry) => entry.name))
  const out = []
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name, 'case.yaml')
    if (!existsSync(path)) continue
    const text = readFileSync(path, 'utf8')
    for (const grader of parse(text)?.graders ?? []) {
      if (!names.has(grader?.name)) continue
      const wanted = wantedGrader(grader)
      if (wanted === null && grader.type === 'llm') continue // a judge grader of the same name that is no claim grader
      out.push({ case: name, path, text, grader, wanted })
    }
  }
  return out
}

function same(grader, wanted) {
  return wanted !== null && Object.entries(wanted).every(([key, value]) => grader[key] === value) && Object.keys(grader).length === Object.keys(wanted).length
}

function main() {
  const graders = claimGraders()
  const unknown = graders.filter((item) => item.wanted === null)
  const stale = graders.filter((item) => item.wanted !== null && !same(item.grader, item.wanted))
  const judges = graders.filter((item) => item.wanted?.type === 'llm').length
  if (process.argv.includes('--check')) {
    console.log(`judge_graders=${judges} literal_graders=${graders.length - judges - unknown.length} stale=${stale.length} unknown=${unknown.length}`)
    for (const item of [...unknown, ...stale]) console.error(`${item.case}: ${item.grader.name} is not as the table says; run node scripts/claim-graders.mjs`)
    process.exit(unknown.length + stale.length === 0 ? 0 : 1)
  }
  for (const item of unknown) console.error(`${item.case}: ${item.grader.name} holds words the table does not name`)
  const paths = [...new Set(stale.map((item) => item.path))]
  for (const path of paths) writeFileSync(path, withTableGraders(readFileSync(path, 'utf8')))
  console.log(`judge_graders=${judges} literal_graders=${graders.length - judges - unknown.length} cases_written=${paths.length} unknown=${unknown.length}`)
  process.exit(unknown.length === 0 ? 0 : 1)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main()
