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

/** An trade_evm_volume_origin answer, in the shape the tool returns. */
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

const SENDER = '0x05af6dca97cf73cdbeca4e3d87f94f312611b984'
const PAYER = '0x29c1df08da7bf2bec8b17ce9898684090b27777d'
const MIXER = '0x4f51a751f6edeeb5e9a30fb72bb652cf6b7b5a28'

/** An aml_transaction_risk answer, in the shape the tool returns. */
const transactionAnswer = {
  found: true,
  side_checked: 'input',
  movements_truncated: true,
  parties: [
    { address: SENDER, check: 'full' },
    { address: PAYER, check: 'full' },
    { address: FOUNDER, check: 'screen' },
  ],
  risk: { word: 'medium', set_by: 'rules', raised_by: PAYER },
  touches: { malicious: [], sanctioned: [], mixer: [{ address: MIXER, step: 1, via: PAYER }], pattern: [] },
}

describe('the golden compare of a transaction answer', () => {
  it('holds the word, the party count, the full checks and the touches, lists in any order', () => {
    const exact = {
      found: true,
      word: 'medium',
      raised_by: PAYER,
      side_checked: 'input',
      movements_truncated: true,
      parties: 3,
      full_checks: [PAYER, SENDER],
      touches: [`mixer:${MIXER}:1`],
    }
    expect(compareCase('transaction', exact, transactionAnswer)).toEqual({ ok: true, mismatches: [] })
    expect(compareCase('transaction', { parties_min: 4 }, transactionAnswer).mismatches.map((m) => m.key)).toEqual([
      'parties_min',
    ])
    expect(compareCase('transaction', { full_checks: [SENDER] }, transactionAnswer).ok).toBe(false)
    expect(compareCase('transaction', { touches: [] }, transactionAnswer).ok).toBe(false)
    expect(rowsLine('transaction', valuesOf('transaction', transactionAnswer))).toBe(
      `  side=input truncated=true parties=3 raised_by=${PAYER} full=${SENDER}|${PAYER} touches=mixer:${MIXER}:1`
    )
    const hash = `0x${'ab'.repeat(32)}`
    expect(dataProblem({ network: 'robinhood', transaction: [{ tx_hash: hash, me: null }] }, 'transaction')).toBeNull()
    expect(dataProblem({ network: 'robinhood', transaction: [{ tx_hash: '0xAB' }] }, 'transaction')).toMatch(/tx_hash/)
    expect(
      dataProblem({ network: 'robinhood', transaction: [{ tx_hash: hash, expect: { founder: FOUNDER } }] }, 'transaction')
    ).toMatch(/expect key founder/)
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
    for (const kind of ['address', 'pool', 'token', 'volume', 'transaction']) expect(dataProblem(data, kind), kind).toBeNull()
    expect(dataProblem(data, 'wallet')).toMatch(/kind must be one of/)
    expect(dataProblem({ ...data, token: [{ address: '0xABC' }] }, 'token')).toMatch(/not a lowercase 0x address/)
    expect(dataProblem({ ...data, pool: [{ address: FOUNDER, expect: { founder: FOUNDER } }] }, 'pool')).toMatch(
      /expect key founder/
    )
    expect(DEFAULT_MIN).toEqual({ address: 20, pool: 10, token: 20, volume: 9, transaction: 12 })
    expect(data.transaction.length).toBeGreaterThanOrEqual(DEFAULT_MIN.transaction)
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
  it('malicious_kinds passes when every listed kind is among the kinds of the malicious reasons', () => {
    const answer = {
      kind: 'account',
      risk: {
        word: 'low',
        rules_word: 'low',
        reasons: [{ word: 'malicious', malicious_kind: 'dust_farm' }, { word: 'model' }],
      },
    }
    expect(valuesOf('address', answer).malicious_kinds).toEqual(['dust_farm'])
    expect(compareCase('address', { malicious_kinds: ['dust_farm'] }, answer).ok).toBe(true)
    expect(compareCase('address', { malicious_kinds: ['mev'] }, answer)).toEqual({
      ok: false,
      mismatches: [{ key: 'malicious_kinds', got: ['dust_farm'], expected: ['mev'] }],
    })
  })
})

it('checks the actual version 3 hint, direct screen, path state and nested assessments', async () => {
  const { riskSample: { input, source, other, wallet, score, view, key } } = await import('./helpers/risk-view.js')
  const { handleAmlTokenRisk } = await import('../src/mcp/token-risk.js')
  const { withAnswerFormat, verdictOf } = await import('../src/mcp/result/answer.js')
  const hook = await import('../plugin/hooks/answer-format.cjs')
  const answer = await handleAmlTokenRisk(input, source() as import('../src/mcp/token-risk.js').TokenRiskDependencies)
  const tool = 'aml_evm_token_risk'
  const reply = withAnswerFormat(answer, tool, { answer_hint: 'on', evidence_max: 10 }).structuredContent
  const verdict = { word: 'critical', set_by: 'mark' }
  expect(verdictOf(tool, reply)).toEqual(verdict)
  expect(hook.verdictOf(tool, reply)).toEqual(verdict)
  expect(reply.hint).toContain('body.word.value')
  expect(reply.hint).toContain('updating')
  const expected = { result_version: 3, word: 'critical', exposure_state: 'updating', checked: 0, flagged: 0,
    party_words: ['robinhood:' + other + ':critical'] }
  expect(compareCase('token', expected, reply).ok).toBe(true)
  const projection = {
    ...wallet, marks: [], peak: score, current: score,
    exposure: { state: 'ready', profile: key, evidence_revision: key, paths: [] },
  }
  const ready = await handleAmlTokenRisk(input,
    source({ address: projection }, false, { ...view, exposure_id: key }) as import('../src/mcp/token-risk.js').TokenRiskDependencies)
  expect(compareCase('token', {
    result_version: 3, exposure_state: 'ready', path_count: 0,
    peak_day: score.day, peak_model: key, current_score: score.score,
  }, ready.structuredContent).ok).toBe(true)
  for (const wrong of [{ path_count: 0 }, { flagged: 1 }, { party_words: [] }, { result_version: 2 }]) {
    expect(compareCase('token', { ...expected, ...wrong }, reply).ok).toBe(false)
  }
})

it('keeps a verified missing transaction separate from an unread transaction', () => {
  const address = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY'
  const native = { network: 'bittensor', transaction: [{ me: address, tx_hash: '0x' + 'a'.repeat(64) }], address: [{ address }] }
  expect(dataProblem(native, 'address')).toBeNull()
  expect(dataProblem(native, 'transaction')).toBeNull()
  expect(dataProblem({ ...native, network: 'bittensor_evm' }, 'address')).not.toBeNull()
  expect(dataProblem({ ...native, address: [{ address: address.toLowerCase() }] }, 'address')).not.toBeNull()
  const absent = {
    schema: 'chain-insights.result.v3',
    found: false,
    body: { subject: { kind: 'transaction', id: '0x' + 'a'.repeat(64) }, me: null,
      parties: [], reads: { batches: 1, queries: 1 } },
  }
  expect(valuesOf('transaction', absent)).toMatchObject({
    result_version: 3, found: false, word: null, parties: 0, party_words: [],
  })
  expect(valuesOf('transaction', { ...absent, found: null, body: null }).found).toBeNull()
})
