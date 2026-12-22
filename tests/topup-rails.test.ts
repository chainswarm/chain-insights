import { createHash } from 'node:crypto'
import { request } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'

// No chain node in a unit test: every Bittensor read fails, as when Finney is down.
vi.mock('../src/wallet/bittensor-balance.js', () => ({
  bittensorBalances: () => ({
    read: () => Promise.reject(new Error('offline')),
    close: () => {},
  }),
}))

const WALLET = '0x0000000000000000000000000000000000000001'
const OWNER = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY'

function get(url: string, host?: string) {
  return new Promise<{ status: number; headers: Record<string, unknown>; body: string }>(
    (resolve, reject) => {
      const target = new URL(url)
      const req = request(
        { host: '127.0.0.1', port: target.port, path: target.pathname, headers: host ? { host } : {} },
        (res) => {
          let body = ''
          res.on('data', (chunk) => (body += chunk))
          res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
        }
      )
      req.on('error', reject)
      req.end()
    }
  )
}

describe('one top-up page for USDC, $CIA, TAO and Gamma', () => {
  afterEach(async () => {
    const { stopTopupServer } = await import('../src/wallet/mcp-proxy/topup-server.js')
    await stopTopupServer()
  })

  it('serves all four rails from one page: only the rail text differs, the gas line on EVM, the next step on TAO and the subnet on Gamma in the same place', async () => {
    const { generateArtifactHtml } = await import('../src/wallet/mcp-proxy/topup-server.js')
    const url = 'http://localhost:4500'
    const gas = (note: string) =>
      `<br>Gas balance: <span class="gas" id="gas">--</span><span> ETH</span><br>${note}`
    // Each rail's own strings, the same slot at the same index.
    const text = {
      'base-usdc': [WALLET, 'class="address"', 'Fund your wallet with USDC on Base', 'Base Network &middot; USDC',
        '<span> USDC</span>', 'balance_usdc', 'DECIMALS = 2', '10000',
        gas('Base ETH is used for one-time payment setup gas.')],
      'robinhood-cia': [WALLET, 'class="address"', 'Fund your wallet with $CIA on Robinhood Chain', 'Robinhood Chain &middot; $CIA',
        '<span> $CIA</span>', 'balance_cia', 'DECIMALS = 2', '10000',
        gas('Robinhood Chain ETH is used for the buy transaction gas.')],
      'bittensor-tao': [OWNER, 'class="address narrow"', 'Fund your wallet with TAO on Bittensor', 'Bittensor Network &middot; TAO',
        '<span> TAO</span>', 'balance_tao', 'DECIMALS = null', '12000',
        '<br>This is your coldkey. Then buy query credit: cia credits buy --usd 5'],
      'bittensor-gamma': [OWNER, 'class="address narrow"', 'Fund your wallet with Gamma on Bittensor', 'Bittensor Network &middot; Gamma',
        '<span> Gamma</span>', 'balance_gamma', 'DECIMALS = null', '12000',
        '<br>This is your coldkey. Subnet 134 only. Send without a hotkey.'],
    } as const
    const skeleton = (rail: keyof typeof text) => {
      let page = generateArtifactHtml(text[rail][0], url, rail).replace(/<svg[\s\S]*?<\/svg>/, '<qr>')
      text[rail].forEach((value, i) => {
        expect(page, `${rail} prints ${value}`).toContain(value)
        page = page.split(value).join(i === 8 ? '' : `<<text ${i}>>`)
      })
      return page
    }
    const base = skeleton('base-usdc')
    for (const rail of ['robinhood-cia', 'bittensor-tao', 'bittensor-gamma'] as const)
      expect(skeleton(rail), rail).toBe(base)
    expect(generateArtifactHtml(WALLET, url, 'robinhood-cia').toLowerCase()).not.toContain(
      '0x67a8c068cc762e371706ea6c399178171f92810d'
    )
    expect(() => generateArtifactHtml(WALLET, url, 'bittensor-tao')).toThrow('Bittensor address')
  })

  it('keeps one localhost port open for reloads, answers only its own host, and closes on stop', async () => {
    const { startTopupServer, stopTopupServer, getTopupUrl } = await import(
      '../src/wallet/mcp-proxy/topup-server.js'
    )
    const tao = await startTopupServer(OWNER, 'bittensor-tao')
    expect(tao).toMatch(/^http:\/\/localhost:\d+$/)
    expect(await startTopupServer(OWNER, 'bittensor-tao')).toBe(tao)
    for (let reload = 0; reload < 2; reload++) {
      const page = await get(tao, new URL(tao).host)
      expect(page.status).toBe(200)
      expect(page.headers['access-control-allow-origin']).toBeUndefined()
      const script = /<script>([\s\S]*?)<\/script>/.exec(page.body)![1]
      const hash = createHash('sha256').update(script).digest('base64')
      expect(page.headers['content-security-policy']).toContain(`'sha256-${hash}'`)
      expect(page.body).toContain(OWNER)
    }
    expect((await get(tao, 'attacker.example:80')).status).toBe(404)
    expect((await get(tao + '/assets/logo.png', new URL(tao).host)).status).toBe(200)
    const balance = await get(tao + '/api/balance', new URL(tao).host)
    expect(JSON.parse(balance.body)).toEqual({ balance_tao: 'unknown' })

    // A second rail replaces the first: one port at a time.
    const gamma = await startTopupServer(OWNER, 'bittensor-gamma', { payer: OWNER })
    expect(gamma).not.toBe(tao)
    await expect(get(tao, new URL(tao).host)).rejects.toThrow()
    expect(getTopupUrl()).toBe(gamma)
    await stopTopupServer()
    expect(getTopupUrl()).toBeNull()
    await expect(get(gamma, new URL(gamma).host)).rejects.toThrow()
  })

})

describe('the Base top-up page and view stay as they were', () => {
  it('the Base artifact page is unchanged', async () => {
    const { generateArtifactHtml } = await import('../src/wallet/mcp-proxy/topup-server.js')
    expect(generateArtifactHtml(WALLET, 'http://localhost:4500')).toMatchSnapshot()
  })

  it('the account_wallet_topup answer is unchanged', async () => {
    const { topupToolResult } = await import('../src/wallet/mcp-proxy/topup-server.js')
    expect(topupToolResult(WALLET)).toMatchSnapshot()
    expect(topupToolResult(null)).toMatchSnapshot()
  })
})
