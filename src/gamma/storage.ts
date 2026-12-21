import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { GammaCredential, GammaError, sessionSchema, type GammaSession } from './identity.js'

// The payment method of this device. `prepaid`: graph queries use prepaid credit with this
// sign-in. `awaiting`: a finished purchase whose credit had not appeared yet; the next sign-in that
// shows credit selects it. Every other state, and no file, means the other payment methods.
const selection = z.union([
  z.object({ kind: z.literal('prepaid'), session: sessionSchema }),
  z.object({ kind: z.literal('awaiting'), hotkey: z.string().length(48) }),
])
// Files of earlier releases. An active sign-in stays selected; a pending one never locks the CLI.
const earlier = z.union([
  z.object({ kind: z.literal('active'), session: sessionSchema }),
  z.object({ kind: z.enum(['selected', 'rejected', 'revoking', 'revoked']) }).loose(),
])

export type GammaSelection = z.infer<typeof selection> | null

function marker() {
  return join(homedir(), '.chain-insights', 'gamma-session.json')
}

/** A file that cannot be read is an error, never "not selected". */
export async function readSelection(): Promise<GammaSelection> {
  const file = marker()
  const stat = await lstat(file).catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!stat) return null
  if (!stat.isFile() || stat.size > 4096)
    throw new GammaError('Cannot read the prepaid credit setting in ~/.chain-insights. Run `cia logout`.')
  const raw: unknown = JSON.parse(await readFile(file, 'utf8'))
  const current = selection.safeParse(raw)
  if (current.success) return current.data
  const old = earlier.safeParse(raw)
  if (!old.success)
    throw new GammaError('Cannot read the prepaid credit setting in ~/.chain-insights. Run `cia logout`.')
  return old.data.kind === 'active' ? { kind: 'prepaid', session: old.data.session } : null
}

export async function saveSelection(value: GammaSelection): Promise<void> {
  const file = marker()
  if (!value) return rm(file, { force: true })
  const temp = file + '.' + randomUUID()
  try {
    await writeFile(temp, JSON.stringify(selection.parse(value)), { flag: 'wx', mode: 0o600, flush: true })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}

/** Serialize sign-ins, renewals and sign-outs across the CLI and the MCP proxy. */
export async function changeSelection<T>(change: (state: GammaSelection) => Promise<T>): Promise<T> {
  let release: (() => Promise<void>) | undefined
  try {
    const { lock } = await import('proper-lockfile')
    const file = marker()
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    release = await lock(file, { realpath: false, stale: 30_000 })
  } catch {
    throw new GammaError('Another cia command is changing prepaid credit. Try again in a minute.')
  }
  try {
    return await change(await readSelection())
  } finally {
    await release()
  }
}

type Handle = Pick<GammaSession, 'origin' | 'attempt'>

async function entry(handle: Handle) {
  const { AsyncEntry } = await import('@napi-rs/keyring')
  // A short-lived device sign-in. On Linux it stays in the session keyring, not the desktop store.
  return new AsyncEntry('Chain Insights Gamma ' + handle.origin, handle.attempt, {
    linux: { store: 'keyutils' },
  })
}

export const osCredentials = {
  async read(session: GammaSession): Promise<GammaCredential | null> {
    const value = await (await entry(session)).getPassword()
    return value === null ? null : new GammaCredential(session, value)
  },
  async save(grant: GammaCredential): Promise<void> {
    const item = await entry(grant)
    await grant.save({
      async setPassword(value) {
        await item.setPassword(value)
        if ((await item.getPassword()) !== value)
          throw new GammaError('Could not keep the prepaid sign-in on this device. Try again.')
      },
    })
  },
  async forget(session: Handle): Promise<void> {
    await (await entry(session)).deleteCredential()
  },
}
