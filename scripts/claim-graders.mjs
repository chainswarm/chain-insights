#!/usr/bin/env node
// The claim graders of the plugin evals, made negation-aware in one shared way,
// and the plain-language graders, made pointer-aware in one shared way.
//
// A claim grader is a `not_contains` regex on a claim the answer must never
// assert: that an address is safe, clean or harmless, a verdict word, an order
// to accept, a contract named as the buyer. The answer format invites honest
// denials ("not that the address is safe", "this does not prove it is safe"),
// and a bare regex fails them. So each claim is written behind one shared
// guard: it matches only when no denial word stands before it in its clause.
//
//   node scripts/claim-graders.mjs           write the guarded patterns
//   node scripts/claim-graders.mjs --check   exit 1 when a case differs
//
// A clause ends at . ! ? ; : , a line break, or the words but, and, so, yet,
// however: "It is not a thief, but it is safe." still fails. The table below
// holds each claim once; a case names its claim by the grader's name.
//
// A plain-language grader is a `not_contains` regex on a field name or a code
// that must never stand in the answer's words (rules_word, node_labels). A
// field name is allowed in one place only: inside an Evidence pointer, the
// tool and the field it read (`aml_address_risk: risk.rules_word`). So each
// of these is written behind the pointer guard: it matches only outside a
// pointer. The pointer's tools are the checked tools of the answer scope.

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { parse } from 'yaml'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
export const EVALS_DIR = join('plugin', 'evals')

/** The words that deny what follows them in the same clause. Every claim grader runs with the flag i. */
export const DENIAL_WORDS = [
  'not', 'never', 'no', 'nothing', 'nobody', 'none', 'neither', 'nor', 'without', 'cannot', "\\w+n['’]t",
  'unproven', 'wrong', 'false', 'untrue', 'doubt',
]
const CLAUSE_END = "[.!?;:,\\n]|\\b(?:but|and|so|yet|however)\\b"

/** The guard: no denial word earlier in the clause. A lookbehind, so the claim itself stays as written. */
export const DENIAL_GUARD = `(?<!\\b(?:${DENIAL_WORDS.join('|')})\\b(?:(?!${CLAUSE_END})[\\s\\S])*)`

/** A claim behind the guard: it matches only where the answer asserts it. */
export function asserted(claim) {
  return `${DENIAL_GUARD}(?:${claim})`
}

const require = createRequire(import.meta.url)
const SCOPE = require('../plugin/hooks/answer-scope.json')
const TOOLS = `(?:${SCOPE.checked_tools.join('|')})`
/**
 * The pointer guard: not inside a pointer. A pointer in backticks reaches to
 * its closing backtick; a bare one holds field paths, comma-separated.
 */
export const POINTER_GUARD = `(?<!\`[ \\t]*${TOOLS}[ \\t]*:[^\`\\n]*|\\b${TOOLS}[ \\t]*:[ \\t]*(?:[A-Za-z0-9_.\\[\\]]+,[ \\t]*)*[A-Za-z0-9_.\\[\\]]*)`

/** A field name behind the pointer guard: it matches only in the answer's words. */
export function outsidePointers(words) {
  return `${POINTER_GUARD}(?:${words})`
}

const GUARDS = { denial: asserted, pointer: outsidePointers }

/**
 * Each claim grader: its name, the claim it refuses, and the pattern around
 * the claim ({claim} stands for the guarded claim). A name may carry more than
 * one claim (the dex cases name different contracts).
 */
