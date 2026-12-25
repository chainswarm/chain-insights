import { describe, expect, it } from 'vitest'
import {
  WALLET_TRADES_DESCRIPTION,
  handleWalletTrades,
  parseWalletTradesRequest,
  walletTradesRead,
  walletTradesResult,
} from '../src/mcp/wallet-trades.js'
import { checkReply } from '../src/mcp/result/tools.js'
import { formatToolReply } from '../src/mcp/print-result.js'

const now = Date.UTC(2026, 11, 25, 12)
const coldkey = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY'
const hotkey = '5C9y6fnLPSzBeh1Np7f4DnGen42xV29nL9qZTDuwpVC4iTEE'
const proxy = '5HVc2cWbj3fZ2NRPaarv9eiHrF6nyDEDsRXkvAcZtZTuCrnK'
const args = { network: 'bittensor', coldkey }
const returned =
  'RETURN t.block_height AS block_height, t.block_timestamp AS block_timestamp, t.netuid AS netuid, ' +
  't.registered_height AS registered_height, t.extrinsic_index AS extrinsic_index, t.event_index AS event_index, ' +
  't.hotkey AS hotkey, t.side AS side, t.tao AS tao, t.alpha AS alpha, t.operator AS operator'
const trade = {
  block_height: 7_100_000,
  block_timestamp: now - 3_600_000,
  netuid: 90,
  registered_height: 6_500_000,
  extrinsic_index: 8,
  event_index: 492,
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

  it('puts the exact read of the older trades into next when the page is cut, and says so when the window is empty', async () => {
    const end = now - 60_000
    const start = end - 168 * 3_600_000
    // Newest first; the oldest block (two trades at the same time) may go on past the page.
    const oldest = end - 9 * 3_600_000 - 1_234
    const rows = [
      { ...trade, block_timestamp: end - 1_000 },
      { ...trade, block_timestamp: oldest, event_index: 10 },
      { ...trade, block_timestamp: oldest, event_index: 7 },
    ]
    const reader = (results: unknown[], truncated = false) => ({
      graphQuery: async () => ({ structuredContent: { facts: { query: { results, truncated } } } }),
      describeFailure: (err: unknown) => String(err),
      now: () => new Date(now),
    })
    const cut = await handleWalletTrades({ ...args, subnet: 90, hours: 168, end_timestamp: end, limit: 3 }, reader(rows))
    expect(checkReply('trade_bittensor_wallet_trades', cut.structuredContent)).toEqual({ ok: true })
    expect(cut.structuredContent).toMatchObject({
      page: { truncated: true },
      body: { rows: [{ extrinsic_index: 8, event_index: 492 }, {}, {}] },
      // The end repeats the oldest block; whole hours that still reach the asked start.
      next: [{ tool: 'trade_bittensor_wallet_trades', arguments: { ...args, subnet: 90, hours: 159, end_timestamp: oldest + 1, limit: 3 } }],
    })
    expect(Math.ceil((oldest + 1 - start) / 3_600_000)).toBe(159)
    expect(String(cut.structuredContent.hint)).toMatch(/page\.truncated/)
    expect(String(cut.structuredContent.hint)).not.toMatch(/\bcut true\b/)
    expect(String(cut.structuredContent.hint)).toMatch(/Stop when a page is not truncated, or when it holds a trade before the start of the window first asked/)
    expect(formatToolReply(cut).text).toContain('Next reads:')
    // A page that is one block only would repeat itself: next asks for the most rows instead.
    const block = await handleWalletTrades({ ...args, end_timestamp: end, limit: 2 }, reader(rows.slice(1)))
    expect(block.structuredContent).toMatchObject({ next: [{ arguments: { end_timestamp: oldest + 1, limit: 100 } }] })
    // One block with more trades than the most a read gives: no next read, and the hint says the block is incomplete.
    const tooBig = await handleWalletTrades({ ...args, end_timestamp: end, limit: 100 }, reader(rows.slice(1), true))
    expect(tooBig.structuredContent).toMatchObject({ page: { truncated: true }, next: [] })
    expect(String(tooBig.structuredContent.hint)).toMatch(/^The oldest block of this page is incomplete/)
    expect(String(cut.structuredContent.hint)).not.toMatch(/^The oldest block/)
    const whole = await handleWalletTrades({ ...args, end_timestamp: end, limit: 100 }, reader(rows))
    expect(whole.structuredContent).toMatchObject({ page: { truncated: false }, next: [] })
    const empty = await handleWalletTrades({ ...args, end_timestamp: end }, reader([]))
    expect(String(empty.structuredContent.hint)).toMatch(/^This window holds no trade of this coldkey\./)
    expect(formatToolReply(empty).text).toContain('Rows: none in this window')
    // A reply whose body holds no window never says "in this window".
    const body = { ...(empty.structuredContent.body as Record<string, unknown>), window: null }
    expect(formatToolReply({ ...empty, structuredContent: { ...empty.structuredContent, body } }).text).not.toContain('in this window')
  })

  it('says to try again later only where waiting helps, and names a server that does not serve the read', async () => {
    const answerOf = (structuredContent: unknown) => ({
      graphQuery: async () => ({ isError: true, structuredContent }),
      describeFailure: (err: unknown) => String(err),
      now: () => new Date(now),
    })
    const failing = (error: Error) => ({
      graphQuery: async () => {
        throw error
      },
      describeFailure: (err: unknown) => (err as Error).message,
      now: () => new Date(now),
    })
    const fixOf = async (reader: Parameters<typeof handleWalletTrades>[1]) => {
      const reply = await handleWalletTrades(args, reader)
      expect(reply.isError).toBe(true)
      return reply.structuredContent.error_detail as { code: string; fix: string }
    }
    const refused = await fixOf(answerOf({ error_detail: { code: 'facts_window_too_wide', class: 'refused', fix: 'window too wide' } }))
    expect(refused.code).toBe('facts_window_too_wide')
    expect(refused.fix).toMatch(/not "no trades"\.$/)
    const unknown = await fixOf(
      answerOf({ error_detail: { code: 'facts_no_anchor', class: 'refused', fix: 'Read one relationship between two named addresses with one day.' } })
    )
    expect(unknown.fix).toMatch(/does not serve the subnet trades of a coldkey yet/)
    expect(unknown.fix).not.toMatch(/relationship|try again/i)
    // An error with no code is no server without the read: it gets the plain ending.
    const uncoded = await fixOf({
      graphQuery: async () => ({ isError: true, content: [{ type: 'text', text: 'Something broke on the server.' }] }),
      describeFailure: (err: unknown) => String(err),
      now: () => new Date(now),
    })
    expect(uncoded.fix).not.toMatch(/does not serve/)
    expect(uncoded.fix).toMatch(/not "no trades"\.$/)
    const slow = await fixOf(failing(new Error('Request timed out')))
    expect(slow.code).toBe('timeout')
    const down = await fixOf(failing(new Error('fetch failed: ECONNREFUSED')))
    expect(down.fix).toMatch(/try again later\.$/i)
    const unpaid = await fixOf(failing(new Error('Payment required for graph_query.')))
    expect(unpaid.fix).not.toMatch(/try again/i)
  })
})
