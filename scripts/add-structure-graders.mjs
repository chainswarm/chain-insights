#!/usr/bin/env node
// Writes the answer format graders, answer-structure and evidence-bound
// (scripts/structure-graders.mjs), into every written eval case that should
// carry them, and takes them out of every case that should not.
//
//   node scripts/add-structure-graders.mjs           write them
//   node scripts/add-structure-graders.mjs --check   exit 1 when a case differs
//
// A case rendered from a dataset (its first line names
// scripts/render-deposit-evals.mjs) gets them from that script instead.

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { answerGraders, graderLines, structureReason } from './structure-graders.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
export const EVALS_DIR = join('plugin', 'evals')
const RENDERED = /^# Written by scripts\/render-deposit-evals\.mjs/
const OURS = ['answer-structure', 'evidence-bound']

/** The case text with no answer format grader. */
export function withoutStructureGraders(text) {
  const lines = text.split('\n')
  const out = []
  for (let index = 0; index < lines.length; index += 1) {
    const name = /^ {4}name: '?([a-z-]+)'?$/.exec(lines[index + 1] ?? '')?.[1]
    if (/^ {2}- /.test(lines[index]) && name && OURS.includes(name)) {
      index += 1
      while (index + 1 < lines.length && /^ {4}\S/.test(lines[index + 1])) index += 1
      continue
    }
    out.push(lines[index])
  }
  return out.join('\n')
}

/** The case text with the given graders at the end of its graders list. */
export function withGraders(text, graders) {
  const lines = withoutStructureGraders(text).replace(/\n+$/, '').split('\n')
  const start = lines.findIndex((line) => line === 'graders:')
  if (start < 0) throw new Error('a case with no graders list')
  let end = start + 1
  while (end < lines.length && (lines[end].startsWith(' ') || lines[end] === '')) end += 1
  while (end > start + 1 && lines[end - 1] === '') end -= 1
  return `${[...lines.slice(0, end), ...graderLines(graders), ...lines.slice(end)].join('\n')}\n`
}

/** Every case: its folder, its text, the graders it should carry and whether it carries them. */
export function structureCases(base = root) {
  const dir = join(base, EVALS_DIR)
  return readdirSync(dir)
    .filter((name) => existsSync(join(dir, name, 'case.yaml')))
    .sort()
    .map((name) => {
      const text = readFileSync(join(dir, name, 'case.yaml'), 'utf8')
      const why = structureReason(text, base)
      const graders = why === null ? [] : answerGraders(why.standIn, why.pasted)
      const wanted = graders.length === 0 ? withoutStructureGraders(text) : withGraders(text, graders)
      return {
        name,
        text,
        rendered: RENDERED.test(text),
        why,
        structure: graders.some((grader) => grader.name === 'answer-structure'),
        bound: graders.some((grader) => grader.name === 'evidence-bound'),
        hasStructure: /\n {4}name: '?answer-structure'?\n/.test(text),
        hasBound: /\n {4}name: '?evidence-bound'?\n/.test(text),
        wanted,
      }
    })
}

function main() {
  const cases = structureCases()
  const written = cases.filter((item) => !item.rendered)
  const stale = written.filter((item) => item.wanted !== item.text)
  const count = (key) => cases.filter((item) => item[key]).length
  if (process.argv.includes('--check')) {
    console.log(`cases=${cases.length} answer_structure=${count('hasStructure')} evidence_bound=${count('hasBound')} stale=${stale.length}`)
    for (const item of stale) console.error(`${item.name}: its answer format graders differ; run node scripts/add-structure-graders.mjs`)
    process.exit(stale.length === 0 ? 0 : 1)
  }
  for (const item of stale) writeFileSync(join(root, EVALS_DIR, item.name, 'case.yaml'), item.wanted)
  console.log(`cases=${cases.length} written=${stale.length} answer_structure=${count('structure')} evidence_bound=${count('bound')}`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main()
