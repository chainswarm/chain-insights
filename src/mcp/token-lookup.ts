/**
 * meta_evm_token_lookup: a ticker or a token name becomes its contracts.
 *
 * A local tool of the proxy. It sends one anchored facts read of the Asset
 * lookup by symbol, the same read by name when the symbol answers nothing, and
 * then one topology read of the creator and the factory of the first 10
 * candidates. Nothing is matched here: the graph server matches the symbol or
 * the name, case-insensitively and exactly, and orders the rows verified
 * first, then oldest first. The proxy keeps that order.
 *
 * The read also asks the server how many contracts match (match_count). One
 * call lists 15 of them, from `offset`. When more match, the answer says so
 * and names the offset of the next call: the agent reads on only when the
 * question needs it, so a ticker with a hundred copies costs one page, not a
 * hundred rows read twice. A server that does not count yet is read without
 * the count, and the answer says the list is a part.
 *
 * Tickers collide on purpose: clones reuse a symbol to borrow its trust. The
 * tool never picks one. The description below is the contract with every
 * host, Claude Desktop chat included, which reads no skill.
 */

import { ANSWER_HINT } from './answer-hint.js'
import { DexRegistryError, normalizeDexNetwork } from './dex-registry.js'
import { isEpochMs, utcText } from './timestamp-text.js'
import { answered, failedWith, respond, type ToolOutcome, type ToolReply } from './result/decide.js'

export const META_TOKEN_LOOKUP_TOOL = 'meta_evm_token_lookup'
export const META_TOKEN_LOOKUP_SCHEMA = 'chain-insights.meta-token-lookup.v2' as const
export const META_TOKEN_LOOKUP_TITLE = 'Token by ticker or name'
export const META_TOKEN_LOOKUP_DESCRIPTION =
  'Call this first when a question names a token by its ticker or name and gives no contract ' +
  '(TCITY, USDG, SPCX). It returns the contracts on the network that carry that symbol, ' +
  'verified first, then oldest first: 15 of them from offset, with match_count, the count of all of them, ' +
  'and the creator of the first 10. When next_offset is set, more match: call again with offset set to it to read on. ' +
  'Tickers collide: never treat the first row as the token. ' +
  'When several match, name them and ask, or pick by the evidence the user gave. Zero candidates ' +
  'means no contract carries the symbol: say so, and do not search the web.'
export const META_TOKEN_LOOKUP_ANNOTATIONS = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: false,
} as const
export const META_TOKEN_LOOKUP_ARGS = ['network', 'symbol', 'offset'] as const

/** The candidates of one call. */
export const CANDIDATES_MAX = 15
/** The leading candidates of one call whose creator and factory are read. */
export const CREATORS_MAX = 10
/** The rows of the read with no page: 25 and one more, so a full read says there are more. */
export const ROWS_READ = 26
export const SYMBOL_MAX = 64
/** The largest offset a call may name. */
export const OFFSET_MAX = 100_000

export const ADDRESS_INPUT_HINT = 'an address is already an anchor: read it on USE topology'

export interface TokenCandidate {
  contract: string
  symbol: string | null
  name: string | null
  token_standard: string | null
  decimals: number | null
  verified: boolean
  verification_source: string | null
  first_seen_timestamp: number | null
  first_seen_timestamp_utc: string | null
  creator: string | null
  factory: string | null
}

export interface MetaTokenLookupResult {
  schema: typeof META_TOKEN_LOOKUP_SCHEMA
  network: string
  query: string
  matched_on: 'symbol' | 'name' | null
  candidates: TokenCandidate[]
  /** More contracts carry the key than the candidates listed. */
  truncated: boolean
  /** How many contracts carry the key, counted by the server; null when the server does not count. */
  match_count: number | null
  /** The place of the first candidate among all the matches: 0 is the first call. */
  offset: number
  /** The offset of the call that reads on, or null when this call reached the last match. */
  next_offset: number | null
  /** How many of the candidates, from the first, had their creator and factory read. */
  creators_read: number
  /** With exactly one verified candidate: how many of the candidates listed were first seen after it. */
  first_seen_after_verified: { verified_contract: string; count: number; at_least: boolean } | null
  hint: string
}

