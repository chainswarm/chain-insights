import { isEpochMs, utcText, withTimestampTextResult } from './timestamp-text.js'

export interface McpTextResult {
  content?: Array<{ type: string; text?: string }>
  structuredContent?: unknown
  isError?: boolean
}

/**
 * The refusal envelope of the graph server, as the reply carries it in
 * `structuredContent.error_detail`. `class` is one of `refused`, `killed`,
 * `capacity` or `failed`, and it decides the caller's next move.
 */
export interface McpErrorDetail {
  code?: string
  rule?: string
  class?: string
  fix?: string
  example?: string
}

const ERROR_DETAIL_FIELDS = ['code', 'rule', 'class', 'fix', 'example'] as const

/**
 * A tool reply flagged `isError`: the server answered, and its answer is an
 * error. It is never a failure of the connection, so no caller may report it
 * as an unreachable endpoint. `message` is the server's own text and
 * `errorDetail` is the envelope of the reply, absent when the reply has none.
 */
export class McpToolError extends Error {
  readonly errorDetail?: McpErrorDetail

  constructor(message: string, errorDetail?: McpErrorDetail) {
    super(message)
    this.name = 'McpToolError'
    if (errorDetail) this.errorDetail = errorDetail
  }
}

export interface McpPrintOptions {
  tool?: string
  json?: boolean
}

// What a switched-off or lagging chain layer means for the caller, in the line
// under the server's text. The endpoint answered, so the endpoint is up, and
// the other two layers do not depend on the chain node.
const CHAIN_UNAVAILABLE_MEANING =
  'the chain layer is off or behind. The endpoint is up. USE topology and USE facts still work.'

/**
 * How `cia mcp call` shows an McpToolError: the server's own text, then one
 * line built from its error_detail, `code <code> · class <class> · <fix>`. A
 * reply with no error_detail is the server text alone. For `chain_unavailable`
 * the line also says what the code means for the caller.
 */
export function formatMcpToolError(err: McpToolError): string {
  const detail = err.errorDetail
  if (!detail) return err.message
  const parts: string[] = []
  if (detail.code) parts.push(`code ${detail.code}`)
  if (detail.class) parts.push(`class ${detail.class}`)
  if (detail.fix) parts.push(detail.fix)
  if (detail.code === 'chain_unavailable') parts.push(CHAIN_UNAVAILABLE_MEANING)
  if (parts.length === 0) return err.message
  return `${err.message}\n  ${parts.join(' · ')}`
}

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** The text fields of `structuredContent.error_detail`, or undefined when it has none. */
function errorDetailOf(structuredContent: unknown): McpErrorDetail | undefined {
  if (!isRecord(structuredContent) || !isRecord(structuredContent.error_detail)) return undefined
  const detail: McpErrorDetail = {}
  for (const field of ERROR_DETAIL_FIELDS) {
    const value = structuredContent.error_detail[field]
    if (typeof value === 'string') detail[field] = value
  }
  return Object.keys(detail).length > 0 ? detail : undefined
}

function displayValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function formatTable(rows: Array<JsonRecord>): string[] {
  if (rows.length === 0) return []
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))]
  const values = rows.map((row) => columns.map((column) => displayValue(row[column])))
  const widths = columns.map((column, index) =>
    Math.max(column.length, ...values.map((row) => row[index]?.length ?? 0))
  )
  const line = (row: string[]): string =>
    row
      .map((value, index) => (index === row.length - 1 ? value : value.padEnd(widths[index] ?? 0)))
      .join(' | ')
  return [line(columns), widths.map((width) => '-'.repeat(width)).join('-+-'), ...values.map(line)]
}

/**
 * What a query cost. A query costs its rows or its time on the database,
 * whichever is larger, and at least the floor: the server states the bill as
 * billed_units and the part that set it as billed_by (answer, time or floor).
 * A server that states no bill is read by billable_units, the units of the rows.
 */
function billedUnitsLine(query: JsonRecord): string | null {
  const units = query.billed_units ?? query.billable_units
  if (units === undefined) return null
  const by = typeof query.billed_by === 'string' && query.billed_by !== '' ? query.billed_by : null
  return `Billed units: ${displayValue(units)}${by ? ` (by ${by})` : ''}`
}

