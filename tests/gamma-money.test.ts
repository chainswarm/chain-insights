// The money rules of a purchase and a sign-in, driven through their public entries in memory:
// buyCredit with a fake chain, service and terminal; readCredit and the silent renewal with a fake
// service behind fetch. The files are real, in a throwaway home.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { keccak256, toHex } from 'viem'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { CURRENT_PUBLISHER, FINNEY } from '../src/gamma/identity.js'
import type { Block, ChainPort, Deps, Signed } from '../src/gamma/wallet/buy.js'
import { NANO, parseUsd, type ChainView, type OrderRecord, type Seen, type Step } from '../src/gamma/wallet/plan.js'

// Real keys and signatures: 5 seconds are too few on a busy machine.
vi.setConfig({ testTimeout: 30_000 })

const endpoint = 'https://mcp.chain-insights.ai/'
let home: string
let previous: string | undefined

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'cia-money-'))
  previous = process.env['HOME']
  process.env['HOME'] = home
})
afterEach(async () => {
  vi.unstubAllGlobals()
  process.env['HOME'] = previous
  await rm(home, { recursive: true, force: true })
})

async function makeWallet() {
  const { spendingWallet } = await import('../src/wallet/recovery.js')
  const { publishWallet, readWallet, withWalletChange } = await import('../src/gamma/wallet/files.js')
  const file = await spendingWallet(keccak256(toHex('money base ' + home)), keccak256(toHex('money tao ' + home)))
  await withWalletChange('changed', (state) => publishWallet(file, state))
  return (await readWallet())!
}

type Scene = {
  view: Partial<ChainView>
  fee?: (step: Step) => bigint
  priced?: () => bigint
  seen?: (record: OrderRecord) => Seen
  answer?: string
  terminal?: boolean
  credit?: Awaited<ReturnType<Deps['service']['credit']>>
}

/** A purchase against an in-memory Bittensor. `log` records what reached the chain, in order. */
async function scene(s: Scene) {
  const wallet = await makeWallet()
  const { readRecord } = await import('../src/gamma/wallet/files.js')
  const log: string[] = []
  const said: string[] = []
  const joins: string[] = []
  let height = 100
  const base: ChainView = {
    height,
    hash: '0x' + 'ab'.repeat(32),
    time: Date.now(),
    tao: 10n * NANO,
    loose: 0n,
    slot: null,
    total: 0n,
    unfinalized: false,
    open: true,
    runtime: true,
    price: 160n * NANO,
    ...s.view,
  }
  let view = base
  const port: ChainPort = {
    async snapshot(): Promise<Block> {
      return { view: { ...view, height: height++, time: Date.now() }, handle: null }
    },
    async quoteMint(_block, target) {
      const priced = s.priced ? s.priced() : (target * NANO) / view.price + 1n
      return { priced, input: priced, output: target, minimum: target }
    },
    async fee(_block, step) {
      return s.fee ? s.fee(step) : step.kind === 'spend' ? 0n : 100_000n
    },
    async sign(block, step): Promise<Signed> {
      const hash = '0x' + (log.length + 1).toString(16).padStart(64, '0')
      log.push('sign ' + step.kind)
      return {
        hash,
        nonce: 0,
        async send(recorded) {
          const onDisk = await readRecord(wallet.owner.address)
          log.push('send ' + step.kind + (onDisk?.hash === hash && recorded.proves(hash) ? ' after its record' : ' WITHOUT RECORD'))
          // The call lands: the chain moves on.
          if (step.kind === 'mint') view = { ...view, tao: view.tao - step.input, slot: { owner: wallet.owner.address, balance: (view.slot?.balance ?? 0n) + step.minimum, capped: false } }
          if (step.kind === 'spend') view = { ...view, total: view.total + step.amount, slot: { owner: wallet.owner.address, balance: (view.slot?.balance ?? 0n) - step.amount, capped: false } }
          return true
        },
      }
    },
    async seen(record) {
      return s.seen ? s.seen(record) : { finalized: record.height + 3, included: { ok: true }, total: view.total }
    },
    async reconnect() {},
  }
  const deps: Deps = {
    open: (run) => run(port),
    service: {
      listing: async () => ({ accepting: true, time: Date.now() }),
      credit: async () =>
        s.credit ?? {
          view: { kind: 'credited', credited: view.total },
          credit: { remaining_usd: (Number(view.total / (NANO / 100n)) / 100).toFixed(2) } as never,
        },
      awaitCredit: async () => undefined,
      probeStore: async () => null,
      // The join of the two keys runs after the purchase, outside its lock: its record write works.
      async join() {
        const { updateJoin } = await import('../src/gamma/wallet/files.js')
        joins.push((await updateJoin(wallet.payer.address, (entry) => entry)) ? 'written' : 'refused under the lock')
        return null
      },
    },
    io: { terminal: () => s.terminal ?? true, ask: async () => s.answer ?? 'yes', say: (text) => void said.push(text) },
    wait: async () => undefined,
  }
  const { buyCredit } = await import('../src/gamma/wallet/buy.js')
  const buy = (usd = '5') => buyCredit({ endpoint, wallet, passphrase: null }, parseUsd(usd), deps)
  return { wallet, log, said, joins, buy, port, deps, setView: (next: Partial<ChainView>) => void (view = { ...view, ...next }) }
}