/** One graph_query or graph_query_batch reply as the remote client returns it. */
export type GraphAnswer = {
  content?: unknown[]
  structuredContent?: unknown
  isError?: boolean
}

export interface TokenToolDependencies {
  /** One graph_query through the proxy's remote client, billed as any read. */
  graphQuery: (args: { network: string; query: string }) => Promise<GraphAnswer>
  /** One graph_query_batch through the proxy's remote client, billed as any read. */
  graphQueryBatch: (args: {
    network: string
    queries: Array<{ id: string; query: string }>
  }) => Promise<GraphAnswer>
  /** The reason no read can be sent now, or undefined when the graph is reachable. */
  unavailable?: () => Promise<string | undefined> | string | undefined
  /** The text of a call that threw: payment required, transport. */
  describeFailure: (err: unknown) => string
}

const ADDRESS_FORM = /^0x[0-9a-fA-F]{40}$/
const CONTRACT_FORM = /^0x[0-9a-f]{40}$/
// A string literal of the read holds no double quote, no backslash and no
// control character: the symbol is refused rather than escaped, so the read the
// server receives is always the read written here.
function unsafeLiteral(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0)!
    if (char === '"' || char === '\\' || code < 0x20 || code === 0x7f) return true
  }
  return false
}
const CODE_PREFIX = /^([a-z][a-z0-9_]*):\s*/
// Codes of a read that was stopped, not refused: the same read may answer later.
const TRANSIENT_CODE =
  /(timeout|memory_limit|cpu_limit|busy|_failed$|rate_limited|unavailable|too_large|node_error)/

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/**
 * The facts Asset read by symbol or by name. `counted` asks the server for the
 * number of contracts that match, on every row. `newest` reads the newest 25
 * instead of verified first, then oldest first. With neither it is the read
 * every server admits. With a page it is the counted read of `limit` rows
 * from `offset`.
 */
export function assetQuery(
  key: 'symbol' | 'name',
  value: string,
  form: 'plain' | 'counted' | 'newest' = 'plain',
  page?: { offset: number; limit: number }
): string {
  if (page !== undefined) {
    return (
      `USE facts MATCH (t:Asset {${key}: "${value}"}) ` +
      'RETURN t.asset_contract AS contract, t.asset_symbol AS symbol, t.name AS name, ' +
      't.token_standard AS token_standard, t.decimals AS decimals, t.verified AS verified, ' +
      't.verification_source AS verification_source, t.first_seen_timestamp AS first_seen_timestamp, ' +
      `t.match_count AS match_count${page.offset > 0 ? ` SKIP ${page.offset}` : ''} LIMIT ${page.limit}`
    )
  }
  return (
    `USE facts MATCH (t:Asset {${key}: "${value}"}) ` +
    'RETURN t.asset_contract AS contract, t.asset_symbol AS symbol, t.name AS name, ' +
    't.token_standard AS token_standard, t.decimals AS decimals, t.verified AS verified, ' +
    't.verification_source AS verification_source, t.first_seen_timestamp AS first_seen_timestamp' +
    (form === 'counted' ? ', t.match_count AS match_count' : '') +
    (form === 'newest' ? ' ORDER BY t.first_seen_timestamp DESC LIMIT 25' : ` LIMIT ${ROWS_READ}`)
  )
}

/**
 * The topology read of who deployed each of a few contracts, in one read: the
 * contract, the deploying address and the transaction's sender.
 */
export function creatorsQuery(contracts: string[]): string {
  return (
    'USE topology MATCH (f:Address)-[d:DEPLOYED_CONTRACT]->(t:Address) ' +
    `WHERE t.address IN [${contracts.map((contract) => `"${contract}"`).join(', ')}] ` +
    `RETURN t.address AS contract, f.address AS factory, d.tx_origin AS creator LIMIT ${contracts.length}`
  )
}

const textOrNull = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value : null

const numberOrNull = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)))
    return Number(value)
  return null
}

const addressOrNull = (value: unknown): string | null =>
  typeof value === 'string' && ADDRESS_FORM.test(value.trim()) ? value.trim().toLowerCase() : null