function formatGraphResult(value: JsonRecord, fallbackTool?: string): string | null {
  const facts = isRecord(value.facts) ? value.facts : undefined
  const query = facts && isRecord(facts.query) ? facts.query : undefined
  const queries = facts && Array.isArray(facts.queries) ? facts.queries : undefined
  if (!query && !queries) return null

  const lines = [`Tool: ${displayValue(value.tool) || fallbackTool || 'MCP result'}`]
  const subject = isRecord(value.subject)
    ? value.subject
    : facts && isRecord(facts.subject)
      ? facts.subject
      : undefined
  if (subject?.network !== undefined) lines.push(`Network: ${displayValue(subject.network)}`)

  if (query) {
    const results = Array.isArray(query.results) ? query.results.filter(isRecord) : []
    if (query.count !== undefined) lines.push(`Rows: ${displayValue(query.count)}`)
    else lines.push(`Rows: ${results.length}`)
    const billed = billedUnitsLine(query)
    if (billed) lines.push(billed)
    if (query.elapsed_ms !== undefined) lines.push(`Elapsed: ${displayValue(query.elapsed_ms)} ms`)
    if (query.truncated !== undefined) lines.push(`Truncated: ${displayValue(query.truncated)}`)
    if (query.error !== undefined) lines.push(`Error: ${displayValue(query.error)}`)
    if (results.length > 0) lines.push('', 'Results:', ...formatTable(results))
    else lines.push('', 'Results: none')
  }

  if (queries) {
    lines.push(`Queries: ${queries.length}`)
    for (const entry of queries) {
      if (!isRecord(entry)) continue
      const id = displayValue(entry.id) || 'query'
      const results = Array.isArray(entry.results) ? entry.results.filter(isRecord) : []
      lines.push('', `[${id}]`)
      if (entry.error !== undefined) lines.push(`Error: ${displayValue(entry.error)}`)
      lines.push(`Rows: ${displayValue(entry.count ?? results.length)}`)
      const billed = entry.billed_units !== undefined ? billedUnitsLine(entry) : null
      if (billed) lines.push(billed)
      if (results.length > 0) lines.push(...formatTable(results))
      else lines.push('Results: none')
    }
  }

  return lines.join('\n')
}

/**
 * Formats one MCP text block for terminal output. JSON is indented when the
 * caller requests `--json`; graph query envelopes are rendered as a compact
 * result summary and table by default.
 */
export function formatMcpTextContent(
  text: string,
  tool?: string,
  options: Pick<McpPrintOptions, 'json'> = {}
): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    return text
  }

  if (options.json) {
    try {
      return JSON.stringify(parsed, null, 2)
    } catch {
      return text
    }
  }

  if (isRecord(parsed)) {
    return formatGraphResult(parsed, tool) ?? JSON.stringify(parsed, null, 2)
  }
  return displayValue(parsed)
}

/**
 * Prints the text blocks of an MCP tool result to stdout. When the result is
 * flagged `isError`, throws an McpToolError with the tool's error text instead
 * — MCP `callTool` returns tool errors as ordinary results (it does not
 * reject), so callers must surface them as failures (non-zero exit) rather than
 * printing to stdout and exiting 0. The error keeps the `error_detail` of the
 * reply, so a caller can tell a refused query from a dead endpoint.
 */
/** The tools whose rows carry the `_utc` and `_eth` twins, the same two the proxy adds (src/mcp/proxy.ts). */
function isGraphReadTool(tool?: string): boolean {
  return tool === 'graph_query' || tool === 'graph_query_batch'
}

/**
 * A graph reply with the twins the proxy writes for a host: `<column>_utc`
 * beside every timestamp and `<column>_eth` beside every wei balance. The
 * shell path printed the server row as it arrived (chain-insights #509), so a
 * person reading `cia mcp call` got the raw milliseconds and the raw wei.
 * The text block the server sends is the JSON of its structured content, so
 * both are rewritten together; a result with no structured content is read
 * from its text block first.
 */
