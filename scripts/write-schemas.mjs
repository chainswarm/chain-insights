#!/usr/bin/env node
// Writes the published schema file of the tool replies, schemas/result.v2.json,
// from the zod schemas of src/mcp/result (src/mcp/result/json-schema.ts).
//
//   npm run schemas:write
//
// tests/result-json-schema.test.ts fails while the committed file differs
// from what this script writes: a change to any rule of a reply then shows
// as a diff of the file, to be reviewed with the change.

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { register } = await import('tsx/esm/api')
register()
const { RESULT_SCHEMA_FILE, resultJsonSchemaText } = await import(
  pathToFileURL(join(root, 'src', 'mcp', 'result', 'json-schema.ts')).href
)
const file = join(root, RESULT_SCHEMA_FILE)
mkdirSync(dirname(file), { recursive: true })
writeFileSync(file, resultJsonSchemaText())
console.log(`wrote ${RESULT_SCHEMA_FILE}`)
