import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FINNEY } from '../src/gamma/identity.js'

const OWNER = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY'
const asked: string[] = []
let down: string[] = []

vi.mock('@polkadot/api', () => ({
  WsProvider: class {
    constructor(readonly url: string) {}
    connect = async () => {}
    disconnect = async () => {}
  },
  ApiPromise: {
    create: async ({ provider }: { provider: { url: string } }) => {
      asked.push(provider.url)
      if (down.includes(provider.url)) throw new Error('refused')
      return { url: provider.url, genesisHash: { toHex: () => FINNEY.network_genesis }, disconnect: async () => {} }
    },
  },
}))
vi.mock('../src/gamma/wallet/chain.js', () => ({
  nodes: () => ['first', 'second'],
  readFunds: async (api: { url: string }) => {
    if (down.includes(api.url)) throw new Error('dropped')
    return { tao: 7_100_000n, loose: 0n, deposit: 0n }
  },
}))

describe('the Bittensor balance of the top-up page', () => {
  beforeEach(() => {
    asked.length = 0
    down = []
    vi.restoreAllMocks()
  })

  it('asks the second node in the same read when the first does not answer', async () => {
    down = ['first']
    const { bittensorBalances } = await import('../src/wallet/bittensor-balance.js')
    const reader = bittensorBalances(OWNER)
    expect((await reader.read()).tao).toBe('0.0071')
    await reader.read()
    expect(asked).toEqual(['first', 'second'])
    reader.close()
  })

  it('moves two reads that share a dropped connection to the second node once', async () => {
    const { bittensorBalances } = await import('../src/wallet/bittensor-balance.js')
    const reader = bittensorBalances(OWNER)
    await reader.read()
    down = ['first']
    const both = await Promise.all([reader.read(), reader.read()])
    expect(both.map((funds) => funds.tao)).toEqual(['0.0071', '0.0071'])
    expect(asked).toEqual(['first', 'second'])
    reader.close()
  })

  it('fails when no node answers, says so once, and recovers', async () => {
    const said = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    down = ['first', 'second']
    const { bittensorBalances } = await import('../src/wallet/bittensor-balance.js')
    const reader = bittensorBalances(OWNER)
    await expect(reader.read()).rejects.toThrow('refused')
    await expect(reader.read()).rejects.toThrow('refused')
    expect(said).toHaveBeenCalledTimes(1)
    down = []
    expect((await reader.read()).tao).toBe('0.0071')
    reader.close()
  })
})