function verifiedOf(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value === 1
  if (typeof value === 'string') return ['true', '1'].includes(value.trim().toLowerCase())
  return false
}

function answerText(answer: GraphAnswer): string {
  return (Array.isArray(answer.content) ? answer.content : [])
    .map((block) => (isRecord(block) && typeof block.text === 'string' ? block.text : ''))
    .filter(Boolean)
    .join('\n')
    .trim()
}

export type Refusal = { code: string; text: string; transient: boolean }

/** A graph_query answer that did not answer: its code, its text, and whether the same read may answer later. */
export function refusalOf(answer: GraphAnswer): Refusal {
  const text = answerText(answer)
  const detail = isRecord(answer.structuredContent)
    ? answer.structuredContent.error_detail
    : undefined
  const detailCode = isRecord(detail) && typeof detail.code === 'string' ? detail.code : ''
  const detailClass = isRecord(detail) && typeof detail.class === 'string' ? detail.class : ''
  const named = detailCode || CODE_PREFIX.exec(text)?.[1] || ''
  // A refusal that names no class is a stop only when its code says so; a
  // refusal in plain words ("unknown label Asset") is a server that lacks the read.
  const transient = detailClass ? detailClass !== 'refused' : TRANSIENT_CODE.test(named)
  const code = named || 'not_served'
  return { code, text: text || `${code}: the graph endpoint refused the read`, transient }
}

/**
 * The code the server sent with its error, in its error object or at the head
 * of its text, or null. Unlike refusalOf, an error with no code stays null: it
 * is never read as a server that lacks the read.
 */
export function serverCodeOf(answer: GraphAnswer): string | null {
  const detail = isRecord(answer.structuredContent) ? answer.structuredContent.error_detail : undefined
  if (isRecord(detail) && typeof detail.code === 'string' && detail.code !== '') return detail.code
  return CODE_PREFIX.exec(answerText(answer))?.[1] ?? null
}

/** The result rows of a graph_query answer, or null when it holds none. */
function rowsOf(answer: GraphAnswer): Array<Record<string, unknown>> | null {
  const facts = isRecord(answer.structuredContent) ? answer.structuredContent.facts : undefined
  const query = isRecord(facts) ? facts.query : undefined
  const results = isRecord(query) ? query.results : undefined
  return Array.isArray(results) ? results.filter(isRecord) : null
}

export type Member = { id?: unknown; ok?: unknown; results?: unknown; error?: unknown }

/** The members of a graph_query_batch answer by id. */
export function membersOf(answer: GraphAnswer): Map<string, Member> {
  const facts = isRecord(answer.structuredContent) ? answer.structuredContent.facts : undefined
  const queries = isRecord(facts) ? facts.queries : undefined
  const members = new Map<string, Member>()
  if (Array.isArray(queries)) {
    for (const member of queries)
      if (isRecord(member) && typeof member.id === 'string') members.set(member.id, member)
  }
  return members
}

function candidateOf(row: Record<string, unknown>): TokenCandidate | null {
  const contract = textOrNull(row.contract)?.trim().toLowerCase()
  if (!contract) return null
  const firstSeen = numberOrNull(row.first_seen_timestamp)
  return {
    contract,
    symbol: textOrNull(row.symbol),
    name: textOrNull(row.name),
    token_standard: textOrNull(row.token_standard),
    decimals: numberOrNull(row.decimals),
    verified: verifiedOf(row.verified),
    verification_source: textOrNull(row.verification_source),
    first_seen_timestamp: firstSeen,
    first_seen_timestamp_utc: isEpochMs(firstSeen) ? utcText(firstSeen) : null,
    creator: null,
    factory: null,
  }
}

type Read =
  | { kind: 'rows'; rows: Array<Record<string, unknown>> }
  | { kind: 'not_served'; refusal: Refusal }
  | { kind: 'failed'; text: string }

