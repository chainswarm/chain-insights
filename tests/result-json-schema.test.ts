// The published schema file is the pin of every rule of the replies: the
// committed schemas/result.v2.json must equal, byte for byte, what the zod
// schemas give today. Any widened or narrowed list, pattern, bound, key or
// refinement fails here until `npm run schemas:write` rewrites the file and
// the diff is reviewed.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NOT_OFFERED_TOOLS, OFFERED_INVESTIGATION_TOOLS } from '../src/mcp/result/core.js'
import { RESULT_SCHEMA_FILE, resultJsonSchema, resultJsonSchemaText } from '../src/mcp/result/json-schema.js'
import { toolRuleTexts, toolRules } from '../src/mcp/result/tools.js'

const root = join(import.meta.dirname, '..')

describe('schemas/result.v2.json', () => {
  it('equals the file the schemas give today, byte for byte (rewrite it with npm run schemas:write)', () => {
    const committed = readFileSync(join(root, RESULT_SCHEMA_FILE), 'utf8')
    expect(committed).toBe(resultJsonSchemaText())
  })

  it('holds one definition per offered tool and the core, each tool with its rules in their JSON Schema form, and none for a tool not offered', () => {
    const doc = resultJsonSchema() as { $id: string; $defs: Record<string, { allOf?: unknown[]; additionalProperties: boolean }> }
    expect(doc.$id).toBe('chain-insights.result.v2')
    expect(Object.keys(doc.$defs)).toEqual(expect.arrayContaining(['core', 'Page', 'ErrorDetail', ...OFFERED_INVESTIGATION_TOOLS]))
    for (const tool of NOT_OFFERED_TOOLS) expect(doc.$defs[tool], tool).toBeUndefined()
    // The published file names no tool not offered: not in a next-tool list, not anywhere.
    const published = readFileSync(join(root, RESULT_SCHEMA_FILE), 'utf8')
    for (const tool of NOT_OFFERED_TOOLS) expect(published, tool).not.toContain(tool)
    for (const tool of OFFERED_INVESTIGATION_TOOLS) {
      expect(doc.$defs[tool]!.additionalProperties).toBe(false)
      // Every rule of the tool, each part of its native form, stands in allOf.
      expect(doc.$defs[tool]!.allOf).toEqual(toolRules(tool).flatMap((rule) => rule.native))
    }
    expect(toolRuleTexts('aml_evm_token_risk')).toContain('aml_evm_token_risk judges a token; a subject with no kind only beside found false')
    expect(doc.$defs.Page!.allOf).toHaveLength(3)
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

it('ships the current version 3 risk schema', async () => {
  const { riskSchemaText } = await import('../src/mcp/result/risk-v3.js')
  const published = readFileSync(join(root, 'schemas/result.v3.json'), 'utf8')
  expect(published).toBe(riskSchemaText())
  const { default: Ajv } = await import('ajv/dist/2020.js')
  const { riskSample } = await import('./helpers/risk-view.js')
  const { handleAmlAddressRisk } = await import('../src/mcp/address-risk.js')
  const { TOOL_RESULT_SCHEMAS } = await import('../src/mcp/result/tools.js')
  const response = await handleAmlAddressRisk(
    riskSample.input,
    riskSample.source() as import('../src/mcp/address-risk.js').AddressRiskDependencies
  )
  const validate = new Ajv({ strict: false, validateFormats: false }).compile(JSON.parse(published))
  const reply = response.structuredContent
  expect(response.isError).toBe(false)
  expect(validate(reply)).toBe(true)
  expect(TOOL_RESULT_SCHEMAS.aml_address_risk.safeParse(reply).success).toBe(true)
  expect(validate({ ...reply, body: null })).toBe(false)
  expect(validate({ ...reply, schema: 'chain-insights.result.v2' })).toBe(false)
})
