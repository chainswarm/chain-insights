#!/usr/bin/env node
// Adds the answer format graders, answer-structure and evidence-bound
// (scripts/structure-graders.mjs), to every eval case whose answer follows an
// investigation tool, and to no other.
//
//   node scripts/add-structure-graders.mjs           add them
//   node scripts/add-structure-graders.mjs --check   exit 1 when a case that
//                                                     should carry them does not,
//                                                     or one that should not does
//
// A case rendered from a dataset (its first line names
// scripts/render-deposit-evals.mjs) gets them from that script instead.

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { structureGraderLines, structureReason } from './structure-graders.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
export const EVALS_DIR = join('plugin', 'evals')
const RENDERED = /^# Written by scripts\/render-deposit-evals\.mjs/

/** Every case: its folder, its text, whether it should carry the graders, whether it does. */
export function structureCases(base = root) {
  const dir = join(base, EVALS_DIR)
  return readdirSync(dir)
    .filter((name) => existsSync(join(dir, name, 'case.yaml')))
    .sort()
    .map((name) => {
      const text = readFileSync(join(dir, name, 'case.yaml'), 'utf8')
      return { name, text, rendered: RENDERED.test(text), should: structureReason(text) !== null, has: /\n\s+name: '?answer-structure'?\n/.test(text) }
    })
}

/** The case text with the two graders added at the end of its graders list. */
export function withStructureGraders(text) {
  const lines = text.replace(/\n+$/, '').split('\n')
  const start = lines.findIndex((line) => line === 'graders:')
  if (start < 0) throw new Error('a case with no graders list')
  let end = start + 1
  while (end < lines.length && (lines[end].startsWith(' ') || lines[end] === '')) end += 1
  while (end > start + 1 && lines[end - 1] === '') end -= 1
  return `${[...lines.slice(0, end), ...structureGraderLines(), ...lines.slice(end)].join('\n')}\n`
}

function main() {
  const cases = structureCases()
  const wrong = cases.filter((item) => item.should !== item.has && (!item.rendered || process.argv.includes('--check')))
  if (process.argv.includes('--check')) {
    const carrying = cases.filter((item) => item.has).length
    console.log(`cases=${cases.length} should_carry=${cases.filter((item) => item.should).length} carrying=${carrying} wrong=${wrong.length}`)
    for (const item of wrong) console.error(`${item.name}: ${item.should ? 'misses' : 'should not carry'} the answer format graders`)
    process.exit(wrong.length === 0 ? 0 : 1)
  }
  let added = 0
  for (const item of cases) {
    if (item.rendered || !item.should || item.has) continue
    writeFileSync(join(root, EVALS_DIR, item.name, 'case.yaml'), withStructureGraders(item.text))
    added += 1
  }
  console.log(`cases=${cases.length} added=${added} rendered_left_to_render-deposit-evals=${cases.filter((item) => item.rendered && item.should && !item.has).length}`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main()
