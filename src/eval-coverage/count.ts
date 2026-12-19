import { familiesOf, namesWord, proofOf } from './proof.js'
import { isAccountTool } from '../mcp/tool-names.js'
import {
  type Coverage,
  type CoverageRow,
  type EvalCase,
  type Inventory,
  type SkillText,
  type TreeParts,
} from './types.js'

function byName(a: { name: string }, b: { name: string }) {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
}

export function buildInventory(parts: TreeParts): Inventory {
  const served = [...new Set(parts.tools)].sort()
  const tools = served.filter((name) => !isAccountTool(name))
  const skills = parts.skills
    .map(({ name, doors }) => {
      for (const door of doors) {
        if (!tools.includes(door))
          throw new Error(`skill door is not a served tool: ${name} ${door}`)
      }
      return { name, doors: [...doors].sort() }
    })
    .sort(byName)
  return {
    schema: 'eval-coverage.inventory.v1',
    tools,
    account_tools_left_out: served.filter(isAccountTool),
    skills,
    families: ['bittensor', 'evm'],
    layer_groups: parts.layer_groups
      .map(({ name, layers }) => ({ name, layers: [...layers].sort() }))
      .sort(byName),
  }
}

export function count(
  inventory: Inventory,
  cases: EvalCase[],
  skills: SkillText[],
  recorded: TreeParts['recorded'],
  declared: Pick<TreeParts, 'output_schemas' | 'families'> = { output_schemas: new Set(), families: new Set() }
): Coverage {
  const empty = new Set<string>()
  const rows: CoverageRow[] = inventory.tools.map((tool) => ({
    tool,
    calls: 0,
    reads: 0,
    plans: 0,
    proof: 0,
    named_only: 0,
    evm: 0,
    bittensor: 0,
    skills: skills
      .filter((s) => namesWord(s.text, tool))
      .map((s) => s.name)
      .sort(),
    door_of: inventory.skills.filter((s) => s.doors.includes(tool)).map((s) => s.name),
    cases: [],
  }))
  const cases_without_family: Coverage['cases_without_family'] = []
  const cases_without_proof: Coverage['cases_without_proof'] = []
  for (const item of [...cases].sort(byName)) {
    const families = familiesOf(item)
    if (!families.length) cases_without_family.push(item.name)
    let proved = false
    for (const row of rows) {
      const kind = proofOf(item, row.tool, recorded.get(row.tool) ?? empty)
      if (!kind) {
        if (namesWord(item.text, row.tool)) row.named_only++
        continue
      }
      proved = true
      row[kind]++
      row.proof++
      for (const family of families) row[family]++
      row.cases.push({ case: item.name, tool: row.tool, kind, families })
    }
    if (!proved) cases_without_proof.push(item.name)
  }
  const tools_without_proof = rows.filter((row) => !row.proof).map((row) => row.tool)
  const tools_without_skill = rows.filter((row) => !row.skills.length).map((row) => row.tool)
  // Every served tool replies chain-insights.result.v2: it declares its schema and belongs to a tool family.
  const tools_without_output_schema = rows.filter((row) => !declared.output_schemas.has(row.tool)).map((row) => row.tool)
  const tools_without_family = rows.filter((row) => !declared.families.has(row.tool)).map((row) => row.tool)
  const counts = {
    cases: cases.length,
    skills: skills.length,
    tools: rows.length,
    account_tools_left_out: inventory.account_tools_left_out.length,
    tools_without_proof: tools_without_proof.length,
    tools_without_skill: tools_without_skill.length,
    tools_without_output_schema: tools_without_output_schema.length,
    tools_without_family: tools_without_family.length,
    cases_without_proof: cases_without_proof.length,
    cases_without_family: cases_without_family.length,
  }
  return {
    schema: 'eval-coverage.coverage.v1',
    ranked_by: 'name',
    counts,
    rows,
    tools_without_proof,
    tools_without_skill,
    tools_without_output_schema,
    tools_without_family,
    cases_without_proof,
    cases_without_family,
  }
}
