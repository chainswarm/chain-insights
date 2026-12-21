import { expect, it, vi } from 'vitest'
import jsQR from 'jsqr'
import { chooseTopup, topupChoice, topupMenu } from '../src/gamma/wallet/prompt.js'
import { receiveView, showReceive } from '../src/wallet/receive.js'

it('offers all three assets without selecting a wallet or payment route', () => {
  expect(topupMenu).toMatch(/USDC.*Base[\s\S]*TAO.*Bittensor[\s\S]*Gamma.*134/)
  for (const [i, name] of ['usdc', 'tao', 'gamma'].entries()) {
    expect(topupChoice(String(i + 1))).toBe(name)
    expect(topupChoice(' ' + name.toUpperCase())).toBe(name)
  }
  expect(topupChoice('')).toBe('cancel')
  expect(topupChoice('q')).toBe('cancel')
  expect(topupChoice('4')).toBe('invalid')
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

it('lists asset options without reading a wallet when input is piped', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: false })
    expect(await chooseTopup()).toBe('cancel')
    expect(output).toHaveBeenCalledWith(
      topupMenu + '\nUse --asset usdc, --asset tao or --asset gamma.'
    )
    const { topup } = await import('../src/gamma/wallet/cli.js')
    await expect(topup(false)).rejects.toThrow('interactive terminal')
  } finally {
    if (descriptor) Object.defineProperty(process.stdin, 'isTTY', descriptor)
    else Reflect.deleteProperty(process.stdin, 'isTTY')
    output.mockRestore()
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
