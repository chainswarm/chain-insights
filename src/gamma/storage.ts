import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { GammaCredential, GammaError, sessionSchema, WALLET_ORIGIN, type GammaSession } from './identity.js'

const selection = z.union([
  z.object({ kind: z.literal('selected') }),
  z.object({ kind: z.enum(['active', 'rejected', 'revoking', 'revoked']), session: sessionSchema }),
])

export type GammaSelection = z.infer<typeof selection> | null

// Payment choice survives a locked or missing credential and a change of endpoint.
function marker() {
  return join(homedir(), '.chain-insights', 'gamma-session.json')
}

export async function readSelection(): Promise<GammaSelection> {
  const file = marker()
  const stat = await lstat(file).catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!stat) return null
  if (!stat.isFile() || stat.size > 4096) throw new GammaError('Cannot read the Gamma selection.')
  return selection.parse(JSON.parse(await readFile(file, 'utf8')))
}

export async function saveSelection(value: GammaSelection): Promise<void> {
  const file = marker()
  if (!value) return rm(file, { force: true })
  const temp = file + '.' + randomUUID()
  try {
    await writeFile(temp, JSON.stringify(selection.parse(value)), {
      flag: 'wx',
      mode: 0o600,
      flush: true,
    })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}

// Serialize browser logins, sign-outs and late rejections across the CLI and proxy.
export async function changeSelection<T>(
  change: (state: GammaSelection) => Promise<T>
): Promise<T> {
  try {
    const { lock } = await import('proper-lockfile')
    const file = marker()
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    const release = await lock(file, { realpath: false, stale: 30_000 })
    try {
      return await change(await readSelection())
    } finally {
      await release()
    }
  } catch (error) {
    if (error instanceof GammaError) throw error
    throw new GammaError(
      'Cannot update prepaid access. Check whether another wallet command is running.'
    )
  }
}

type Handle = Pick<GammaSession, 'origin' | 'attempt' | 'method'>

// A local wallet authorizes short-lived device access. Keep it independent of
// the desktop login. Existing browser and historical logins retain their store.
export function linuxSessionStore(handle: Handle) {
  return handle.method === 'wallet-v1' && handle.origin === WALLET_ORIGIN
    ? 'keyutils'
    : 'secret-service'
}

export interface Credentials {
  check(handle: Handle): Promise<void>
  read(session: GammaSession): Promise<GammaCredential | null>
  save(grant: GammaCredential): Promise<void>
  forget(session: GammaSession): Promise<void>
}

async function entry(handle: Handle) {
  const { AsyncEntry } = await import('@napi-rs/keyring')
  return new AsyncEntry('Chain Insights Gamma ' + handle.origin, handle.attempt, {
    linux: { store: linuxSessionStore(handle) },
  })
}

export const osCredentials: Credentials = {
  async check(handle) {
    if ((await (await entry(handle)).getPassword()) !== null)
      throw new GammaError('Login attempt already used.')
  },
  async read(session) {
    const value = await (await entry(session)).getPassword()
    return value === null ? null : new GammaCredential(session, value)
  },
  async save(grant) {
    const item = await entry(grant)
    await grant.save({
      async setPassword(value) {
        await item.setPassword(value)
        if ((await item.getPassword()) !== value)
          throw new GammaError('Could not confirm the stored login.')
      },
    })
  },
  async forget(session) {
    await (await entry(session)).deleteCredential()
  },
}
