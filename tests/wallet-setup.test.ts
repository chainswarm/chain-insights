// `cia wallet create` through its entry, setupWallet, in a throwaway home. The terminal prompts
// are replaced; the wallet files are real.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { keccak256, toHex } from 'viem'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// Real keys and signatures: 5 seconds are too few on a busy machine.
vi.setConfig({ testTimeout: 30_000 })

const asked: string[] = []
vi.mock('../src/gamma/wallet/prompt.js', async (load) => ({
  ...(await load<typeof import('../src/gamma/wallet/prompt.js')>()),
  requireTerminal: () => undefined,
  requireOwnTerminal: () => undefined,
  showPrivateKeys: async (keys: { base?: string; bittensor?: string }) => void asked.push('BACKED UP ' + Object.keys(keys).join('+')),
  confirmReplacement: async () => {
    asked.push('REPLACE')
    throw new Error('Cancelled. Your current wallet is unchanged.')
  },
}))
vi.mock('../src/wallet/free-key-link.js', async (load) => ({
  ...(await load<typeof import('../src/wallet/free-key-link.js')>()),
  linkAfterWalletSaved: async () => undefined,
}))

let home: string
let previous: string | undefined
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'cia-setup-'))
  previous = process.env['HOME']
  process.env['HOME'] = home
  asked.length = 0
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
})
afterEach(async () => {
  vi.restoreAllMocks()
  process.env['HOME'] = previous
  await rm(home, { recursive: true, force: true })
})

const key = (label: string) => keccak256(toHex('setup ' + label + ' ' + home))

it('a second create asks REPLACE and keeps the Bittensor key; a Base-only wallet gets one added', async () => {
  const { setupWallet } = await import('../src/wallet/setup.js')
  const { readWallet } = await import('../src/gamma/wallet/files.js')
  const { decryptKey, encryptKey, setWalletPrivateKey } = await import('../src/wallet/index.js')
  // A Base-only wallet: the Bittensor key is added, the Base key stays, no REPLACE.
  await setWalletPrivateKey(key('base'))
  await setupWallet('create')
  expect(asked).toEqual(['BACKED UP bittensor'])
  expect(await decryptKey()).toBe(key('base'))
  const first = (await readWallet())!.owner.address
  // A second create on that wallet must ask REPLACE; refused, nothing changes.
  await expect(setupWallet('create')).rejects.toThrow('Cancelled')
  expect(asked).toEqual(['BACKED UP bittensor', 'REPLACE'])
  expect((await readWallet())!.owner.address).toBe(first)
  // An encrypted Base wallet of an earlier release (0.115.2): the key is added, the address stays.
  await rm(join(home, '.chain-insights'), { recursive: true, force: true })
  asked.length = 0
  await encryptKey(key('old'))
  await setupWallet('create')
  expect(asked).toEqual(['BACKED UP bittensor'])
  expect(await decryptKey()).toBe(key('old'))
  expect(await readWallet()).not.toBeNull()
})
