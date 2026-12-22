import { randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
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
    throw new GammaError('Cannot read the prepaid credit setting in ~/.chain-insights. Run `cia credits off`.')
  const raw: unknown = JSON.parse(await readFile(file, 'utf8'))
  const current = selection.safeParse(raw)
  if (current.success) return current.data
  const old = earlier.safeParse(raw)
  if (!old.success)
    throw new GammaError('Cannot read the prepaid credit setting in ~/.chain-insights. Run `cia credits off`.')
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

/**
 * Serialize sign-ins, renewals and sign-outs across the CLI and the MCP proxy. Parallel tool calls
 * wait their turn. `tolerant`: an unreadable setting reads as none (only `cia credits off` uses it).
 */
export async function changeSelection<T>(
  change: (state: GammaSelection) => Promise<T>,
  tolerant = false
): Promise<T> {
  let release: (() => Promise<void>) | undefined
  try {
    const { lock } = await import('proper-lockfile')
    const file = marker()
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    release = await lock(file, {
      realpath: false,
      stale: 30_000,
      retries: { retries: 40, factor: 1.3, minTimeout: 50, maxTimeout: 1_000 },
    })
  } catch {
    throw new GammaError('Another cia command is changing prepaid credit. Try again in a minute.')
  }
  try {
    const state = tolerant ? await readSelection().catch(() => null) : await readSelection()
    return await change(state)
  } finally {
    await release()
  }
}

type Handle = Pick<GammaSession, 'origin' | 'attempt'>

// The 15-minute sign-in token: one 0600 file per sign-in in a 0700 folder beside wallet.json,
// which already holds the private keys in plain text. One store for every system and container.
function tokens() {
  return join(homedir(), '.chain-insights', 'gamma-tokens')
}
const tokenFile = (attempt: string) => {
  if (!/^[a-z0-9-]{1,80}$/.test(attempt)) throw new GammaError('This prepaid sign-in cannot be stored.')
  return join(tokens(), attempt)
}

async function writeToken(attempt: string, value: string) {
  await mkdir(tokens(), { recursive: true, mode: 0o700 })
  await chmod(tokens(), 0o700)
  const file = tokenFile(attempt)
  const temp = file + '.' + randomUUID() + '.new'
  try {
    await writeFile(temp, value, { flag: 'wx', mode: 0o600, flush: true })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}

async function readToken(attempt: string): Promise<string | null> {
  const file = tokenFile(attempt)
  const stat = await lstat(file).catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!stat) return null
  if (!stat.isFile() || stat.mode & 0o077 || stat.size > 256)
    throw new GammaError('The prepaid sign-in file in ~/.chain-insights is not private. Run `cia credits off`.')
  return readFile(file, 'utf8')
}

export const osCredentials = {
  async read(session: GammaSession): Promise<GammaCredential | null> {
    const value = await readToken(session.attempt)
    return value === null ? null : new GammaCredential(session, value)
  },
  async save(grant: GammaCredential): Promise<void> {
    await grant.save({
      async setPassword(value) {
        await writeToken(grant.attempt, value)
        if ((await readToken(grant.attempt)) !== value)
          throw new GammaError('Could not keep the prepaid sign-in on this device. Try again.')
      },
    })
  },
  async forget(session: Handle): Promise<void> {
    await rm(tokenFile(session.attempt), { force: true })
  },
  /** Every sign-in of this device, also when the setting cannot be read. */
  async forgetAll(): Promise<void> {
    await rm(tokens(), { recursive: true, force: true })
  },
}

/**
 * Prove the store before a purchase asks for its yes: save, read and forget a probe. A customer
 * must never pay and then be unable to keep the sign-in. Returns the reason, or null.
 */
export async function probeTokenStore(): Promise<string | null> {
  const attempt = 'probe-' + randomUUID()
  const value = 'probe-' + randomUUID()
  try {
    await writeToken(attempt, value)
    if ((await readToken(attempt)) !== value) return 'the saved sign-in could not be read back'
    await rm(tokenFile(attempt))
    if ((await readToken(attempt)) !== null) return 'the saved sign-in could not be removed'
    return null
  } catch (error) {
    await rm(tokenFile(attempt), { force: true }).catch(() => undefined)
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
    return code ? 'the folder ~/.chain-insights refused it (' + code + ')' : (error as Error).message
  }
}