export function withGraphTwins(result: McpTextResult, tool?: string): McpTextResult {
  if (!isGraphReadTool(tool) || result.isError) return result
  const only = (result.content ?? []).length === 1 && result.content?.[0]?.type === 'text' ? result.content[0] : null
  let structured = result.structuredContent
  if (structured === undefined && only?.text) {
    try {
      structured = JSON.parse(only.text) as unknown
    } catch {
      return result
    }
  }
  const twinned = withTimestampTextResult({ ...result, structuredContent: structured })
  return twinned.structuredContent === structured && result.structuredContent !== undefined ? result : twinned
}

export function printMcpTextContent(result: McpTextResult, options: McpPrintOptions = {}): void {
  result = withGraphTwins(result, options.tool)
  const texts = (result.content ?? [])
    .filter((item) => item.type === 'text')
    .map((item) => item.text ?? '')

  if (result.isError) {
    throw new McpToolError(
      texts.join('\n').trim() || 'MCP tool returned an error',
      errorDetailOf(result.structuredContent)
    )
  }

  for (const text of texts) console.log(formatMcpTextContent(text, options.tool, options))
}

// ---------------------------------------------------------------------------
// A tool reply in chain-insights.result.v2, for a person in a terminal

/** What to print for one reply: where, the text, and whether the command failed. */
export interface PrintedReply {
  readonly stream: 'stdout' | 'stderr'
  readonly text: string
  readonly failed: boolean
}

function isToolResult(value: unknown): value is JsonRecord {
  return isRecord(value) && (value.schema === 'chain-insights.result.v2' || value.schema === 'chain-insights.result.v3')
}

/** An error reply in one line: the code and the argument or rule it names, then its words. */
export function errorLineOf(detail: JsonRecord): string {
  const code = displayValue(detail.code) || 'error'
  const rule = displayValue(detail.rule)
  const fix = displayValue(detail.fix).replace(/\s+/g, ' ').trim()
  const example = displayValue(detail.example).trim()
  return `${code}${rule ? ` (${rule})` : ''}: ${fix}${example ? ` Example: ${example}` : ''}`
}

function jsonBlock(label: string, value: unknown): string[] {
  if (!isRecord(value) || Object.keys(value).length === 0) return []
  return ['', `${label}:`, ...JSON.stringify(value, null, 2).split('\n').map((line) => `  ${line}`)]
}

function rowsBlock(label: string, rows: unknown): string[] {
  const list = Array.isArray(rows) ? rows.filter(isRecord) : []
  return list.length === 0 ? [] : ['', `${label}:`, ...formatTable(list)]
}

function paymentTime(value: unknown): string {
  return isEpochMs(value) ? utcText(value as number) : displayValue(value)
}

