import {
  type Dirent,
  cpSync,
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { preserveGuide, needsGuideUpdate, retirePreviousGuide } from '../bin/payment-guides.cjs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Keeps the skill copies that `cia setup` installed at the version of the
 * package that runs. npm runs no setup step on `npm i -g chain-insights@X`, so
 * without this an upgrade brings new server rules while every host keeps
 * reading the skill of the release it was set up with.
 *
 * Rules, in order:
 * - Only a place setup already installed is refreshed.
 * - A protocol skill new in this release is added only to a place where setup
 *   installed the core skill as a copy, not stamped by a newer release. Nothing
 *   is installed anywhere else.
 * - A symlinked skill belongs to its owner (a checkout) and is never touched.
 * - A copy stamped by a newer release is left alone: two installs of
 *   different versions (a global install and a bundled extension) must not
 *   take turns downgrading each other.
 */

/** The core skill: the graph query dialect and the answer rules. Always shipped. */
export const CORE_SKILL_NAME = 'chain-insights-cypher'

/** A shipped skill's directory name. */
export const PUBLIC_SKILL_PATTERN = /^chain-insights-[a-z0-9-]+$/

/**
 * The shipped skills, read from a skills/ directory: the core skill, then every
 * protocol skill (a directory named chain-insights-* that holds a SKILL.md),
 * sorted. bin/install.cjs and scripts/sync-plugin-skills.mjs apply the same
 * rule; the installer also leaves out its retired names.
 */
export function publicSkillNames(sourceDir: string = packagedSkillsDir()): string[] {
  let entries: Dirent[]
  try {
    entries = readdirSync(sourceDir, { withFileTypes: true })
  } catch {
    return [CORE_SKILL_NAME]
  }
  const protocol = entries
    .filter((entry) => entry.isDirectory() && PUBLIC_SKILL_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .filter((name) => name !== CORE_SKILL_NAME)
    .filter((name) => existsSync(path.join(sourceDir, name, 'SKILL.md')))
    .sort()
  return [CORE_SKILL_NAME, ...protocol]
}

/** Written inside each installed skill by setup and by the refresh. */
export const SKILL_VERSION_FILE = '.chain-insights-version'

export interface SkillRefreshResult {
  /** Skill directories replaced with the packaged copy. */
  refreshed: string[]
  /** Protocol skill directories added beside a core skill that setup installed. */
  installed: string[]
  /** Skill directories left alone, with the reason. */
  skipped: { dir: string; reason: 'symlink' | 'newer' | 'current' | 'local' }[]
  /** Skill directories that could not be replaced, with the error text. */
  failed: { dir: string; error: string }[]
}

/** The places `cia setup` installs skills: Claude Code, Codex, Hermes. */
export function skillTargetDirs(home: string = homedir()): string[] {
  return [
    path.join(home, '.claude', 'skills'),
    path.join(home, '.codex', 'skills'),
    path.join(home, '.hermes', 'skills', 'chain-insights'),
  ]
}

/** The skills/ directory shipped in the package, next to dist/ and src/. */
export function packagedSkillsDir(): string {
  return fileURLToPath(new URL('../skills', import.meta.url))
}

/**
 * The rules of the packaged skill, for hosts that cannot load a local skill:
 * SKILL.md without its front matter, which only says when to load it.
 */
export function readPackagedSkillRules(sourceDir: string = packagedSkillsDir()): string {
  const text = readFileSync(path.join(sourceDir, CORE_SKILL_NAME, 'SKILL.md'), 'utf8')
  const frontMatter = /^---\n[\s\S]*?\n---\n+/
  return text.replace(frontMatter, '').trimEnd() + '\n'
}

/** Compares two x.y.z versions; a pre-release suffix is ignored. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) =>
    v
      .split('-')[0]!
      .split('.')
      .map((n) => Number.parseInt(n, 10) || 0)
  const left = parts(a)
  const right = parts(b)
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

function readStamp(skillDir: string): string | undefined {
  try {
    return readFileSync(path.join(skillDir, SKILL_VERSION_FILE), 'utf8').trim() || undefined
  } catch {
    return undefined
  }
}

export function installedSkillsVersion(): string | undefined {
  for (const dir of skillTargetDirs()) {
    const stamp = readStamp(path.join(dir, CORE_SKILL_NAME))
    if (stamp) return stamp
  }
  return undefined
}

/** Swaps the packaged copy in through hidden siblings, so a reader never sees half a skill. */
function replaceSkill(source: string, dest: string, version: string): void {
  const parent = path.dirname(dest)
  const name = path.basename(dest)
  const staged = path.join(parent, `.${name}.refresh-${process.pid}`)
  const retired = path.join(parent, `.${name}.old-${process.pid}`)
  rmSync(staged, { recursive: true, force: true })
  try {
    cpSync(source, staged, { recursive: true })
    writeFileSync(path.join(staged, SKILL_VERSION_FILE), `${version}\n`, 'utf8')
    renameSync(dest, retired)
    try {
      renameSync(staged, dest)
    } catch (error) {
      renameSync(retired, dest)
      throw error
    }
    rmSync(retired, { recursive: true, force: true })
  } finally {
    rmSync(staged, { recursive: true, force: true })
  }
}

/** Copies a skill in through a hidden sibling, so a reader never sees half a skill. */
function addSkill(source: string, dest: string, version: string): void {
  const staged = path.join(path.dirname(dest), `.${path.basename(dest)}.refresh-${process.pid}`)
  rmSync(staged, { recursive: true, force: true })
  try {
    cpSync(source, staged, { recursive: true })
    writeFileSync(path.join(staged, SKILL_VERSION_FILE), `${version}\n`, 'utf8')
    renameSync(staged, dest)
  } finally {
    rmSync(staged, { recursive: true, force: true })
  }
}

/** Setup installed the core skill here as a copy, and no newer release owns it. */
function coreSetUpIn(target: string, version: string): boolean {
  const core = path.join(target, CORE_SKILL_NAME)
  try {
    const stat = lstatSync(core)
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false
  } catch {
    return false
  }
  const stamp = readStamp(core)
  return stamp === undefined || compareVersions(stamp, version) <= 0
}

export function refreshInstalledSkills(
  version: string,
  options: { home?: string; sourceDir?: string } = {}
): SkillRefreshResult {
  const sourceDir = options.sourceDir ?? packagedSkillsDir()
  const result: SkillRefreshResult = { refreshed: [], installed: [], skipped: [], failed: [] }
  const names = publicSkillNames(sourceDir)
  for (const target of skillTargetDirs(options.home)) {
    const setUpHere = coreSetUpIn(target, version)
    for (const name of names) {
      const source = path.join(sourceDir, name)
      const dest = path.join(target, name)
      if (!existsSync(source)) continue
      let stat
      try {
        stat = lstatSync(dest)
      } catch {
        // Not installed here. A protocol skill joins a core skill setup installed.
        if (name !== CORE_SKILL_NAME && setUpHere) {
          try {
            addSkill(source, dest, version)
            result.installed.push(dest)
          } catch (error) {
            result.failed.push({
              dir: dest,
              error: error instanceof Error ? error.message : String(error),
            })
          }
        }
        continue
      }
      if (stat.isSymbolicLink()) {
        result.skipped.push({ dir: dest, reason: 'symlink' })
        continue
      }
      if (!stat.isDirectory()) continue
      const stamp = readStamp(dest)
      if (stamp !== undefined) {
        const order = compareVersions(stamp, version)
        if (order > 0) {
          result.skipped.push({ dir: dest, reason: 'newer' })
          continue
        }
        if (order === 0) {
          try {
            if (needsGuideUpdate(dest, version)) {
              // Refresh only the known guide. Keep any local companion files.
              const staged = path.join(dest, `.SKILL.md.refresh-${process.pid}`)
              writeFileSync(staged, readFileSync(path.join(source, 'SKILL.md')), { flag: 'wx' })
              renameSync(staged, path.join(dest, 'SKILL.md'))
              result.refreshed.push(dest)
            } else {
              result.skipped.push({ dir: dest, reason: 'current' })
            }
          } catch (error) {
            result.failed.push({ dir: dest, error: error instanceof Error ? error.message : String(error) })
          }
          continue
        }
      }
      if (preserveGuide(dest, version)) {
        result.skipped.push({ dir: dest, reason: 'local' })
        continue
      }
      try {
        replaceSkill(source, dest, version)
        result.refreshed.push(dest)
      } catch (error) {
        result.failed.push({
          dir: dest,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    try {
      if (setUpHere && names.includes('chain-insights-aml-money-trail')) retirePreviousGuide(target, sourceDir)
    } catch (error) {
      result.failed.push({ dir: target, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return result
}
