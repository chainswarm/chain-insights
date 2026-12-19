import type { Coverage, Inventory } from './types.js'

export function renderInventory(inventory: Inventory): string {
  return JSON.stringify(inventory, null, 2) + '\n'
}
export function renderCoverage(coverage: Coverage): string {
  return JSON.stringify(coverage, null, 2) + '\n'
}
export function inventoryLine(inventory: Inventory) {
  const { tools, account_tools_left_out, skills, families, layer_groups } = inventory
  const doors = new Set(skills.flatMap((s) => s.doors))
  return `tools=${tools.length} account_tools_left_out=${account_tools_left_out.length} skills=${skills.length} doors=${doors.size} skills_without_door=${skills.filter((s) => !s.doors.length).length} families=${families.length} layer_groups=${layer_groups.length}`
}
export function countLines({ counts }: Coverage) {
  const fields = Object.entries(counts).map(([name, value]) => name + '=' + value)
  return [fields.slice(0, 6).join(' '), fields.slice(6).join(' ')]
}
export function renderCoverageTable(coverage: Coverage): string {
  const lines = [
    '# Eval coverage',
    '',
    '```',
    ...countLines(coverage),
    '```',
    '',
    '| Tool | calls | reads | plans | proof | named only | EVM | Bittensor | skills | door of |',
    '|---|---|---|---|---|---|---|---|---|---|',
  ]
  for (const r of coverage.rows) {
    lines.push(
      '| ' +
        [
          '`' + r.tool + '`',
          r.calls,
          r.reads,
          r.plans,
          r.proof,
          r.named_only,
          r.evm,
          r.bittensor,
          r.skills.length,
          r.door_of.length,
        ].join(' | ') +
        ' |'
    )
  }
  for (const field of [
    'tools_without_proof',
    'tools_without_skill',
    'tools_without_output_schema',
    'tools_without_family',
    'cases_without_proof',
    'cases_without_family',
  ] as const) {
    const names = coverage[field]
    lines.push(
      '',
      '## ' + field.replaceAll('_', ' '),
      '',
      names.length ? names.map((name) => '- `' + name + '`').join('\n') : 'None'
    )
  }
  return lines.join('\n') + '\n'
}