function contactLines(d: JsonRecord, forward: JsonRecord[]): string[] {
  const c = d.related
  if (!isRecord(c)) return []
  const links = Array.isArray(c.links) ? c.links.filter(isRecord) : []
  const extra = Array.isArray(c.extra_receipts) ? c.extra_receipts.filter(isRecord) : []
  const label = (v: unknown) => isRecord(v)
    ? ' [' + [v.name || 'exchange', v.role].map(displayValue).join(' / ') + ']' : ''
  const service = (v: unknown) => v ? ' [shared service, stop here / '+displayValue(v)+']' : ''
  const count = (field: string) => displayValue(c[field])
  const leads = links.filter((link) => link.from_exchange || link.to_exchange)
  const proofs = (link: JsonRecord) => {
    const matches = [...forward,...extra].filter((r) =>
      r.from_address === link.from_address && r.to_address === link.to_address &&
      typeof r.block_timestamp === 'number' && typeof link.first_seen_timestamp === 'number' &&
      typeof link.last_seen_timestamp === 'number' && r.block_timestamp >= link.first_seen_timestamp &&
      r.block_timestamp <= link.last_seen_timestamp)
    const elsewhere = Number(link.receipts) - matches.length
    return [
      ...matches.map((r) =>
        '|   '+paymentTime(r.block_timestamp)+'  '+displayValue(r.amount)+' '+displayValue(r.asset)+'  '+displayValue(r.proof)+
        (Array.isArray(link.sweep_receipts) && link.sweep_receipts.includes(r.proof) ? '  [deposit sweep]' : '')),
      ...(elsewhere > 0 ? ['|   '+elsewhere+' checked receipt(s) on other saved pages'] : []),
    ]
  }
  const flow = (link: JsonRecord) => {
    if (link.sweep_count) return 'Deposit link with recorded sweeps'
    if (link.from_exchange && link.to_exchange) return 'Between exchange wallets'
    if (link.from_exchange) return 'Sent by an exchange wallet'
    return isRecord(link.to_exchange) && link.to_exchange.role === 'deposit'
      ? 'To a marked deposit' : 'To an exchange wallet'
  }
  return [
    ...(leads.length ? ['', 'Exchange leads on this page'] : []),
    ...leads.flatMap((link) => [
      '+-- '+flow(link),
      '|   '+displayValue(link.from_address)+label(link.from_exchange),
      '|   -> '+displayValue(link.to_address)+label(link.to_exchange),
      ...proofs(link),
      ...(!link.receipts ? ['|   Link only, no verified transfer amount'] : []),
    ]),
    '', 'Related wallets and exchange leads',
    count('wallets')+' addresses including the sender, '+count('total_links')+' directed links, '+
      count('exchange_links')+' exchange links, '+count('links_without_receipts')+' links without a receipt.',
    'Connections alone cannot establish ownership or show where the original funds went.',
    'Exchange directions checked for '+count('checked_wallets')+' wallets. '+count('unchecked_wallets')+' still incomplete.',
    ...(c.omitted_wallets ? [count('omitted_wallets')+' wallets beyond the inspection limit.'] : []),
    ...(c.clipped_directions ? [count('clipped_directions')+' directions have only partial results.'] : []),
    ...(c.receipt_days_missing || c.receipt_days_omitted ? [
      'Receipt days missing '+count('receipt_days_missing')+', beyond the limit '+count('receipt_days_omitted')+'.'] : []),
    ...(c.incomplete_sweeps ? [count('incomplete_sweeps')+' deposit sweep checks remain incomplete.'] : []),
    ...(c.conflicts ? [count('conflicts')+' conflicting results withheld.'] : []),
    ...links.flatMap((link) => [
      '+-- '+displayValue(link.from_address)+label(link.from_exchange)+service(link.from_service),
      '|   -> '+displayValue(link.to_address)+label(link.to_exchange)+service(link.to_service),
      '|   '+paymentTime(link.first_seen_timestamp)+
        (link.first_seen_timestamp === link.last_seen_timestamp ? '' : ' to '+paymentTime(link.last_seen_timestamp)),
      '|   '+(link.receipts ? displayValue(link.receipts)+' checked receipt(s)' : 'Link only, no verified transfer amount')+
        (link.tx_count ? ' / '+displayValue(link.tx_count)+' graph transfer(s)' : '')+
        (link.sweep_count ? ' / '+displayValue(link.sweep_count)+' recorded sweep(s)' : ''),
    ]),
    ...(extra.length ? ['', 'Separate receipts outside the forward path'] : []),
    ...extra.flatMap((r) => [
      '+-- '+paymentTime(r.block_timestamp)+'  '+displayValue(r.amount)+' '+displayValue(r.asset),
      '|   '+displayValue(r.from_address)+' -> '+displayValue(r.to_address),
      '|   '+displayValue(r.proof)+'  block '+displayValue(r.block_height)+
        '  event '+displayValue(r.event_index)+'  edge '+displayValue(r.edge_index),
      ...(r.asset_contract && r.asset_contract !== 'native' ? ['|   Contract '+displayValue(r.asset_contract)] : []),
    ]),
  ]
}

