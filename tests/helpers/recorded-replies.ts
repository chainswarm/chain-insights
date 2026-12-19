// The raw replies recorded in tests/fixtures/result-v2/raw, fitted into
// result.v2 by the body table of design.md, so the schema test can run them
// through the schemas.
//
// This is a smoke check of the schemas against real data, not the proof of a
// tool: the per-tool reply builders do not exist yet (wave 2), and this fit
// stands in for them. It holds itself to what a builder may do:
//   - every value comes from the reply or from the call's own arguments; no
//     network, found, section or code is made up, and nothing is coerced
//     with String();
//   - each fit names every raw key it reads, moves to `detail`, or drops; a
//     raw key it does not name fails the fit, so a new key is seen;
//   - server values go through the proxy's own tolerant readers
//     (readServerColumn, readRiskWord, readStanding, readCount, readAmount).
// An error reply of every tool is fitted from its text with readToolText.

import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  INVESTIGATION_TOOLS,
  NETWORKLESS_TOOLS,
  RESULT_SCHEMA,
  TOOL_FAMILY,
  readAmount,
  readCount,
  readServerColumn,
  type InvestigationTool,
} from '../../src/mcp/result/core.js'
import { readRiskWord, readStanding } from '../../src/mcp/result/bodies.js'
import { errorFromServer, readToolText } from '../../src/mcp/result/errors.js'
import { rawOutcome, replyStructured, replyText } from '../../src/mcp/result/raw-outcome.js'

export type Json = Record<string, unknown>

const root = join(import.meta.dirname, '..', '..')
export const RAW_DIR = join(root, 'tests', 'fixtures', 'result-v2', 'raw')

export interface RawRecording {
  readonly tool: InvestigationTool
  readonly file: string
  readonly arguments: Json
  readonly reply: Json
}

export type Fitted = { readonly ok: true; readonly reply: Json } | { readonly ok: false; readonly why: string }

export class FitRefused extends Error {}