// The Bittensor library loads once, for seconds on a busy machine. No test's time limit pays for it.
beforeAll(async () => {
  await import('../src/gamma/wallet/buy.js')
  await (await import('../src/wallet/recovery.js')).newPhraseWallet()
}, 60_000)

it('writes the record before it sends, and sends only after one yes', async () => {
  const ok = await scene({})
  await expect(ok.buy()).resolves.toMatchObject({ kind: 'credit', credit: { remaining_usd: '5.00' } })
  expect(ok.log).toEqual(['sign mint', 'send mint after its record', 'sign spend', 'send spend after its record'])
  expect(ok.joins).toEqual(['written'])
  for (const [answer, terminal] of [['no', true], ['y', true], ['yes', false]] as const) {
    const refused = await scene({ answer, terminal })
    await expect(refused.buy()).rejects.toThrow(terminal ? 'Cancelled. Nothing was sent.' : 'interactive terminal')
    expect(refused.log, answer + ' ' + terminal).toEqual([])
    // No join before the review, and none when nothing was bought.
    expect(refused.joins).toEqual([])
  }
})

it('holds the fee limit, the approval in the loop and the TAO already minted', async () => {
  const fees = await scene({ fee: (step) => (step.kind === 'spend' ? 0n : 20_000_000n) })
  await expect(fees.buy()).rejects.toThrow('network fee is above the limit')
  expect(fees.log).toEqual([])
  // The price rises between the yes and the first step, above the approved TAO: nothing is signed.
  let calls = 0
  const moved = await scene({ priced: () => (calls++ === 0 ? 31_000_000n : 33_000_000n) })
  await expect(moved.buy()).rejects.toThrow('The price changed after your approval')
  expect(moved.log).toEqual([])
  // The mint lands but the deposit is still short: the TAO it took counts, so no second mint.
  // No fees here, so only the TAO rule can stop the second mint.
  const counted = await scene({ priced: () => 31_000_000n, fee: () => 0n })
  const send = counted.port.sign.bind(counted.port)
  counted.port.sign = async (block, step) => {
    const signed = await send(block, step)
    return { ...signed, send: async (r) => { const sent = await signed.send(r); if (step.kind === 'mint') counted.setView({ slot: null }); return sent } }
  }
  await expect(counted.buy()).rejects.toThrow('This purchase stopped after it bought Gamma with TAO')
  expect(counted.log).toEqual(['sign mint', 'send mint after its record'])
})

it('keeps an unknown record, blocks on it, never overwrites it, and locks out a second process', async () => {
  const pending = await scene({ seen: (record) => ({ finalized: record.height + 1, included: null, total: 0n }) })
  const { readRecord, withWalletLock, writeRecord } = await import('../src/gamma/wallet/files.js')
  const record: OrderRecord = { phase: 'spend', hash: '0x' + 'cd'.repeat(32), nonce: 0, amount: '5000000000', height: 90, era: 32, totalBefore: '0' }
  await writeRecord(pending.wallet.owner.address, record)
  await expect(pending.buy()).rejects.toThrow('not final yet')
  expect(pending.log).toEqual([])
  expect(await readRecord(pending.wallet.owner.address)).toEqual(record)
  await expect(writeRecord(pending.wallet.owner.address, { ...record, hash: '0x' + 'ef'.repeat(32) })).rejects.toThrow('not final yet')
  expect((await readRecord(pending.wallet.owner.address))?.hash).toBe(record.hash)
  let release!: () => void
  let locked!: () => void
  const holding = new Promise<void>((resolve) => (locked = resolve))
  const held = withWalletLock(() => {
    locked()
    return new Promise<void>((resolve) => (release = resolve))
  })
  await holding
  await expect(pending.buy()).rejects.toThrow('Another cia command is using this wallet')
  release()
  await held
})

