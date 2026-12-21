// The pure part of the risk golden runner (scripts/risk-golden.mjs): what one
// answer of aml_address_risk, aml_evm_token_risk, trade_evm_volume_origin or
// aml_transaction_risk says, and
// whether it meets the expect block of its golden case. No read, no network: the unit test
// tests/risk-golden-compare.test.ts holds it.

import { parseNetworkAddress } from '../src/mcp/network-address.ts'

function canonical(network, value) {
  const identity = parseNetworkAddress(network, value)
  return identity.ok && identity.address === value
}

/**
 * The kinds of a golden set: address asks aml_address_risk, pool and token
 * aml_evm_token_risk, volume trade_evm_volume_origin, transaction aml_transaction_risk.
 */
export const GOLDEN_KINDS = /** @type {const} */ (['address', 'pool', 'token', 'volume', 'transaction'])

/** The fewest cases a set must hold before a run counts, by kind. */
export const DEFAULT_MIN = { address: 20, pool: 10, token: 20, volume: 9, transaction: 12 }

const assessmentKeys = [
  'result_version', 'exposure_state', 'path_count', 'checked', 'flagged', 'left_out',
  'peak_score', 'peak_day', 'peak_model', 'current_score', 'current_day', 'current_model',
  'party_words',
]

/** The expect keys each kind may name; a key not listed here is a mistake in the data file. */
export const EXPECT_KEYS = {
  address: [...assessmentKeys, 'word', 'set_by', 'rules_word', 'model_word', 'reasons', 'malicious_kinds', 'kind', 'hub'],
  pool: [...assessmentKeys, 'asked_as', 'word', 'set_by', 'is_manager', 'providers_min', 'hub'],
  token: [...assessmentKeys, 'asked_as', 'word', 'set_by', 'raised_by', 'founder', 'factory_name', 'pools_found', 'pools_found_min', 'hub'],
  volume: ['resolved_by', 'token', 'stop', 'swaps', 'wallets', 'net_usd', 'top_10_volume_share', 'from_utc_day', 'to_utc_day'],
  transaction: [
    ...assessmentKeys,
    'found',
    'word',
    'set_by',
    'raised_by',
    'side_checked',
    'movements_truncated',
    'parties',
    'parties_min',
    'full_checks',
    'touches',
    'touches_via',
    'movement_count',
    'funding_sources',
  ],
}

/** The transaction keys that hold a list: they match when they hold the same items, in any order. */
const LIST_KEYS = new Set(['full_checks', 'touches', 'touches_via', 'funding_sources'])

/** The same items, in any order. */
const sameItems = (got, expected) =>
  Array.isArray(got) &&
  Array.isArray(expected) &&
  JSON.stringify([...got].sort()) === JSON.stringify([...expected].sort())

/**
 * How far a volume value may stand from its expected value, by key: swaps and
 * wallets are counts and match exactly; net_usd within 1 USD or 0.1 % of the
 * expected value, whichever is larger; the top 10 share within 0.005. Every
 * other key matches exactly.
 */
export const VOLUME_TOLERANCE = {
  net_usd: (expected) => Math.max(1, 0.001 * Math.abs(expected)),
  top_10_volume_share: () => 0.005,
}

/** The UTC day of a UTC time text, or null. */
const dayOf = (text) => (typeof text === 'string' && /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null)

