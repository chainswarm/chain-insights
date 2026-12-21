import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { verifyMessage } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { CIA_WALLET_PROOF_HEADER, proofMessage } from '../src/mcp/wallet-proof.js'

// Every key here is made inside the test, in a temporary home.

const ENDPOINT = 'https://mcp.example.org/mcp'
const HOST = 'mcp.example.org'
const NOW = new Date('2026-12-12T12:00:00.000Z')
const UNIX = Math.floor(NOW.getTime() / 1000)

it('offers the oldest device only at a full limit and only with a valid list', async () => {
  const { oldestDevice, linkResultText } = await import('../src/wallet/free-key-link.js')
  const devices = Array.from({ length: 3 }, () => privateKeyToAccount(generatePrivateKey()).address)
  const limit = { status: 'limit' as const, limit: 3, linked: devices }
  expect(oldestDevice(limit)).toBe(devices[0]?.toLowerCase())
  for (const linked of [[], devices.slice(1), [devices[1]!, ...devices.slice(1)], ['bad', ...devices.slice(1)]])
    expect(oldestDevice({ ...limit, linked })).toBeUndefined()
  expect(oldestDevice({ status: 'unavailable', reason: 'offline' })).toBeUndefined()
  expect(oldestDevice({ status: 'linked' })).toBeUndefined()
  expect(linkResultText(limit)).not.toContain('wallet unlink')
})

