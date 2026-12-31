import { AsyncLocalStorage } from 'node:async_hooks'

type Stage = 'Started' | 'Waiting for rate limit' | 'Resuming' | 'Progress saved'
type Display = (message: Stage, progress: number) => void | Promise<void>
type Owner = {
  signal?: AbortSignal
  display?: Display
  previous?: Stage
  closed: boolean
  sequence: number
  waiting: number
}

const calls = new AsyncLocalStorage<Owner>()

function announce(owner: Owner, stage: Stage) {
  if (!owner.display || owner.closed || owner.signal?.aborted || owner.previous === stage) return
  owner.previous = stage
  // A slow or disconnected observer must never delay the tool or change its result.
  try {
    void Promise.resolve(owner.display(stage, ++owner.sequence)).catch(() => undefined)
  } catch {
    // Synchronous display failure.
  }
}

async function observe<T>(run: () => Promise<T>, display?: Display, signal?: AbortSignal) {
  const owner: Owner = { display, signal, closed: false, sequence: 0, waiting: 0 }
  return calls.run(owner, async () => {
    try {
      announce(owner, 'Started')
      return await run()
    } finally {
      owner.closed = true
    }
  })
}

type Request = {
  signal?: AbortSignal
  _meta?: { progressToken?: string | number }
  sendNotification?: (event: {
    method: 'notifications/progress'
    params: { progressToken: string | number; progress: number; message: Stage }
  }) => Promise<void>
}

/** Only the handler registered with the server creates an owner. */
export function withToolProgress<T>(extra: unknown, run: () => Promise<T>) {
  const request = extra as Request | undefined
  const token = request?._meta?.progressToken
  const display: Display | undefined =
    (typeof token === 'string' || typeof token === 'number') &&
    typeof request?.sendNotification === 'function'
      ? (message, progress) =>
          request.sendNotification!({
            method: 'notifications/progress',
            params: { progressToken: token, progress, message },
          })
      : undefined
  return observe(run, display, request?.signal)
}

export function withTerminalProgress<T>(args: string[], run: () => Promise<T>) {
  const tool = args[0] === 'workflow' || (args[0] === 'mcp' && args[1] === 'call')
  if (
    !tool ||
    !process.stderr.isTTY ||
    args.some((arg) => ['--json', '--help', '-h'].includes(arg))
  )
    return run()
  return observe(run, (message) => {
    process.stderr.write(message + '\n')
  })
}

export function toolSignal() {
  return calls.getStore()?.signal
}

/** One wait can span many attempts to reserve a slot, or overlap another read. */
export function beginRateWait() {
  return waitForOwner(calls.getStore())
}

function waitForOwner(owner?: Owner) {
  if (owner && owner.waiting++ === 0) announce(owner, 'Waiting for rate limit')
  return (ready: boolean) => {
    if (owner && --owner.waiting === 0 && ready) announce(owner, 'Resuming')
  }
}

export async function waitForRateLimit(wait: () => Promise<void>) {
  const end = beginRateWait()
  let ready = false
  try {
    await wait()
    toolSignal()?.throwIfAborted()
    ready = true
  } finally {
    end(ready)
  }
}

export function progressSaved() {
  const owner = calls.getStore()
  if (owner) announce(owner, 'Progress saved')
}

/** One graph connection serves several calls. Its lifetime belongs to the
 * proxy. Each caller observes only the portion of a wait it actually joins. */
export class SharedRateWait {
  private sleeping = false
  private readonly listeners = new Set<(waiting: boolean) => void>()

  async join(connection: Promise<void>) {
    const owner = calls.getStore()
    let finish: ReturnType<typeof beginRateWait> | undefined
    const update = (waiting: boolean) => {
      if (waiting) finish = waitForOwner(owner)
      else {
        finish?.(true)
        finish = undefined
      }
    }
    this.listeners.add(update)
    if (this.sleeping) update(true)
    try {
      await connection
    } finally {
      this.listeners.delete(update)
      finish?.(false)
    }
    owner?.signal?.throwIfAborted()
  }

  async sleep(delay: () => Promise<void>) {
    this.sleeping = true
    try {
      for (const update of this.listeners) update(true)
      await delay()
    } finally {
      this.sleeping = false
    }
    for (const update of this.listeners) update(false)
  }
}