async function readAssets(
  deps: TokenToolDependencies,
  network: string,
  key: 'symbol' | 'name',
  value: string,
  form: 'plain' | 'counted',
  page?: { offset: number; limit: number }
): Promise<Read> {
  let answer: GraphAnswer
  try {
    answer = await deps.graphQuery({ network, query: assetQuery(key, value, form, page) })
  } catch (err) {
    return { kind: 'failed', text: deps.describeFailure(err) }
  }
  const rows = rowsOf(answer)
  if (answer.isError !== true && rows !== null) return { kind: 'rows', rows }
  const refusal = refusalOf(answer)
  if (answer.isError === true && refusal.transient) return { kind: 'failed', text: refusal.text }
  return { kind: 'not_served', refusal }
}

/**
 * The creator and the factory of the first candidates, written in place, in
 * one read. Returns why they were not read, or null when the read answered. A
 * contract the read holds no row for keeps its creator empty with no note:
 * the graph holds no deployment for it.
 */
async function readCreators(
  deps: TokenToolDependencies,
  network: string,
  candidates: TokenCandidate[]
): Promise<string | null> {
  const contracts = [
    ...new Set(candidates.map((c) => c.contract).filter((c) => CONTRACT_FORM.test(c))),
  ]
  if (contracts.length === 0) return `${candidates.length} of ${candidates.length}`
  let answer: GraphAnswer
  try {
    answer = await deps.graphQuery({ network, query: creatorsQuery(contracts) })
  } catch (err) {
    return `${candidates.length} of ${candidates.length}: ${deps.describeFailure(err)}`
  }
  const rows = rowsOf(answer)
  if (answer.isError === true || rows === null) {
    return `${candidates.length} of ${candidates.length}: ${refusalOf(answer).text}`
  }
  const found = new Map<string, { creator: string | null; factory: string | null }>()
  for (const row of rows) {
    const contract = addressOrNull(row.contract)
    if (contract && !found.has(contract))
      found.set(contract, { creator: addressOrNull(row.creator), factory: addressOrNull(row.factory) })
  }
  for (const candidate of candidates) {
    const read = found.get(candidate.contract)
    if (read) Object.assign(candidate, read)
  }
  const unread = candidates.length - candidates.filter((c) => CONTRACT_FORM.test(c.contract)).length
  return unread === 0 ? null : `${unread} of ${candidates.length}`
}

const NO_WEB =
  'Do not search the web and do not guess a contract: a web page is not a contract on this network.'

function hintFor(
  result: Omit<MetaTokenLookupResult, 'hint'>,
  creatorsNotRead: string | null
): string {
  const { network, query, candidates, matched_on, truncated, match_count, offset, next_offset } =
    result
  const later = result.first_seen_after_verified
  const parts: string[] = [ANSWER_HINT]
  if (candidates.length === 0 && offset > 0) {
    parts.push(
      `No contract on ${network} that carries "${query}" stands at offset ${offset}: the list ends before it. ` +
        'Call again with offset 0 for the first candidates.'
    )
    return parts.join(' ')
  }
  if (candidates.length === 0) {
    parts.push(
      `No contract on ${network} carries the symbol or the name "${query}". Say so in one line. ${NO_WEB} ` +
        'Ask the user for the contract if they have one.'
    )
    return parts.join(' ')
  }
  if (matched_on === 'name') {
    parts.push(`No contract carries "${query}" as its symbol; these carry it as their name.`)
  }
  const readOn =
    next_offset === null
      ? ''
      : ` Call ${META_TOKEN_LOOKUP_TOOL} again with offset ${next_offset} to read the next ones, when the question needs them.`
  if (candidates.length === 1 && !truncated && offset === 0) {
    parts.push(
      `One contract on ${network} carries "${query}": ${candidates[0]!.contract}. ` +
        'Say it is the only one on this network, then read it by this full contract on USE topology.'
    )
  } else {
    if (!truncated && offset === 0) {
      parts.push(`${candidates.length} contracts on ${network} carry "${query}".`)
    } else if (match_count === null) {
      parts.push(
        `More than ${candidates.length} contracts on ${network} carry "${query}": how many is not in this answer. ` +
          `candidates lists the ${candidates.length} oldest, the verified first. ` +
          `The list is a part: never give ${candidates.length} as the count, say "more than ${candidates.length}", and never say that none exist beyond it.${readOn}`
      )
    } else {
      parts.push(
        `${match_count} contracts on ${network} carry "${query}". candidates lists ${candidates.length} of them, ` +
          `from number ${offset + 1}, verified first, then oldest first. ` +
          `The list is a part: the count is ${match_count}, never the number of rows.${readOn}`
      )
    }
    parts.push(
      'Tickers collide: never treat the first row as the token. Name them, each contract in full, ' +
        'with its creator and first seen time, and ask which one the user means, or pick one by the evidence the user gave ' +
        '(a creator, a launch date, a price move) and say why.'
    )
  }
  if (later && later.count > 0) {
    parts.push(
      `${later.at_least ? 'At least ' : ''}${later.count} of them ${later.count === 1 ? 'was' : 'were'} first seen after the verified contract ${later.verified_contract}: ` +
        'each took a symbol that a verified token already carried. That is a copy of the name. A copied name alone is not proof of a scam.'
    )
  }
  if (later && later.at_least) {
    parts.push(
      `This answer does not list every contract first seen after the verified contract ${later.verified_contract}: ` +
        'it lists the oldest only. How many were made after it is not known from this answer' +
        `${later.count === 0 ? ', and a list that shows none does not mean none exist' : ''}. ` +
        'Never answer that none, or no contract, was created after it; say the list holds the oldest contracts and the later ones are not in it.'
    )
  }
  if (result.creators_read < candidates.length) {
    parts.push(
      `creator and factory are read for the first ${result.creators_read} candidates only. They are empty on the others because they were not read, ` +
        `not because the chain holds none: call again with offset ${offset + result.creators_read} to read them.`
    )
  }
  if (creatorsNotRead) {
    parts.push(
      `The creators were not read for ${creatorsNotRead}. creator and factory are empty there because the read failed, ` +
        'not because the chain holds none.'
    )
  }
  parts.push('Write every contract and creator in full, 0x plus 40 hex characters.')
  return parts.join(' ')
}