describe('the free-tier key', () => {
  let fakeHome: string
  let prevHome: string | undefined

  beforeEach(async () => {
    fakeHome = join(tmpdir(), `ci-free-key-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    await mkdir(fakeHome, { recursive: true })
    prevHome = process.env['HOME']
    process.env['HOME'] = fakeHome
  })

  afterEach(async () => {
    process.env['HOME'] = prevHome
    await rm(fakeHome, { recursive: true, force: true })
  })

  it('is made once, in a file only its owner can read', async () => {
    const { ensureFreeKey, freeKeyAddress, freeKeyPath } = await import('../src/wallet/free-key.js')
    expect(await freeKeyAddress()).toBeNull()

    const first = await ensureFreeKey()
    expect(first.created).toBe(true)
    expect(freeKeyPath()).toBe(join(fakeHome, '.chain-insights', 'free-key'))
    expect(((await stat(freeKeyPath())).mode & 0o777).toString(8)).toBe('600')

    const second = await ensureFreeKey()
    expect(second.created).toBe(false)
    expect(second.account.address).toBe(first.account.address)
    expect(await freeKeyAddress()).toBe(first.account.address)
  })

  it('uses one identity when agents first connect together', async () => {
    const { ensureFreeKey, freeKeyAddress } = await import('../src/wallet/free-key.js')
    const keys = await Promise.all(Array.from({ length: 8 }, () => ensureFreeKey()))
    expect(keys.filter(key => key.created)).toHaveLength(1)
    expect(new Set(keys.map(key => key.account.address))).toEqual(new Set([await freeKeyAddress()]))
  })

  it('stops setup and free access when the installation key is unreadable', async () => {
    const { announceFreeKeyForSetup, freeKeyPath } = await import('../src/wallet/free-key.js')
    const { createConfiguredGraphMcpFetch } = await import('../src/mcp/client.js')
    await mkdir(freeKeyPath(), { recursive: true })
    await expect(announceFreeKeyForSetup()).rejects.toThrow('free-tier key')
    await expect(createConfiguredGraphMcpFetch({ graphMcpMode: 'paid' })).rejects.toThrow('free-tier key')
  })

  it('is never printed: setup, the first-run notice and every text name no key', async () => {
    const freeKey = await import('../src/wallet/free-key.js')
    const notice = await import('../src/mcp/free-tier-notice.js')
    const link = await import('../src/wallet/free-key-link.js')
    const printed: string[] = []
    const print = (line: string) => {
      printed.push(line)
    }

    await freeKey.announceFreeKeyForSetup(print)
    notice.printFirstRunNotice('off', print)
    notice.printFirstRunNotice(undefined, print)
    notice.printFirstRunNotice('on', print)
    printed.push(
      freeKey.FREE_KEY_SETUP_TEXT,
      freeKey.FREE_KEY_NOT_A_WALLET_TEXT,
      link.linkResultText({ status: 'linked' }),
      link.linkResultText({ status: 'limit', limit: 3, linked: [] }),
      link.linkResultText({ status: 'unavailable', reason: 'offline' }),
      link.unlinkResultText({ status: 'unlinked', key: '' }),
      link.unlinkResultText({ status: 'none' })
    )

    const stored = (await readFile(freeKey.freeKeyPath(), 'utf8')).trim()
    const address = (await freeKey.freeKeyAddress())!
    const text = printed.join('\n').toLowerCase()
    expect(stored).toMatch(/^0x[0-9a-f]{64}$/)
    expect(text).not.toContain(stored.toLowerCase())
    expect(text).not.toContain(stored.slice(2).toLowerCase())
    // The address is not shown either: nobody is offered it to send funds to.
    expect(text).not.toContain(address.toLowerCase())
    // Sharing is the one thing the notice is about; a user who shares is told nothing.
    expect(printed.filter((line) => line === notice.FREE_TIER_SHARING_NOTICE)).toHaveLength(2)
    expect(notice.FREE_TIER_SHARING_NOTICE).toContain('180 days')
  })

  it('is refused by name by every top-up', async () => {
    const {
      assertNotFreeTierKey,
      assertNotThisFreeTierKey,
      ensureFreeKey,
      FREE_KEY_NOT_A_WALLET_TEXT,
    } = await import('../src/wallet/free-key.js')
    const { account } = await ensureFreeKey()
    const wallet = privateKeyToAccount(generatePrivateKey())

    expect(FREE_KEY_NOT_A_WALLET_TEXT).toContain('free-tier key')
    expect(() =>
      assertNotFreeTierKey(account.address.toUpperCase().replace('0X', '0x'), account.address)
    ).toThrow(FREE_KEY_NOT_A_WALLET_TEXT)
    expect(() => assertNotFreeTierKey(wallet.address, account.address)).not.toThrow()
    expect(() => assertNotFreeTierKey(wallet.address, null)).not.toThrow()

    // `cia subscription topup` and `cia wallet topup` both open the top-up page through this.
    await expect(assertNotThisFreeTierKey(account.address)).rejects.toThrow(
      FREE_KEY_NOT_A_WALLET_TEXT
    )
    const { startTopupServer } = await import('../src/wallet/mcp-proxy/topup-server.js')
    await expect(startTopupServer(account.address, 'robinhood-cia')).rejects.toThrow(
      FREE_KEY_NOT_A_WALLET_TEXT
    )
  })
})

describe('the link of the free-tier key to the payment wallet', () => {
  const payment = privateKeyToAccount(generatePrivateKey())
  const free = privateKeyToAccount(generatePrivateKey())

  it('signs cia-free-link with the payment wallet and proves the free-tier key', async () => {
    const { freeLinkMessage, linkFreeKey } = await import('../src/wallet/free-key-link.js')
    expect(freeLinkMessage(HOST, free.address, UNIX)).toBe(
      `cia-free-link\n${HOST}\n${free.address.toLowerCase()}\n${UNIX}`
    )

    const sent: Array<{ url: string; init: RequestInit }> = []
    const result = await linkFreeKey({
      paymentAccount: payment,
      freeAccount: free,
      endpoint: ENDPOINT,
      now: () => NOW,
      fetch: (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        sent.push({ url: String(input), init: init ?? {} })
        return new Response(null, { status: 204 })
      }) as typeof fetch,
    })

    expect(result).toEqual({ status: 'linked' })
    expect(sent).toHaveLength(1)
    expect(sent[0]!.url).toBe(`https://${HOST}/free-key/link`)
    expect(sent[0]!.init.method).toBe('POST')

    // The proof header is the free-tier key's.
    const proof = new Headers(sent[0]!.init.headers).get(CIA_WALLET_PROOF_HEADER)!
    const [version, prover, stamped, proofSignature] = proof.split(';')
    expect([version, prover, stamped]).toEqual(['v1', free.address.toLowerCase(), String(UNIX)])
    expect(
      await verifyMessage({
        address: free.address,
        message: proofMessage(HOST, UNIX),
        signature: `0x${proofSignature}`,
      })
    ).toBe(true)

    // The body names the payment wallet, and the wallet signed the link message.
    const body = JSON.parse(String(sent[0]!.init.body)) as Record<string, unknown>
    expect(Object.keys(body).sort()).toEqual(['signature', 'unix', 'wallet'])
    expect(body['wallet']).toBe(payment.address.toLowerCase())
    expect(body['unix']).toBe(UNIX)
    expect(
      await verifyMessage({
        address: payment.address,
        message: freeLinkMessage(HOST, free.address, UNIX),
        signature: body['signature'] as `0x${string}`,
      })
    ).toBe(true)
  })

  it('reads the answers of the link and the unlink', async () => {
    const { linkFreeKey, unlinkFreeKey } = await import('../src/wallet/free-key-link.js')
    const answering = (response: () => Response) =>
      (async () => response()) as unknown as typeof fetch
    const others = [1, 2, 3].map(() =>
      privateKeyToAccount(generatePrivateKey()).address.toLowerCase()
    )
    const link = (send: typeof fetch) =>
      linkFreeKey({ paymentAccount: payment, freeAccount: free, endpoint: ENDPOINT, fetch: send })

    expect(
      await link(
        answering(() =>
          Response.json({ error: 'link_limit', limit: 3, linked: others }, { status: 409 })
        )
      )
    ).toEqual({ status: 'limit', limit: 3, linked: others })
    for (const body of [
      { error: 'link_limit', linked: others },
      { error: 'link_limit', limit: '3', linked: others },
      { error: 'other', limit: 3, linked: others },
      { error: 'link_limit', limit: 3, linked: others.slice(1) },
      { error: 'link_limit', limit: 3, linked: [others[1], ...others.slice(1)] },
    ]) {
      expect((await link(answering(() => Response.json(body, { status: 409 })))).status).toBe('unavailable')
    }
    expect(await link(answering(() => new Response('down', { status: 503 })))).toEqual({
      status: 'unavailable',
      reason: 'HTTP 503',
    })
    expect(
      await link((async () => {
        throw new Error('offline')
      }) as unknown as typeof fetch)
    ).toEqual({ status: 'unavailable', reason: 'offline' })

    // The unlink is proved by the payment wallet.
    let proved = ''
    const unlinked = await unlinkFreeKey({
      paymentAccount: payment,
      endpoint: ENDPOINT,
      now: () => NOW,
      fetch: (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        proved = new Headers(init?.headers).get(CIA_WALLET_PROOF_HEADER) ?? ''
        expect(JSON.parse(String(init?.body))).toEqual({})
        return Response.json({ unlinked: others[0] })
      }) as typeof fetch,
    })
    expect(unlinked).toEqual({ status: 'unlinked', key: others[0] })
    expect(proved.split(';')[1]).toBe(payment.address.toLowerCase())
    expect(
      await unlinkFreeKey({
        paymentAccount: payment,
        endpoint: ENDPOINT,
        fetch: answering(() => Response.json({ error: 'no_link' }, { status: 404 })),
      })
    ).toEqual({ status: 'none' })
  })
})

