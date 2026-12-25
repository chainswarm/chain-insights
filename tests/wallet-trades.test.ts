import { describe, expect, it } from 'vitest'
import {
  WALLET_TRADES_DESCRIPTION,
  handleWalletTrades,
  parseWalletTradesRequest,
  walletTradesRead,
  walletTradesResult,
} from '../src/mcp/wallet-trades.js'
import { checkReply } from '../src/mcp/result/tools.js'

const now = Date.UTC(2026, 11, 25, 12)
const coldkey = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY'
const hotkey = '5C9y6fnLPSzBeh1Np7f4DnGen42xV29nL9qZTDuwpVC4iTEE'
const proxy = '5HVc2cWbj3fZ2NRPaarv9eiHrF6nyDEDsRXkvAcZtZTuCrnK'
const args = { network: 'bittensor', coldkey }
const returned =
  'RETURN t.block_height AS block_height, t.block_timestamp AS block_timestamp, t.netuid AS netuid, ' +
  't.registered_height AS registered_height, t.hotkey AS hotkey, t.side AS side, t.tao AS tao, t.alpha AS alpha, t.operator AS operator'
const trade = {
  block_height: 7_100_000,
  block_timestamp: now - 3_600_000,
  netuid: 90,
  registered_height: 6_500_000,
  hotkey,
  side: 'buy',
  tao: 12.5,
  alpha: 250,
  operator: null,
}

describe('trade_bittensor_wallet_trades', () => {
  it('builds one read from the checked coldkey and numbers only, with and without a subnet', () => {
    const day = parseWalletTradesRequest({ ...args, end_timestamp: now }, now)
    expect(walletTradesRead(day)).toBe(
      `USE facts MATCH (t:SubnetTrade {coldkey: "${coldkey}"}) WHERE t.block_timestamp >= ${now - 86_400_000} AND t.block_timestamp < ${now} ${returned} LIMIT 50`
    )
    const week = parseWalletTradesRequest({ ...args, subnet: 90, hours: 168, limit: 100, end_timestamp: now }, now)
    expect(walletTradesRead(week)).toBe(
      `USE facts MATCH (t:SubnetTrade {coldkey: "${coldkey}", netuid: 90}) WHERE t.block_timestamp >= ${now - 7 * 86_400_000} AND t.block_timestamp < ${now} ${returned} LIMIT 100`
    )
    // The key keeps its case: base58 is case-sensitive.
    expect(walletTradesRead(week)).toContain(coldkey)
    expect(walletTradesRead(week)).not.toContain(coldkey.toLowerCase())
    expect(walletTradesRead(week)).not.toMatch(/ORDER BY|SKIP|DISTINCT/)
  })

  it('refuses an input outside its bounds and names what it must be', () => {
    for (const bad of [
      { network: 'robinhood' },
      { coldkey: coldkey.slice(0, 47) },
      { coldkey: `${coldkey.slice(0, 47)}0` },
      { coldkey: coldkey.toLowerCase() },
      { hours: 169 },
      { hours: 0 },
      { limit: 101 },
      { subnet: 0 },
      { subnet: 65536 },
      { end_timestamp: now + 1 },
    ]) {
      expect(() => parseWalletTradesRequest({ ...args, ...bad }, now), JSON.stringify(bad)).toThrow()
    }
    expect(() => parseWalletTradesRequest({ ...args, coldkey: coldkey.slice(0, 47) }, now)).toThrow(/48 characters/)
    expect(WALLET_TRADES_DESCRIPTION).not.toMatch(/not supported|unsupported|not served|missing/i)
  })

  it('maps each trade with its UTC twin, its TAO per alpha and the proxy that signed', () => {
    const request = parseWalletTradesRequest({ ...args, end_timestamp: now }, now)
    const result = walletTradesResult(
      request,
      [
        { ...trade, operator: proxy },
        { ...trade, side: 'sell', tao: 3, alpha: 0 },
      ],
      false
    )
    expect(result.cut).toBe(false)
    expect(result.coldkey).toBe(coldkey)
    expect(result.window.start_timestamp_utc).toBe('2026-12-24 12:00:00 UTC')
    expect(result.trades[0]).toMatchObject({
      block_timestamp_utc: '2026-12-25 11:00:00 UTC',
      operator: proxy,
      price_tao_per_alpha: 0.05,
    })
    expect(result.trades[1]).toMatchObject({ operator: null, price_tao_per_alpha: null })
    // A page the server cut, or one as long as the limit, says so.
    expect(walletTradesResult(request, [trade], true).cut).toBe(true)
    expect(walletTradesResult(parseWalletTradesRequest({ ...args, limit: 1, end_timestamp: now }, now), [trade], false).cut).toBe(true)
  })

  it('sends the read once and answers a valid reply; a refused input sends no read', async () => {
    const sent: string[] = []
    const reader = {
      graphQuery: async ({ query }: { network: string; query: string }) => {
        sent.push(query)
        return { structuredContent: { facts: { query: { results: [{ ...trade, operator: proxy }], truncated: true } } } }
      },
      describeFailure: (err: unknown) => String(err),
      now: () => new Date(now),
    }
    const reply = await handleWalletTrades({ ...args, subnet: 90 }, reader)
    expect(reply.isError).toBe(false)
    expect(sent).toHaveLength(1)
    expect(checkReply('trade_bittensor_wallet_trades', reply.structuredContent)).toEqual({ ok: true })
    expect(reply.structuredContent).toMatchObject({ page: { truncated: true } })
    expect(JSON.stringify(reply.structuredContent)).toContain(proxy)
    const refused = await handleWalletTrades({ ...args, hours: 169 }, reader)
    expect(refused.isError).toBe(true)
    expect(refused.structuredContent).toMatchObject({ error_detail: { code: 'invalid_argument', rule: 'hours' } })
    expect(sent).toHaveLength(1)
  })
})
