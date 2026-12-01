import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  DEFAULT_MIN,
  compareCase,
  dataProblem,
  resultLine,
  rowsLine,
  valuesOf,
} from '../scripts/risk-golden-compare.mjs'
import { repoRoot } from './dex-registry.js'

// The pure part of scripts/risk-golden.mjs: answers written here in the shape
// the risk tools return, no read and no network.

const FOUNDER = '0xd8ab093fd32dee6566e300e62fbb200014f589e6'

const addressAnswer = {
  kind: 'account',
  risk: {
    word: 'high',
    set_by: 'both',
    rules_word: 'high',
    model_word: 'low',
    score: 0.12,
    reasons: [{ word: 'scam' }, { word: 'pattern' }, { word: 'model' }],
  },
}

const tokenAnswer = {
  asked_as: 'token',
  risk: {
    word: 'critical',
    set_by: 'rules',
    raised_by: 'founder',
    own: { rules_word: 'none', model_word: 'not_scored', score: null, reasons: [{ word: 'launchpad' }] },
  },
  founder: { address: FOUNDER },
  factory: { name: 'Virtuals Protocol' },
  pools_found: 3,
  pools: [{ is_manager: false, providers: 2 }],
}

const PONS = '0x39dbed3a2bd333467115de45665cc57f813c4571'

/** An trade_volume_origin answer, in the shape the tool returns. */
const volumeAnswer = {
  token: PONS,
  resolution: { resolved_by: 'verified', stopped: null },
  window: { from_utc: '2026-10-31T00:00:00Z', to_utc: '2026-11-29T23:59:59Z' },
  totals: { swaps: 1_478_380, wallets: 36_472, net_usd: -5_633_676 },
  concentration: { top_10_volume_share: 0.5944 },
}

const volumeExpect = {
  resolved_by: 'verified',
  token: PONS,
  stop: null,
  swaps: 1_478_380,
  wallets: 36_472,
  net_usd: -5_633_676,
  top_10_volume_share: 0.5944,
  from_utc_day: '2026-10-31',
  to_utc_day: '2026-11-29',
}

describe('the golden compare of a volume answer', () => {
  it('holds counts exact, net_usd within 0.1 % or 1 USD, the top 10 share within 0.005', () => {
    const cases: Array<[string, Record<string, unknown>, Record<string, unknown> | null, boolean, string[]]> = [
      ['every key equal', volumeExpect, volumeAnswer, true, []],
      ['swaps off by one fails', volumeExpect, { ...volumeAnswer, totals: { ...volumeAnswer.totals, swaps: 1_478_381 } }, false, ['swaps']],
      ['wallets off by one fails', volumeExpect, { ...volumeAnswer, totals: { ...volumeAnswer.totals, wallets: 36_471 } }, false, ['wallets']],
      ['net_usd within 0.1 % passes', volumeExpect, { ...volumeAnswer, totals: { ...volumeAnswer.totals, net_usd: -5_639_000 } }, true, []],
      ['net_usd past 0.1 % fails', volumeExpect, { ...volumeAnswer, totals: { ...volumeAnswer.totals, net_usd: -5_640_000 } }, false, ['net_usd']],
      ['a small net_usd may stand 1 USD off', { net_usd: 750 }, { totals: { net_usd: 750.9 } }, true, []],
      ['a small net_usd 2 USD off fails', { net_usd: 750 }, { totals: { net_usd: 752 } }, false, ['net_usd']],
      ['the top 10 share within 0.005 passes', volumeExpect, { ...volumeAnswer, concentration: { top_10_volume_share: 0.599 } }, true, []],
      ['the top 10 share past 0.005 fails', volumeExpect, { ...volumeAnswer, concentration: { top_10_volume_share: 0.6 } }, false, ['top_10_volume_share']],
      ['an unpriced net fails a number', { net_usd: 0 }, { totals: { net_usd: null } }, false, ['net_usd']],
      ['another window fails', volumeExpect, { ...volumeAnswer, window: { from_utc: '2026-10-30T00:00:00Z', to_utc: '2026-11-28T23:59:59Z' } }, false, ['from_utc_day', 'to_utc_day']],
      ['another contract fails', { token: PONS, resolved_by: 'verified' }, { ...volumeAnswer, token: '0x10cc6bd38112cac182db90b6a71d8bb5939526ba', resolution: { resolved_by: 'oldest_traded', stopped: null } }, false, ['token', 'resolved_by']],
      ['a stop against a pick fails', { stop: null, resolved_by: 'verified_busiest' }, { resolution: { resolved_by: null, stopped: 'several_verified' } }, false, ['stop', 'resolved_by']],
      ['no answer fails', { swaps: 1 }, null, false, ['swaps']],
    ]
    for (const [name, expected, answer, ok, keys] of cases) {
      const result = compareCase('volume', expected, answer as Record<string, unknown>)
      expect(result.ok, name).toBe(ok)
      expect(result.mismatches.map((mismatch) => mismatch.key), name).toEqual(keys)
    }
  })

  it('writes the swaps where a risk answer writes its word, and the totals under it', () => {
    const values = valuesOf('volume', volumeAnswer)
    expect(resultLine('$PONS', compareCase('volume', volumeExpect, volumeAnswer), values, 7, { swaps: 1_478_380 })).toBe(
      'ok $PONS swaps=1478380 expected={swaps:1478380} ms=7'
    )
    expect(rowsLine('volume', values)).toBe(
      `  resolved_by=verified token=${PONS} stop=null swaps=1478380 wallets=36472 net_usd=-5633676 top_10=0.5944 window=2026-10-31..2026-11-29`
    )
  })
})

