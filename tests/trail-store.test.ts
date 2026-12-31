import {
  chmod,
  copyFile,
  link,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  unlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { withTrailStore } from '../src/mcp/trail-store.js'

const id = 'a'.repeat(32)
const other = 'b'.repeat(32)
let home: string
let dir: string
let file: string
const read = (key = id) => withTrailStore(key, (store) => store.read())
const save = (data: unknown) => withTrailStore(id, (store) => store.write(data))

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'trail-store-'))
  vi.stubEnv('HOME', home)
  dir = join(home, '.chain-insights', 'money-trails')
  file = join(dir, id + '.json')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

it('retains a private case after a daily reset, a stale lock and a failed replacement', async () => {
  expect(await read()).toBeUndefined()
  await save({ page: 1 })
  expect((await stat(dir)).mode & 0o777).toBe(0o700)
  expect((await stat(file)).mode & 0o777).toBe(0o600)
  const past = new Date(Date.now() - 49 * 3600_000)
  await utimes(file, past, past)
  await mkdir(file + '.lock')
  await utimes(file + '.lock', past, past)
  expect(await read()).toEqual({ page: 1 })
  await expect(save(undefined)).rejects.toThrow()
  expect(await read()).toEqual({ page: 1 })
  await unlink(file)
  expect(await read()).toBeUndefined()
})

it('serializes competing resumes and reloads the previous committed state', async () => {
  await save(0)
  await Promise.all(
    [1, 2, 3].map(() =>
      withTrailStore(id, async (store) => {
        const previous = await store.read()
        if (typeof previous !== 'number') throw new Error('Missing previous value')
        await store.write(previous + 1)
        expect(await store.read()).toBe(previous + 1)
      })
    )
  )
  expect(await read()).toBe(3)
})

it('rejects altered, misplaced and unprotected cases without replacing them', async () => {
  await save({ page: 1 })
  await copyFile(file, join(dir, other + '.json'))
  await expect(read(other)).rejects.toThrow()
  await chmod(file, 0o644)
  await expect(read()).rejects.toThrow()
  await chmod(file, 0o600)
  const changed = (await readFile(file, 'utf8')).replace('"page":1', '"page":2')
  await writeFile(file, changed)
  await expect(save({ page: 3 })).rejects.toThrow()
  expect(await readFile(file, 'utf8')).toBe(changed)
})

it('does not follow a link or accept a path in place of a case identifier', async () => {
  await expect(read('../' + id)).rejects.toThrow()
  await save({ page: 1 })
  const second = join(dir, other + '.json')
  await link(file, second)
  await expect(read()).rejects.toThrow()
  await unlink(second)
  await symlink(file, second)
  await expect(read(other)).rejects.toThrow()
  await unlink(second)
  await chmod(dir, 0o755)
  await expect(read()).rejects.toThrow()
})
