/**
 * The published schema file of `chain-insights.result.v2`: JSON Schema
 * 2020-12, `$id` `chain-insights.result.v2`, one definition per tool under
 * `$defs` (each offered tool: NOT_OFFERED_TOOLS of core.ts is left out), one for the shared core keys, and one per shared part (`Page`,
 * `ErrorDetail`, ...). It is made from the zod schemas
 * of this folder by scripts/write-schemas.mjs and ships as
 * schemas/result.v2.json in the npm package.
 *
 * A rule zod checks beyond the shape (a refinement, a tool rule) is written
 * in JSON Schema itself, under `allOf` (if/then, const, enum, maxItems,
 * prefixItems), so a plain JSON Schema checker enforces it too. Only a rule
 * with no native form would stand by its message in `x-refinements`. A part
 * cia reads tolerantly from the server is marked `x-tolerant: true`, and
 * `x-notes` says what that means. The text is stable: keys sorted, no time,
 * two spaces, one newline at the end.
 */

import * as z from 'zod'
import * as core from './core.js'
import * as bodies from './bodies.js'
import { INVESTIGATION_TOOLS, OFFERED_INVESTIGATION_TOOLS, RESULT_SCHEMA, coreShape, type InvestigationTool } from './core.js'
import { TOOL_RESULT_SCHEMAS, ifThen, toolRules, type JsonSchemaPart } from './tools.js'

export const RESULT_SCHEMA_FILE = 'schemas/result.v2.json'

type Json = Record<string, unknown>

/** What the marks of the file mean, for a reader that does not know cia. */
export const SCHEMA_NOTES = {
  'x-tolerant':
    'x-tolerant marks a value cia reads from the server: the reader accepts an unknown value there and reports it as `unknown`, with the word it got in server_word; a writer must still send only the listed words.',
} as const

/** A `server_word` stands only beside the word `unknown` of `key`. */
function serverWordBeside(key: string): JsonSchemaPart {
  return ifThen({ properties: { server_word: { type: 'string' } }, required: ['server_word'] }, { properties: { [key]: { const: 'unknown' } } })
}

/** The native form of each refinement of a shared part, by its message. */
const SHARED_RULES: Readonly<Record<string, readonly JsonSchemaPart[]>> = {
  'server_word only beside the meaning unknown': [serverWordBeside('meaning')],
  'server_word only beside the class unknown': [serverWordBeside('class')],
  'server_word only beside the value unknown': [serverWordBeside('value')],
  'server_word only beside the standing unknown': [serverWordBeside('standing')],
  'data_url only with handle local': [
    ifThen({ properties: { handle: { enum: ['resource', 'none'] } } }, { properties: { data_url: { type: 'null' } } }),
  ],
  'nothing kept and no cursor with handle none': [
    ifThen(
      { properties: { handle: { const: 'none' } } },
      { properties: { resource: { type: 'null' }, raw: { type: 'null' }, stored: { const: false }, cursor: { type: 'null' } } }
    ),
  ],
  'raw and raw_sha256 together': [
    ifThen(
      { properties: { raw: { type: 'null' } } },
      { properties: { raw_sha256: { type: 'null' } } },
      { properties: { raw_sha256: { type: 'string' } } }
    ),
  ],
}

/** One refinement inside a schema: its place (empty for the object itself) and its message. */
interface Refinement {
  readonly path: string
  readonly message: string
}

/**
 * Every refinement inside a schema, with its place. A named schema inside is
 * not entered: its own definition states its refinements.
 */
function refinementsOf(schema: z.ZodType, named: ReadonlyMap<z.ZodType, string>, path = ''): Refinement[] {
  const def = (schema as unknown as { _zod: { def: Record<string, unknown> } })._zod.def
  const out: Refinement[] = []
  for (const check of (def.checks as Array<{ _zod: { def: Record<string, unknown> } }> | undefined) ?? []) {
    const checkDef = check._zod.def
    if (checkDef.check !== 'custom') continue
    const error = typeof checkDef.error === 'function' ? (checkDef.error as () => unknown)() : checkDef.error
    // A refinement with no message is a tool rule: toolRuleTexts names it.
    if (typeof error === 'string') out.push({ path, message: error })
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
  // One definition per offered tool: a tool of NOT_OFFERED_TOOLS (core.ts) is not published.
  for (const tool of OFFERED_INVESTIGATION_TOOLS) all.set(TOOL_RESULT_SCHEMAS[tool], tool)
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
    const native: JsonSchemaPart[] = []
    const textOnly: string[] = []
    for (const { path, message } of refinementsOf(schema, all)) {
      const parts = path === '' ? SHARED_RULES[message] : undefined
      if (parts === undefined) textOnly.push(`${path || '(object)'}: ${message}`)
      else native.push(...parts)
    }
    for (const rule of tool === null ? [] : toolRules(tool)) native.push(...rule.native)
    defs[id] = {
      ...definition,
      ...(native.length === 0 ? {} : { allOf: native }),
      ...(textOnly.length === 0 ? {} : { 'x-refinements': textOnly }),
    }
  }
  return sorted({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: RESULT_SCHEMA,
    title: 'The reply of a Chain Insights investigation tool',
    description:
      'One definition per tool, named by the tool. Each reply holds the core keys, its tool and family, and the body of its family or an error. The other definitions are shared parts.',
    $defs: defs,
    'x-notes': SCHEMA_NOTES,
  }) as Json
}

/** The text of the published file. */
export function resultJsonSchemaText(): string {
  return `${JSON.stringify(resultJsonSchema(), null, 2)}\n`
}
