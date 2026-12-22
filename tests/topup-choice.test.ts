import { expect, it } from 'vitest'
import jsQR from 'jsqr'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { qrTerminalText } from '../src/wallet/mcp-proxy/qr.js'
import { NO_BITTENSOR_ADDRESS, topupFacts, topupText } from '../src/wallet/topup.js'

function cia(args: string[], home?: string) {
  const run = spawnSync(process.execPath, ['bin/cli.js', 'wallet', 'topup', ...args], {
    encoding: 'utf8',
    timeout: 8000,
    env: home ? { ...process.env, HOME: home } : process.env,
  })
  return { status: run.status, stdout: run.stdout, stderr: run.stderr }
}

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

it('prints help when bare, refuses --no-open without an asset, and keeps --json alone as USDC', () => {
  const help = cia(['--help']).stdout
  expect(cia([])).toMatchObject({ status: 0, stdout: help })
  expect(help).toContain('--asset <asset>')
  expect(help).toContain('Start the top-up page without opening a browser')
  expect(help.replace(/\s+/g, ' ')).toContain('"usdc", "tao", "gamma"')
  const refused = cia(['--no-open'])
  expect(refused.status).toBe(1)
  expect(refused.stdout).toBe('')
  expect(refused.stderr).toContain('--asset usdc|tao|gamma')
})

it('prints the same terminal text on every rail: title, inverted QR, URL, wallet, network, token', () => {
  const owner = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY'
  const url = 'http://localhost:4500'
  const text = topupText(topupFacts('tao', owner), url, qrTerminalText(owner, { invert: true }))
  expect(scan(text)).toBe(owner)
  const lines = text.split('\n')
  expect(lines.slice(0, 2)).toEqual(['Chain Insights  ·  TAO on Bittensor', ''])
  expect(lines.slice(-5)).toEqual([
    'Top-up URL: ' + url,
    'Wallet:     ' + owner + ' (coldkey)',
    'Network:    Bittensor',
    'Token:      TAO',
    'Press Ctrl+C to stop the top-up server.',
  ])
  const gammaText = topupText(topupFacts('gamma', owner), url, '')
  expect(gammaText.split('\n')[0]).toBe('Chain Insights  ·  Gamma on Bittensor')
  expect(gammaText).toContain('Token:      Gamma, subnet 134 (no hotkey)\nPress Ctrl+C to stop the top-up server.')
  expect(gammaText.split('\n')).toHaveLength(topupText(topupFacts('usdc', '0x' + '1'.repeat(40)), url, '').split('\n').length)
  expect(topupText(topupFacts('cia', '0x' + '1'.repeat(40)), url, '').split('\n')[0]).toBe(
    'Chain Insights  ·  $CIA on Robinhood Chain'
  )
})

it('--json prints the facts and exits for TAO and Gamma, and names the missing Bittensor key', async () => {
  const { newSpendingWallet, paymentWallet } = await import('../src/wallet/recovery.js')
  const { generateWalletPrivateKey } = await import('../src/wallet/create.js')
  const home = await mkdtemp(join(tmpdir(), 'topup-json-'))
  try {
    const dir = join(home, '.chain-insights')
    await mkdir(dir, { mode: 0o700 })
    const wallet = await newSpendingWallet()
    await writeFile(join(dir, 'wallet.json'), JSON.stringify(wallet), { mode: 0o600 })
    for (const asset of ['tao', 'gamma'] as const) {
      const run = cia(['--asset', asset, '--json'], home)
      expect(run.status, run.stderr).toBe(0)
      expect(JSON.parse(run.stdout)).toEqual({
        wallet_address: wallet.gamma.owner,
        network: 'Bittensor',
        token: asset === 'tao' ? 'TAO' : 'Gamma',
        asset,
        ...(asset === 'gamma' ? { netuid: 134 } : {}),
      })
    }
    const base = paymentWallet(generateWalletPrivateKey())
    await writeFile(join(dir, 'wallet.json'), JSON.stringify(base), { mode: 0o600 })
    const refused = cia(['--asset', 'gamma', '--json'], home)
    expect(refused.status).toBe(1)
    expect(refused.stderr.trim()).toBe(NO_BITTENSOR_ADDRESS)
    // An older Bittensor file beside a Base-only wallet still shows its public owner address.
    const { createWallet } = await import('../src/gamma/wallet/vault.js')
    const older = await createWallet('older-wallet-passphrase')
    await mkdir(join(dir, 'bittensor'), { recursive: true, mode: 0o700 })
    await writeFile(join(dir, 'bittensor', 'wallet.json'), JSON.stringify(older), { mode: 0o600 })
    const shown = cia(['--asset', 'tao', '--json'], home)
    expect(shown.status, shown.stderr).toBe(0)
    expect(JSON.parse(shown.stdout).wallet_address).toBe(older.owner.address)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}, 30000)
