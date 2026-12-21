import { expect, it, vi } from 'vitest'
import jsQR from 'jsqr'
import { execFileSync } from 'node:child_process'
import { receiveView, showReceive } from '../src/wallet/receive.js'

it('prints the standard help and exits when no asset is given', () => {
  const run = (...args: string[]) =>
    execFileSync(process.execPath, ['bin/cli.js', 'wallet', 'topup', ...args], {
      encoding: 'utf8',
      timeout: 5000,
    })
  const help = run('--help')
  expect(run()).toBe(help)
  expect(help).toContain('--asset <asset>')
  expect(help).toContain('Show the QR code without opening a browser')
  expect(help.replace(/\s+/g, ' ')).toContain('"usdc", "tao", "gamma"')
})

function scan(text: string) {
  const lines = text.split('\n').filter((l) => /^[ ▄▀█]+$/.test(l))
  const side = lines[0].length * 5
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255)
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      const symbol = lines[Math.floor(y / 10)][Math.floor(x / 5)]
      if (symbol === ' ' || symbol === (y % 10 < 5 ? '▄' : '▀'))
        pixels.fill(0, 4 * (side * y + x), 4 * (side * y + x) + 3)
    }
  return jsQR(pixels, side, side)?.data
}
const address = '5' + 'x'.repeat(47)
const tao = { asset: 'TAO', address, balance: '0.0071' } as const

it('uses the Base receive card and terminal labels for TAO without a checkout report', () => {
  const view = receiveView(tao)
  expect(scan(view.text)).toBe(address)
  expect(view.text).toContain('Chain Insights  ·  TAO on Bittensor')
  expect(view.text).toContain('Wallet:     ' + address)
  expect(view.text).toContain('Network:    Bittensor (Finney)')
  expect(view.text).toContain('Token:      TAO')
  for (const part of [view.text, view.html]) {
    expect(part).not.toMatch(
      /\bfee\b|sending wallet|send exactly|reserve|after deposit|credits buy|quote at block|phone|<pre>/i
    )
  }
  expect(view.text.trimEnd().endsWith('Token:      TAO')).toBe(true)
  expect(view.html).toContain('Current balance:')
  expect(view.html).toContain('0.0071</span> TAO')
  expect(receiveView({ ...tao, balance: null }).html).toContain('Unavailable')
  expect(view.html).toContain('Click to copy address')
  expect(view.html).toContain('Fund your wallet with TAO on Bittensor')
  expect(view.html).not.toContain('fetchBal')
  expect(view.html).not.toContain('USDC')
  for (const name of ['card', 'logo', 'qr', 'address-wrap', 'address', 'badge']) {
    expect(view.html).toContain('class="' + name + '"')
  }
})

it('scans a full unsigned Gamma call and leaves TAO as a plain address', () => {
  const call = '0x' + 'ab'.repeat(78)
  const address = '5' + 'x'.repeat(47)
  const gamma = receiveView({
    asset: 'Gamma',
    call,
    address,
    hotkey: '5' + 'z'.repeat(47),
    balance: '0',
    command: '<check>',
  })
  const url =
    'https://polkadot.js.org/apps/?rpc=wss%3A%2F%2Fentrypoint-finney.opentensor.ai#/extrinsics/decode/' +
    call
  expect(scan(gamma.text)).toBe(url)
  expect(gamma.html).toContain(url)
  expect(gamma.html).toContain('&lt;check&gt;')
  expect(gamma.html).toContain('<svg')
  expect(gamma.html).toContain('class="card"')
  expect(gamma.html).toContain('Review 1 Gamma in Polkadot.js')
  expect(gamma.html).not.toContain('Click to copy address')
  expect(gamma.html).toContain('1 Gamma')
  expect(gamma.text).toContain('Hotkey:')
  expect(gamma.text).not.toMatch(/credits buy|fee|btcli/)
  expect(scan(receiveView(tao).text)).toBe(address)
  expect(() =>
    receiveView({
      asset: 'Gamma',
      call: '0x',
      address,
      hotkey: address,
      balance: '0',
      command: '',
    })
  ).toThrow()
})

it('uses exactly the Base wallet theme, including logo, pattern and balance colors', async () => {
  const { generateArtifactHtml } = await import('../src/wallet/topup-server.js')
  const base = generateArtifactHtml('0x' + '1'.repeat(40), 'http://localhost:4500')
  const styles = (page: string) =>
    page
      .split('<style>')[1]
      .split('</style>')[0]
      .replace(/url\('[^']*'\)/g, 'url(background)')
  const page = receiveView(tao).html
  expect(styles(page)).toBe(styles(base))
  expect(page.match(/data:image\/png;base64,iVBOR/g)).toHaveLength(2)
})

it('prints the QR and instructions without opening a page with --no-open', async () => {
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    const address = '5' + 'x'.repeat(47)
    await showReceive(tao, false)
    expect(output).toHaveBeenCalledTimes(1)
    expect(scan(output.mock.calls[0][0])).toBe(address)
    expect(output.mock.calls[0][0]).not.toMatch(/fee|file:|credits buy/i)
  } finally {
    output.mockRestore()
  }
})

it('serves each Bittensor QR once on a Base-style localhost URL, then releases the port', async () => {
  const { receivePage } = await import('../src/wallet/receive.js')
  const gamma = {
    asset: 'Gamma',
    address,
    hotkey: '5' + 'z'.repeat(47),
    call: '0x1234',
    command: 'example',
    balance: '0',
  } as const
  for (const request of [tao, tao, gamma]) {
    const url = await receivePage(request)
    expect(url).toMatch(/^http:\/\/localhost:\d+$/)
    expect(receiveView(request, url).text).toContain('Top-up URL: ' + url + '\n')
    expect((await fetch(url + '/favicon.ico')).status).toBe(404)
    expect((await fetch(url, { method: 'POST' })).status).toBe(404)
    const response = await fetch(url)
    expect(response.ok).toBe(true)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'")
    const page = await response.text()
    expect(page).toContain(address)
    expect(page).toContain('Current balance:')
    expect(page).not.toMatch(/file:\/\/|fetch\(|WebSocket|setInterval/)
    await expect(fetch(url)).rejects.toThrow()
  }
})

it('can reopen TAO twice without a session, quote or purchase record', async () => {
  const { mkdtemp, mkdir, writeFile, readdir, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { newSpendingWallet } = await import('../src/wallet/recovery.js')
  const home = await mkdtemp(join(tmpdir(), 'receive-tao-'))
  try {
    const dir = join(home, '.chain-insights')
    await mkdir(dir, { mode: 0o700 })
    const wallet = await newSpendingWallet()
    await writeFile(join(dir, 'wallet.json'), JSON.stringify(wallet), { mode: 0o600 })
    const run = () =>
      execFileSync(
        process.execPath,
        ['bin/cli.js', 'wallet', 'topup', '--asset', 'tao', '--no-open'],
        {
          env: { ...process.env, HOME: home },
          timeout: 8000,
          encoding: 'utf8',
        }
      )
    const first = run()
    expect(run()).toBe(first)
    expect(first).toContain('Wallet:     ' + scan(first))
    expect(await readdir(join(dir, 'bittensor'))).toEqual([])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}, 20000)
