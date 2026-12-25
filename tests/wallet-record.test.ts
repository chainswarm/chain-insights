import { describe, expect, it } from 'vitest'
import {
  LIMIT_MAX,
  TRADE_WALLET_RECORD_DESCRIPTION,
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
import { checkReply } from '../src/mcp/result/tools.js'
import { formatToolReply } from '../src/mcp/print-result.js'
import { readV2 } from './helpers/v2-reply.js'

const COLDKEY = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY'
const EVM_WALLET = '0x190c049439f4b3a7abe7c09891a9b6f0809477e0'
const args = { network: 'bittensor', wallet: COLDKEY }

/** One member of a graph_query_batch answer: its rows and the server's hint, or its error. */
function memberOf(id: string, rows: Array<Record<string, unknown>>, hint: string | null = null) {
  return { id, ok: true, results: rows, ...(hint === null ? {} : { hint }) }
}

function batchOf(members: unknown[]) {
  return { isError: false, structuredContent: { facts: { queries: members } } }
}

/** The day the tests run on: round trips are listed from 2025-11-20 on (400 days before). */
const NOW = () => new Date('2026-12-25T10:00:00Z')

const recordRow = (cell: string, judged: number, won: number) => ({
  cell,
  round_trips_judged: judged,
  round_trips_won: won,
  realized_native: 4.25,
  realized_usd: 1530.5,
  income_native: 0.75,
  tokens: 3,
  open_cost_native: 2,
  open_cost_usd: 720,
  through_day: '2026-12-23',
})

const tripRow = (day: string, kind = 'round_trip') => ({
  day,
  asset_contract: 'alpha:90@8618670',
  row_kind: kind,
  position_kind: 'long',
  ended: 'closed',
  cost_native: 10,
  cost_usd: 3600,
  proceeds_native: 11.5,
  proceeds_usd: 4140,
  realized_native: 1.5,
  realized_usd: 540,
  income_native: 0,
  judged: 1,
  handed_in_units: false,
  spent_units: false,
  cell: 'live_fast',
  buys: 2,
  sells: 1,
  tx_key: 80155717402630,
  opened_tx_key: 80155700000000,
})

function depsWith(
  sent: string[],
  trips: Array<Record<string, unknown>>,
  record: Array<Record<string, unknown>> = [recordRow('all', 7, 5), recordRow('live_fast', 4, 3)],
  hint: string | null = null
): WalletRecordDependencies {
  return {
    graphQueryBatch: async ({ queries }) => {
      sent.push(...queries.map((query) => query.query))
      return batchOf(queries.map(({ id, query }) => memberOf(id, query.includes('TraderRecord') ? record : trips, hint))) as never
    },
    describeFailure: (err) => String(err),
    now: NOW,
  }
}

describe('wallet record: the input', () => {
  it('takes a Bittensor coldkey exactly as written and refuses every other network, key, day range and limit', () => {
    expect(checkWalletRecordArgs({ ...args, limit: '40' }, '2026-12-25')).toEqual({
      input: { network: 'bittensor', book: 'native', wallet: COLDKEY, fromDay: null, toDay: null, limit: 40, firstListedDay: '2025-11-20' },
    })
    // The schema's own input error lists the allowed value; no text says a network is not supported.
    const robinhood = checkWalletRecordArgs({ network: 'robinhood', wallet: EVM_WALLET })
    expect(robinhood).toEqual({ error: expect.stringMatching(/^invalid_network: .*"bittensor"/) })
    expect(JSON.stringify(robinhood)).not.toMatch(/not supported|unsupported|not served|missing/i)
    for (const wallet of [COLDKEY.slice(0, 47), COLDKEY.toLowerCase(), EVM_WALLET, `${COLDKEY.slice(0, 47)}0`]) {
      expect(checkWalletRecordArgs({ ...args, wallet }), wallet).toEqual({ error: expect.stringMatching(/^invalid_wallet: /) })
    }
    expect(checkWalletRecordArgs({ ...args, wallet: COLDKEY.slice(0, 47) })).toEqual({ error: expect.stringMatching(/48 characters/) })
    expect(checkWalletRecordArgs({ ...args, from_day: '2026-02-30' })).toHaveProperty('error')
    expect(checkWalletRecordArgs({ ...args, from_day: '2026-08-01', to_day: '2026-07-01' })).toHaveProperty('error')
    expect(checkWalletRecordArgs({ ...args, limit: LIMIT_MAX + 1 })).toHaveProperty('error')
    expect(TRADE_WALLET_RECORD_DESCRIPTION).not.toMatch(/not supported|unsupported|not served|missing|robinhood|0x/i)
    // A round trip on a bag is never judged nor won; a withdrawn cost is no proof the result moved to another wallet.
    for (const text of [TRADE_WALLET_RECORD_DESCRIPTION, WALLET_RECORD_RULE]) {
      expect(text).toContain('A round trip with began_on_bag true counts neither as judged nor as won, whatever its judged field says.')
      expect(text).toContain('holds part of its result outside this record: a transfer to another key, or liquidity added')
      expect(text).not.toContain('moved its result to another wallet')
    }
  })
})

describe('wallet record: the reads', () => {
  it('names the coldkey in both reads, TAO before USD, and the day range only when given', () => {
    const record = recordQuery(COLDKEY, 'native')
    expect(record).toContain(`(t:TraderRecord {wallet_address: "${COLDKEY}"})`)
    expect(record.indexOf('t.realized_native AS realized_native')).toBeLessThan(record.indexOf('t.realized_usd AS realized_usd'))
    expect(record).toContain('t.income_native AS income_native')
    const trips = roundTripsQuery(COLDKEY, 'native', '2026-07-01', '2026-07-31', 5)
    expect(trips).toContain(`{wallet_address: "${COLDKEY}", from_day: "2026-07-01", to_day: "2026-07-31"}`)
    for (const property of ['cost_native', 'proceeds_native', 'realized_native', 'income_native', 'position_kind', 'handed_in_units', 'spent_units']) {
      expect(trips, property).toContain(`t.${property} AS ${property}`)
    }
    expect(trips).toMatch(/LIMIT 5$/)
    // The EVM book reads the USD properties only: the server refuses a TAO property on a 0x wallet.
    expect(recordQuery(EVM_WALLET, 'usd')).not.toContain('_native')
    expect(() => recordQuery('5" OR 1=1', 'native')).toThrow()
  })

  it('names the next read of a full page, never loses a cut day, and stops at the range asked', () => {
    const page = (days: string[]) => days.map((day) => ({ day })) as RoundTripRow[]
    const open = { fromDay: null, toDay: null }
    expect(nextPage(page(['2026-09-30', '2026-09-28']), 2, open)).toEqual({ nextToDay: '2026-09-28', dayCut: null, dayFull: null })
    expect(nextPage(page(['2026-09-30', '2026-09-28']), 3, open)).toEqual({ nextToDay: null, dayCut: null, dayFull: null })
    const oneDay = page(['2026-09-01', '2026-09-01'])
    expect(nextPage(oneDay, 2, open)).toEqual({ nextToDay: '2026-08-31', dayCut: '2026-09-01', dayFull: null })
    // A range that ends on the cut day has no day before it to read.
    expect(nextPage(oneDay, 2, { fromDay: '2026-09-01', toDay: null })).toEqual({ nextToDay: null, dayCut: '2026-09-01', dayFull: null })
    // The read of the cut day itself, full at the most a read gives: no read repeats it, and the day is named.
    const full = page(new Array<string>(LIMIT_MAX).fill('2026-09-01'))
    expect(nextPage(full, LIMIT_MAX, { fromDay: '2026-09-01', toDay: '2026-09-01' })).toEqual({ nextToDay: null, dayCut: null, dayFull: '2026-09-01' })
    // The page is judged on the rows the server sent: one row dropped does not make a full page the last.
    expect(nextPage(page(['2026-09-30', '2026-09-28']), 3, open, 3)).toEqual({ nextToDay: '2026-09-28', dayCut: null, dayFull: null })
    // No next read reaches before the first listed day: it would be a paid read of nothing.
    expect(nextPage(page(['2025-11-20', '2025-11-20']), 2, { ...open, firstListedDay: '2025-11-20' })).toEqual({
      nextToDay: null,
      dayCut: '2025-11-20',
      dayFull: null,
    })
  })
})

describe('wallet record: the tool', () => {
  it('reads what realized leaves out: the open result, the withdrawn cost and the round trips on a bag, null as null and absent as nothing', async () => {
    const all = { ...recordRow('all', 7, 5), open_realized_native: -3.5, withdrawn_cost_native: 12.25, round_trips_on_bag: 2 }
    const trip = { ...tripRow('2026-09-30'), withdrawn: 1, sold_by_chain: 0, began_on_bag: null, unpriced: 1 }
    const present = await handleTradeWalletRecord(args, depsWith([], [trip], [all]))
    expect(checkReply(TRADE_WALLET_RECORD_TOOL, present.structuredContent)).toEqual({ ok: true })
    const { body, detail } = readV2<{ note: string | null }, { rows: Array<Record<string, unknown>>; sections: Array<{ rows: Array<Record<string, unknown>> }> }>(present)
    expect(body.rows[0]).toMatchObject({ open_realized_native: -3.5, withdrawn_cost_native: 12.25, round_trips_on_bag: 2 })
    expect(body.sections[0]!.rows[0]).toMatchObject({ withdrawn: true, sold_by_chain: false, began_on_bag: null, unpriced: true })
    expect(detail.note).toBe(
      'realized counts closed round trips only: positions still open hold a result of -3.500000000 TAO, and units that cost 12.250000000 TAO left without a sale. The record counts through 2026-12-23.'
    )
    // TAO under 1,000 rao is never printed as 1e-7.
    const tiny = await handleTradeWalletRecord(args, depsWith([], [trip], [{ ...all, open_realized_native: 1e-7, withdrawn_cost_native: null }]))
    expect(readV2<{ note: string | null }>(tiny).detail.note).toContain('a result of 0.000000100 TAO.')
    expect(formatToolReply(present).text).toContain(`Note: ${detail.note}`)
    // Null stays null, never 0, and says nothing; a row of an older server without the fields does not fail.
    const nulls = await handleTradeWalletRecord(args, depsWith([], [tripRow('2026-09-30')], [{ ...all, open_realized_native: null, withdrawn_cost_native: 0, round_trips_on_bag: null }]))
    expect(readV2<{ note: string | null }, { rows: Array<Record<string, unknown>> }>(nulls).body.rows[0]).toMatchObject({ open_realized_native: null, round_trips_on_bag: null })
    expect(readV2<{ note: string | null }>(nulls).detail.note).toBe('The record counts through 2026-12-23.')
    const absent = await handleTradeWalletRecord(args, depsWith([], [tripRow('2026-09-30')], [recordRow('all', 7, 5)]))
    expect(absent.isError).toBe(false)
    expect(readV2<{ note: string | null }, { rows: Array<Record<string, unknown>> }>(absent).body.rows[0]).toMatchObject({ withdrawn_cost_native: null })
    expect(formatToolReply(absent).text).not.toContain('Note: realized')
    const { through_day: _through, ...noDay } = recordRow('all', 7, 5)
    const undated = await handleTradeWalletRecord(args, depsWith([], [tripRow('2026-09-30')], [noDay]))
    expect(readV2<{ note: string | null }>(undated).detail.note).toBeNull()
    // Only the part that holds a number is said.
    const open = await handleTradeWalletRecord(args, depsWith([], [], [{ ...all, withdrawn_cost_native: null }]))
    expect(readV2<{ note: string | null }>(open).detail.note).toBe(
      'realized counts closed round trips only: positions still open hold a result of -3.500000000 TAO. The record counts through 2026-12-23.'
    )
  })

  it('answers the record in TAO with USD beside, the subnet of each round trip, and the next page', async () => {
    const sent: string[] = []
    const result = await handleTradeWalletRecord(
      { ...args, limit: 2 },
      depsWith(sent, [tripRow('2026-09-30'), { ...tripRow('2026-09-29', 'bag_sale'), day: '2026-09-29T00:00:00Z', handed_in_units: 1, judged: 0 }])
    )
    expect(result.isError).toBe(false)
    expect(sent).toHaveLength(2)
    expect(readV2(result).reply.page).toMatchObject({ returned: 2 })
    expect(formatToolReply(result).text).toContain('Rows: 2 of more')
    expect(checkReply(TRADE_WALLET_RECORD_TOOL, result.structuredContent)).toEqual({ ok: true })
    const { reply } = readV2(result)
    expect(reply).toMatchObject({
      tool: TRADE_WALLET_RECORD_TOOL,
      network: 'bittensor',
      // A full page is cut: its next read is the same tool up to next_to_day.
      next: [{ tool: TRADE_WALLET_RECORD_TOOL, arguments: { network: 'bittensor', wallet: COLDKEY, limit: 2, to_day: '2026-09-29' } }],
      page: { truncated: true, cursor: null },
      body: {
        rows: [{ cell: 'all', round_trips_judged: 7, round_trips_won: 5, realized_native: 4.25, realized_usd: 1530.5, income_native: 0.75 }, { cell: 'live_fast' }],
        sections: [
          {
            name: 'round_trips',
            rows: [
              { day: '2026-09-30', token: 'alpha:90@8618670', subnet: 90, registered_height: 8618670, cost_native: 10, cost_usd: 3600, position_kind: 'long', judged: true },
              { kind: 'bag_sale', handed_in_units: true, judged: false },
            ],
          },
        ],
        detail: { wallet: COLDKEY, unit: 'TAO' },
      },
    })
    const row = (reply.body as { rows: Array<Record<string, unknown>> }).rows[0]!
    expect(Object.keys(row).indexOf('realized_native')).toBeLessThan(Object.keys(row).indexOf('realized_usd'))
    // A network the tool does not take gets the input error, and no read is sent.
    const refused = await handleTradeWalletRecord({ network: 'robinhood', wallet: EVM_WALLET }, depsWith(sent, []))
    expect(refused.isError).toBe(true)
    expect(readV2(refused).error).toMatchObject({ code: 'invalid_network' })
    expect(sent).toHaveLength(2)
  })

  it('says plainly when the record holds nothing, with the day the server names, and names the rest of a cut day', async () => {
    // The sentence the server sends beside an empty TraderRoundTrip read, word for word.
    const hint =
      'The trading record is folded through 2026-12-23 and holds no TraderRoundTrip row for this coldkey. No row is no proof that it never traded: a position still open and alpha it never sold write no round trip. Its single trades are the SubnetTrade read'
    const empty = await handleTradeWalletRecord(args, depsWith([], [], [], hint))
    expect(empty.isError).toBe(false)
    const emptyHint = String(readV2(empty).reply.hint)
    expect(emptyHint).toMatch(/^The record holds no round trip of this coldkey; it counts through 2026-12-23\. /)
    expect(emptyHint).toContain('no proof')
    expect(emptyHint).toMatch(/The single trades of the coldkey are listed by trade_bittensor_wallet_trades\./)
    expect(emptyHint).not.toContain('SubnetTrade read')
    // The terminal prints the hint: an empty record never reads as a bare "none".
    expect(formatToolReply(empty).text).toContain(`Hint: ${emptyHint}`)
    const none = await handleTradeWalletRecord(args, depsWith([], [], []))
    expect(String(readV2(none).reply.hint)).toMatch(/^The record holds no round trip of this coldkey\. /)
    expect(String(readV2(none).reply.hint)).toContain('trade_bittensor_wallet_trades')
    const ranged = await handleTradeWalletRecord({ ...args, from_day: '2026-07-01', to_day: '2026-07-31' }, depsWith([], []))
    expect(String(readV2(ranged).reply.hint)).toMatch(/^No round trip of this coldkey falls from 2026-07-01 to 2026-07-31; the record counts through 2026-12-23\./)
    const day = '2026-09-01'
    const full = await handleTradeWalletRecord(
      { ...args, from_day: day, to_day: day, limit: LIMIT_MAX },
      depsWith([], new Array(LIMIT_MAX).fill(tripRow(day)))
    )
    expect(readV2(full).reply).toMatchObject({ next: [], page: { truncated: true } })
    // The server sends no extra row at LIMIT 100: a day of exactly 100 may hold more, never "holds more".
    expect(String(readV2(full).reply.hint)).toMatch(/^Day 2026-09-01 may hold more round trips than one page of 100/)
    expect(formatToolReply(full).text).toContain('Hint: Day 2026-09-01 may hold more')
  })

  it('never reads "not listed" or "not counted yet" as "no trades": the 400 listed days and the day the record counts through', async () => {
    const sent: string[] = []
    // A range that ends before the first listed day is refused before any paid read.
    const old = await handleTradeWalletRecord({ ...args, from_day: '2025-03-01', to_day: '2025-03-31' }, depsWith(sent, [tripRow('2025-03-10')]))
    expect(old.isError).toBe(true)
    expect(readV2(old).error).toMatchObject({ code: 'invalid_argument', rule: 'to_day' })
    expect(readV2(old).error?.fix).toContain('from 2025-11-20')
    expect(sent).toEqual([])
    // A range after the day the record counts through: the record has rows, no round trip falls there, and that is no proof.
    const late = [{ ...recordRow('all', 7, 5), through_day: '2025-03-14' }]
    const ahead = await handleTradeWalletRecord({ ...args, from_day: '2026-07-01', to_day: '2026-07-31' }, depsWith([], [], late))
    const aheadHint = String(readV2(ahead).reply.hint)
    expect(aheadHint).toContain('the record counts through 2025-03-14')
    expect(aheadHint).toContain('no proof')
    expect(aheadHint).toContain('trade_bittensor_wallet_trades')
    expect(readV2<{ note: string | null }>(ahead).detail.note).toBe('The record counts through 2025-03-14.')
    // The last page of an open read says the round trips are listed from the first listed day only.
    const open = await handleTradeWalletRecord(args, depsWith([], [tripRow('2026-09-30')]))
    expect(String(readV2(open).reply.hint)).toContain("Round trips are listed for the last 400 days, from 2025-11-20 on; the record's totals count every day it holds.")
    expect(readV2<{ rule: string }>(open).detail.rule).toContain('every listed round trip is read')
    const inside = await handleTradeWalletRecord({ ...args, from_day: '2026-09-01' }, depsWith([], [tripRow('2026-09-30')]))
    expect(String(readV2(inside).reply.hint)).not.toContain('Round trips are listed')
  })

  it('sends one batch of two members, keeps a paid member when the other fails, and reads an old server like one that serves no record', async () => {
    const calls: Array<Array<{ id: string; query: string }>> = []
    const withMembers = (members: (queries: Array<{ id: string; query: string }>) => unknown[]): WalletRecordDependencies => ({
      graphQueryBatch: async ({ queries }) => {
        calls.push(queries)
        return batchOf(members(queries)) as never
      },
      describeFailure: String,
      now: NOW,
    })
    const timeout = (id: string) => ({ id, ok: false, error: 'query_timeout: the read ran past its time', error_detail: { code: 'query_timeout', class: 'capacity' } })
    const tripsFailed = await handleTradeWalletRecord(
      args,
      withMembers((queries) => queries.map(({ id }) => (id === 'record' ? memberOf(id, [recordRow('all', 7, 5)]) : timeout(id))))
    )
    expect(calls).toHaveLength(1)
    expect(calls[0]!.map((query) => query.id)).toEqual(['record', 'round_trips'])
    expect(tripsFailed.isError).toBe(false)
    const kept = readV2<unknown, { rows: Array<Record<string, unknown>> }>(tripsFailed)
    expect(kept.body.rows[0]).toMatchObject({ cell: 'all', round_trips_judged: 7 })
    expect(kept.reply.not_read).toEqual([expect.objectContaining({ part: 'round_trips', code: 'query_timeout' })])
    expect(String(kept.reply.hint)).not.toMatch(/holds no round trip|No round trip/)
    const recordFailed = await handleTradeWalletRecord(
      args,
      withMembers((queries) => queries.map(({ id }) => (id === 'record' ? timeout(id) : memberOf(id, [tripRow('2026-09-30')]))))
    )
    expect(recordFailed.isError).toBe(false)
    expect(readV2(recordFailed).reply.not_read).toEqual([expect.objectContaining({ part: 'record', code: 'query_timeout' })])
    // Both failed: no answer, never zero.
    const both = await handleTradeWalletRecord(args, withMembers((queries) => queries.map(({ id }) => timeout(id))))
    expect(both.isError).toBe(true)
    expect(readV2(both).error?.fix).toContain('not "no trades"')
    // A server before the record answers facts_no_anchor for a coldkey: told as a server that serves no record.
    const noAnchor = (id: string) => ({ id, ok: false, error: 'facts_no_anchor: anchor the read on 0x and 40 hex digits', error_detail: { code: 'facts_no_anchor', class: 'refused' } })
    const oldServer = await handleTradeWalletRecord(args, withMembers((queries) => queries.map(({ id }) => noAnchor(id))))
    expect(oldServer.isError).toBe(true)
    expect(readV2(oldServer).error).toMatchObject({ code: 'facts_not_served' })
    expect(readV2(oldServer).error?.fix).toContain('trade_bittensor_wallet_trades')
    expect(readV2(oldServer).error?.fix).not.toMatch(/0x|account key/)
  })

  it('never answers zero for a read that failed, and names a record the server does not hold yet in true words', async () => {
    const failed = async (answer: unknown) => {
      const result = await handleTradeWalletRecord(args, { graphQueryBatch: async () => answer as never, describeFailure: String, now: NOW })
      expect(result.isError).toBe(true)
      return readV2(result).error!
    }
    const notServed = await failed({
      isError: true,
      structuredContent: { error_detail: { code: 'facts_not_served', class: 'refused', fix: 'Read the SubnetTrade read meanwhile.' } },
      content: [{ type: 'text', text: 'facts_not_served: the trading record of Bittensor coldkeys holds no folded day yet' }],
    })
    expect(notServed.code).toBe('facts_not_served')
    expect(notServed.fix).toMatch(/no trading record of Bittensor coldkeys to read yet/)
    expect(notServed.fix).toContain('not "no trades"')
    expect(notServed.fix).toContain('trade_bittensor_wallet_trades')
    expect(notServed.fix).not.toMatch(/try again|not supported/i)
    const timeout = await failed({ isError: true, content: [{ type: 'text', text: 'query_timeout' }] })
    expect(timeout.fix).toContain('not "no trades"')
    // An error with no code is not told that the server lacks the read, nor to wait.
    const uncoded = await failed({ isError: true, content: [{ type: 'text', text: 'Something broke on the server.' }] })
    expect(uncoded.fix).not.toMatch(/to read yet|does not serve|try again/i)
    expect(uncoded.fix).toContain('not "no trades"')
    const down = await handleTradeWalletRecord(args, {
      now: NOW,
      graphQueryBatch: async () => {
        throw new Error('fetch failed: ECONNREFUSED')
      },
      describeFailure: (err) => (err as Error).message,
    })
    expect(readV2(down).error?.fix).toMatch(/try again later\.$/i)
  })
})