// Tool calls return an envelope. Older captures contain the original body only.
function riskValues(kind, answer) {
  const { body, found, not_read } = answer
  if (answer.schema === 'chain-insights.result.v2') {
    const detail = body.detail
    const values = valuesOf(kind, {
      ...detail, found, exposure: body.exposure,
      movements_truncated: not_read.some(part => part.part === 'movements' && part.code === 'cut'),
      risk: { ...detail.risk, word: body.word?.value, set_by: body.word?.set_by },
    })
    return { ...values, result_version: 2 }
  }
  if (kind === 'transaction' && found === false) {
    return { ...valuesOf(kind, { ...body, found }), result_version: 3, party_words: [] }
  }
  const { risk, parties, counterparties, exposure } = body
  const values = valuesOf(kind, {
    ...body, found, asked_as: body.kind,
    risk: { ...risk, word: body.word.value, set_by: body.word.set_by, raised_by: body.raised_by, own: risk },
    factory: { name: body.factory?.registry_name },
    founder: parties.find(p => p.role === 'founder'),
  })
  return {
    ...values, result_version: 3,
    ...(kind === 'transaction' ? {
      movement_count: body.movements.length,
      funding_sources: body.source_of_funds.map(row => row.address),
      touches_via: Object.entries(body.touches).flatMap(([family, list]) =>
        list.filter(t => t.step === 1).map(t => `${family}:${t.address}:${t.via}`)
      ),
    } : {}),
    exposure_state: exposure?.state,
    path_count: exposure?.state === 'ready' ? exposure.paths.length : null,
    checked: counterparties?.checked, flagged: counterparties?.flagged, left_out: counterparties?.left_out,
    peak_score: risk?.peak?.score ?? null, peak_day: risk?.peak?.day ?? null, peak_model: risk?.peak?.model_id ?? null,
    current_score: risk?.current?.score ?? null, current_day: risk?.current?.day ?? null, current_model: risk?.current?.model_id ?? null,
    party_words: parties.map(p => `${p.network}:${p.address}:${p.risk.word}`),
  }
}

/**
 * The values one answer gives for the expect keys of its kind, and the rows
 * shown beside the result line: card risk, label kinds, model level and score.
 *
 * @param {'address' | 'pool' | 'token' | 'volume'} kind
 * @param {Record<string, any>} answer the structured answer of the tool
 */
export function valuesOf(kind, answer) {
  if (kind !== 'volume' && answer?.body && ['chain-insights.result.v2', 'chain-insights.result.v3'].includes(answer.schema)) {
    return riskValues(kind, answer)
  }
  if (kind === 'volume') {
    return {
      resolved_by: answer?.resolution?.resolved_by ?? null,
      token: answer?.token ?? null,
      stop: answer?.resolution?.stopped ?? null,
      swaps: answer?.totals?.swaps ?? null,
      wallets: answer?.totals?.wallets ?? null,
      net_usd: answer?.totals?.net_usd ?? null,
      top_10_volume_share: answer?.concentration?.top_10_volume_share ?? null,
      from_utc_day: dayOf(answer?.window?.from_utc),
      to_utc_day: dayOf(answer?.window?.to_utc),
    }
  }
  const risk = answer?.risk ?? {}
  if (kind === 'transaction') {
    const parties = answer?.parties ?? []
    const touches = Object.entries(answer?.touches ?? {}).flatMap(([family, list]) =>
      (list ?? []).map((touch) => `${family}:${touch.address}:${touch.step}`)
    )
    return {
      found: answer?.found ?? null,
      word: risk.word ?? null,
      set_by: risk.set_by ?? null,
      raised_by: risk.raised_by ?? null,
      side_checked: answer?.side_checked ?? null,
      movements_truncated: answer?.movements_truncated ?? null,
      parties: answer ? parties.length : null,
      full_checks: parties.filter((party) => party.check === 'full').map((party) => party.address),
      touches,
    }
  }
  if (kind === 'address') {
    return {
      word: risk.word ?? null,
      set_by: risk.set_by ?? null,
      rules_word: risk.rules_word ?? null,
      model_word: risk.model_word ?? null,
      reasons: (risk.reasons ?? []).map((reason) => reason.word),
      malicious_kinds: [
        ...new Set((risk.reasons ?? []).map((reason) => reason.malicious_kind).filter((kind) => kind)),
      ],
      kind: answer?.kind ?? null,
      hub: answer?.exposure?.hub ?? null,
      score: risk.score ?? null,
    }
  }
  const own = risk.own ?? {}
  const pool = (answer?.pools ?? [])[0] ?? null
  return {
    asked_as: answer?.asked_as ?? null,
    hub: answer?.exposure?.hub ?? null,
    word: risk.word ?? null,
    set_by: risk.set_by ?? null,
    raised_by: risk.raised_by ?? null,
    founder: answer?.founder?.address ?? null,
    factory_name: answer?.factory?.name ?? null,
    pools_found: answer?.pools_found ?? null,
    is_manager: pool ? pool.is_manager : null,
    providers: pool ? pool.providers : null,
    rules_word: own.rules_word ?? null,
    model_word: own.model_word ?? null,
    reasons: (own.reasons ?? []).map((reason) => reason.word),
    score: own.score ?? null,
  }
}

