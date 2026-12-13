import { describe, expect, it } from 'vitest'

import { freeTierSpentText, freeTierStatusLine } from '../src/mcp/usage-status.js'

describe('freeTierSpentText', () => {
  const spent = {
    access_mode: 'public_free',
    identifier_kind: 'ip',
    daily_units_used: 5000,
    daily_units_limit: 5000,
    remaining_units: 0,
    reset_at: '2026-10-24T00:00:00Z',
    paid_available: true,
  }

  it('names the spent free tier, its units and the reset time, before any wallet step', () => {
    const text = freeTierSpentText(spent)
    expect(text).toContain('The free tier for today is used up')
    expect(text).toContain('5,000 of 5,000 free units')
    expect(text).toContain('resets at 2026-10-24 00:00 UTC')
    expect(text).not.toContain('wallet')
  })

  it('distinguishes an empty pool from missing or malformed counts', () => {
    const tier = { global_full: 'units', global_units_remaining: 0 }
    const line = freeTierStatusLine({ ...spent, free_tier: tier })
    expect(line).toContain('0 units left in the shared pool')
    expect(line).toContain('2026-10-24 00:00 UTC')
    expect(freeTierStatusLine({ free_tier: { global_units_remaining: -1 } })).toBeUndefined()
    expect(freeTierStatusLine({ free_tier: { ramp_day: 4, ramp_days: 7 } })).toBeUndefined()
  })

  it.each([
    ['units', 'shared daily pool resets at 2026-10-24 00:00 UTC'],
    ['calls', 'Retry in a minute'],
    ['slots', 'Retry when a query finishes'],
  ])('explains shared %s limits even with personal units left', (limit, message) => {
    const usage = { ...spent, remaining_units: 1250, free_tier: { global_full: limit } }
    expect(freeTierSpentText(usage)).toContain(message)
  })

  it.each([
    ['units left', { ...spent, remaining_units: 120 }],
    ['a paid caller', { ...spent, access_mode: 'paid' }],
    ['no usage object', undefined],
    ['a primitive backend', { mode: 'primitive_graph_backend', quota_enforced: false }],
  ])('is silent for %s', (_name, usage) => {
    expect(freeTierSpentText(usage)).toBeUndefined()
  })
})