it('stops after an earlier spend that went through, and on a payment that waits for its credit', async () => {
  const earlier = await scene({ seen: () => ({ finalized: 10_000, included: null, total: 5n * NANO }), view: { total: 5n * NANO } })
  const { writeRecord } = await import('../src/gamma/wallet/files.js')
  await writeRecord(earlier.wallet.owner.address, { phase: 'spend', hash: '0x' + 'cd'.repeat(32), nonce: 0, amount: '5000000000', height: 90, era: 32, totalBefore: '0' })
  await expect(earlier.buy()).resolves.toEqual({ kind: 'earlier', text: 'Your earlier payment of $5.00 went through.' })
  expect(earlier.log).toEqual([])
  const waiting = await scene({ view: { total: NANO }, credit: { view: { kind: 'none' }, credit: null } })
  await expect(waiting.buy()).rejects.toThrow('$1.00 is paid and waits for its credit')
  expect(waiting.log).toEqual([])
})

/** A Chain Insights service behind fetch: config, device sign-in, balance. */
function service(remaining: string, payer: string) {
  const signIns: string[] = []
  vi.stubGlobal('fetch', async (input: Request | string, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const path = new URL(request.url).pathname
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json', Date: new Date().toUTCString() } })
    if (path === '/gamma/config')
      return json({ version: 2, method: 'wallet-v1', audience: 'https://mcp.chain-insights.ai', ...FINNEY, publisher: CURRENT_PUBLISHER, previous_publishers: [] })
    if (path === '/gamma/device') {
      const body = JSON.parse(await request.text())
      signIns.push(body.attempt)
      return json({ ...FINNEY, publisher: CURRENT_PUBLISHER, hotkey: body.hotkey, attempt: body.attempt, expires_at: Math.floor(Date.now() / 1000) + 900 })
    }
    if (path === '/gamma/balance') {
      if (!request.headers.get('Authorization')?.startsWith('Bearer gw1.')) return new Response('{}', { status: 401 })
      return json({ ...FINNEY, hotkey: payer, publisher: CURRENT_PUBLISHER, current_publisher: CURRENT_PUBLISHER, credited_usd: remaining, used_usd: '0.00', held_usd: '0.00', remaining_usd: remaining, pending_gamma: '0.00', finalized_height: 1, accepting_payments: true, queries_enabled: true, withdrawable: false })
    }
    return new Response('{}', { status: 404 })
  })
  return signIns
}

it('selects prepaid credit only with credit, never for a waiting purchase, and renews silently', async () => {
  const wallet = await makeWallet()
  const { readCredit, awaitCredit, readGammaAccess } = await import('../src/gamma/session.js')
  const { readSelection, saveSelection } = await import('../src/gamma/storage.js')
  const { gammaSelected } = await import('../src/gamma/transport.js')
  service('0.00', wallet.payer.address)
  await expect(readCredit(endpoint, wallet, null, true)).resolves.toMatchObject({ kind: 'credit', prepaid: false })
  expect(await readSelection()).toBeNull()
  // A purchase whose credit has not appeared yet keeps the other payment methods for queries.
  await awaitCredit(wallet.payer.address)
  expect(await gammaSelected()).toBe(false)
  expect(await readGammaAccess(endpoint)).toEqual({ kind: 'unselected' })
  service('1.00', wallet.payer.address)
  await expect(readCredit(endpoint, wallet, null, true)).resolves.toMatchObject({ kind: 'credit', prepaid: true })
  const selected = await readSelection()
  expect(selected?.kind).toBe('prepaid')
  // The sign-in expired: the next query signs in again by itself, with no payment and no prompt.
  if (selected?.kind !== 'prepaid') throw new Error('expected prepaid')
  await saveSelection({ kind: 'prepaid', session: { ...selected.session, expires_at: 1 } })
  const signIns = service('1.00', wallet.payer.address)
  const access = await readGammaAccess(endpoint)
  expect(access.kind).toBe('active')
  expect(signIns).toHaveLength(1)
  const renewed = await readSelection()
  expect(renewed?.kind === 'prepaid' && renewed.session.attempt).toBe(signIns[0])
})