/**
 * Compares one answer with the expect block of its case. Only the keys the
 * block names are compared: `reasons` passes when every listed word is among
 * the answer's reason words, `malicious_kinds` when every listed kind is among
 * the kinds of its malicious reasons, a `*_min` key when the value is at least the
 * number, a volume key of VOLUME_TOLERANCE when the value is a number within
 * its tolerance, a transaction list (`full_checks`, `touches` as
 * `family:address:step`) when it holds the same items in any order, any other
 * key when the value is equal (null included).
 *
 * @returns {{ ok: boolean, mismatches: Array<{ key: string, got: unknown, expected: unknown }> }}
 */
export function compareCase(kind, expect, answer) {
  const values = valuesOf(kind, answer)
  const mismatches = []
  for (const [key, expected] of Object.entries(expect ?? {})) {
    if (!EXPECT_KEYS[kind].includes(key)) {
      mismatches.push({ key, got: undefined, expected })
      continue
    }
    if (key === 'reasons' || key === 'malicious_kinds') {
      const missing = (expected ?? []).filter((word) => !values[key].includes(word))
      if (missing.length > 0) mismatches.push({ key, got: values[key], expected })
      continue
    }
    if (key.endsWith('_min')) {
      const got = values[key.slice(0, -'_min'.length)]
      if (typeof got !== 'number' || got < expected) mismatches.push({ key, got, expected })
      continue
    }
    const got = values[key]
    if (key === 'party_words' || (kind === 'transaction' && LIST_KEYS.has(key))) {
      if (!sameItems(got, expected)) mismatches.push({ key, got, expected })
      continue
    }
    const tolerance = kind === 'volume' ? VOLUME_TOLERANCE[key] : undefined
    if (tolerance && typeof expected === 'number') {
      if (typeof got !== 'number' || Math.abs(got - expected) > tolerance(expected)) {
        mismatches.push({ key, got, expected })
      }
      continue
    }
    if (got !== expected) mismatches.push({ key, got, expected })
  }
  return { ok: mismatches.length === 0, mismatches }
}

/**
 * The result line of one case: `ok|FAIL <address> word=<got> expected=<…> ms=<…>`.
 * `expected` is the expected word when the case names one, else the keys it
 * compares (`{asked_as:pool,is_manager:true}`), else `-`. A failed case adds
 * the keys that did not match, with what came back.
 */
export function resultLine(address, result, values, ms, expect = {}) {
  const keys = Object.entries(expect ?? {})
  const expected =
    'word' in (expect ?? {})
      ? String(expect.word)
      : keys.length
        ? `{${keys.map(([key, value]) => `${key}:${Array.isArray(value) ? value.join('|') : value}`).join(',')}}`
        : '-'
  const failed = result.mismatches.length
    ? ` failed=${result.mismatches.map(({ key, got }) => `${key}:${JSON.stringify(got)}`).join(',')}`
    : ''
  // A volume answer carries no word: its line leads with the swaps instead.
  const lead = 'swaps' in values && !('word' in values) ? `swaps=${values.swaps}` : `word=${values.word}`
  return `${result.ok ? 'ok' : 'FAIL'} ${address} ${lead} expected=${expected} ms=${ms}${failed}`
}

