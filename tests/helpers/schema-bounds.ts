// Every rule the result.v2 schemas hold, found by walking EVERY node of every
// schema. Each node and each check on it is classified into a rule kind; a
// node type or a check this walker does not know is returned as `unknown`, and
// the rules test fails on it with its path. Nothing is skipped quietly.
//
// A rule is named `<schema><path>#<kind>`, where <schema> is the exported
// schema that holds it; a nested exported schema is walked under its own name.
// A node that is open by design (a loose object, a free record, a value read
// tolerantly from the server) carries `.meta({ tolerant: '<test file>: <test
// title>' })` in the source, naming the test that feeds it an unknown word.

import * as z from 'zod'
import * as core from '../../src/mcp/result/core.js'
import * as bodies from '../../src/mcp/result/bodies.js'
import { V2_RESULT_SCHEMAS } from '../../src/mcp/result/tools.js'

/** The kinds of rule the walker knows. */
export const RULE_KINDS = [
  // the type of a value
  'string', 'number', 'boolean', 'unknown', 'null', 'never',
  // bounds
  'min_length', 'max_length', 'length', 'min', 'max', 'int', 'pattern',
  // closed values
  'enum', 'literal',
  // objects
  'strict', 'loose',
  // refinements, each named by its message or its place
  'refine',
  // composites
  'union', 'array', 'record', 'nullable', 'optional',
] as const
export type RuleKind = (typeof RULE_KINDS)[number]

export interface Rule {
  readonly id: string
  readonly kind: RuleKind | 'not_known'
  /** The node the rule sits on: parse a value with it. */
  readonly node: z.ZodType
  /** For `not_known`: the node type or check kind the walker met. */
  readonly what?: string
  /** For a node marked open by design: the test that feeds it an unknown word. */
  readonly tolerant?: string
  /** For `refine`: the refinement's own check function on the node. */
  readonly options?: readonly z.ZodType[]
}

type CheckDef = Record<string, unknown> & { check?: string }
type Def = {
  type: string
  checks?: Array<{ _zod: { def: CheckDef } }>
  shape?: Record<string, z.ZodType>
  catchall?: z.ZodType
  innerType?: z.ZodType
  element?: z.ZodType
  keyType?: z.ZodType
  valueType?: z.ZodType
  options?: z.ZodType[]
}

function defOf(schema: z.ZodType): Def {
  return (schema as unknown as { _zod: { def: Def } })._zod.def
}

/** The test a node marked open by design names, or undefined. */
export function tolerantOf(schema: z.ZodType): string | undefined {
  const meta = z.globalRegistry.get(schema) as { tolerant?: unknown } | undefined
  return typeof meta?.tolerant === 'string' ? meta.tolerant : undefined
}

function checkKind(check: CheckDef): RuleKind | null {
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
      return check.format === 'safeint' ? 'int' : null
    case 'string_format':
      return check.format === 'regex' ? 'pattern' : null
    case 'custom':
      return 'refine'
    default:
      return null
  }
}

function refineName(check: CheckDef, index: number): string {
  const error = typeof check.error === 'function' ? (check.error as () => unknown)() : check.error
  return typeof error === 'string' && error !== '' ? error : `refinement ${index + 1}`
}

/** The named exported schemas, each walked under its own name. */
export function namedSchemas(): Map<z.ZodType, string> {
  const named = new Map<z.ZodType, string>()
  for (const module of [core, bodies]) {
    for (const [name, value] of Object.entries(module)) {
      if (name.endsWith('Schema') && value instanceof z.ZodType) named.set(value, name)
    }
  }
  for (const [field, schema] of Object.entries(core.coreShape)) {
    if (!named.has(schema as z.ZodType)) named.set(schema as z.ZodType, `coreShape.${field}`)
  }
  for (const [tool, schema] of Object.entries(V2_RESULT_SCHEMAS)) named.set(schema as z.ZodType, `result.${tool}`)
  return named
}

/** Every rule of every named schema, every node visited. */
export function schemaRules(named = namedSchemas(), roots = named): Rule[] {
  const rules: Rule[] = []
  const add = (rule: Rule): void => {
    rules.push(rule)
  }
  const walk = (schema: z.ZodType, path: string, root: z.ZodType): void => {
    if (named.has(schema) && schema !== root) return
    const def = defOf(schema)
    const tolerant = tolerantOf(schema)
    const mark = tolerant === undefined ? {} : { tolerant }
    switch (def.type) {
      case 'string':
      case 'number':
      case 'boolean':
      case 'null':
      case 'never':
      case 'unknown':
        add({ id: `${path}#${def.type}`, kind: def.type, node: schema, ...mark })
        break
      case 'enum':
        add({ id: `${path}#enum`, kind: 'enum', node: schema, ...mark })
        break
      case 'literal':
        add({ id: `${path}#literal`, kind: 'literal', node: schema, ...mark })
        break
      case 'object': {
        const catchall = def.catchall === undefined ? 'strip' : defOf(def.catchall).type
        if (catchall === 'never') add({ id: `${path}#strict`, kind: 'strict', node: schema, ...mark })
        else if (catchall === 'unknown') add({ id: `${path}#loose`, kind: 'loose', node: schema, ...mark })
        else add({ id: `${path}#object`, kind: 'not_known', node: schema, what: `object with catchall ${catchall}` })
        for (const [key, child] of Object.entries(def.shape ?? {})) walk(child, `${path}.${key}`, root)
        break
      }
      case 'array':
        add({ id: `${path}#array`, kind: 'array', node: schema, ...mark })
        if (def.element) walk(def.element, `${path}[]`, root)
        break
      case 'record':
        add({ id: `${path}#record`, kind: 'record', node: schema, ...mark })
        if (def.keyType) walk(def.keyType, `${path}{key}`, root)
        if (def.valueType) walk(def.valueType, `${path}{}`, root)
        break
      case 'nullable':
      case 'optional':
        add({ id: `${path}#${def.type}`, kind: def.type, node: schema, ...mark })
        if (def.innerType) walk(def.innerType, path, root)
        break
      case 'union':
        add({ id: `${path}#union`, kind: 'union', node: schema, options: def.options ?? [], ...mark })
        for (const [index, option] of (def.options ?? []).entries()) walk(option, `${path}|${index}`, root)
        break
      default:
        add({ id: `${path}#${def.type}`, kind: 'not_known', node: schema, what: `node type ${def.type}` })
    }
    for (const [index, check] of (def.checks ?? []).entries()) {
      const checkDef = check._zod.def
      const kind = checkKind(checkDef)
      if (kind === null) add({ id: `${path}#check:${String(checkDef.check)}`, kind: 'not_known', node: schema, what: `check ${String(checkDef.check)}` })
      else if (kind === 'refine') add({ id: `${path}#refine:${refineName(checkDef, index)}`, kind, node: schema })
      else add({ id: `${path}#${kind}`, kind, node: schema })
    }
  }
  for (const [schema, name] of roots) walk(schema, name, schema)
  return rules
}
