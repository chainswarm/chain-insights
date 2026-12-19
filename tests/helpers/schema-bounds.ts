// Every bound the result.v2 schemas hold, found by walking them: a minimum or
// maximum length, a minimum or maximum value, a whole number, a pattern. A
// bound is named `<schema>.<path>#<check>`, where <schema> is the exported
// schema that holds it; a nested exported schema is walked under its own name.

import type * as z from 'zod'
import * as core from '../../src/mcp/result/core.js'
import * as bodies from '../../src/mcp/result/bodies.js'
import { TOOL_RESULT_SCHEMAS } from '../../src/mcp/result/tools.js'

export interface Bound {
  readonly id: string
  /** The schema node that carries the check: parse a value with it. */
  readonly node: z.ZodType
}

type Def = {
  type: string
  checks?: Array<{ _zod: { def: Record<string, unknown> } }>
  shape?: Record<string, z.ZodType>
  innerType?: z.ZodType
  element?: z.ZodType
  valueType?: z.ZodType
  options?: z.ZodType[]
}

function defOf(schema: z.ZodType): Def {
  return (schema as unknown as { _zod: { def: Def } })._zod.def
}

/** The name of one check: min, max, int, pattern, ... */
function checkName(check: Record<string, unknown>): string | null {
  switch (check.check) {
    case 'min_length':
      return 'min_length'
    case 'max_length':
      return 'max_length'
    case 'length_equals':
      return 'length'
    case 'greater_than':
      return 'min'
    case 'less_than':
      return 'max'
    case 'number_format':
      return 'int'
    case 'string_format':
      return check.format === 'regex' ? 'pattern' : String(check.format)
    default:
      return null
  }
}

/** The named exported schemas, each walked under its own name. */
export function namedSchemas(): Map<z.ZodType, string> {
  const named = new Map<z.ZodType, string>()
  for (const module of [core, bodies]) {
    for (const [name, value] of Object.entries(module)) {
      if (name.endsWith('Schema') && value && typeof value === 'object' && '_zod' in value) named.set(value as z.ZodType, name)
    }
  }
  for (const [field, schema] of Object.entries(core.coreShape)) {
    if (!named.has(schema as z.ZodType)) named.set(schema as z.ZodType, `coreShape.${field}`)
  }
  for (const [tool, schema] of Object.entries(TOOL_RESULT_SCHEMAS)) named.set(schema as z.ZodType, `result.${tool}`)
  return named
}

/** Every bound of every named schema. */
export function schemaBounds(): Bound[] {
  const named = namedSchemas()
  const bounds: Bound[] = []
  const walk = (schema: z.ZodType, path: string, root: z.ZodType): void => {
    const name = named.get(schema)
    if (name !== undefined && schema !== root) return
    const def = defOf(schema)
    for (const check of def.checks ?? []) {
      const kind = checkName(check._zod.def)
      if (kind !== null) bounds.push({ id: `${path}#${kind}`, node: schema })
    }
    if (def.shape) for (const [key, child] of Object.entries(def.shape)) walk(child, `${path}.${key}`, root)
    if (def.innerType) walk(def.innerType, path, root)
    if (def.element) walk(def.element, `${path}[]`, root)
    if (def.valueType) walk(def.valueType, `${path}{}`, root)
    for (const option of def.options ?? []) walk(option, `${path}|`, root)
  }
  for (const [schema, name] of named) walk(schema, name, schema)
  return bounds
}