function paymentLines(tool: 'aml_money_trail'|'aml_exposure',body:JsonRecord,through:unknown):string[] {
  const d = isRecord(body.detail) ? body.detail : {}
  const rows = Array.isArray(body.rows) ? body.rows.filter(isRecord) : []
  const state = displayValue(d.state)
  if (tool==='aml_exposure') return [
    `Exposure · ${state}`, displayValue(d.address),
    ...(typeof through==='number' ? [`Checked through block ${through}`]:[]),
    ...(state==='ready' && !rows.length ? ['No qualifying paths in the checked view.'] : []),
    ...rows.flatMap(r=>[`${displayValue(r.scam_kind)} · ${displayValue(r.band)} · ${displayValue(r.steps)} steps`,
      `  ${displayValue(r.path_address)} · ${displayValue(r.way)} · ${displayValue(r.trail_id)}`]),
    ...(typeof d.contacts_checked==='number' ? [
      `Direct sample · ${d.contacts_checked} checked, ${displayValue(d.contacts_flagged)} flagged, ${displayValue(d.contacts_omitted)} outside the sample`,
      'Examples require medium or higher risk and both dates.',
      ...(d.contacts_undated ? [`Missing dates · ${displayValue(d.contacts_undated)} examples withheld`] : []),
      ...(d.senders_read===false ? ['Incoming counterparties were not checked.'] : []),
      ...(Array.isArray(d.contact_limits)?d.contact_limits.map(displayValue):[]),
    ] : []),
    ...(Array.isArray(body.sections) ? body.sections.filter(isRecord).flatMap(s=>rowsBlock('Dated flagged counterparties',s.rows)):[]),
    'A path is a lead. It does not show guilt or ownership.',
  ]
  return [`Payment ${displayValue(d.tx_hash)} · ${state}`,displayValue(d.scope),
    ...(d.direction==='forward' ? ['Direction · forward from the recipient',
      ...(d.sender && d.recipient ? [displayValue(d.sender)+' → '+displayValue(d.recipient)] : []),
      ...(d.reported_victim || d.reported_scammer ? [
        ...(d.reported_victim ? ['Reported victim · '+displayValue(d.reported_victim)] : []),
        ...(d.reported_scammer ? ['Reported scammer · '+displayValue(d.reported_scammer)] : []),
      ] : ['No victim or scammer reported.']),
    ] : []),
    ...(d.case_id ? [
      'Local case ' + displayValue(d.case_id) + ' · ' + displayValue(d.collected_at),
      'Billed units: ' + displayValue(d.billed_units) + (d.budget_units ? ' / ' + displayValue(d.budget_units) : ''),
      ...(typeof d.checked_reads === 'number' ? [
        displayValue(d.checked_reads)+' checked reads, '+displayValue(d.saved_receipts)+
          ' saved forward receipts across '+displayValue(d.saved_transactions)+' transactions.',
      ] : []),
      ...(d.pause_reason ? [(d.inspecting_exchanges ? 'Exchange inspection paused' : 'Trace paused')+' / '+
        displayValue(d.pause_reason)+(d.incomplete_reason ? ' / '+displayValue(d.incomplete_reason) : '')] : []),
      ...(d.resume_at && d.retry_after_seconds ? ['Resume after '+paymentTime(d.resume_at)] :
        d.retry_after_seconds ? ['Wait '+displayValue(d.retry_after_seconds)+' seconds before resuming.'] : []),
      ...(d.first_page ? ['Read offline with --view saved --continuation '+displayValue(d.first_page)] : []),
      ...(d.saved_page ? ['Next offline page adds --saved-page '+displayValue(d.saved_page)] : []),
      ...(d.continuation ? ['Continue with '+(d.inspecting_exchanges ? '--view exchanges ' : '')+
        '--continuation '+displayValue(d.continuation)] : []),
      ...(d.related && d.first_page && d.pause_reason !== 'unknown_bill' && !d.inspecting_exchanges ?
        ['Check exchange contacts using free units with --view exchanges --continuation '+displayValue(d.first_page)] : []),
    ] : []),
    ...(state==='choose'?['Choose the transaction, event and edge to trace.']:[]),
    ...(rows.length && state!=='choose' ? ['', 'Forward payments'] : []),
    ...rows.flatMap(r=>[
      '+-- '+paymentTime(r.block_timestamp),
      `${displayValue(r.part)} · ${displayValue(r.amount)} ${displayValue(r.asset)} · ${displayValue(r.proof)}`,
      `  ${displayValue(r.from_address)}`,`  -> ${displayValue(r.to_address)}`,
      ...(r.evm_tx_hash ? ['  Bittensor EVM transaction · '+displayValue(r.evm_tx_hash)] : []),
      ...(r.asset_contract && r.asset_contract!=='native'?['  Token · '+displayValue(r.asset_contract)]:[]),
      `  Block ${displayValue(r.block_height)} · event ${displayValue(r.event_index)} · edge ${displayValue(r.edge_index)}`,
      ...(r.exchange || r.reason ? ['  '+[r.exchange,r.reason].filter(Boolean).join(' · ')] : []),
      ...(r.part==='observed'?[r.share_raw ? '  FIFO '+displayValue(r.allocation)+' · '+displayValue(r.share_raw)+(r.network==='bittensor' || !r.network?' rao':' raw units'):'  Attributed amount unknown.']:[]),
    ]),
    ...contactLines(d,rows),
    ...(Array.isArray(d.candidates)?d.candidates.filter(isRecord):[]).flatMap(r=>[
      'Withdrawal candidate only · '+displayValue(r.tx_id)+' · '+displayValue(r.raw_amount)+(d.mode==='evm-trail'?' raw units':' rao'),
      '  → '+displayValue(r.to_address),
    ]),
  ]
}

