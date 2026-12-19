import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { parseCheckpoint, type ReadCheckpoint } from './checkpoint.js'
import { canonicalOf } from './digest.js'
import { addresses } from './proof.js'
import {
  CANON_FILES,
  caseSchema,
  firstFault,
  groupsSchema,
  skillSchema,
  toolSchema,
  type ToolName,
  type TrackedFile,
  type TreeParts,
} from './types.js'

function readInput<T>(path: string, load: () => T): T {
  try {
    return load()
  } catch {
    throw new Error('cannot read the tree: ' + path)
  }
}
const read = (path: string) => readInput(path, () => readFileSync(path, 'utf8'))
const entries = (path: string) => readInput(path, () => readdirSync(path, { withFileTypes: true }))
function folders(path: string) {
  return entries(path)
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
}
function* contents(path: string): Generator<string> {
  for (const entry of entries(path)) {
    const file = join(path, entry.name)
    if (entry.isDirectory()) yield* contents(file)
    else if (entry.isFile()) yield read(file)
  }
}

// Read the declarations without executing code from the selected tree.
function servedTools(tree: string, notOffered: readonly string[]) {
  const base = join(tree, 'src/mcp')
  const proxy = read(join(base, 'proxy.ts'))
  const visibility = read(join(base, 'tool-visibility.ts'))
  function resolveName(token: string) {
    const literal = /^['"](\w+)['"]$/.exec(token)
    if (literal) return literal[1]
    for (const [, names, path] of proxy.matchAll(
      /import\s*\{([^}]+)\}\s*from\s*['"](\.[^'"]+)\.js['"]/g
    )) {
      if (!names.split(',').some((name) => name.trim() === token)) continue
      const source = read(join(base, path + '.ts'))
      const value = new RegExp(`export const ${token}\\s*=\\s*['"](\\w+)['"]`).exec(source)
      if (value) return value[1]
    }
    throw new Error('unknown tool constant: ' + token)
  }
  function localSet(name: string) {
    const declaration = new RegExp(`const ${name}\\s*=\\s*new Set\\(\\[([^\\]]*)\\]\\)`).exec(proxy)
    if (!declaration) throw new Error('missing ' + name)
    return declaration[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map(resolveName)
  }
  const hidden = new Set([...localSet('APP_ONLY_LOCAL_TOOL_NAMES'), ...notOffered])
  const local = localSet('LOCAL_TOOL_NAMES').filter((name) => !hidden.has(name))
  const required = /const PUBLIC_MCP_TOOL_REQUIRED_ARGS[^=]*=\s*\{([^}]*)\}/.exec(visibility)
  if (!required) throw new Error('missing tool arguments')
  const remote = required[1]
    .split(/\]\s*,/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) =>
      entry
        .split(':')[0]
        .trim()
        .replace(/^['"]|['"]$/g, '')
    )
  return toolSchema.array().parse([...local, ...remote])
}
/** The tools the proxy registers with a declared output schema, read from its source. */
function declaredOutputSchemas(tree: string): Set<string> {
  const proxy = read(join(tree, 'src/mcp/proxy.ts'))
  return new Set([...proxy.matchAll(/outputSchema:[^\n]*/g)].flatMap((match) => [...match[0].matchAll(/TOOL_RESULT_SCHEMAS\.(\w+)/g)].map((name) => name[1] ?? '')))
}

/**
 * The tools the tree does not offer yet: NOT_OFFERED_TOOLS of core.ts, read
 * from its text. A tree without core.ts, or a core.ts from before the list,
 * has none. A core.ts that names the list in a form this reader cannot parse
 * is an error, never an empty list: the tools would count as served.
 */
function notOfferedTools(tree: string): string[] {
  const file = join(tree, 'src/mcp/result/core.ts')
  if (!existsSync(file)) return []
  const text = read(file)
  if (!text.includes('NOT_OFFERED_TOOLS')) return []
  const list = /export const NOT_OFFERED_TOOLS = \[([^\]]*)\] as const/.exec(text)?.[1]
  const names = [...(list ?? '').matchAll(/'(\w+)'/g)].map((match) => match[1] ?? '')
  const rest = (list ?? '').replace(/'\w+'|,|\s/g, '')
  if (list === undefined || rest !== '') throw new Error('cannot read NOT_OFFERED_TOOLS in ' + file)
  return names
}

/** The tools that have a tool family: the keys of TOOL_FAMILY. A tree without the file has none. */
function familyTools(tree: string): Set<string> {
  const file = join(tree, 'src/mcp/result/core.ts')
  if (!existsSync(file)) return new Set()
  const table = /export const TOOL_FAMILY = \{([^}]*)\}/.exec(read(file))?.[1] ?? ''
  return new Set([...table.matchAll(/^\s*(\w+):\s*'(?:query|meta|judgement|trade)'/gm)].map((match) => match[1] ?? ''))
}

