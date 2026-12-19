import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { compareCounts, decideCheck, lineOf } from './checkpoint.js'
import { buildInventory, count } from './count.js'
import { digestOf, included } from './digest.js'
import {
  countLines,
  inventoryLine,
  renderCoverage,
  renderCoverageTable,
  renderInventory,
} from './render.js'
import { PUBLISHED_COVERAGE_FILE, publishedOf, renderPublished } from './published.js'
import {
  readCheckpoint,
  readPackageVersion,
  readTrackedFiles,
  readTree,
  writeTables,
} from './tree.js'

const usage =
  'usage: eval:coverage <inventory or count or digest or check> [--tree <dir>] [--out <dir>] [--tracked <file>] [--check]'
function options(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      tree: { type: 'string' },
      out: { type: 'string' },
      tracked: { type: 'string' },
      check: { type: 'boolean' },
    },
  })
  const [command] = positionals
  if (positionals.length !== 1 || !['inventory', 'count', 'digest', 'check'].includes(command))
    throw new Error(usage)
  const tables = command === 'inventory' || command === 'count'
  if (tables ? values.tracked !== undefined : values.check || values.out !== undefined)
    throw new Error(usage)
  return {
    command,
    ...values,
    tree: values.tree ?? fileURLToPath(new URL('../../', import.meta.url)),
  }
}
export async function run(argv: string[], print: (line: string) => void): Promise<number> {
  let args
  try {
    args = options(argv)
  } catch {
    console.error(usage)
    return 2
  }
  const { tree, command, tracked } = args
  try {
    if (command === 'digest') {
      const files = readTrackedFiles(tree, tracked ?? null)
      print(`digest=${digestOf(files)} files=${files.filter(included).length}`)
      return 0
    }
    const checkpoint = command === 'check' ? readCheckpoint(tree) : null
    if (checkpoint && checkpoint.kind !== 'read') {
      print(lineOf(checkpoint.kind === 'missing' ? { kind: 'no_checkpoint' } : checkpoint))
      return 1
    }
    const check =
      checkpoint &&
      decideCheck({
        checkpoint,
        treeDigest: digestOf(readTrackedFiles(tree, tracked ?? null)),
      })
    if (check && check.kind !== 'count') {
      print(lineOf(check))
      return 1
    }
    const parts = await readTree(tree)
    const inventory = buildInventory(parts)
    const coverage = () => count(inventory, parts.cases, parts.skills, parts.recorded, parts)
    if (check) {
      const result = compareCounts(check.value, coverage().counts)
      print(lineOf(result))
      return result.kind === 'fresh' ? 0 : 1
    }
    const files = []
    const mode = args.check ? 'check' : 'write'
    let changed = 0
    if (command === 'inventory') {
      files.push({ name: 'inventory.json', text: renderInventory(inventory) })
      print(inventoryLine(inventory))
    } else {
      const result = coverage()
      files.push(
        { name: 'coverage.json', text: renderCoverage(result) },
        { name: 'COVERAGE.md', text: renderCoverageTable(result) }
      )
      for (const line of countLines(result)) print(line)
      // The tracked file the npm package ships: the same count, at this version.
      const published = renderPublished(publishedOf(result, readPackageVersion(tree)))
      const [folder, name] = PUBLISHED_COVERAGE_FILE.split('/')
      changed += writeTables(join(tree, folder), [{ name, text: published }], mode)
    }
    changed += writeTables(args.out ?? join(tree, '.tmp/eval-coverage'), files, mode)
    print('changed_files=' + changed)
    return args.check && changed ? 1 : 0
  } catch (error) {
    console.error(
      error instanceof Error ? error.message.split('\n')[0] : 'cannot read the tree: ' + tree
    )
    return 2
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2), console.log).then((code) => {
    process.exitCode = code
  })
}
