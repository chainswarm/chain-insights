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
const tao = {
  asset: 'TAO',
  address,
  amount: '0.0071',
  feeLimit: '0.003',
  source: '5' + 'y'.repeat(47),
} as const

it('uses the Base receive card and terminal labels for TAO without a checkout report', () => {
  const view = receiveView(tao)
  expect(scan(view.text)).toBe(address)
  expect(view.text).toContain('Chain Insights  ·  TAO on Bittensor')
  expect(view.text).toContain('Wallet:     ' + address)
  expect(view.text).toContain('Network:    Bittensor (Finney)')
  expect(view.text).toContain('Token:      TAO')
  for (const part of [view.text, view.html]) {
    expect(part).toContain('0.0071 TAO')
    expect(part).toContain('0.003 TAO')
    expect(part).toContain('cia credits buy --usd 1 --pay-with tao')
    expect(part).not.toMatch(
      /Quote at block|Total reserved|From your phone|Mint fee|Fee reserve|Phone estimate|<pre>/i
    )
  }
  expect(view.text.split('0.0071 TAO')).toHaveLength(2)
  expect(view.text).not.toContain(tao.source)
  expect(view.html).toContain(tao.source)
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
    feeLimit: '0.003',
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
  expect(gamma.html).toContain('Review in Polkadot.js')
  expect(gamma.html).not.toContain('Click to copy address')
  expect(gamma.text).toContain('1 Gamma')
  expect(gamma.text).toContain('Hotkey:')
  expect(gamma.text).toContain('cia credits buy --gamma 1')
  expect(scan(receiveView(tao).text)).toBe(address)
  expect(() =>
    receiveView({
      asset: 'Gamma',
      call: '0x',
      address,
      hotkey: address,
      feeLimit: '0.003',
      command: '',
    })
  ).toThrow()
})

it('requires a terminal before preparing TAO funding', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
  try {
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: false })
    const { topup } = await import('../src/gamma/wallet/cli.js')
    await expect(topup(false)).rejects.toThrow('interactive terminal')
  } finally {
    if (descriptor) Object.defineProperty(process.stdin, 'isTTY', descriptor)
    else Reflect.deleteProperty(process.stdin, 'isTTY')
  }
})

it('prints the QR and instructions without opening a page with --no-open', async () => {
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    const address = '5' + 'x'.repeat(47)
    await showReceive(tao, false)
    expect(output).toHaveBeenCalledTimes(1)
    expect(scan(output.mock.calls[0][0])).toBe(address)
    expect(output.mock.calls[0][0]).toContain('0.003 TAO')
  } finally {
    output.mockRestore()
  }
})

it('reopens a self-contained TAO page without a server or a second transfer request', async () => {
  const { readFile, stat } = await import('node:fs/promises')
  const { receivePage } = await import('../src/wallet/receive.js')
  const url = await receivePage(tao)
  expect(url.protocol).toBe('file:')
  const page = await readFile(url, 'utf8')
  expect(page).toContain('Content-Security-Policy')
  expect(page).toContain(address)
  expect(page).not.toMatch(/localhost|127\.0\.0\.1|fetch\(|WebSocket|setInterval/)
  expect((await stat(url)).mode & 0o077).toBe(0)
  expect((await receivePage(tao)).href).toBe(url.href)
  expect(await readFile(url, 'utf8')).toBe(page)
})
