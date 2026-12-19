// The published schema file is the pin of every rule of the replies: the
// committed schemas/result.v2.json must equal, byte for byte, what the zod
// schemas give today. Any widened or narrowed list, pattern, bound, key or
// refinement fails here until `npm run schemas:write` rewrites the file and
// the diff is reviewed.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { INVESTIGATION_TOOLS } from '../src/mcp/result/core.js'
import { RESULT_SCHEMA_FILE, resultJsonSchema, resultJsonSchemaText } from '../src/mcp/result/json-schema.js'

const root = join(import.meta.dirname, '..')

describe('schemas/result.v2.json', () => {
  it('equals the file the schemas give today, byte for byte (rewrite it with npm run schemas:write)', () => {
    const committed = readFileSync(join(root, RESULT_SCHEMA_FILE), 'utf8')
    expect(committed).toBe(resultJsonSchemaText())
  })

  it('holds one definition per tool and the core, each tool with its refinements by name', () => {
    const doc = resultJsonSchema() as { $id: string; $defs: Record<string, { 'x-refinements': string[]; additionalProperties: boolean }> }
    expect(doc.$id).toBe('chain-insights.result.v2')
    expect(Object.keys(doc.$defs)).toEqual(expect.arrayContaining(['core', 'Page', 'ErrorDetail', ...INVESTIGATION_TOOLS]))
    for (const tool of INVESTIGATION_TOOLS) {
      expect(doc.$defs[tool]!.additionalProperties).toBe(false)
      expect(doc.$defs[tool]!['x-refinements']).toContain('(reply): error_detail is set exactly when body is null')
    }
    expect(doc.$defs.aml_token_risk!['x-refinements']).toContain(
      '(reply): aml_token_risk judges a token; a subject with no kind only beside found false'
    )
    expect(doc.$defs.Page!['x-refinements']).toContain('(object): raw and raw_sha256 together')
  })

  it('is stable: two writes give the same text, with no time in it', () => {
    expect(resultJsonSchemaText()).toBe(resultJsonSchemaText())
    expect(resultJsonSchemaText()).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:/)
  })

  it('ships in the npm package', () => {
    const files = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { files: string[] }).files
    expect(files).toContain('schemas')
  })
})