describe('the golden compare', () => {
  it('compares only the expect keys present: equal, every reason listed, at least for *_min', () => {
    const cases: Array<[string, 'address' | 'pool' | 'token', Record<string, unknown>, unknown, boolean, string[]]> = [
      ['no expect key passes', 'address', {}, addressAnswer, true, []],
      ['every key equal', 'address', { word: 'high', set_by: 'both', rules_word: 'high', model_word: 'low', kind: 'account' }, addressAnswer, true, []],
      ['reasons: a subset passes', 'address', { reasons: ['scam'] }, addressAnswer, true, []],
      ['reasons: a missing word fails', 'address', { reasons: ['scam', 'mixer'] }, addressAnswer, false, ['reasons']],
      ['a different word fails', 'address', { word: 'low' }, addressAnswer, false, ['word']],
      ['raised_by null against founder fails', 'token', { raised_by: null }, tokenAnswer, false, ['raised_by']],
      [
        'token: founder, factory, pools_found_min at the bound',
        'token',
        { asked_as: 'token', founder: FOUNDER, factory_name: 'Virtuals Protocol', pools_found_min: 3 },
        tokenAnswer,
        true,
        [],
      ],
      ['pools_found_min above fails', 'token', { pools_found_min: 4 }, tokenAnswer, false, ['pools_found_min']],
      ['pools_found exact passes', 'token', { pools_found: 3 }, tokenAnswer, true, []],
      ['pools_found exact off by one fails', 'token', { pools_found: 4 }, tokenAnswer, false, ['pools_found']],
      ['pool: is_manager and providers_min', 'pool', { is_manager: false, providers_min: 1 }, tokenAnswer, true, []],
      ['pool with no pool row fails providers_min', 'pool', { providers_min: 1 }, { ...tokenAnswer, pools: [] }, false, ['providers_min']],
      ['an unknown key fails', 'address', { founder: FOUNDER }, addressAnswer, false, ['founder']],
      ['hub true against a hub passes', 'address', { hub: true }, { ...addressAnswer, exposure: { hub: true } }, true, []],
      ['hub true against a non-hub fails', 'pool', { hub: true }, { ...tokenAnswer, exposure: { hub: false } }, false, ['hub']],
      ['hub with no exposure fails', 'token', { hub: false }, tokenAnswer, false, ['hub']],
      ['no answer fails', 'token', { word: 'low' }, null, false, ['word']],
    ]
    for (const [name, kind, expected, answer, ok, keys] of cases) {
      const result = compareCase(kind, expected, answer as Record<string, unknown>)
      expect(result.ok, name).toBe(ok)
      expect(result.mismatches.map((mismatch) => mismatch.key), name).toEqual(keys)
    }
  })

  it('writes the result line and the rows read', () => {
    const values = valuesOf('token', tokenAnswer)
    expect(resultLine('0xabc', { ok: true, mismatches: [] }, values, 12)).toBe('ok 0xabc word=critical expected=- ms=12')
    expect(resultLine('0xabc', { ok: true, mismatches: [] }, values, 12, { word: 'critical', set_by: 'rules' })).toBe(
      'ok 0xabc word=critical expected=critical ms=12'
    )
    expect(
      resultLine('0xabc', { ok: true, mismatches: [] }, values, 4, { asked_as: 'pool', is_manager: true })
    ).toBe('ok 0xabc word=critical expected={asked_as:pool,is_manager:true} ms=4')
    // A wrong expected word fails the compare, and the line names it.
    const wrong = compareCase('token', { word: 'low' }, tokenAnswer)
    expect(wrong).toEqual({ ok: false, mismatches: [{ key: 'word', got: 'critical', expected: 'low' }] })
    expect(resultLine('0xabc', wrong, values, 3, { word: 'low' })).toBe(
      'FAIL 0xabc word=critical expected=low ms=3 failed=word:"critical"'
    )
    expect(rowsLine('token', values)).toBe(
      `  card=none reasons=launchpad model=not_scored score=null asked_as=token founder=${FOUNDER} factory=Virtuals Protocol pools_found=3`
    )
    expect(rowsLine('address', valuesOf('address', addressAnswer))).toBe(
      '  card=high reasons=scam|pattern|model model=low score=0.12 kind=account'
    )
  })

  it('the shipped data file is valid for every kind, and the default minimums stand', () => {
    const data = JSON.parse(readFileSync(join(repoRoot, 'scripts', 'risk-golden.json'), 'utf8'))
    for (const kind of ['address', 'pool', 'token', 'volume']) expect(dataProblem(data, kind), kind).toBeNull()
    expect(dataProblem(data, 'wallet')).toMatch(/kind must be one of/)
    expect(dataProblem({ ...data, token: [{ address: '0xABC' }] }, 'token')).toMatch(/not a lowercase 0x address/)
    expect(dataProblem({ ...data, pool: [{ address: FOUNDER, expect: { founder: FOUNDER } }] }, 'pool')).toMatch(
      /expect key founder/
    )
    expect(DEFAULT_MIN).toEqual({ address: 20, pool: 10, token: 20, volume: 9 })
    expect(data.volume.length).toBeGreaterThanOrEqual(DEFAULT_MIN.volume)
    for (const item of data.volume) expect(item.as_of, item.input).toBe('2026-11-29')
    expect(dataProblem({ ...data, volume: [{ as_of: '2026-11-29' }] }, 'volume')).toMatch(/names no input or address/)
    expect(dataProblem({ ...data, volume: [{ input: 'PONS', as_of: '29-11-2026' }] }, 'volume')).toMatch(/as_of/)
    expect(dataProblem({ ...data, volume: [{ input: 'PONS', expect: { word: 'low' } }] }, 'volume')).toMatch(
      /expect key word/
    )
    // A token gains pools as the chain grows: the count is a minimum, never exact.
    for (const item of data.token) expect(item.expect, item.address).not.toHaveProperty('pools_found')
  })
})
