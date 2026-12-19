// A reply "from the future": a later graph server sends a word, a key or a
// class this release does not know. Every such reply stays valid: the word
// becomes `unknown` and is kept in `server_word`, the key passes through.
import { describe, expect, it } from 'vitest'
import {
  MEANINGS,
  readErrorClass,
  readGraphFacts,
  readMeaning,
  readServerColumn,
} from '../src/mcp/result/core.js'
import { RISK_VALUES, readRiskWord } from '../src/mcp/result/bodies.js'
import { errorFromServer } from '../src/mcp/result/errors.js'
import { checkReply } from '../src/mcp/result/tools.js'
import { coreOf, madeUpAddress, pageOf, sampleErrorReply, sampleReply, type Json } from './helpers/result-samples.js'

describe('server values are read tolerantly', () => {
  it('reads each known meaning as itself, and any other word as unknown with the server word', () => {
    for (const meaning of MEANINGS) expect(readMeaning(meaning)).toEqual({ meaning })
    expect(readMeaning('percent')).toEqual({ meaning: 'unknown', server_word: 'percent' })
    expect(readMeaning('Address')).toEqual({ meaning: 'unknown', server_word: 'Address' })
    expect(readMeaning(undefined)).toEqual({ meaning: 'unknown' })
    expect(readMeaning(7)).toEqual({ meaning: 'unknown' })
  })

  it('reads an error class the same way', () => {
    for (const known of ['refused', 'killed', 'capacity', 'failed'] as const) expect(readErrorClass(known)).toEqual({ class: known })
    expect(readErrorClass('throttled')).toEqual({ class: 'unknown', server_word: 'throttled' })
    expect(readErrorClass(null)).toEqual({ class: 'unknown' })
  })

  it('reads a risk word the same way', () => {
    for (const value of RISK_VALUES) expect(readRiskWord(value)).toEqual({ value })
    expect(readRiskWord('severe')).toEqual({ value: 'unknown', server_word: 'severe' })
    expect(readRiskWord('')).toEqual({ value: 'unknown' })
  })

  it('reads a server column with a new key and a new meaning', () => {
    expect(readServerColumn({ name: 'x', meaning: 'percent', unit: '%' })).toEqual({
      name: 'x',
      meaning: 'unknown',
      server_word: 'percent',
      source: 'server',
      unit: '%',
    })
    // A server key that clashes with a key cia sets never overrides it.
    expect(readServerColumn({ name: 'y', meaning: 'address', source: 'cia' })).toEqual({
      name: 'y',
      meaning: 'address',
      source: 'server',
    })
    expect(readServerColumn({ meaning: 'count' })).toBeNull()
  })

  it('keeps a new facts key and a new query key', () => {
    const facts = readGraphFacts({
      query: { results: [{ a: 1 }], count: 1, truncated: false, sampling: 'none' },
      lineage: { source: 'next' },
    })
    expect(facts.lineage).toEqual({ source: 'next' })
    expect(facts.query?.sampling).toBe('none')
    expect(facts.query?.results).toEqual([{ a: 1 }])
    expect(readGraphFacts(undefined)).toEqual({})
    expect(readGraphFacts({ query: 'not an object' }).query).toBeUndefined()
    expect(readGraphFacts({ queries: [{ id: 'a' }, 'not an object'] }).queries).toEqual([{ id: 'a' }])
  })

  it('builds a valid reply from a server reply from the future: output_invalid=0', () => {
    const column = readServerColumn({ name: 'share', meaning: 'percent', unit: '%' })
    const facts = readGraphFacts({
      query: { results: [{ share: 0.4 }], count: 1, columns: [{ name: 'share', meaning: 'percent', unit: '%' }] },
      lineage: { source: 'next' },
    })
    const graphReply = coreOf('graph_query', {
      page: pageOf(1),
      body: {
        columns: [column],
        columns_source: 'server',
        rows: facts.query?.results ?? [],
        usage: { billed_units: 1, billed_by: null, elapsed_ms: null },
      },
    })

    const refusal = errorFromServer({ code: 'graph_busy', class: 'throttled', rule: 'queue', fix: 'Wait.', example: '' })
    const refusedReply = sampleErrorReply('graph_query', refusal as unknown as Json)

    const risk = readRiskWord('severe')
    const riskReply = coreOf('aml_address_risk', {
      body: {
        subject: { kind: 'address', id: madeUpAddress(9) },
        word: { scale: 'risk', set_by: 'rules', ...risk },
        reasons: [],
        exposure: null,
        detail: { a_key_from_the_future: true },
      },
    })

    const batch = sampleReply('graph_query_batch')
    const members = ((batch.body as Json).members as Json[]).map((member) => ({
      ...member,
      columns: [readServerColumn({ name: 'behind_money', meaning: 'blocks_behind', scale: 'log' })],
    }))
    const batchReply = { ...batch, body: { members } }

    const replies: Array<[Parameters<typeof checkReply>[0], Json]> = [
      ['graph_query', graphReply],
      ['graph_query', refusedReply],
      ['aml_address_risk', riskReply],
      ['graph_query_batch', batchReply],
    ]
    const invalid = replies.filter(([tool, reply]) => !checkReply(tool, reply).ok)
    console.log(`output_invalid=${invalid.length}`)
    expect(invalid).toEqual([])
    expect(refusal).toMatchObject({ code: 'graph_busy', class: 'unknown', server_word: 'throttled' })
    expect(((graphReply.body as Json).columns as Json[])[0]).toMatchObject({ meaning: 'unknown', server_word: 'percent', unit: '%' })
  })
})
