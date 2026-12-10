import { afterEach, describe, expect, it, vi } from 'vitest'
import { generatePrivateKey } from 'viem/accounts'
import { DEFAULT_GRAPH_MCP_ENDPOINT } from '../src/config/mcp-endpoint.js'
import { CIA_WALLET_PROOF_HEADER } from '../src/mcp/wallet-proof.js'

const endpoint = new URL('/nested/mcp', DEFAULT_GRAPH_MCP_ENDPOINT)
const walletExists = vi.fn()
vi.mock('../src/wallet/index.js', () => ({
  isWalletConfigured: walletExists,
  decryptKey: generatePrivateKey,
}))
vi.mock('../src/config/index.js', () => ({
  loadConfig: () => ({ graphMcpEndpoint: endpoint.href, graphMcpMode: 'paid' }),
  readShareContext: async () => 'off',
}))

const argv = process.argv
afterEach(() => {
  process.argv = argv
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('cia privacy forget', () => {
  it.each([
    { wallet: true, status: 204, message: 'The hosted server accepted the removal request.' },
    { wallet: true, status: 403, message: 'The hosted server refused the removal request (HTTP 403).' },
    { wallet: false, status: 401, message: 'A signing wallet is required to remove shared sessions.' },
  ])('reports one line for wallet=$wallet and status=$status', async ({ wallet, status, message }) => {
    vi.resetModules()
    walletExists.mockResolvedValue(wallet)
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(status === 204 ? null : 'private response details', { status })
    )
    vi.stubGlobal('fetch', request)
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    process.argv = ['node', 'cia', 'privacy', 'forget']
    await import('../src/cli.js')
    await vi.waitFor(() => expect([...output.mock.calls, ...errors.mock.calls]).toEqual([[message]]))
    if (status === 204) expect(exit).not.toHaveBeenCalled()
    else expect(exit).toHaveBeenCalledWith(1)
    if (!wallet) {
      expect(request).not.toHaveBeenCalled()
      return
    }
    expect(request).toHaveBeenCalledOnce()
    const [url, init] = request.mock.calls[0]!
    const sent = new Request(url, init)
    expect(sent.url).toBe(new URL('/session/forget', endpoint).href)
    expect(sent.method).toBe('POST')
    expect(sent.body).toBeNull()
    expect(sent.headers.get(CIA_WALLET_PROOF_HEADER)).toMatch(/^v1;/)
  })
})
