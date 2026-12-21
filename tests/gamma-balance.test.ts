import { describe, expect, it } from 'vitest'
import { balanceReport, formatBalance, publicBalance } from '../src/gamma/balance.js'
import { FINNEY, gammaOrigin, type GammaSession } from '../src/gamma/identity.js'
import { FINAL_SPEND_WARNING } from '../src/gamma/warning.js'
import { formatWallet, walletSummary } from '../src/wallet/balance.js'
import { responseError } from '../src/gamma/http.js'

const origin = gammaOrigin('https://mcp.chain-insights.ai/')
const payer = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY'
const publisher = '5GzwfES3peBuoZ9tdSj21vaemYBgCFwzVdKhKpih7itZGhB6'
const earlier = '5C62Ck4UrFPiBtoCmeSrgF7x9yv9mn38446dhCpsi2mLHiFT'
const session: GammaSession = {
  origin,
  ...FINNEY,
  hotkey: payer,
  publisher,
  attempt: 'a'.repeat(64),
  expires_at: 2_000_000_000,
}
const account = {
  ...FINNEY,
  hotkey: payer,
  publisher,
  current_publisher: publisher,
  deposit_gamma: '4.00',
  pending_gamma: '0.00',
  credited_usd: '1.00',
  used_usd: '0.00',
  held_usd: '0.01',
  remaining_usd: '0.99',
  finalized_height: 900,
  finalized_hash: '0x' + 'b'.repeat(64),
  withdrawable: false,
  queries_enabled: true,
  accepting_payments: true,
}
const mcp = { type: 'mcp', endpoint: origin + '/mcp' }
const gamma = { type: 'gamma', balance: origin + '/gamma/balance' }
const x402 = { type: 'x402' }
const directory = {
  version: 1,
  pilot: true,
  name: 'Chain Insights Graph',
  description:
    'Private pilot. Only the approved paying hotkey can use query credit. ' + FINAL_SPEND_WARNING,
  network_genesis: FINNEY.network_genesis,
  services: [mcp],
  publishers: [{ netuid: 134, hotkey: publisher }],
  payments: [gamma, x402],
  pricing: origin + '/pricing.json',
  accepting_payments: true,
}
const prices = {
  warning: FINAL_SPEND_WARNING,
  gamma_usd: '1.00',
  units_per_cent: 100,
  window_seconds: 60,
  withdrawable: false,
  accepting_payments: true,
}

