#!/usr/bin/env node
// Writes the published schema files from the zod schemas of src/mcp/result:
// schemas/result.v2.json, the tool replies (src/mcp/result/json-schema.ts),
// schemas/answer.v1.json, the answer format (src/mcp/result/answer.ts), and
// plugin/hooks/answer-scope.json, the scope of that format the Stop hook and
// the eval graders read (the same file), and schemas/eval-coverage.v2.json,
// the file eval-coverage/coverage.json (src/eval-coverage/published.ts).
//
//   npm run schemas:write
//
// tests/schema-files.test.ts fails while a committed file differs from what
// this script writes: a change to any rule then shows as a diff of the file,
// to be reviewed with the change.

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { register } = await import('tsx/esm/api')
register()
const { RESULT_SCHEMA_FILE, resultJsonSchemaText } = await import(
  pathToFileURL(join(root, 'src', 'mcp', 'result', 'json-schema.ts')).href
)
const { ANSWER_SCHEMA_FILE, ANSWER_SCOPE_FILE, answerJsonSchemaText, answerScopeText } = await import(
  pathToFileURL(join(root, 'src', 'mcp', 'result', 'answer.ts')).href
)
const { PUBLISHED_COVERAGE_SCHEMA_FILE, publishedJsonSchemaText } = await import(
  pathToFileURL(join(root, 'src', 'eval-coverage', 'published.ts')).href
)
const { riskSchemaText } = await import('../src/mcp/result/risk-v3.ts')
for (const [name, text] of [
  [RESULT_SCHEMA_FILE, resultJsonSchemaText()],
  ['schemas/result.v3.json', riskSchemaText()],
  [ANSWER_SCHEMA_FILE, answerJsonSchemaText()],
  [ANSWER_SCOPE_FILE, answerScopeText()],
  [PUBLISHED_COVERAGE_SCHEMA_FILE, publishedJsonSchemaText()],
]) {
  const file = join(root, name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
  console.log(`wrote ${name}`)
}
