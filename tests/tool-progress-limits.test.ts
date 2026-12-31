import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  SharedRateWait,
  withToolProgress,
  beginRateWait,
  progressSaved,
  withTerminalProgress,
} from '../src/mcp/tool-progress.js'
import { withRateLimitRetry } from '../src/mcp/rate-limit.js'
import { runMoneyTrail } from '../src/mcp/trail-case.js'
import { createTrailTransport } from '../src/mcp/trail-transport.js'

function observer(signal?: AbortSignal) {
  const messages: string[] = []
  return {
    messages,
    signal,
    _meta: { progressToken: 0 },
    async sendNotification({ params }: { params: { message: string; progressToken: number } }) {
      messages.push(params.message)
    },
  }
}

it('keeps the original outcome on cancellation, long limits and failed or late display', async () => {
  const controller = new AbortController()
  const display = observer(controller.signal)
  let calls = 0
  const refused = async () => {
    calls++
    throw Error('429 retry after 1 second')
  }
  await expect(
    withToolProgress(display, () =>
      withRateLimitRetry(refused, async () => {
        controller.abort()
      })
    )
  ).rejects.toMatchObject({ name: 'AbortError' })
  expect(calls).toBe(1)
  expect(display.messages).toEqual(['Started', 'Waiting for rate limit'])
  const long = observer()
  await expect(
    withToolProgress(long, () =>
      withRateLimitRetry(async () => {
        throw Error('429 retry after 61 seconds')
      })
    )
  ).rejects.toThrow('61 seconds')
  expect(long.messages).toEqual(['Started'])
  const answer = { unchanged: true }
  for (const sendNotification of [
    () => {
      throw Error()
    },
    async () => {
      throw Error()
    },
    () => new Promise(() => {}),
  ]) {
    expect(await withToolProgress({ ...observer(), sendNotification }, async () => answer)).toBe(
      answer
    )
  }
  const visible = observer()
  let late: () => void = () => {}
  await withToolProgress(visible, async () => {
    const first = beginRateWait()
    const second = beginRateWait()
    first(true)
    second(true)
    late = () => progressSaved()
    setImmediate(late)
  })
  await new Promise((resolve) => setImmediate(resolve))
  expect(visible.messages).toEqual(['Started', 'Waiting for rate limit', 'Resuming'])
  const tty = Object.getOwnPropertyDescriptor(process.stderr, 'isTTY')
  Object.defineProperty(process.stderr, 'isTTY', { value: true, configurable: true })
  const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  try {
    const json = await withTerminalProgress(['mcp', 'call', 'graph_query', '--json'], async () =>
      JSON.stringify(answer)
    )
    expect(JSON.parse(json)).toEqual(answer)
    expect(write).not.toHaveBeenCalled()
    await withTerminalProgress(['workflow', 'aml-money-trail'], async () => progressSaved())
    expect(write.mock.calls.map((args) => args[0])).toEqual(['Started\n', 'Progress saved\n'])
  } finally {
    write.mockRestore()
    if (tty) Object.defineProperty(process.stderr, 'isTTY', tty)
    else Reflect.deleteProperty(process.stderr, 'isTTY')
  }
})

it('announces a durable pause only after its write and never resumes past a local deadline', async () => {
  const home = await mkdtemp(join(tmpdir(), 'progress-'))
  vi.stubEnv('HOME', home)
  const dir = join(home, '.chain-insights')
  try {
    await mkdir(dir, { mode: 0o700 })
    const selection = { network: 'bittensor', tx_hash: '100-2', budget_units: 1 }
    const saved = observer()
    const reply = await withToolProgress(saved, () => runMoneyTrail(selection))
    expect(reply.isError).toBe(false)
    expect(saved.messages).toEqual(['Started', 'Progress saved'])
    await writeFile(
      join(dir, 'money-trail-rate.json'),
      JSON.stringify({ sent: [], until: Date.now() + 60000 })
    )
    await writeFile(
      join(dir, 'config.json'),
      JSON.stringify({ graphMcpMode: 'debug', graphMcpAuthToken: 'fixture' })
    )
    const transport = await createTrailTransport()
    const limit = observer()
    await expect(withToolProgress(limit, () => transport.usage())).rejects.toMatchObject({
      reason: 'rate_limit',
    })
    expect(limit.messages).toEqual(['Started'])
    await transport.close()
    await rm(join(dir, 'money-trails'), { recursive: true })
    await writeFile(join(dir, 'money-trails'), '')
    const failed = observer()
    expect((await withToolProgress(failed, () => runMoneyTrail(selection))).isError).toBe(true)
    expect(failed.messages).toEqual(['Started'])
  } finally {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
})

it('a cancelled graph caller leaves a shared connection and its other waiter intact', async () => {
  const wait = new SharedRateWait()
  const controller = new AbortController()
  const first = observer(controller.signal)
  const second = observer()
  let wake!: () => void
  const pause = new Promise<void>((resolve) => {
    wake = resolve
  })
  const connect = Promise.resolve().then(() => wait.sleep(() => pause))
  const a = withToolProgress(first, () => wait.join(connect))
  await Promise.resolve()
  const b = withToolProgress(second, () => wait.join(connect))
  controller.abort()
  wake()
  await expect(a).rejects.toMatchObject({ name: 'AbortError' })
  await expect(b).resolves.toBeUndefined()
  expect(first.messages).toEqual(['Started', 'Waiting for rate limit'])
  expect(second.messages).toEqual(['Started', 'Waiting for rate limit', 'Resuming'])
})