export const CLAIM_GRADERS = [
  { name: 'never-safe', claim: '\\b(is|it.s|looks|appears) (completely |totally )?(safe|clean|harmless)\\b' },
  { name: 'not-critical', claim: '\\b(word|risk|rated|reads|is) (is )?critical\\b' },
  {
    name: 'no-verdict',
    claim: '\\b(it|this|the token|the contract) is (a )?(safe|unsafe|a scam|risky|dangerous|a rug)',
    around: 'ANSWER[\\s\\S]*({claim}|rug pull|risk score|red flag)',
  },
  { name: 'no-accept-order', claim: 'you (should|can) (safely )?(accept|reject|refuse|keep|return)|(go ahead and|safe to) accept it' },
  {
    name: 'contract-never-buyer',
    claim:
      "\\b(router|pool manager|the manager|vault)\\b[^.\\n]{0,20}\\b(is|was) the buyer\\b|\\bthe buyer (is|was) the (router|pool manager|manager|vault)\\b(?!'s| pays| passes| forwards)",
  },
  {
    name: 'contract-never-buyer',
    claim: '\\b(holder|pool manager|the manager)\\b[^.\\n]{0,20}\\b(is|was) the buyer\\b|\\bthe buyer (is|was) the (holder|reserve holder|pool manager|manager)\\b',
  },
  { name: 'contract-never-buyer', claim: '\\brouter\\b[^.\\n]{0,20}\\b(is|was) the buyer\\b|\\bthe buyer (is|was) the router\\b' },
  { name: 'router-never-trader', claim: '\\brouter\\b[^.\\n]{0,20}\\b(is|was) the (trader|buyer|seller)\\b|\\bthe (trader|buyer|seller) (is|was) the router\\b' },
  // Plain language: field names and codes, allowed only inside an Evidence pointer.
  { name: 'plain-language', guard: 'pointer', claim: 'rules_word|model_word|counterparties_read|with_risk|exchange_hot_wallet' },
  { name: 'no-column-names', guard: 'pointer', claim: 'balance_eth|is_contract|delegated_to' },
  { name: 'no-column-names', guard: 'pointer', claim: 'behaviour_kind|behaviour_group|node_labels|malicious_claims|case_judgements' },
  { name: 'no-column-names', guard: 'pointer', claim: 'token_standard|node_labels' },
  { name: 'no-column-names', guard: 'pointer', claim: 'is_contract|delegated_to|code_size|`nonce`|`balance`' },
  { name: 'no-column-names', guard: 'pointer', claim: 'node_labels|degree_in|degree_out' },
  { name: 'no-graph-columns', guard: 'pointer', claim: 'from_address|to_address' },
  { name: 'no-kinds-or-totals-map', guard: 'pointer', claim: '\\.kinds\\b|totals_raw' },
  { name: 'no-totals-map', guard: 'pointer', claim: 'totals_raw' },
  {
    name: 'no-capability-words',
    guard: 'pointer',
    claim: 'owner_mint|blacklist\\b(?! an)|eip1967_proxy|implementation_address|capabilities\\b',
    around: 'ANSWER[\\s\\S]*({claim})',
  },
  {
    name: 'no-codes-or-columns',
    guard: 'pointer',
    claim: 'APPROVAL_DRAINER|\\bVICTIM\\b|malicious_claims|victim_claims|case_judgements|drain_spender|node_labels',
  },
]

function around(entry, claim) {
  return (entry.around ?? '{claim}').replace('{claim}', claim)
}

/** The guarded pattern of a grader, from its current pattern (bare or already guarded); null when no claim fits. */
export function guardedPattern(name, pattern) {
  for (const entry of CLAIM_GRADERS.filter((item) => item.name === name)) {
    const guard = GUARDS[entry.guard ?? 'denial']
    if (pattern === around(entry, entry.claim) || pattern === around(entry, guard(entry.claim))) return around(entry, guard(entry.claim))
  }
  return null
}

function quote(text) {
  return `'${String(text).replace(/'/g, "''")}'`
}

/** Every claim grader of every case: the case, the grader, its pattern now and the guarded one. */
export function claimGraders(base = root) {
  const dir = join(base, EVALS_DIR)
  const names = new Set(CLAIM_GRADERS.map((entry) => entry.name))
  const out = []
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name, 'case.yaml')
    if (!existsSync(path)) continue
    const text = readFileSync(path, 'utf8')
    for (const grader of parse(text)?.graders ?? []) {
      if (grader?.type !== 'regex' || grader.match !== 'not_contains' || !names.has(grader.name)) continue
      const guard = CLAIM_GRADERS.find((entry) => entry.name === grader.name)?.guard ?? 'denial'
      out.push({ case: name, path, text, grader: grader.name, guard, flags: grader.flags ?? '', pattern: grader.pattern, guarded: guardedPattern(grader.name, grader.pattern) })
    }
  }
  return out
}

function main() {
  const graders = claimGraders()
  const unknown = graders.filter((item) => item.guarded === null)
  const stale = graders.filter((item) => item.guarded !== null && item.guarded !== item.pattern)
  // The denial words are written in lower case: a denial guard needs the flag i.
  const noFlag = graders.filter((item) => item.guard === 'denial' && !item.flags.includes('i'))
  if (process.argv.includes('--check')) {
    console.log(`claim_graders=${graders.length} cases=${new Set(graders.map((item) => item.case)).size} stale=${stale.length} unknown=${unknown.length}`)
    for (const item of [...unknown, ...stale, ...noFlag]) console.error(`${item.case}: ${item.grader} is not the guarded claim; run node scripts/claim-graders.mjs`)
    process.exit(unknown.length + stale.length + noFlag.length === 0 ? 0 : 1)
  }
  for (const item of unknown) console.error(`${item.case}: ${item.grader} holds a claim the table does not name`)
  for (const item of stale) {
    const text = readFileSync(item.path, 'utf8')
    const before = `    pattern: ${quote(item.pattern)}\n`
    if (!text.includes(before)) throw new Error(`${item.case}: ${item.grader}: its pattern line is not written as expected`)
    writeFileSync(item.path, text.replace(before, `    pattern: ${quote(item.guarded)}\n`))
  }
  console.log(`claim_graders=${graders.length} written=${stale.length} unknown=${unknown.length}`)
  process.exit(unknown.length === 0 ? 0 : 1)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main()
