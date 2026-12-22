import { readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

// Releases up to 0.120 could record investigations to local files. cia records nothing now. The
// files hold private questions, so `cia privacy` still names them and `cia privacy forget` deletes them.
const FILE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.jsonl$/

const folder = () => path.join(os.homedir(), '.chain-insights', 'mining')

/** The paths of the recordings. Other files in the folder are never listed. */
export async function oldRecordings(): Promise<string[]> {
  const names = await readdir(folder()).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  return names.filter((name) => FILE.test(name)).map((name) => path.join(folder(), name))
}

export async function deleteOldRecordings(): Promise<number> {
  const files = await oldRecordings()
  for (const file of files) await rm(file, { force: true })
  return files.length
}
