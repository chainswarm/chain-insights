/**
 * The published schema file of `chain-insights.result.v2`: JSON Schema
 * 2020-12, `$id` `chain-insights.result.v2`, one definition per tool under
 * `$defs`, one for the shared core keys, and one per shared part (`Page`,
 * `ErrorDetail`, ...). It is made from the zod schemas
 * of this folder by scripts/write-schemas.mjs and ships as
 * schemas/result.v2.json in the npm package.
 *
 * A rule JSON Schema cannot say (a refinement) is listed by its message in
 * `x-refinements`, so dropping, widening or narrowing one changes the file. A
 * part cia reads tolerantly from the server is marked `x-tolerant: true`.
 * The text is stable: keys sorted, no time, two spaces, one newline at the
 * end.
 */

import * as z from 'zod'
import * as core from './core.js'
import * as bodies from './bodies.js'
import { INVESTIGATION_TOOLS, RESULT_SCHEMA, coreShape, type InvestigationTool } from './core.js'
import { TOOL_RESULT_SCHEMAS, toolRuleTexts } from './tools.js'

export const RESULT_SCHEMA_FILE = 'schemas/result.v2.json'

type Json = Record<string, unknown>

/**
 * The messages of every refinement inside a schema, with their place
 * (`raw_sha256: raw and raw_sha256 together`). A named schema inside is not
 * entered: its own definition lists its refinements.
 */
function refinementsOf(schema: z.ZodType, named: ReadonlyMap<z.ZodType, string>, path = ''): string[] {
  const def = (schema as unknown as { _zod: { def: Record<string, unknown> } })._zod.def
  const out: string[] = []
  for (const check of (def.checks as Array<{ _zod: { def: Record<string, unknown> } }> | undefined) ?? []) {
    const checkDef = check._zod.def
    if (checkDef.check !== 'custom') continue
    const error = typeof checkDef.error === 'function' ? (checkDef.error as () => unknown)() : checkDef.error
    // A refinement with no message is a tool rule: toolRuleTexts names it.
    if (typeof error === 'string') out.push(`${path || '(object)'}: ${error}`)
  }
  const children: Array<[string, z.ZodType]> = []
  const shape = def.shape as Record<string, z.ZodType> | undefined
  for (const [key, child] of Object.entries(shape ?? {})) children.push([path ? `${path}.${key}` : key, child])
  for (const key of ['innerType', 'element', 'valueType'] as const) {
    const child = def[key] as z.ZodType | undefined
    if (child) children.push([key === 'element' ? `${path}[]` : key === 'valueType' ? `${path}{}` : path, child])
  }
  for (const [index, option] of ((def.options as z.ZodType[] | undefined) ?? []).entries()) children.push([`${path}|${index}`, option])
  for (const [childPath, child] of children) {
    if (!named.has(child)) out.push(...refinementsOf(child, named, childPath))
  }
  return out
}

/** The shared schemas, each a definition of its own: `Page`, `ErrorDetail`, ... */
function sharedSchemas(): Map<z.ZodType, string> {
  const named = new Map<z.ZodType, string>()
  for (const module of [core, bodies]) {
    for (const [name, value] of Object.entries(module)) {
      if (name.endsWith('Schema') && value instanceof z.ZodType) named.set(value, name.slice(0, -'Schema'.length))
    }
  }
  return named
}

/** Sorts every key, deeply; lists keep their order. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sorted((value as Json)[key])])
  )
}

/** The whole document. */
export function resultJsonSchema(): Json {
  const named = sharedSchemas()
  const coreSchema = z.object(coreShape).strict()
  const all = new Map<z.ZodType, string>([...named, [coreSchema, 'core']])
  for (const tool of INVESTIGATION_TOOLS) all.set(TOOL_RESULT_SCHEMAS[tool], tool)
  const registry = z.registry<{ id: string }>()
  for (const [schema, id] of all) registry.add(schema, { id })
  const out = z.toJSONSchema(registry, {
    target: 'draft-2020-12',
    unrepresentable: 'throw',
    uri: (id) => `#/$defs/${id}`,
    override: (ctx) => {
      const node = ctx.jsonSchema as Json
      if ('tolerant' in node) {
        delete node.tolerant
        node['x-tolerant'] = true
      }
    },
  }) as { schemas: Record<string, Json> }
  const defs: Json = {}
  for (const [schema, id] of all) {
    const { $schema: _schema, $id: _id, ...definition } = out.schemas[id] ?? {}
    const tool = (INVESTIGATION_TOOLS as readonly string[]).includes(id) ? (id as InvestigationTool) : null
    const refinements = [
      ...refinementsOf(schema, all),
      ...(tool === null ? [] : toolRuleTexts(tool).map((text) => `(reply): ${text}`)),
    ]
    defs[id] = refinements.length === 0 ? definition : { ...definition, 'x-refinements': refinements }
  }
  return sorted({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: RESULT_SCHEMA,
    title: 'The reply of a Chain Insights investigation tool',
    description:
      'One definition per tool, named by the tool. Each reply holds the core keys, its tool and family, and the body of its family or an error. The other definitions are shared parts.',
    $defs: defs,
  }) as Json
}

/** The text of the published file. */
export function resultJsonSchemaText(): string {
  return `${JSON.stringify(resultJsonSchema(), null, 2)}\n`
}
