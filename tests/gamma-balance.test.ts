import { describe, expect, it } from 'vitest'
import { balanceReport, formatBalance } from '../src/gamma/balance.js'
import { FINNEY, gammaOrigin, type GammaSession } from '../src/gamma/identity.js'
import { FINAL_SPEND_WARNING } from '../src/gamma/warning.js'

const origin = gammaOrigin('https://mcp.chain-insights.ai/')
const payer = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY'
const publisher = '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty'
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
const directory = {
  version: 1,
  network_genesis: FINNEY.network_genesis,
  services: [{ type: 'mcp', endpoint: origin + '/mcp' }],
  publishers: [{ netuid: 134, hotkey: publisher }],
  payments: [{ type: 'gamma', balance: origin + '/gamma/balance' }, { type: 'x402' }],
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
  it('distinguishes an unspent deposit, reservations, final debits and unavailable observations', () => {
    const text = formatBalance(balanceReport(session, account, directory, prices))
    expect(text).toContain('4.00 Gamma')
    expect(text).toContain('$0.99')
    expect(text).toContain('$0.01')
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
