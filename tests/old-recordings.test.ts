import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { deleteOldRecordings, oldRecordings } from '../src/old-recordings.js'

let home = ''
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

it('finds and deletes the recordings of an earlier release, and no other file', async () => {
  home = await mkdtemp(join(tmpdir(), 'cia-recordings-'))
  vi.stubEnv('HOME', home)
  expect(await oldRecordings()).toEqual([])
  const dir = join(home, '.chain-insights', 'mining')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, '3f2b8c1e-5d4a-4e6f-9a7b-0c1d2e3f4a5b.jsonl'), '{}\n')
  await writeFile(join(dir, 'notes.txt'), 'mine')
  expect(await oldRecordings()).toHaveLength(1)
  expect(await deleteOldRecordings()).toBe(1)
  expect(await readdir(dir)).toEqual(['notes.txt'])
})