/** The body of a reply, by its tool family, as lines for a person. */
function bodyLines(family: unknown, body: JsonRecord): string[] {
  if (family === 'judgement') {
    const subject = isRecord(body.subject) ? body.subject : {}
    const word = isRecord(body.word) ? body.word : null
    const reasons = Array.isArray(body.reasons) ? body.reasons.filter(isRecord) : []
    return [
      `Subject: ${displayValue(subject.kind) || 'not placed'} ${displayValue(subject.id)}`,
      ...(word ? [`Word: ${displayValue(word.value)} (${displayValue(word.scale)}, set by ${displayValue(word.set_by)})`] : []),
      ...(reasons.length > 0 ? ['', 'Reasons:', ...reasons.map((reason) => `- ${displayValue(reason.plain)} [${displayValue(reason.standing)}]`)] : []),
      ...(body.raised_by ? [`Raised by ${displayValue(body.raised_by)}`] : []),
      ...jsonBlock('Personal risk', body.risk),
      ...jsonBlock('Exposure', body.exposure),
      ...jsonBlock('Direct counterparties', body.counterparties),
      ...(body.counterparties || body.touches ? jsonBlock('Findings',Object.fromEntries(
        Object.entries(body).filter(([key])=>!['word','subject','risk','exposure','counterparties','parties','raised_by'].includes(key))
      )):[]),
      ...(Array.isArray(body.parties) ? body.parties.filter(isRecord).flatMap(party =>
        jsonBlock(`${displayValue(party.role)} on ${displayValue(party.network)} ${displayValue(party.address)}`, party)) : []),
      ...jsonBlock('Detail', body.detail),
    ]
  }
  if (family === 'trade') {
    const window = isRecord(body.window) ? body.window : null
    const sections = Array.isArray(body.sections) ? body.sections.filter(isRecord) : []
    const sums = isRecord(body.sums) ? Object.entries(body.sums) : []
    return [
      ...(window ? [`Window: ${displayValue(window.from_day) || '?'} to ${displayValue(window.to_day) || '?'}`] : []),
      ...(sums.length > 0 ? [`Sums: ${sums.map(([key, value]) => `${key} ${displayValue(value)}`).join(', ')}`] : []),
      ...rowsBlock('Rows', body.rows),
      ...sections.flatMap((section) => rowsBlock(displayValue(section.name), section.rows)),
      // An empty window says so in words, never only by a missing table.
      ...(window && Array.isArray(body.rows) && body.rows.length === 0 && !sections.some((section) => Array.isArray(section.rows) && section.rows.length > 0)
        ? ['', 'Rows: none in this window']
        : []),
      // A tool's one sentence for a person (trade_wallet_record: what realized leaves out) stands in words.
      ...(isRecord(body.detail) && typeof body.detail.note === 'string' ? ['', `Note: ${body.detail.note}`] : []),
      ...jsonBlock('Detail', body.detail),
    ]
  }
  if (family === 'meta') {
    if (body.kind === 'text') return [displayValue(body.text)]
    if (body.kind === 'state') return jsonBlock('State', body.state).slice(1)
    const source = isRecord(body.source) ? body.source : {}
    return [
      `Matched: ${displayValue(body.matched)}`,
      `Source: ${[displayValue(source.name), displayValue(source.version), displayValue(source.recorded_on)].filter(Boolean).join(' ')}`,
      ...rowsBlock('Candidates', body.candidates),
      ...jsonBlock('Detail', body.detail),
    ]
  }
  if (Array.isArray(body.members)) {
    return body.members.filter(isRecord).flatMap((member) => [
      '',
      `[${displayValue(member.id)}]`,
      ...(isRecord(member.error_detail) ? [`Error: ${errorLineOf(member.error_detail)}`] : []),
      `Rows: ${displayValue(isRecord(member.page) ? member.page.returned : '')}`,
      ...(Array.isArray(member.rows) && member.rows.length > 0 ? formatTable(member.rows.filter(isRecord)) : ['Results: none']),
    ])
  }
  return rowsBlock('Results', body.rows).length > 0 ? rowsBlock('Results', body.rows) : ['', 'Results: none']
}