function readCase(dir: string, name: string) {
  try {
    const text = read(join(dir, name, 'case.yaml'))
    const parsed = caseSchema.safeParse({ ...parse(text), text })
    if (!parsed.success) throw new Error(firstFault(parsed.error))
    return parsed.data
  } catch (error) {
    const reason = error instanceof Error ? error.message.split('\n')[0] : 'invalid case'
    throw new Error(`case is not readable: ${name}: ${reason}`)
  }
}
export async function readTree(tree: string): Promise<TreeParts> {
  const evals = join(tree, 'plugin/evals')
  const skillsDir = join(tree, 'skills')
  if (!existsSync(evals) || !existsSync(join(tree, 'src/mcp/proxy.ts')))
    throw new Error('cannot read the tree: ' + tree)
  // Read outside readInput, so a list it cannot parse fails with its own name.
  const notOffered = notOfferedTools(tree)
  const tools = readInput(join(tree, 'src/mcp'), () => servedTools(tree, notOffered))
  const skills = folders(skillsDir)
    .filter(
      (name) => name.startsWith('chain-insights-') && existsSync(join(skillsDir, name, 'SKILL.md'))
    )
    .map((name) => {
      const dir = join(skillsDir, name)
      const door = /^door:[ \t]*(.*)$/m.exec(read(join(dir, 'SKILL.md')))?.[1]
      const doors = door
        ? door.split(',').map((s) => {
            const parsed = toolSchema.safeParse(s.trim())
            if (!parsed.success)
              throw new Error('skill door is not a served tool: ' + name + ' ' + s.trim())
            return parsed.data
          })
        : []
      return {
        name: readInput(dir, () => skillSchema.parse(name)),
        doors,
        text: [...contents(dir)].join('\n'),
      }
    })
  const cases = folders(evals)
    .filter((name) => existsSync(join(evals, name, 'case.yaml')))
    .map((name) => readCase(evals, name))
  const recorded = new Map<ToolName, Set<string>>()
  const fixtures = join(evals, 'mocks/chain-insights/fixtures')
  for (const folder of folders(fixtures)) {
    const name = folder === 'deposit-check' ? 'aml_exchange_deposit_check' : folder
    const tool = tools.find((candidate) => candidate === name)
    if (!tool) continue
    const values = recorded.get(tool) ?? new Set<string>()
    for (const text of contents(join(fixtures, folder)))
      for (const address of addresses(text)) values.add(address)
    recorded.set(tool, values)
  }
  const file = join(tree, 'src/mcp/families.json')
  const groups = readInput(file, () => groupsSchema.parse(JSON.parse(read(file))))
  return {
    tools,
    skills,
    cases,
    recorded,
    layer_groups: groups.families,
    output_schemas: declaredOutputSchemas(tree),
    families: familyTools(tree),
  }
}

export function readTrackedFiles(tree: string, listFile: string | null): TrackedFile[] {
  try {
    const list =
      listFile === null
        ? execFileSync('git', ['ls-files', '-s', '-z'], {
            cwd: tree,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          })
        : read(listFile)
    return list
      .split('\0')
      .filter(Boolean)
      .map((line) => {
        const match = /^(\d{6}) ([a-f0-9]{40}|[a-f0-9]{64}) 0\t(.+)$/s.exec(line)
        if (!match) throw new Error('invalid index entry')
        const [, mode, blob, path] = match
        const id = CANON_FILES.includes(path)
          ? 'canon:' +
            createHash('sha256')
              .update(canonicalOf(path, read(join(tree, path))))
              .digest('hex')
          : blob
        return { path, mode, id }
      })
  } catch {
    throw new Error('cannot read the tree: ' + tree)
  }
}
/** The version of package.json at the root of the tree. */
export function readPackageVersion(tree: string): string {
  const file = join(tree, 'package.json')
  const version = readInput(file, () => JSON.parse(read(file)) as { version?: unknown }).version
  if (typeof version !== 'string') throw new Error('cannot read the tree: ' + file)
  return version
}
export function readCheckpoint(tree: string): ReadCheckpoint {
  const file = join(tree, 'eval-coverage/checkpoint.json')
  try {
    return parseCheckpoint(readFileSync(file, 'utf8'))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return parseCheckpoint(null)
    return { kind: 'not_readable', reason: 'cannot read file' }
  }
}
export type TableFile = { name: string; text: string }
export function writeTables(out: string, files: TableFile[], mode: 'write' | 'check'): number {
  let changed = 0
  for (const file of files) {
    const path = join(out, file.name)
    if (existsSync(path) && read(path) === file.text) continue
    changed++
    if (mode === 'write') {
      mkdirSync(out, { recursive: true })
      writeFileSync(path, file.text)
    }
  }
  return changed
}
