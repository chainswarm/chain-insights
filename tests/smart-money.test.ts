import { describe, expect, it } from 'vitest'
import {
  LIMIT_MAX,
  SMART_MONEY_RULE,
  TRADE_SMART_FLOW_TOOL,
  TRADE_TOKEN_SMART_MONEY_TOOL,
  checkSmartFlowArgs,
  checkTokenSmartMoneyArgs,
  handleTradeSmartFlow,
  handleTradeTokenSmartMoney,
  keptRows,
  smartFlowQuery,
  tokenSmartQuery,
  type SmartFlowRow,
  type SmartMoneyDependencies,
} from '../src/mcp/smart-money.js'
import { readV2 } from './helpers/v2-reply.js'

const NOW = new Date('2026-07-15T08:00:00Z')
const PONS = '0x39dbed3a2bd333467115de45665cc57f813c4571'

function answerOf(rows: Array<Record<string, unknown>>) {
  return { isError: false, structuredContent: { facts: { query: { results: rows } } } }
}

function depsWith(rows: Array<Record<string, unknown>>, sent: string[] = []): SmartMoneyDependencies {
  return {
    graphQuery: async ({ query }) => {
      sent.push(query)
      return answerOf(rows) as never
    },
    describeFailure: (err) => String(err),
    now: () => NOW,
  }
}

const row = (style: string, buyers: number, token = PONS) => ({
  day: '2026-07-14',
  token,
  style,
  smart_wallets: 10,
  buyers,
  sellers: 1,
  early_buyers: 0,
  bought_usd: 1000.5,
  sold_usd: 200,
  net_usd: 800.5,
  realized_usd: 10,
  trades: 4,
})

describe('smart money: the input', () => {
  it('reads yesterday when no day is given, and refuses a day that is no date', () => {
    expect(checkSmartFlowArgs({ network: 'robinhood' }, NOW)).toMatchObject({ input: { day: '2026-07-14', style: null, limit: 25 } })
    expect(checkSmartFlowArgs({ network: 'robinhood', day: '2026-02-30' }, NOW)).toHaveProperty('error')
    expect(checkSmartFlowArgs({ network: 'robinhood', day: '14.07.2026' }, NOW)).toHaveProperty('error')
  })

  it('keeps one known style and refuses any other, and bounds the limit', () => {
    expect(checkSmartFlowArgs({ network: 'robinhood', style: 'Sniper', limit: 5 }, NOW)).toMatchObject({ input: { style: 'sniper', limit: 5 } })
    expect(checkSmartFlowArgs({ network: 'robinhood', style: 'whale' }, NOW)).toHaveProperty('error')
    expect(checkSmartFlowArgs({ network: 'robinhood', limit: LIMIT_MAX + 1 }, NOW)).toHaveProperty('error')
  })

  it('takes a token as a 0x contract only, lowercased', () => {
    expect(checkTokenSmartMoneyArgs({ network: 'robinhood', token: PONS.toUpperCase().replace('0X', '0x') })).toMatchObject({ input: { token: PONS } })
    expect(checkTokenSmartMoneyArgs({ network: 'robinhood', token: 'PONS' })).toHaveProperty('error')
  })
})

describe('smart money: the reads', () => {
  it('names the day or the token in the node map, and nothing else', () => {
    expect(smartFlowQuery('2026-07-14')).toMatch(/^USE facts MATCH \(s:SmartFlow \{day: "2026-07-14"\}\) RETURN .* LIMIT 100$/)
    expect(tokenSmartQuery(PONS)).toMatch(/^USE facts MATCH \(s:SmartToken \{asset_contract: "0x39db[0-9a-f]+"\}\) RETURN .* LIMIT 100$/)
    expect(() => smartFlowQuery('2026-07-14"}) RETURN 1 //')).toThrow()
  })

  it('keeps the asked style in the server order, cut at the limit', () => {
    const rows = [row('sniper', 9), row('fast_trader', 8), row('sniper', 7)] as SmartFlowRow[]
    expect(keptRows(rows, 'sniper', 1).map((r) => r.buyers)).toEqual([9])
    expect(keptRows(rows, null, 10)).toHaveLength(3)
  })
})

describe('smart money: the call', () => {
  it('trade_smart_flow answers the rows of the day with the rule', async () => {
    const sent: string[] = []
    const out = await handleTradeSmartFlow({ network: 'robinhood', day: '2026-07-14' }, depsWith([row('sniper', 3)], sent))
    expect(out.isError).toBe(false)
    expect(sent).toHaveLength(1)
    const { reply, body, detail } = readV2<{ rule: string }, { rows: SmartFlowRow[] }>(out)
    expect(reply).toMatchObject({ tool: TRADE_SMART_FLOW_TOOL, family: 'trade' })
    expect(body).toMatchObject({ window: { from_day: '2026-07-14', to_day: '2026-07-14' } })
    expect(detail).toMatchObject({ rule: SMART_MONEY_RULE })
    expect(body.rows[0]).toMatchObject({ token: PONS, style: 'sniper', buyers: 3, bought_usd: 1000.5 })
  })

  it('trade_token_smart_money sends no read for a bad token, and a failed read is never zero', async () => {
    const sent: string[] = []
    const bad = await handleTradeTokenSmartMoney({ network: 'robinhood', token: 'PONS' }, depsWith([], sent))
    expect(bad.isError).toBe(true)
    expect(sent).toHaveLength(0)
    const failed = await handleTradeTokenSmartMoney(
      { network: 'robinhood', token: PONS },
      { ...depsWith([]), graphQuery: async () => ({ isError: true, content: [{ type: 'text', text: 'refused' }] }) as never }
    )
    expect(failed.isError).toBe(true)
    expect(readV2(failed).error?.fix).toContain('not "no smart money"')
    const ok = await handleTradeTokenSmartMoney({ network: 'robinhood', token: PONS }, depsWith([row('early_steady', 2)]))
    expect(readV2(ok).reply).toMatchObject({ tool: TRADE_TOKEN_SMART_MONEY_TOOL, body: { detail: { token: PONS } } })
  })
})