/** The offset argument: a whole number from 0, absent is 0. Null when it is neither. */
function offsetOf(value: unknown): number | null {
  if (value === undefined || value === null) return 0
  const offset = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0 || offset > OFFSET_MAX)
    return null
  return offset
}

/** meta_evm_token_lookup, {network, symbol, offset}. Every argument is checked before a read is sent. */
async function readMetaTokenLookup(
  args: unknown,
  deps: TokenToolDependencies
): Promise<ToolOutcome> {
  const record = isRecord(args) ? args : {}
  let network: string
  try {
    network = normalizeDexNetwork(record.network)
  } catch (err) {
    return failedWith(
      err instanceof DexRegistryError ? err.message : `invalid_network: ${(err as Error).message}`
    )
  }
  if (typeof record.symbol !== 'string' || record.symbol.trim() === '') {
    return failedWith(
      'invalid_symbol: symbol is required: the ticker or the name as the user wrote it, for example TCITY'
    )
  }
  const symbol = record.symbol.trim()
  if (symbol.length > SYMBOL_MAX) {
    return failedWith(`invalid_symbol: symbol holds at most ${SYMBOL_MAX} characters`)
  }
  const offset = offsetOf(record.offset)
  if (offset === null) {
    return failedWith(
      `invalid_offset: offset is a whole number from 0 to ${OFFSET_MAX}: the next_offset of the answer before. Leave it out for the first candidates.`
    )
  }
  const base = {
    schema: META_TOKEN_LOOKUP_SCHEMA,
    network,
    query: symbol,
  }
  const empty = {
    ...base,
    matched_on: null,
    candidates: [],
    truncated: false,
    match_count: null,
    offset,
    next_offset: null,
    creators_read: 0,
    first_seen_after_verified: null,
  }

  if (ADDRESS_FORM.test(symbol)) {
    const address = symbol.toLowerCase()
    return answered({
      ...empty,
      hint: `${ANSWER_HINT} ${address} is a contract address, not a ticker: ${ADDRESS_INPUT_HINT}. Send no token lookup for it.`,
    })
  }
  if (unsafeLiteral(symbol)) {
    return failedWith(
      'invalid_symbol: a symbol holds no double quote, backslash or control character. Send the ticker or the name as plain text.'
    )
  }

  const unavailable = await deps.unavailable?.()
  if (unavailable) {
    return failedWith(
      `No token read was sent: ${unavailable} The lookup has no answer yet, which is not "no contract": try again later, or ask the user for the contract. ${NO_WEB}`
    )
  }

  // One read: the page of candidates with the count of all of them. A server
  // that does not count refuses it; the read with no count is the one every
  // server admits, and it has no page.
  const page = { offset, limit: CANDIDATES_MAX }
  let counted = true
  let matchedOn: 'symbol' | 'name' = 'symbol'
  let read = await readAssets(deps, network, 'symbol', symbol, 'counted', page)
  if (read.kind === 'not_served' && offset === 0) {
    counted = false
    read = await readAssets(deps, network, 'symbol', symbol, 'plain')
  }
  if (read.kind === 'rows' && read.rows.length === 0) {
    matchedOn = 'name'
    read = counted
      ? await readAssets(deps, network, 'name', symbol, 'counted', page)
      : await readAssets(deps, network, 'name', symbol, 'plain')
  }
  if (read.kind === 'failed') {
    return failedWith(
      `The token read failed: ${read.text} This is not "no contract": send the same lookup again once, or ask the user for the contract. ${NO_WEB}`
    )
  }
  if (read.kind === 'not_served') {
    return answered({
      ...empty,
      hint:
        `${ANSWER_HINT} This lookup gave no answer (${read.refusal.code}). ` +
        `That is not "no contract carries ${symbol}": ask the user for the token's contract, 0x plus 40 hex characters. ${NO_WEB}`,
    })
  }

  const candidates = read.rows
    .slice(0, CANDIDATES_MAX)
    .map(candidateOf)
    .filter((candidate): candidate is TokenCandidate => candidate !== null)
  const reached = offset + read.rows.length
  const count = counted ? numberOrNull(read.rows[0]?.match_count) : null
  // More match than this call lists: the count says so, or the read with no
  // count came back full.
  const truncated =
    count !== null
      ? count > reached
      : counted
        ? read.rows.length >= CANDIDATES_MAX
        : read.rows.length > CANDIDATES_MAX
  let matchCount: number | null
  if (read.rows.length === 0) matchCount = offset === 0 ? 0 : null
  else if (count !== null) matchCount = Math.max(count, reached)
  else if (counted) matchCount = truncated ? null : reached
  // The read with no count holds every match when it came back short of full.
  else matchCount = read.rows.length < ROWS_READ ? read.rows.length : null
  const nextOffset = truncated && counted ? offset + candidates.length : null

  const verified = candidates.filter((candidate) => candidate.verified)
  const anchor =
    offset === 0 && verified.length === 1 && verified[0]!.first_seen_timestamp !== null
      ? verified[0]!
      : null
  const firstSeenAfterVerified: MetaTokenLookupResult['first_seen_after_verified'] = anchor
    ? {
        verified_contract: anchor.contract,
        count: candidates.filter(
          (candidate) =>
            candidate.first_seen_timestamp !== null &&
            candidate.first_seen_timestamp > anchor.first_seen_timestamp!
        ).length,
        // The later contracts stand at the end of the order: a list that was cut hides them.
        at_least: truncated,
      }
    : null

  // The creator and the factory of the first candidates only: the ones an
  // agent names first. The others are read by the call that starts at them.
  const withCreators = candidates.slice(0, CREATORS_MAX)
  const creatorsNotRead =
    withCreators.length > 0 ? await readCreators(deps, network, withCreators) : null
  const result = {
    ...base,
    matched_on: candidates.length > 0 ? matchedOn : null,
    candidates,
    truncated,
    match_count: matchCount,
    offset,
    next_offset: nextOffset,
    creators_read: withCreators.length,
    first_seen_after_verified: firstSeenAfterVerified,
  }
  return answered({ ...result, hint: hintFor(result, creatorsNotRead) })
}

/** meta_evm_token_lookup: the reply in result.v2, built from what the read found. */
export async function handleMetaTokenLookup(args: unknown, deps: TokenToolDependencies): Promise<ToolReply> {
  return respond('meta_evm_token_lookup', args, await readMetaTokenLookup(args, deps))
}
