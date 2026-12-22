import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'

const state = vi.hoisted(() => ({
  dir: '',
  endpoint: 'https://mcp.chain-insights.ai/mcp',
  base: true,
  bittensor: '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY' as string | null,
}))
const BASE = '0x0000000000000000000000000000000000000001'
const paymentKey = generatePrivateKey()
const free = privateKeyToAccount(generatePrivateKey())

vi.mock('../src/wallet/free-key.js', () => ({
  freeKeyPath: () => join(state.dir, 'free-key'),
  ensureFreeKey: async () => ({ account: free }),
}))
vi.mock('../src/wallet/tools.js', () => ({
  getWalletAccount: async () => {
    if (!state.base) throw new Error('Wallet not configured.')
    return { address: BASE, privateKey: paymentKey }
  },
  assertWalletKeyNotPublic: () => {},
}))
vi.mock('../src/wallet/index.js', () => ({ isWalletConfigured: async () => state.base }))
vi.mock('../src/config/index.js', () => ({ loadConfig: async () => ({}) }))
vi.mock('../src/mcp/client.js', () => ({ resolveGraphMcpEndpoint: () => state.endpoint }))
vi.mock('../src/gamma/wallet/files.js', () => ({
  withWalletLock: (run: () => Promise<unknown>) => run(),
  readWallet: async () => (state.bittensor ? { owner: { address: state.bittensor } } : null),
  requireWallet: async () => ({ owner: { address: state.bittensor } }),
}))

const { retryAllowanceSetup } = await import('../src/wallet/free-key-link.js')
const { showWalletAddress } = await import('../src/wallet/show-address.js')

let send: ReturnType<typeof vi.fn>
let out: string[]
beforeEach(async () => {
  Object.assign(state, { base: true, bittensor: '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY' })
  state.endpoint = 'https://mcp.chain-insights.ai/mcp'
  state.dir = await mkdtemp(join(tmpdir(), 'cia-link-'))
  send = vi.fn(async () => new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', send)
  out = []
  vi.spyOn(console, 'log').mockImplementation((line) => void out.push(line))
  vi.spyOn(console, 'error').mockImplementation((line) => void out.push(line))
})
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await rm(state.dir, { recursive: true, force: true })
})

it('links a wallet of an earlier release once, without a word', async () => {
  await retryAllowanceSetup()
  await retryAllowanceSetup()
  expect(send).toHaveBeenCalledTimes(1)
  expect(await readdir(state.dir)).toEqual([expect.stringMatching(/^free-link-[a-f0-9]{64}\.done$/)])
  expect(out).toEqual([])
})

it('asks again after a failed link, and names the command once at the device limit', async () => {
  send.mockResolvedValueOnce(new Response(null, { status: 503 }))
  await retryAllowanceSetup()
  expect(await readdir(state.dir)).toEqual([])
  send.mockResolvedValueOnce(
    Response.json({ error: 'link_limit', limit: 1, linked: ['0x' + '1'.repeat(40)] }, { status: 409 })
  )
  await retryAllowanceSetup()
  await retryAllowanceSetup()
  expect(send).toHaveBeenCalledTimes(2)
  expect(out).toEqual(['Free queries are not shared on this device. Run `cia wallet link`.'])
})

it('does not send a refused link on every balance', async () => {
  send.mockImplementation(async () => new Response(null, { status: 403 }))
  await retryAllowanceSetup()
  await retryAllowanceSetup()
  expect(send).toHaveBeenCalledTimes(1)
  expect(out).toEqual(['Free queries are not shared on this device. Run `cia wallet link`.'])
})

it('sends no link to a custom endpoint', async () => {
  state.endpoint = 'https://example.com/mcp'
  await retryAllowanceSetup()
  expect(send).not.toHaveBeenCalled()
})

it('shows both addresses, and one bare address with --asset', async () => {
  await showWalletAddress()
  expect(out.join('\n')).toBe(
    `Chain Insights  ·  Wallet addresses\n\nBase:        ${BASE}\nBittensor:   ${state.bittensor}`
  )
  out.length = 0
  await showWalletAddress('usdc')
  await showWalletAddress('tao')
  expect(out).toEqual([BASE, state.bittensor])
})

it('names the missing address, and keeps the one error without a wallet', async () => {
  const bittensor = state.bittensor
  state.bittensor = null
  await showWalletAddress()
  expect(out.join('\n')).toContain('Bittensor:   none. Add it with `cia wallet create`.')
  state.base = false
  await expect(showWalletAddress()).rejects.toThrow('Wallet not configured.')
  state.bittensor = bittensor
  await showWalletAddress()
  expect(out.at(-1)).toContain('Base:        none')
})

it('names the purchase as the next step only for a wallet with TAO or Gamma and no credit', async () => {
  const { formatWallet, walletSummary } = await import('../src/wallet/balance.js')
  const next = 'Next: cia credits buy --usd 1'
  const wallet = (tao: string, total = 0n) => ({ wallet_address: state.bittensor!, tao, gamma: '0', finalized_height: 1, total })
  const none = { kind: 'refused', code: 'no_payment_yet' } as Parameters<typeof walletSummary>[2]
  expect(formatWallet(walletSummary(undefined, wallet('0.1'), none), null).split('\n').at(-1)).toBe(next)
  expect(formatWallet(walletSummary(undefined, wallet('0'), none), null)).not.toContain(next)
  // One Gamma is paid and not credited yet: never a hint to pay again.
  expect(formatWallet(walletSummary(undefined, wallet('0.1', 1_000_000_000n), none), null)).not.toContain(next)
  expect(formatWallet(walletSummary(undefined, wallet('0.1'), null), null)).not.toContain(next)
  // Sent and not cleared, or its record cannot be read: check it, never buy.
  for (const sent of [9_776_000, 'unknown'] as const) {
    const text = formatWallet(walletSummary(undefined, wallet('0.1'), none), sent)
    expect(text).not.toContain(next)
    expect(text.split('\n').at(-1)).toBe('Next: cia credits status')
  }
})
