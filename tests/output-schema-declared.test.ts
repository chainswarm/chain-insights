// Every investigation tool declares its result.v2 output schema and belongs to
// a tool family. Read from the source as the release checklist reads it
// (src/eval-coverage), with no code of the tree run.
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { buildInventory, count } from '../src/eval-coverage/count.js'
import { readTree } from '../src/eval-coverage/tree.js'
import { INVESTIGATION_TOOLS, OFFERED_INVESTIGATION_TOOLS, TOOL_FAMILY } from '../src/mcp/result/core.js'
import { TOOL_RESULT_SCHEMAS } from '../src/mcp/result/tools.js'

const root = join(import.meta.dirname, '..')

it('declares a schema and a family for each of the 22 offered investigation tools, and leaves the account tools and the tools not offered out', async () => {
  const parts = await readTree(root)
  const inventory = buildInventory(parts)
  const coverage = count(inventory, parts.cases, parts.skills, parts.recorded, parts)
  const without_output_schema = coverage.tools_without_output_schema.length
  const without_family = coverage.tools_without_family.length
  console.log(`investigation_tools=${inventory.tools.length} without_output_schema=${without_output_schema} without_family=${without_family}`)
  expect([...inventory.tools].sort()).toEqual([...OFFERED_INVESTIGATION_TOOLS].sort())
  expect(inventory.tools).toHaveLength(22)
  expect(coverage.tools_without_output_schema).toEqual([])
  expect(coverage.tools_without_family).toEqual([])
  expect(Object.keys(TOOL_RESULT_SCHEMAS).sort()).toEqual([...INVESTIGATION_TOOLS].sort())
  expect(Object.keys(TOOL_FAMILY).sort()).toEqual([...INVESTIGATION_TOOLS].sort())
})
