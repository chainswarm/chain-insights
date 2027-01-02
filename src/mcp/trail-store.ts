import { createHash, randomUUID } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { lock } from 'proper-lockfile'
import { chainInsightsHome } from './cache-location.js'

const maxBytes = 64 * 1024 * 1024
type TrailStore<V = unknown> = {
  read(): Promise<unknown | undefined>
  write(data: V): Promise<void>
}
export type TrailPersistence<V> = <T>(
  id: string,
  fn: (store: TrailStore<V>) => Promise<T>
) => Promise<T>

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Cannot safely open this local money trail.')
}

function owned(stat: Stats) {
  return typeof process.getuid === 'function' && stat.uid === process.getuid()
}

async function directory(path: string, forbidden: number) {
  await mkdir(path, { mode: 0o700, recursive: true })
  const stat = await lstat(path)
  check(stat.isDirectory() && owned(stat) && !(stat.mode & forbidden))
  check((await realpath(path)) === path)
}

function regular(stat: Stats) {
  check(stat.isFile() && owned(stat) && !(stat.mode & 0o077) && stat.nlink === 1)
  check(stat.size > 0 && stat.size <= maxBytes)
}

// Bind a complete JSON document to its filename, so a misplaced or damaged
// checkpoint cannot silently replace a case. Payload validation belongs to the reader.
function envelope(id: string, data: unknown) {
  const json = JSON.stringify(data)
  check(json !== undefined)
  const digest = createHash('sha256')
    .update('trail-v1:' + id + ':')
    .update(json)
    .digest('hex')
  const text = '{"version":1,"digest":"' + digest + '","data":' + json + '}'
  check(Buffer.byteLength(text) <= maxBytes)
  return text
}

async function load(file: string, id: string) {
  const handle = await open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  ).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return undefined
    throw err
  })
  if (!handle) return undefined
  try {
    const stat = await handle.stat()
    regular(stat)
    const buf = Buffer.alloc(stat.size + 1)
    let offset = 0
    while (offset < buf.length) {
      const { bytesRead } = await handle.read(buf, offset, buf.length - offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    check(offset === stat.size)
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      buf.subarray(0, offset)
    )
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch {
      throw new Error('This saved money trail is damaged.')
    }
    check(value && typeof value === 'object' && 'data' in value)
    check(envelope(id, value.data) === text)
    return value.data
  } finally {
    await handle.close()
  }
}

/** One writer per local case, including across command-line and agent processes. */
export async function withTrailStore<T>(
  id: string,
  fn: (store: TrailStore) => Promise<T>
): Promise<T> {
  check(/^[0-9a-f]{32}$/.test(id))
  const home = chainInsightsHome()
  const dir = join(home, 'money-trails')
  await directory(home, 0o022)
  await directory(dir, 0o077)
  const file = join(dir, id + '.json')
  let active = true
  const release = await lock(file, {
    realpath: false,
    stale: 90_000,
    update: 10_000,
    retries: { retries: 12, factor: 1.5, minTimeout: 25, maxTimeout: 250 },
    onCompromised: () => {
      active = false
    },
  })
  const marker = await lstat(file + '.lock')
  async function verifyLock() {
    const now = await lstat(file + '.lock')
    check(active && now.isDirectory() && now.ino === marker.ino && now.dev === marker.dev)
  }
  try {
    await verifyLock()
    const initial = await load(file, id)
    let changed = false
    return await fn({
      async read() {
        await verifyLock()
        return changed ? load(file, id) : initial
      },
      async write(data) {
        await verifyLock()
        const text = envelope(id, data)
        const temp = file + '.' + randomUUID() + '.tmp'
        const output = await open(temp, 'wx', 0o600)
        try {
          try {
            await output.writeFile(text)
            await output.sync()
          } finally {
            await output.close()
          }
          await verifyLock()
          if (initial !== undefined || changed) regular(await lstat(file))
          await rename(temp, file)
          changed = true
          const parent = await open(
            dir,
            constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
          )
          try {
            await parent.sync()
          } finally {
            await parent.close()
          }
        } finally {
          await unlink(temp).catch((err: NodeJS.ErrnoException) => {
            if (err.code !== 'ENOENT') throw err
          })
        }
      },
    })
  } finally {
    // A resumed process must not release another process's replacement lock.
    await verifyLock()
    active = false
    await release()
  }
}
