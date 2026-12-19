// The two schema files the npm package ships, schemas/result.v2.json and
// schemas/answer.v1.json, equal what the code writes today, byte for byte,
// and the answer format holds its bounds for a plain JSON Schema checker too.
// The third, schemas/eval-coverage.v2.json, is held by
// tests/eval-coverage-published.test.ts with the file it describes.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { describe, expect, it } from 'vitest'
import { ANSWER_SCHEMA_FILE, AnswerSchema, answerJsonSchemaText } from '../src/mcp/result/answer.js'
import { RESULT_SCHEMA_FILE, resultJsonSchemaText } from '../src/mcp/result/json-schema.js'

const root = join(import.meta.dirname, '..')
type Json = Record<string, unknown>

const ajv = new Ajv2020({ strict: true, strictTypes: false, allErrors: true })
ajv.addVocabulary(['x-tolerant', 'x-refinements', 'x-notes'])
const plain = ajv.compile(JSON.parse(readFileSync(join(root, ANSWER_SCHEMA_FILE), 'utf8')) as Json)

const pointer = { resource: 'cia://result/AbCdEfGhIjKlMnOp', row: 3, through_block: 4_180_233 }
const item = (n: number) => ({ fact: `Fact ${n}.`, standing: 'proven', pointer: { ...pointer, row: n } })
const good: Json = {
  schema: 'chain-insights.answer.v1',
  format_version: 1,
  summary: '0x0000000000000000000000000000000000000001 sent to 3 receivers.',
  verdict: { tool: 'aml_address_risk', word: 'low', set_by: 'rules' },
  evidence: Array.from({ length: 10 }, (_, index) => item(index + 1)),
  more_evidence: { count: 9_990, pointer },
  limits: ['receivers were not read'],
  next_actions: [{ tool: 'aml_address_risk', arguments: { network: 'robinhood' }, why: 'The biggest receiver.' }],
}

function verdicts(answer: Json): { zod: boolean; plain: boolean } {
  return { zod: AnswerSchema.safeParse(answer).success, plain: plain(answer) === true }
}

describe('the schema files', () => {
  it.each([
    [RESULT_SCHEMA_FILE, resultJsonSchemaText],
    [ANSWER_SCHEMA_FILE, answerJsonSchemaText],
  ] as const)('%s equals what the code writes today, byte for byte (rewrite with npm run schemas:write)', (file, write) => {
    expect(readFileSync(join(root, file), 'utf8')).toBe(write())
  })

  it('ships in the npm package, both of them', () => {
    const files = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { files: string[] }).files
    expect(files).toContain('schemas')
  })
})

describe('schemas/answer.v1.json', () => {
  it('accepts an answer of 10 Evidence items and the line for the rest, with both checkers', () => {
    expect(verdicts(good)).toEqual({ zod: true, plain: true })
    expect(verdicts({ ...good, verdict: null, more_evidence: null, next_actions: [] })).toEqual({ zod: true, plain: true })
    const call = { tool: 'graph_query', arguments: { network: 'robinhood', query: 'q' }, row: 2 }
    expect(verdicts({ ...good, evidence: [{ ...item(1), pointer: call }] })).toEqual({ zod: true, plain: true })
  })

  it.each([
    ['11 Evidence items', { ...good, evidence: Array.from({ length: 11 }, (_, index) => item(index + 1)) }],
    ['4 next actions', { ...good, next_actions: Array.from({ length: 4 }, () => (good.next_actions as Json[])[0]) }],
    ['a pointer with a row key', { ...good, evidence: [{ ...item(1), pointer: { ...pointer, row_key: 'a3f9c2e1b7d04f6a' } }] }],
    ['an item that copies its row', { ...good, evidence: [{ ...item(1), row: { address: '0x1', worth: 2 } }] }],
    ['a row counted from 0', { ...good, evidence: [{ ...item(1), pointer: { ...pointer, row: 0 } }] }],
    ['a pointer that is a cursor', { ...good, more_evidence: { count: 3, pointer: { resource: 'c1.AbCdEfGhIjKlMnOp.200.9f2c4e1a7b3d5c60', row: 1, through_block: null } } }],
    ['a verdict after a graph search', { ...good, verdict: { tool: 'graph_query', word: 'high', set_by: 'model' } }],
    ['a standing outside the four', { ...good, evidence: [{ ...item(1), standing: 'likely' }] }],
    ['another format version', { ...good, format_version: 2 }],
  ])('refuses %s, with both checkers', (_name, answer) => {
    expect(verdicts(answer as Json)).toEqual({ zod: false, plain: false })
  })
})
