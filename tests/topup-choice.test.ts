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
it('scans a full unsigned Gamma call and leaves TAO as a plain address', () => {
  const call = '0x' + 'ab'.repeat(78)
  const address = '5' + 'x'.repeat(47)
  const gamma = receiveView({ asset: 'Gamma', call, details: '<check>' })
  const url =
    'https://polkadot.js.org/apps/?rpc=wss%3A%2F%2Fentrypoint-finney.opentensor.ai#/extrinsics/decode/' +
    call
  expect(scan(gamma.text)).toBe(url)
  expect(gamma.html).toContain(url)
  expect(gamma.html).toContain('&lt;check&gt;')
  expect(gamma.html).toContain('<svg')
  expect(scan(receiveView({ asset: 'TAO', address, details: '' }).text)).toBe(address)
  expect(() => receiveView({ asset: 'Gamma', call: '0x', details: '' })).toThrow()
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
    await showReceive({ asset: 'TAO', address, details: 'Check the fee' }, false)
    expect(output).toHaveBeenCalledTimes(1)
    expect(scan(output.mock.calls[0][0])).toBe(address)
    expect(output.mock.calls[0][0]).toContain('Check the fee')
  } finally {
    output.mockRestore()
  }
})