function isJson(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function records(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter(isJson) : []
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** Every raw recording of every tool, as written by scripts/record-result-fixtures.mjs. */
export function rawRecordings(dir = RAW_DIR): RawRecording[] {
  const out: RawRecording[] = []
  if (!existsSync(dir)) return out
  for (const tool of INVESTIGATION_TOOLS) {
    const toolDir = join(dir, tool)
    if (!existsSync(toolDir)) continue
    for (const file of readdirSync(toolDir).sort()) {
      const body: unknown = JSON.parse(readFileSync(join(toolDir, file), 'utf8'))
      if (!isJson(body) || !isJson(body.reply)) continue
      out.push({ tool, file: `${tool}/${file}`, arguments: isJson(body.arguments) ? body.arguments : {}, reply: body.reply })
    }
  }
  return out
}

/** Fails the fit when the raw object holds a key the fit does not name. */
function onlyKeys(where: string, raw: Json, named: readonly string[]): void {
  const unknown = Object.keys(raw).filter((key) => !named.includes(key))
  if (unknown.length > 0) throw new FitRefused(`${where}: raw keys the fit does not name: ${unknown.join(', ')}`)
}

function pick(raw: Json, keys: readonly string[]): Json {
  return Object.fromEntries(keys.filter((key) => key in raw).map((key) => [key, raw[key]]))
}

const NO_PAGE = {
  returned: 0,
  total: null,
  truncated: false,
  cursor: null,
  handle: 'none',
  data_url: null,
  resource: null,
  stored: false,
  raw: null,
  raw_sha256: null,
} as const

function page(returned: number, total: number | null, truncated: boolean): Json {
  return { ...NO_PAGE, returned, total, truncated }
}

/** The network of the reply: its own key, else the call's argument; null for the tools that take none. */
function networkOf(tool: InvestigationTool, raw: Json | null, args: Json): string | null {
  if ((NETWORKLESS_TOOLS as readonly string[]).includes(tool)) return null
  return text(raw?.network) ?? text(args.network)
}

function core(tool: InvestigationTool, values: Json): Json {
  return {
    schema: RESULT_SCHEMA,
    tool,
    family: TOOL_FAMILY[tool],
    next: [],
    hint: null,
    error_detail: null,
    ...values,
  }
}

/** A raw `not_read` entry, read strictly: a missing part, code or reason fails the fit. */
function notReadOf(where: string, raw: unknown): Json[] {
  return records(raw).map((entry) => {
    onlyKeys(`${where}.not_read`, entry, ['part', 'code', 'reason', 'address', 'pool'])
    const { part, code, reason, address, pool } = entry
    if (typeof part !== 'string' || typeof code !== 'string' || typeof reason !== 'string') {
      throw new FitRefused(`${where}.not_read: an entry with no part, code or reason`)
    }
    const at = text(address) ?? text(pool)
    return { part, code, reason, ...(at === null ? {} : { address: at }) }
  })
}

// ---------------------------------------------------------------------------
// query

/** Raw graph keys with no home in the body table of design.md: dropped, by name. */
const QUERY_DROPPED = ['billable_units', 'timeout_seconds', 'units', 'untrusted_text', '_meta', 'query', 'tier', 'chain', 'ok', 'id', 'error', 'error_detail']
const GRAPH_TOP = ['schema', 'tool', 'hint', 'facts', 'view_url']
const FACTS_DROPPED = ['routing', 'subject', 'chain', 'batch']

function queryPart(where: string, raw: Json): Json {
  onlyKeys(where, raw, ['results', 'count', 'truncated', 'columns', 'billed_units', 'billed_by', 'elapsed_ms', ...QUERY_DROPPED])
  const rows = records(raw.results)
  const served = Array.isArray(raw.columns) ? raw.columns : null
  const columns = served
    ? served.map(readServerColumn).filter((column) => column !== null)
    : [...new Set(rows.flatMap((row) => Object.keys(row)))].map((name) => readServerColumn({ name }))
  const cut = raw.truncated === true
  return {
    columns,
    columns_source: served ? 'server' : 'none',
    rows,
    usage: {
      billed_units: readAmount(raw.billed_units),
      billed_by: text(raw.billed_by),
      elapsed_ms: readAmount(raw.elapsed_ms),
    },
    page: page(rows.length, cut ? null : readCount(raw.count), cut),
    not_read: cut ? [{ part: 'rows', code: 'cut_by_server', reason: 'The server cut the rows.' }] : [],
  }
}

function fitGraphQuery(rec: RawRecording, raw: Json): Json {
  onlyKeys(rec.file, raw, GRAPH_TOP)
  const facts = isJson(raw.facts) ? raw.facts : {}
  onlyKeys(`${rec.file} facts`, facts, ['query', ...FACTS_DROPPED])
  const part = queryPart(`${rec.file} facts.query`, isJson(facts.query) ? facts.query : {})
  return core('graph_query', {
    network: networkOf('graph_query', null, rec.arguments),
    found: null,
    through_block: null,
    not_read: part.not_read,
    page: part.page,
    hint: text(raw.hint),
    body: { columns: part.columns, columns_source: part.columns_source, rows: part.rows, usage: part.usage },
  })
}

function fitGraphQueryBatch(rec: RawRecording, raw: Json): Json {
  onlyKeys(rec.file, raw, GRAPH_TOP)
  const facts = isJson(raw.facts) ? raw.facts : {}
  onlyKeys(`${rec.file} facts`, facts, ['queries', ...FACTS_DROPPED])
  const members = records(facts.queries).map((member) => {
    const id = text(member.id)
    if (id === null) throw new FitRefused(`${rec.file}: a member with no id`)
    const part = queryPart(`${rec.file} member ${id}`, member)
    const failed = member.ok !== true
    const reading = failed ? readToolText(text(member.error) ?? '') : null
    const errorDetail = failed
      ? (errorFromServer(member.error_detail) ?? (reading?.kind === 'error' ? reading.detail : null))
      : null
    if (failed && errorDetail === null) throw new FitRefused(`${rec.file}: member ${id} failed with no error`)
    return {
      id,
      columns: part.columns,
      columns_source: part.columns_source,
      rows: part.rows,
      page: part.page,
      not_read: part.not_read,
      error_detail: errorDetail,
      usage: part.usage,
    }
  })
  return core('graph_query_batch', {
    network: networkOf('graph_query_batch', null, rec.arguments),
    found: null,
    through_block: null,
    not_read: [],
    page: page(members.length, members.length, false),
    hint: text(raw.hint),
    body: { members },
  })
}

// ---------------------------------------------------------------------------
// meta

function fitText(rec: RawRecording): Json {
  const body = replyText(rec.reply)
  return core(rec.tool, { network: null, found: null, through_block: null, not_read: [], page: page(0, null, false), body: { kind: 'text', text: body } })
}

function fitNetworkCapabilities(rec: RawRecording, raw: Json): Json {
  onlyKeys(rec.file, raw, ['schema', 'tool', 'hint', 'facts'])
  const facts = isJson(raw.facts) ? raw.facts : {}
  onlyKeys(`${rec.file} facts`, facts, ['capabilities'])
  const capabilities = isJson(facts.capabilities) ? facts.capabilities : {}
  const networks = records(capabilities.networks)
  const { networks: _networks, ...rest } = capabilities
  return core('meta_network_capabilities', {
    network: null,
    found: null,
    through_block: null,
    not_read: [],
    page: page(networks.length, networks.length, false),
    hint: text(raw.hint),
    body: {
      kind: 'catalogue',
      matched: networks.length > 0,
      candidates: networks,
      source: { name: 'graph server', version: text(capabilities.schema), recorded_on: null, cached: null },
      detail: rest,
    },
  })
}

function fitSessionContext(rec: RawRecording, raw: Json): Json {
  onlyKeys(rec.file, raw, ['shared', 'setting', 'mining'])
  return core('meta_session_context', {
    network: null,
    found: null,
    through_block: null,
    not_read: [],
    page: page(0, null, false),
    body: { kind: 'state', state: pick(raw, ['shared', 'setting', 'mining']) },
  })
}

/** design.md row 10, as corrected: a read-on offset is a `next` read, not a cursor. */
function fitTokenLookup(rec: RawRecording, raw: Json): Json {
  const detailKeys = ['query', 'matched_on', 'creators_read', 'first_seen_after_verified', 'offset']
  onlyKeys(rec.file, raw, ['schema', 'network', 'candidates', 'match_count', 'next_offset', 'truncated', 'hint', ...detailKeys])
  const candidates = records(raw.candidates)
  const matchCount = readCount(raw.match_count)
  const network = networkOf('meta_token_lookup', raw, rec.arguments)
  const nextOffset = readCount(raw.next_offset)
  const verdict = rawOutcome('meta_token_lookup', rec.reply)
  return core('meta_token_lookup', {
    network,
    found: verdict.case === 'found' ? true : verdict.case === 'not_found' ? false : null,
    through_block: null,
    not_read: [],
    next:
      nextOffset === null
        ? []
        : [{ tool: 'meta_token_lookup', arguments: { network, symbol: raw.query, offset: nextOffset }, why: 'The next candidates of the same symbol.' }],
    page: page(candidates.length, matchCount, raw.truncated === true),
    hint: text(raw.hint),
    body: {
      kind: 'catalogue',
      matched: candidates.length > 0,
      candidates,
      source: { name: 'graph', version: null, recorded_on: null, cached: null },
      detail: pick(raw, detailKeys),
    },
  })
}

// ---------------------------------------------------------------------------
// judgement

function fitAddressRisk(rec: RawRecording, raw: Json): Json {
  const detailKeys = ['kind', 'identity', 'roles', 'behaviour', 'category', 'type', 'role', 'model', 'exchange_ends']
  onlyKeys(rec.file, raw, ['schema', 'tool', 'network', 'address', 'found', 'risk', 'exposure', 'not_read', 'hint', ...detailKeys])
  const risk = isJson(raw.risk) ? raw.risk : {}
  onlyKeys(`${rec.file} risk`, risk, ['word', 'set_by', 'reasons', 'score', 'rules_word', 'model_word', 'unknown_words', 'card_version'])
  const reasons = records(risk.reasons).map((reason) => {
    const plain = text(reason.plain)
    if (plain === null) throw new FitRefused(`${rec.file}: a reason with no plain text`)
    return { plain, ...readStanding(reason.standing), code: text(reason.word) }
  })
  const setBy = text(risk.set_by)
  if (setBy === null) throw new FitRefused(`${rec.file}: a risk with no set_by`)
  if (typeof raw.found !== 'boolean') throw new FitRefused(`${rec.file}: no found flag`)
  const address = text(raw.address)
  if (address === null) throw new FitRefused(`${rec.file}: no address`)
  const { word: _word, set_by: _setBy, reasons: _reasons, ...riskRest } = risk
  return core('aml_address_risk', {
    network: networkOf('aml_address_risk', raw, rec.arguments),
    found: raw.found,
    through_block: null,
    not_read: notReadOf(rec.file, raw.not_read),
    page: page(0, null, false),
    hint: text(raw.hint),
    body: {
      subject: { kind: 'address', id: address },
      word: { scale: 'risk', ...readRiskWord(risk.word), set_by: setBy },
      reasons,
      exposure: isJson(raw.exposure) ? raw.exposure : null,
      detail: { ...pick(raw, detailKeys), risk: riskRest },
    },
  })
}

function fitDepositCheck(rec: RawRecording, raw: Json): Json {
  const detailKeys = [
    'is_deposit', 'exchange', 'exchange_display', 'labels', 'swept', 'behaviour', 'deposit_profile',
    'inferred_model', 'inferred_basis', 'inferred_at',
  ]
  onlyKeys(rec.file, raw, ['schema', 'tool', 'network', 'address', 'found', 'exchange_role', 'inferred', 'inferred_role', 'does_not_fit_deposit', 'hint', ...detailKeys])
  if (typeof raw.found !== 'boolean') throw new FitRefused(`${rec.file}: no found flag`)
  const address = text(raw.address)
  if (address === null) throw new FitRefused(`${rec.file}: no address`)
  const inferred = raw.inferred === true
  const role = text(raw.exchange_role) ?? (inferred ? text(raw.inferred_role) : null)
  const reasons = Array.isArray(raw.does_not_fit_deposit) ? raw.does_not_fit_deposit : []
  return core('aml_exchange_deposit_check', {
    network: networkOf('aml_exchange_deposit_check', raw, rec.arguments),
    found: raw.found,
    through_block: null,
    not_read: [],
    page: page(0, null, false),
    hint: text(raw.hint),
    body: {
      subject: { kind: 'address', id: address },
      word: { scale: 'exchange_role', value: role ?? 'none', set_by: inferred ? 'model' : role === null ? 'none' : 'mark' },
      // The raw reply gives no standing for these: the reader says unknown.
      reasons: reasons.map((plain) => {
        if (typeof plain !== 'string') throw new FitRefused(`${rec.file}: a reason that is no text`)
        return { plain, ...readStanding(undefined), code: null }
      }),
      exposure: null,
      detail: pick(raw, detailKeys),
    },
  })
}

// ---------------------------------------------------------------------------
// trade

function dayOf(value: unknown): string | null {
  const day = text(value)?.slice(0, 10) ?? null
  return day !== null && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null
}

/** design.md row 16, as corrected: the numbers of `totals` are sums, its text goes to detail. */
function fitVolumeOrigin(rec: RawRecording, raw: Json): Json {
  const detailKeys = ['token', 'resolution', 'rules', 'growth', 'concentration', 'liquidity', 'net_flow']
  onlyKeys(rec.file, raw, ['schema', 'network', 'window', 'mix', 'totals', 'not_read', ...detailKeys])
  const window = isJson(raw.window) ? raw.window : null
  const totals = isJson(raw.totals) ? raw.totals : null
  if (totals) onlyKeys(`${rec.file} totals`, totals, ['swaps', 'wallets', 'volume_usd', 'net_usd', 'liquidity_added_usd', 'liquidity_removed_usd', 'source'])
  const { source: totalsSource, ...sums } = totals ?? {}
  const rows = records(raw.mix)
  const verdict = rawOutcome('trade_volume_origin', rec.reply)
  return core('trade_volume_origin', {
    network: networkOf('trade_volume_origin', raw, rec.arguments),
    found: verdict.case === 'not_found' ? false : verdict.case === 'found' || verdict.case === 'empty' ? true : null,
    through_block: null,
    not_read: notReadOf(rec.file, raw.not_read),
    page: page(rows.length, rows.length, false),
    body: {
      window: window === null ? null : { from_day: dayOf(window.from_utc), to_day: dayOf(window.to_utc), from_block: null, to_block: null },
      rows,
      sums,
      sections: [],
      detail: { ...pick(raw, detailKeys), ...(window ? { window } : {}), ...(totals ? { totals_source: totalsSource } : {}) },
    },
  })
}

/** design.md row 19, as corrected: `next_to_day` is a `next` read with that day, not a cursor. */
function fitWalletRecord(rec: RawRecording, raw: Json): Json {
  const detailKeys = ['wallet', 'rule']
  onlyKeys(rec.file, raw, ['schema', 'tool', 'network', 'from_day', 'to_day', 'record', 'round_trips', 'next_to_day', 'day_cut', ...detailKeys])
  const network = networkOf('trade_wallet_record', raw, rec.arguments)
  const rows = records(raw.record)
  const nextDay = dayOf(raw.next_to_day)
  return core('trade_wallet_record', {
    network,
    found: null,
    through_block: null,
    not_read: [],
    next:
      nextDay === null
        ? []
        : [{ tool: 'trade_wallet_record', arguments: { network, wallet: raw.wallet, to_day: nextDay }, why: 'The round trips before this page.' }],
    page: page(rows.length, null, raw.day_cut !== null && raw.day_cut !== undefined),
    body: {
      window: { from_day: dayOf(raw.from_day), to_day: dayOf(raw.to_day), from_block: null, to_block: null },
      rows,
      sums: {},
      sections: [{ name: 'round_trips', rows: records(raw.round_trips), sums: {} }],
      detail: pick(raw, detailKeys),
    },
  })
}

const SUBNET_SECTIONS = ['summary', 'wallets', 'trades', 'sandwiches'] as const

/** design.md row 20: four sections, never made up: a missing one must be named in `not_read`. */
function fitSubnetActivity(rec: RawRecording, raw: Json): Json {
  const detailKeys = ['subnet', 'owner']
  onlyKeys(rec.file, raw, ['schema', 'network', 'hint', 'window', 'not_read', 'possibly_truncated', 'topology_through_block', ...SUBNET_SECTIONS, ...detailKeys])
  const notRead = notReadOf(rec.file, raw.not_read)
  const sections = SUBNET_SECTIONS.map((name) => {
    if (!(name in raw) && !notRead.some((entry) => entry.part === name)) {
      throw new FitRefused(`${rec.file}: section ${name} is neither in the reply nor in not_read`)
    }
    const value = raw[name]
    return { name, rows: name === 'summary' ? (isJson(value) ? [value] : []) : records(value), sums: {} }
  })
  const heights = isJson(raw.topology_through_block)
    ? Object.values(raw.topology_through_block).map(readCount).filter((height) => height !== null)
    : []
  const cut = Array.isArray(raw.possibly_truncated) ? raw.possibly_truncated : []
  const window = isJson(raw.window) ? raw.window : {}
  // A success names the registration it matched; an unknown subnet is an error text.
  if (!isJson(raw.subnet)) throw new FitRefused(`${rec.file}: a success with no subnet registration`)
  return core('trade_subnet_activity', {
    network: networkOf('trade_subnet_activity', raw, rec.arguments),
    found: true,
    through_block: heights.length > 0 ? Math.min(...heights) : null,
    hint: text(raw.hint),
    not_read: [
      ...notRead,
      ...cut.map((part) => {
        if (typeof part !== 'string') throw new FitRefused(`${rec.file}: a possibly_truncated part that is no text`)
        return { part, code: 'may_be_cut', reason: 'The list may be cut.' }
      }),
    ],
    page: page(0, null, false),
    body: {
      window: { from_day: dayOf(window.start_timestamp_utc), to_day: dayOf(window.end_timestamp_utc), from_block: null, to_block: null },
      rows: [],
      sums: {},
      sections,
      detail: pick(raw, detailKeys),
    },
  })
}

// ---------------------------------------------------------------------------
// the rest of the 23

function foundOf(raw: Json, where: string): boolean {
  if (typeof raw.found !== 'boolean') throw new FitRefused(`${where}: no found flag`)
  return raw.found
}

function riskWordOf(where: string, risk: Json): Json {
  const setBy = text(risk.set_by)
  if (setBy === null) throw new FitRefused(`${where}: a risk with no set_by`)
  return { scale: 'risk', ...readRiskWord(risk.word), set_by: setBy }
}

function reasonsOf(where: string, raw: unknown): Json[] {
  return records(raw).map((reason) => {
    const plain = text(reason.plain)
    if (plain === null) throw new FitRefused(`${where}: a reason with no plain text`)
    return { plain, ...readStanding(reason.standing), code: text(reason.word) }
  })
}

/** design.md row 12. */
function fitTokenRisk(rec: RawRecording, raw: Json): Json {
  const detailKeys = [
    'asked_as', 'contract', 'deployer', 'deployment', 'exchange_ends', 'factory', 'founder', 'gas_wallets', 'holders',
    'model', 'pool_tokens', 'pools', 'pools_found', 'token',
  ]
  onlyKeys(rec.file, raw, ['schema', 'tool', 'network', 'address', 'found', 'risk', 'exposure', 'not_read', 'pools_truncated', 'parties_truncated', 'hint', ...detailKeys])
  const risk = isJson(raw.risk) ? raw.risk : {}
  onlyKeys(`${rec.file} risk`, risk, ['word', 'set_by', 'score', 'raised_by', 'raised_by_address', 'own'])
  const own = isJson(risk.own) ? risk.own : {}
  const address = text(raw.address)
  if (address === null) throw new FitRefused(`${rec.file}: no address`)
  const cut = (flag: unknown, part: string): Json[] => (flag === true ? [{ part, code: 'cut', reason: `The ${part} list was cut.` }] : [])
  const { word: _word, set_by: _setBy, ...riskRest } = risk
  return core('aml_token_risk', {
    network: networkOf('aml_token_risk', raw, rec.arguments),
    found: foundOf(raw, rec.file),
    through_block: null,
    not_read: [...notReadOf(rec.file, raw.not_read), ...cut(raw.pools_truncated, 'pools'), ...cut(raw.parties_truncated, 'parties')],
    page: page(0, null, false),
    hint: text(raw.hint),
    body: {
      subject: { kind: 'token', id: address },
      word: riskWordOf(rec.file, risk),
      reasons: reasonsOf(rec.file, own.reasons),
      exposure: isJson(raw.exposure) ? raw.exposure : null,
      detail: { ...pick(raw, detailKeys), risk: riskRest },
    },
  })
}

/** design.md row 13. */
function fitTransactionRisk(rec: RawRecording, raw: Json): Json {
  const detailKeys = ['me', 'direction', 'side_checked', 'movements', 'parties', 'touches', 'source_of_funds', 'reads', 'transaction']
  onlyKeys(rec.file, raw, ['schema', 'tool', 'network', 'found', 'risk', 'not_read', 'movements_truncated', 'hint', ...detailKeys])
  const risk = isJson(raw.risk) ? raw.risk : {}
  onlyKeys(`${rec.file} risk`, risk, ['word', 'set_by', 'raised_by', 'raised_by_role', 'reasons'])
  const transaction = isJson(raw.transaction) ? raw.transaction : {}
  const id = text(transaction.tx_hash) ?? text(rec.arguments.tx_hash)
  if (id === null) throw new FitRefused(`${rec.file}: no transaction id`)
  const { word: _word, set_by: _setBy, reasons: _reasons, ...riskRest } = risk
  return core('aml_transaction_risk', {
    network: networkOf('aml_transaction_risk', raw, rec.arguments),
    found: foundOf(raw, rec.file),
    through_block: null,
    not_read: [
      ...notReadOf(rec.file, raw.not_read),
      ...(raw.movements_truncated === true ? [{ part: 'movements', code: 'cut', reason: 'The movement list was cut.' }] : []),
    ],
    page: page(0, null, false),
    hint: text(raw.hint),
    body: {
      subject: { kind: 'transaction', id },
      word: riskWordOf(rec.file, risk),
      reasons: reasonsOf(rec.file, risk.reasons),
      exposure: null,
      detail: { ...pick(raw, detailKeys), risk: riskRest },
    },
  })
}

/** design.md rows 17 and 18. */
function fitSmartMoney(rec: RawRecording, raw: Json): Json {
  const detailKeys = ['token', 'style', 'rule']
  onlyKeys(rec.file, raw, ['schema', 'tool', 'network', 'day', 'rows', ...detailKeys])
  const day = dayOf(raw.day)
  const rows = records(raw.rows)
  return core(rec.tool, {
    network: networkOf(rec.tool, raw, rec.arguments),
    found: null,
    through_block: null,
    not_read: [],
    page: page(rows.length, rows.length, false),
    body: {
      window: day === null ? null : { from_day: day, to_day: day, from_block: null, to_block: null },
      rows,
      sums: {},
      sections: [],
      detail: pick(raw, detailKeys),
    },
  })
}

/** design.md row 21; the window's `days` goes to detail (TradeWindow holds days and blocks only). */
function fitTopCounterparties(rec: RawRecording, raw: Json): Json {
  const detailKeys = ['address', 'side']
  onlyKeys(rec.file, raw, ['schema', 'tool', 'network', 'window', 'counterparties', 'candidates_read', 'complete', 'hint', ...detailKeys])
  const window = isJson(raw.window) ? raw.window : {}
  onlyKeys(`${rec.file} window`, window, ['from_day', 'to_day', 'days'])
  const rows = records(raw.counterparties)
  return core('aml_top_counterparties', {
    network: networkOf('aml_top_counterparties', raw, rec.arguments),
    found: null,
    through_block: null,
    not_read: [],
    page: page(rows.length, null, raw.complete === false),
    hint: text(raw.hint),
    body: {
      window: { from_day: dayOf(window.from_day), to_day: dayOf(window.to_day), from_block: null, to_block: null },
      rows,
      sums: { candidates_read: readCount(raw.candidates_read) },
      sections: [],
      detail: { ...pick(raw, detailKeys), window_days: readCount(window.days) },
    },
  })
}

/** design.md row 22; the window's start height is its from_block, its day count and start time go to detail. */
function fitBridgeTopWallets(rec: RawRecording, raw: Json): Json {
  const detailKeys = ['direction', 'picked', 'endpoints']
  onlyKeys(rec.file, raw, ['schema', 'tool', 'network', 'window', 'wallets', 'rows_read', 'complete', 'hint', ...detailKeys])
  const window = isJson(raw.window) ? raw.window : {}
  onlyKeys(`${rec.file} window`, window, ['from_day', 'to_day', 'days', 'from_height', 'from_about_utc'])
  const rows = records(raw.wallets)
  return core('aml_bridge_top_wallets', {
    network: networkOf('aml_bridge_top_wallets', raw, rec.arguments),
    found: null,
    through_block: null,
    not_read: [],
    page: page(rows.length, null, raw.complete === false),
    hint: text(raw.hint),
    body: {
      window: { from_day: dayOf(window.from_day), to_day: dayOf(window.to_day), from_block: readCount(window.from_height), to_block: null },
      rows,
      sums: { rows_read: readCount(raw.rows_read) },
      sections: [],
      detail: { ...pick(raw, detailKeys), window: pick(window, ['days', 'from_about_utc']) },
    },
  })
}

/** design.md row 3: the layers are the candidates, one per layer. */
function fitSchema(rec: RawRecording, raw: Json): Json {
  const detailKeys = ['swap_links', 'address_card', 'notes', 'billed_units']
  onlyKeys(rec.file, raw, ['schema', 'network', 'built_at', 'source', 'cached', 'layers', ...detailKeys])
  const layers = isJson(raw.layers) ? Object.entries(raw.layers).filter(([, layer]) => isJson(layer)) : []
  const candidates = layers.map(([layer, value]) => ({ layer, ...(value as Json) }))
  return core('meta_schema', {
    network: networkOf('meta_schema', raw, rec.arguments),
    found: null,
    through_block: null,
    not_read: [],
    page: page(candidates.length, candidates.length, false),
    body: {
      kind: 'catalogue',
      matched: candidates.length > 0,
      candidates,
      source: { name: text(raw.source) ?? '', version: null, recorded_on: text(raw.built_at), cached: typeof raw.cached === 'boolean' ? raw.cached : null },
      detail: pick(raw, detailKeys),
    },
  })
}

/** design.md rows 8 and 9: `matched` says whether a match came; the matched entry goes to detail. */
function fitRegistryLookup(rec: RawRecording, raw: Json): Json {
  const detailKeys =
    rec.tool === 'meta_dex_lookup'
      ? ['took_for', 'covered', 'exchanges', 'families', 'swap_links', 'notes']
      : ['took_for', 'listed', 'exchanges']
  onlyKeys(rec.file, raw, ['schema', 'network', 'registry_version', 'registry_source', 'recorded_on', 'matched', 'candidates', 'hint', ...detailKeys])
  const match = isJson(raw.matched) ? raw.matched : null
  const candidates = records(raw.candidates)
  const version = readCount(raw.registry_version)
  return core(rec.tool, {
    network: networkOf(rec.tool, raw, rec.arguments),
    found: match !== null,
    through_block: null,
    not_read: [],
    page: page(candidates.length, candidates.length, false),
    hint: text(raw.hint),
    body: {
      kind: 'catalogue',
      matched: match !== null,
      candidates,
      source: { name: 'registry', version: version === null ? null : String(version), recorded_on: text(raw.recorded_on), cached: raw.registry_source === 'cached' },
      detail: { ...pick(raw, detailKeys), match },
    },
  })
}

/** design.md row 23, as corrected: a decode with movements is found; source_unavailable is a failed read. */
function fitDecode(rec: RawRecording, raw: Json): Json {
  const detailKeys = ['tx_hash', 'block_hash', 'decoder', 'version', 'outcome']
  onlyKeys(rec.file, raw, ['network', 'movements', 'swaps', ...detailKeys])
  const verdict = rawOutcome('dex_decode_transaction', rec.reply)
  if (verdict.case === 'failed') {
    return core('dex_decode_transaction', {
      network: networkOf('dex_decode_transaction', raw, rec.arguments),
      found: null,
      through_block: null,
      not_read: [],
      page: page(0, null, false),
      error_detail: { code: verdict.code, rule: 'dex_source', class: 'failed', fix: 'The source of the transaction was not read. Send the same call again once.', example: '' },
      body: null,
    })
  }
  const rows = records(raw.movements)
  return core('dex_decode_transaction', {
    network: networkOf('dex_decode_transaction', raw, rec.arguments),
    found: true,
    through_block: null,
    not_read: [],
    page: page(rows.length, rows.length, false),
    body: { window: null, rows, sums: {}, sections: [{ name: 'swaps', rows: records(raw.swaps), sums: {} }], detail: pick(raw, detailKeys) },
  })
}

// ---------------------------------------------------------------------------

type Fit = (rec: RawRecording, raw: Json) => Json

const FITS: Partial<Record<InvestigationTool, Fit>> = {
  graph_query: fitGraphQuery,
  graph_query_batch: fitGraphQueryBatch,
  meta_rules: (rec) => fitText(rec),
  meta_help: (rec) => fitText(rec),
  meta_network_capabilities: fitNetworkCapabilities,
  meta_session_context: fitSessionContext,
  meta_token_lookup: fitTokenLookup,
  aml_address_risk: fitAddressRisk,
  aml_exchange_deposit_check: fitDepositCheck,
  trade_volume_origin: fitVolumeOrigin,
  trade_wallet_record: fitWalletRecord,
  trade_subnet_activity: fitSubnetActivity,
  aml_token_risk: fitTokenRisk,
  aml_transaction_risk: fitTransactionRisk,
  trade_smart_flow: fitSmartMoney,
  trade_token_smart_money: fitSmartMoney,
  aml_top_counterparties: fitTopCounterparties,
  aml_bridge_top_wallets: fitBridgeTopWallets,
  meta_schema: fitSchema,
  meta_dex_lookup: fitRegistryLookup,
  meta_exchange_lookup: fitRegistryLookup,
  dex_decode_transaction: fitDecode,
}

/** The error reply of any tool: body null, the error read from the server object or the text. */
function fitError(rec: RawRecording): Fitted {
  const structured = replyStructured(rec.reply)
  const detail = errorFromServer(structured?.error_detail)
  const reading = detail === null ? readToolText(replyText(rec.reply)) : null
  if (reading?.kind === 'not_found') return { ok: false, why: 'a not-found text: its body needs the wave-2 builder' }
  const errorDetail = detail ?? (reading?.kind === 'error' ? reading.detail : null)
  return {
    ok: true,
    reply: core(rec.tool, {
      network: networkOf(rec.tool, null, rec.arguments),
      found: null,
      through_block: null,
      not_read: [],
      page: page(0, null, false),
      error_detail: errorDetail,
      body: null,
    }),
  }
}

/** One raw recording fitted into result.v2, or why it is not. */
export function fitRecording(rec: RawRecording): Fitted {
  if (rec.reply.isError === true) return fitError(rec)
  const fit = FITS[rec.tool]
  if (fit === undefined) return { ok: false, why: 'no fit yet: the wave-2 builder of this tool' }
  const raw = replyStructured(rec.reply)
  if (raw === null && rec.tool !== 'meta_rules' && rec.tool !== 'meta_help') return { ok: false, why: 'no structured content' }
  try {
    return { ok: true, reply: fit(rec, raw ?? {}) }
  } catch (error) {
    if (error instanceof FitRefused) return { ok: false, why: error.message }
    throw error
  }
}