/**
 * One reply for a terminal. An error is one line on stderr: its code, the
 * argument or rule it names, and its words. A good answer is its facts for a
 * person: the tool, the network, what was found, the body of its family and
 * what was not read. With `json`, the whole reply as JSON, error or not. A
 * reply in another format prints its text, as before.
 */
export function formatToolReply(result: McpTextResult, options: Pick<McpPrintOptions, 'json'> = {}): PrintedReply {
  const reply = result.structuredContent
  const texts = (result.content ?? []).filter((item) => item.type === 'text').map((item) => item.text ?? '')
  const failed = result.isError === true
  if (!isToolResult(reply)) return { stream: failed ? 'stderr' : 'stdout', text: texts.join('\n'), failed }
  if (options.json) return { stream: failed ? 'stderr' : 'stdout', text: JSON.stringify(reply, null, 2), failed }
  if (failed || isRecord(reply.error_detail)) {
    return { stream: 'stderr', text: errorLineOf(isRecord(reply.error_detail) ? reply.error_detail : {}), failed: true }
  }
  const body = isRecord(reply.body) ? reply.body : {}
  const page = isRecord(reply.page) ? reply.page : {}
  const notRead = Array.isArray(reply.not_read) ? reply.not_read.filter(isRecord) : []
  const next = Array.isArray(reply.next) ? reply.next.filter(isRecord) : []
  const lines = [
    `Tool: ${displayValue(reply.tool)}`,
    ...(reply.network === null ? [] : [`Network: ${displayValue(reply.network)}`]),
    ...(reply.found === null ? [] : [`Found: ${displayValue(reply.found)}`]),
    ...(page.truncated === true ? [`Rows: ${displayValue(page.returned)} of ${page.total === null ? 'more' : displayValue(page.total)}`] : []),
    ...(reply.tool==='aml_money_trail' || reply.tool==='aml_exposure' ?
        paymentLines(reply.tool,body,reply.through_block) : bodyLines(reply.family, body)),
    // trade_wallet_record's hint is a sentence for a person: an empty record, a full day, the days listed.
    ...(reply.tool === 'trade_wallet_record' && typeof reply.hint === 'string' ? ['', `Hint: ${reply.hint}`] : []),
    ...(notRead.length > 0 ? ['', 'Not read:', ...notRead.map((entry) => `- ${displayValue(entry.part)} (${displayValue(entry.code)}): ${displayValue(entry.reason)}`)] : []),
    ...(next.length > 0 ? ['', 'Next reads:', ...next.map((entry) => `- ${displayValue(entry.tool)} ${JSON.stringify(entry.arguments)}: ${displayValue(entry.why)}`)] : []),
  ]
  return { stream: 'stdout', text: lines.join('\n'), failed: false }
}
