import { describe, expect, it } from 'vitest'
import {
  LIMIT_MAX,
  TRADE_WALLET_RECORD_TOOL,
  WALLET_RECORD_RULE,
  checkWalletRecordArgs,
  handleTradeWalletRecord,
  nextPage,
  recordQuery,
  roundTripsQuery,
  type RoundTripRow,
  type WalletRecordDependencies,
} from '../src/mcp/wallet-record.js'
import { readV2 } from './helpers/v2-reply.js'

const WALLET = '0x190c049439f4b3a7abe7c09891a9b6f0809477e0'
const PONS = '0x39dbed3a2bd333467115de45665cc57f813c4571'

function answerOf(rows: Array<Record<string, unknown>>) {
  return { isError: false, structuredContent: { facts: { query: { results: rows } } } }
}

const recordRow = (cell: string, judged: number, won: number) => ({
  cell,
  round_trips_judged: judged,
  round_trips_won: won,
  realized_usd: -119.4,
  tokens: 12,
  through_day: '2026-11-18',
})

const tripRow = (day: string, kind = 'round_trip') => ({
  day,
  asset_contract: PONS.toUpperCase().replace('0X', '0x'),
  row_kind: kind,
  ended: 'closed',
  cost_usd: 100,
  proceeds_usd: 116.3,
  realized_usd: 16.3,
  judged: 1,
  cell: 'early_fast',
  buys: 2,
  sells: 1,
  tx_key: 80155717402630,
  opened_tx_key: 80155700000000,
})

function depsWith(sent: string[], trips: Array<Record<string, unknown>>): WalletRecordDependencies {
  return {
    graphQuery: async ({ query }) => {
      sent.push(query)
      return (query.includes('TraderRecord') ? answerOf([recordRow('all', 47, 20), recordRow('early_fast', 18, 9)]) : answerOf(trips)) as never
    },
    describeFailure: (err) => String(err),
  }
}

describe('wallet record: the input', () => {
  it('takes a wallet in either case and refuses anything else', () => {
    expect(checkWalletRecordArgs({ network: 'robinhood', wallet: WALLET.toUpperCase().replace('0X', '0x') })).toMatchObject({
      input: { wallet: WALLET, fromDay: null, toDay: null, limit: 25 },
    })
    expect(checkWalletRecordArgs({ network: 'robinhood', wallet: 'vitalik.eth' })).toHaveProperty('error')
    expect(checkWalletRecordArgs({ network: 'robinhood' })).toHaveProperty('error')
  })

  it('checks the day range and the limit', () => {
    expect(checkWalletRecordArgs({ network: 'robinhood', wallet: WALLET, from_day: '2026-07-01', to_day: '2026-07-31', limit: 100 })).toMatchObject({
      input: { fromDay: '2026-07-01', toDay: '2026-07-31', limit: 100 },
    })
    expect(checkWalletRecordArgs({ network: 'robinhood', wallet: WALLET, from_day: '2026-02-30' })).toHaveProperty('error')
    expect(checkWalletRecordArgs({ network: 'robinhood', wallet: WALLET, from_day: '2026-08-01', to_day: '2026-07-01' })).toHaveProperty('error')
    expect(checkWalletRecordArgs({ network: 'robinhood', wallet: WALLET, limit: LIMIT_MAX + 1 })).toHaveProperty('error')
  })
})

describe('wallet record: the reads', () => {
  it('names the wallet in the record read, and the day range only when given', () => {
    expect(recordQuery(WALLET)).toContain(`(t:TraderRecord {wallet_address: "${WALLET}"})`)
    expect(roundTripsQuery(WALLET, null, null, 25)).toContain(`(t:TraderRoundTrip {wallet_address: "${WALLET}"})`)
    expect(roundTripsQuery(WALLET, '2026-07-01', '2026-07-31', 5)).toContain(
      `{wallet_address: "${WALLET}", from_day: "2026-07-01", to_day: "2026-07-31"}`
    )
    expect(() => recordQuery('0x" OR 1=1')).toThrow()
  })

  it('pages back from the oldest day of a full page, and always moves back', () => {
    const rows = [{ day: '2026-09-30' }, { day: '2026-09-28' }] as RoundTripRow[]
    expect(nextPage(rows, 2)).toEqual({ nextToDay: '2026-09-28', dayCut: null })
    expect(nextPage(rows, 3)).toEqual({ nextToDay: null, dayCut: null })
    const oneDay = [{ day: '2026-09-01' }, { day: '2026-09-01' }] as RoundTripRow[]
    expect(nextPage(oneDay, 2)).toEqual({ nextToDay: '2026-08-31', dayCut: '2026-09-01' })
  })
})

describe('wallet record: the tool', () => {
  it('sends both reads and answers the record, the round trips and the next page', async () => {
    const sent: string[] = []
    const result = await handleTradeWalletRecord(
      { network: 'robinhood', wallet: WALLET, limit: 2 },
      depsWith(sent, [tripRow('2026-09-30'), { ...tripRow('2026-09-29', 'bag_sale'), day: '2026-09-29T00:00:00Z' }])
    )
    expect(result.isError).toBe(false)
    expect(sent).toHaveLength(2)
    const { reply } = readV2(result)
    expect(reply).toMatchObject({
      tool: TRADE_WALLET_RECORD_TOOL,
      // The page before this one is a next read up to next_to_day; no day cut leaves the page whole.
      next: [{ tool: TRADE_WALLET_RECORD_TOOL, arguments: { wallet: WALLET, to_day: '2026-09-29' } }],
      page: { truncated: false, cursor: null },
      body: {
        rows: [{ cell: 'all', round_trips_judged: 47, round_trips_won: 20 }, { cell: 'early_fast' }],
        sections: [{ name: 'round_trips', rows: [{ day: '2026-09-30', token: PONS, kind: 'round_trip', judged: true }, { kind: 'bag_sale' }] }],
        detail: { wallet: WALLET, rule: WALLET_RECORD_RULE },
      },
    })
  })

  it('never answers zero for a read that failed', async () => {
    const result = await handleTradeWalletRecord(
      { network: 'robinhood', wallet: WALLET },
      { graphQuery: async () => ({ isError: true, content: [{ type: 'text', text: 'query_timeout' }] }) as never, describeFailure: String }
    )
    expect(result.isError).toBe(true)
    expect(readV2(result).error?.fix).toContain('not "no trades"')
  })
})
