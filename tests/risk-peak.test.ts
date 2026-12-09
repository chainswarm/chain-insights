import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { AddressCardDocument } from '../src/mcp/address-card.js'
import { rowRisk } from '../src/mcp/address-risk.js'
import { riskDayOf, riskPeakOf } from '../src/mcp/risk-word.js'
import { screenOf } from '../src/mcp/transaction-risk.js'
import { repoRoot } from './dex-registry.js'

// The peak: on a graph fed from risk peaks, the node's risk_level and
// risk_score are the highest risk ever seen, risk_peak_day the day that set
// it, and risk_current_* the newest window beside it. A graph not fed from
// peaks carries no risk_peak_day, and the answer stays the one it was.

const card = JSON.parse(
  readFileSync(join(repoRoot, 'registry', 'address-card.json'), 'utf8')
) as AddressCardDocument
const words = card.words

const peakRow = (current: Record<string, unknown>) => ({
  risk_level: 'HIGH',
  risk_score: 0.92,
  risk_peak_day: '2024-05-14',
  ...current,
})

type Case = {
  name: string
  row: Record<string, unknown>
  reading: string | null
  word: string
  plain: string | null
}

const cases: Case[] = [
  {
    name: 'a peak with a lower current reading: the peak is the word, the current is context',
    row: peakRow({ risk_current_level: 'LOW', risk_current_score: 0.08, risk_current_day: '2026-12-08' }),
    reading: 'highest risk ever seen: HIGH (0.92), on 2024-05-14; current: LOW (0.08) as of 2026-12-08',
    word: 'high',
    plain: 'The highest risk the risk model ever gave this address is high; a risk once seen does not fade.',
  },
  {
    name: 'the peak is the current reading',
    row: peakRow({
      risk_peak_day: '2026-12-08',
      risk_current_level: 'HIGH',
      risk_current_score: 0.92,
      risk_current_day: '2026-12-08',
    }),
    reading: 'highest risk ever seen: HIGH (0.92), on 2026-12-08; current: HIGH (0.92) as of 2026-12-08',
    word: 'high',
    plain: 'The highest risk the risk model ever gave this address is high; a risk once seen does not fade.',
  },
  {
    name: 'a peak whose newest window did not score the address: current is not scored, the word stays the peak',
    row: peakRow({ risk_current_level: 'UNSCORED', risk_current_day: '2026-12-08' }),
    reading: 'highest risk ever seen: HIGH (0.92), on 2024-05-14; current: not scored as of 2026-12-08',
    word: 'high',
    plain: 'The highest risk the risk model ever gave this address is high; a risk once seen does not fade.',
  },
  {
    name: 'a peak with no current reading on the node: no current part, no day made up',
    row: peakRow({}),
    reading: 'highest risk ever seen: HIGH (0.92), on 2024-05-14',
    word: 'high',
    plain: 'The highest risk the risk model ever gave this address is high; a risk once seen does not fade.',
  },
  {
    name: 'a current reading with no day: no "as of"',
    row: peakRow({ risk_current_level: 'MEDIUM', risk_current_score: 0.5 }),
    reading: 'highest risk ever seen: HIGH (0.92), on 2024-05-14; current: MEDIUM (0.50)',
    word: 'high',
    plain: 'The highest risk the risk model ever gave this address is high; a risk once seen does not fade.',
  },
  {
    name: 'no peak day (a graph not fed from peaks): the answer of before',
    row: { risk_level: 'HIGH', risk_score: 0.92 },
    reading: null,
    word: 'high',
    plain: 'The risk model scores this address high.',
  },
  {
    name: 'a peak day that is no day: no peak, no day made up',
    row: { risk_level: 'HIGH', risk_score: 0.92, risk_peak_day: 'yesterday' },
    reading: null,
    word: 'high',
    plain: 'The risk model scores this address high.',
  },
  {
    name: 'unscored: a peak day with no model level is no peak',
    row: { risk_peak_day: '2024-05-14' },
    reading: null,
    word: 'unscored',
    plain: null,
  },
]

describe('the risk peak', () => {
  for (const c of cases) {
    it(c.name, () => {
      const risk = rowRisk(c.row, words)
      expect(risk.word).toBe(c.word)
      expect(risk.reading ?? null).toBe(c.reading)
      expect(riskPeakOf(c.row)?.reading ?? null).toBe(c.reading)
      const model = risk.reasons.find((reason) => reason.question === 'model')
      expect(model?.plain ?? null).toBe(c.plain)
      if (c.reading === null) {
        expect(risk).not.toHaveProperty('peak_day')
        expect(risk).not.toHaveProperty('current')
      }
    })
  }

  it('carries the peak day and the current reading as values', () => {
    const risk = rowRisk(
      peakRow({ risk_current_level: 'low', risk_current_score: '0.08', risk_current_day: '2026-12-08' }),
      words
    )
    expect(risk.score).toBe(0.92)
    expect(risk.peak_day).toBe('2024-05-14')
    expect(risk.current).toEqual({ level: 'low', score: 0.08, day: '2026-12-08' })
  })

  it('a label above the peak keeps the label word, and the reading stays beside it', () => {
    const risk = rowRisk(
      peakRow({ evidence: ['scam'], risk_current_level: 'LOW', risk_current_score: 0.08, risk_current_day: '2026-12-08' }),
      words
    )
    expect(risk.word).toBe('critical')
    expect(risk.set_by).toBe('rules')
    expect(risk.reading).toBe(
      'highest risk ever seen: HIGH (0.92), on 2024-05-14; current: LOW (0.08) as of 2026-12-08'
    )
  })

  it('a transaction screen carries the reading only when the node has a peak', () => {
    const row = { node_labels: ['Address', 'Account'], ...peakRow({ risk_current_level: 'LOW', risk_current_score: 0.08, risk_current_day: '2026-12-08' }) }
    expect(screenOf(row, words).model_reading).toBe(
      'highest risk ever seen: HIGH (0.92), on 2024-05-14; current: LOW (0.08) as of 2026-12-08'
    )
    expect(screenOf({ node_labels: ['Address', 'Account'], risk_level: 'HIGH', risk_score: 0.92 }, words)).not.toHaveProperty(
      'model_reading'
    )
  })

  it('reads a day as YYYY-MM-DD only', () => {
    expect(riskDayOf('2024-05-14')).toBe('2024-05-14')
    expect(riskDayOf('2024-05-14T00:00:00Z')).toBe('2024-05-14')
    expect(riskDayOf('2024-02-30')).toBeNull()
    expect(riskDayOf('20240514')).toBeNull()
    expect(riskDayOf(1715644800000)).toBeNull()
    expect(riskDayOf(null)).toBeNull()
  })
})