/** The rows read, shown under the result line. */
export function rowsLine(kind, values) {
  if (values.result_version === 3) {
    if (kind === 'transaction') return `  side=${values.side_checked} parties=${values.parties} raised_by=${values.raised_by}`
    return `  peak=${values.peak_score} current=${values.current_score} exposure=${values.exposure_state} paths=${values.path_count} checked=${values.checked} flagged=${values.flagged}`
  }
  if (kind === 'volume') {
    return (
      `  resolved_by=${values.resolved_by} token=${values.token} stop=${values.stop} ` +
      `swaps=${values.swaps} wallets=${values.wallets} net_usd=${values.net_usd} ` +
      `top_10=${values.top_10_volume_share} window=${values.from_utc_day}..${values.to_utc_day}`
    )
  }
  if (kind === 'transaction') {
    return (
      `  side=${values.side_checked} truncated=${values.movements_truncated} parties=${values.parties} ` +
      `raised_by=${values.raised_by} full=${values.full_checks.join('|') || '-'} ` +
      `touches=${values.touches.join('|') || '-'}`
    )
  }
  const base =
    `  card=${values.rules_word} reasons=${values.reasons.join('|') || '-'} ` +
    `model=${values.model_word} score=${values.score}`
  if (kind === 'address') return `${base} kind=${values.kind}`
  return (
    `${base} asked_as=${values.asked_as} founder=${values.founder} ` +
    `factory=${values.factory_name} pools_found=${values.pools_found}`
  )
}

/**
 * Why a data file cannot run, or null: an unknown kind, a case with no full
 * address, or an expect key its kind does not know. A volume case names its
 * token by `input` (what a user writes: a ticker or a contract) or `address`,
 * and may pin its window with `as_of` (YYYY-MM-DD). A transaction case names
 * its `tx_hash` and, when the case is read from one side, `me`.
 */
export function dataProblem(data, kind) {
  if (!GOLDEN_KINDS.includes(kind)) return `kind must be one of ${GOLDEN_KINDS.join(', ')}`
  if (typeof data?.network !== 'string' || data.network === '') return 'the data file names no network'
  const addressFormat = data.network === 'bittensor' ? 'a native Bittensor address' : 'a lowercase 0x address'
  const cases = data[kind]
  if (!Array.isArray(cases)) return `the data file has no "${kind}" list`
  for (const [index, entry] of cases.entries()) {
    if (kind === 'volume') {
      const named = entry?.input ?? entry?.address
      if (typeof named !== 'string' || named.trim() === '') return `volume[${index}]: names no input or address`
      if (entry.address !== undefined && !/^0x[0-9a-f]{40}$/.test(entry.address)) {
        return `volume[${index}]: address is not a lowercase 0x address`
      }
      if (entry.as_of !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(entry.as_of)) {
        return `volume[${index}]: as_of is not a YYYY-MM-DD day`
      }
    } else if (kind === 'transaction') {
      if (typeof entry?.tx_hash !== 'string' || !/^0x[0-9a-f]{64}$/.test(entry.tx_hash)) {
        return `transaction[${index}]: tx_hash is not a lowercase 0x hash of 64 hex characters`
      }
      if (entry.me !== undefined && entry.me !== null && !canonical(data.network, entry.me)) {
        return `transaction[${index}]: me is not ${addressFormat}`
      }
    } else if (!canonical(data.network, entry?.address)) {
      return `${kind}[${index}]: address is not ${addressFormat}`
    }
    if (entry.expect?.result_version !== undefined && ![2, 3].includes(entry.expect.result_version)) {
      return `${kind}[${index}]: result_version must be 2 or 3`
    }
    for (const key of Object.keys(entry.expect ?? {})) {
      if (!EXPECT_KEYS[kind].includes(key)) return `${kind}[${index}]: expect key ${key} is not one of ${kind}`
    }
  }
  return null
}