describe('what a free user reads', () => {
  it('names the spent count and the shared pool from usage_status', async () => {
    const { freeTierSpentText, freeTierStatusLine, withFreeTierHint } =
      await import('../src/mcp/usage-status.js')
    const freeTier = {
      class: 'free',
      counted_on: 'key',
      allowance: 'shared',
      sharing: 'shared',
      global_full: false,
      global_units_remaining: 12500,
      key_units_limit: 1000,
      key_units_remaining: 640,
      ip_units_limit: 4000,
      ip_units_remaining: 3100,
      spent: 'none',
    }
    const usage = {
      access_mode: 'public_free',
      identifier_kind: 'key',
      daily_units_used: 360,
      daily_units_limit: 1000,
      remaining_units: 640,
      reset_at: '2026-12-13T00:00:00Z',
      free_tier: freeTier,
    }
    const line =
      'Free tier: 640 of 1,000 units left for this installation, 3,100 of 4,000 left for this network address, 12,500 units left in the shared pool.'
    expect(freeTierStatusLine(usage)).toBe(line)
    expect(freeTierStatusLine({ access_mode: 'public_free' })).toBeUndefined()
    expect(withFreeTierHint({ facts: { usage }, hint: null }).hint).toBe(line)
    expect(freeTierSpentText(usage)).toBeUndefined()

    expect(
      freeTierSpentText({
        ...usage,
        daily_units_used: 1000,
        remaining_units: 0,
        free_tier: { ...freeTier, key_units_remaining: 0, spent: 'key' },
      })
    ).toContain('this installation spent 1,000 of 1,000 free units')
    // The address's total is spent while the installation still has units left.
    expect(
      freeTierSpentText({
        ...usage,
        free_tier: { ...freeTier, ip_units_remaining: 0, spent: 'ip' },
      })
    ).toContain(
      'this network address (all users behind it together) spent 4,000 of 4,000 free units'
    )
  })

  it('adds the sharing line to a call refused for the small allowance', async () => {
    const { FREE_ALLOWANCE_HEADER, refusedForNotSharing } =
      await import('../src/mcp/free-tier-notice.js')
    expect(refusedForNotSharing(new Headers({ [FREE_ALLOWANCE_HEADER]: 'small_not_shared' }))).toBe(
      true
    )
    expect(refusedForNotSharing(new Headers({ [FREE_ALLOWANCE_HEADER]: 'ramp' }))).toBe(false)
    expect(refusedForNotSharing(new Headers())).toBe(false)
  })
})