describe('Gamma balance', () => {
  it('keeps the automatic signer inside CIA while retaining account checks', () => {
    const local = { ...session, method: 'wallet-v1' as const }
    for (const accepting_payments of [true, false]) {
      const report = balanceReport(local, { ...account, accepting_payments }, directory, prices)
      expect(report.hotkey).toBe(payer)
      expect(publicBalance(report)).not.toHaveProperty('hotkey')
      expect(JSON.stringify(publicBalance(report))).not.toContain(payer)
      expect(formatBalance(report)).not.toContain(payer)
      expect(formatBalance(report)).not.toMatch(/paying hotkey|spending address/i)
      expect(formatBalance(report)).toContain('$0.99')
      expect(formatBalance(report)).not.toMatch(/finalized block|0x[b]{64}/iu)
    }
    expect(() => balanceReport(local, { ...account, hotkey: earlier }, directory, prices)).toThrow()
    const external = balanceReport(session, account, directory, prices)
    expect(publicBalance(external)).toEqual(external)
    expect(formatBalance(external)).toContain(payer)
  })

  it('separates on-chain funds from query credit and refuses to mix two wallets', () => {
    const report = balanceReport({ ...session, method: 'wallet-v1' }, account, directory, prices)
    const native = {
      wallet_address: earlier,
      tao: '0.006',
      deposit_gamma: '4',
      finalized_height: 901,
    }
    const base = { address: '0xabc', usdc: '2.30', gas_eth: '0.01' }
    const view = walletSummary(base, native, report, payer)
    const text = formatWallet(view)
    expect(text).toContain('2.30 USDC')
    expect(text).toContain('0.006 TAO')
    expect(text).toContain('4 Gamma')
    expect(text).toContain('$0.99')
    expect(text).toContain('$0.01')
    expect(text).not.toMatch(/block|finalized|signed out|login/iu)
    expect(view.bittensor?.finalized_height).toBe(901)
    expect(view.credit?.finalized_height).toBe(900)
    expect(text.match(/5[1-9A-HJ-NP-Za-km-z]{47}/gu)).toEqual([earlier])
    expect(JSON.stringify(view)).not.toContain(payer)
    expect(() => walletSummary(base, native, report, publisher)).toThrow(/wallet/i)
    const offline = formatWallet(walletSummary(base, null, null, payer))
    expect(offline).toContain('2.30 USDC')
    expect(offline).toContain('Unavailable')
    expect(offline).not.toMatch(/0 TAO|0 Gamma|\$0.00/u)
    const signedOut = formatWallet(walletSummary(undefined, native, undefined, payer))
    expect(signedOut).toContain('0.006 TAO')
    expect(signedOut).not.toMatch(/signed out|login|credit|block|finalized/iu)
    expect(signedOut).not.toContain('USDC')
    expect(signedOut).not.toContain('send')
  })

  it('distinguishes an unspent deposit, reservations, final debits and unavailable observations', () => {
    const text = formatBalance(balanceReport(session, account, directory, prices))
    expect(text).toMatch(/Unspent deposit\s+4\.00 Gamma/)
    expect(text).toMatch(/Available\s+\$0\.99/)
    expect(text).toMatch(/Held for queries\s+\$0\.01/)
    expect(text).toMatch(/Spending Gamma is final.*can’t withdraw it/)
    expect(text).toContain(FINAL_SPEND_WARNING)
    expect(text.indexOf('Verify the publisher')).toBeGreaterThan(text.indexOf(FINAL_SPEND_WARNING))
    const used = balanceReport(
      session,
      { ...account, held_usd: '0.00', used_usd: '0.01', pending_gamma: null, deposit_gamma: null },
      null,
      null
    )
    expect(used.remaining_usd).toBe('0.99')
    expect(formatBalance(used)).toContain('Unavailable')
    expect(used.payment).toBeNull()
    const minted = balanceReport(
      session,
      { ...account, credited_usd: '0.00', held_usd: '0.00', remaining_usd: '0.00' },
      directory,
      prices
    )
    expect(minted.remaining_usd).toBe('0.00')
    expect(minted.payment?.warning).toBe(FINAL_SPEND_WARNING)
    expect(minted.payment?.instructions).toContain('1 Gamma')
  })
  it('requires one matching MCP service and both exact payment entries in either order', () => {
    const reversed = { ...directory, payments: [x402, gamma] }
    const report = balanceReport(session, account, reversed, prices)
    expect(report.payment?.warning).toBe(FINAL_SPEND_WARNING)

    for (const change of [
      { pilot: false },
      { name: 'Other service' },
      { description: FINAL_SPEND_WARNING },
      { description: 'Private pilot. Only the approved paying hotkey can use query credit. ' },
      { publishers: [{ netuid: 134, hotkey: earlier }] },
      { publishers: [{ ...directory.publishers[0], alternative: true }] },
      { publishers: [...directory.publishers, { netuid: 134, hotkey: earlier }] },
      { services: [] },
      { services: [mcp, mcp] },
      { services: [mcp, { type: 'openapi', endpoint: origin + '/gamma/openapi.json' }] },
      { services: [{ ...mcp, endpoint: 'https://other.example/mcp' }] },
      { services: [{ ...mcp, spec: 'https://other.example/spec.json' }] },
      { payments: [gamma, gamma] },
      { payments: [{ ...gamma, balance: origin + '/other' }, x402] },
      { payments: [{ ...gamma, signature: 'btauth/1' }, x402] },
      { payments: [gamma, { ...x402, balance: origin + '/other' }] },
    ]) {
      const invalid = balanceReport(session, account, { ...directory, ...change }, prices)
      expect(invalid, JSON.stringify(change)).toMatchObject({
        remaining_usd: '0.99',
        payment: null,
      })
    }
  })
  it('keeps earlier credit readable and withholds spend instructions unless identity and terms agree', () => {
    const prior = { ...session, publisher: earlier }
    const old = balanceReport(
      prior,
      { ...account, publisher: earlier, accepting_payments: false },
      directory,
      prices
    )
    expect(old.remaining_usd).toBe('0.99')
    expect(old.payment).toBeNull()
    expect(formatBalance(old)).toContain('Previous publisher')
    for (const change of [
      { pending_gamma: '0.01' },
      { pending_gamma: null },
      { deposit_gamma: null },
      { accepting_payments: false },
      { queries_enabled: false },
    ]) {
      const report = balanceReport(session, { ...account, ...change }, directory, prices)
      expect(report.payment).toBeNull()
      expect(formatBalance(report)).not.toContain('Verify the publisher')
    }
    expect(responseError(401).message).toContain('cia credits status')
    expect(responseError(500).message).not.toContain('cia credits status')
    for (const d of [
      { ...directory, pricing: origin + '/other' },
      { ...directory, publishers: [] },
      { ...directory, payments: [] },
      null,
    ]) {
      expect(balanceReport(session, account, d, prices).payment).toBeNull()
    }
    expect(
      balanceReport(session, account, directory, { ...prices, units_per_cent: 1 }).payment
    ).toBeNull()
    expect(
      balanceReport(session, { ...account, queries_enabled: false }, directory, prices).payment
    ).toBeNull()
    for (const change of [
      { netuid: 10 },
      { registration: 2 },
      { network_genesis: 'invalid' },
      { hotkey: publisher },
      { publisher: earlier },
      { used_usd: 0 },
      { held_usd: '-1' },
      { remaining_usd: '1.00' },
      { credited_usd: '1e2' },
      { deposit_gamma: '0.0000000001' },
      { withdrawable: true },
      { current_publisher: 'other' },
      { current_publisher: earlier },
      { held_usd: '0,01' },
      { finalized_hash: '0x' + '0'.repeat(64) },
    ]) {
      expect(() => balanceReport(session, { ...account, ...change }, directory, prices)).toThrow()
    }
    const exact = balanceReport(
      session,
      { ...account, used_usd: '0.000000001', remaining_usd: '0.989999999' },
      directory,
      prices
    )
    expect(exact.remaining_usd).toBe('0.989999999')
  })
})
