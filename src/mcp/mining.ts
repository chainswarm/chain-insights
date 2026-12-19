// src/mcp/mining.ts
// Mining mode records an investigation on the user's own machine, so the user
// can review it and choose later what to do with it. Other tools can read the
// files. Nothing here sends a file anywhere: this module opens no connection.
//
// The file format and the `--json` shapes are a public contract, written down
// in docs/mcp-proxy.md ("Mining mode: local session files"). A change to
// either raises MINING_FORMAT_VERSION. A receipt is kept as the hosted server
// sent it, so a field the server adds to a receipt does not raise it.
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, type UUID } from 'node:crypto'
import { appendFile, chmod, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { readMining } from '../config/index.js'
import { PACKAGE_VERSION } from '../version.js'
import {
  checkServedCall, servedCalls, trustedKeys, type ReceiptKey, type ServedCall,
} from './receipt.js'

export const MINING_FORMAT_VERSION = 3

const SESSION_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

// Derived from HOME at call time, as the config path is, so tests can move it.
export function miningDir(): string {
  return path.join(os.homedir(), '.chain-insights', 'mining')
}

/** The one place a session argument becomes a session id. No path is formed before it. */
export function parseSessionId(input: string): UUID {
  const id = input.trim().toLowerCase()
  if (!SESSION_ID.test(id)) throw new Error(`Not a session id: ${input}`)
  return id as UUID
}

function sessionFile(session: UUID): string {
  return path.join(miningDir(), `${session}.jsonl`)
}

export interface HeaderEvent {
  event: 'header'
  format_version: number
  session: string
  cia_version: string
  tools_release: string | null
  host: { name: string; version: string } | null
  at: string
}
export interface TurnEvent {
  event: 'turn'
  turn: number
  request: string
  plan: string | null
  model: string | null
  skills: string[]
  at: string
}
export interface WhyEvent {
  event: 'why'
  turn: number
  why: string
  at: string
}
export interface CallAnswer {
  rows: number | null
  tokens: number
  sha256: string
}
export interface CallEvent {
  event: 'call'
  turn: number
  tool: string
  network: string | null
  arguments: unknown
  outcome: 'ok' | 'error' | 'threw'
  answer: CallAnswer | null
  duration_ms: number
  at: string
  /**
   * The calls the hosted server answered for this tool call, in order, each
   * with its full arguments and its receipt. Absent in a format 1 file.
   */
  served?: ServedCall[]
}
export type MiningEvent = HeaderEvent | TurnEvent | WhyEvent | CallEvent

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The rows of a reply: the rows in `body.rows` of chain-insights.result.v2
 * (a batch: the rows of its members), or the top-level `rows` of a reply in
 * another format. Null when a reply carries no rows.
 */
function rowsOf(structured: unknown): number | null {
  if (!isRecord(structured)) return null
  if (structured.schema === 'chain-insights.result.v2') {
    const body = isRecord(structured.body) ? structured.body : null
    if (body === null) return null
    if (Array.isArray(body.rows)) return body.rows.length
    if (Array.isArray(body.members)) {
      return body.members.reduce<number>((sum, member) => sum + (isRecord(member) && Array.isArray(member.rows) ? member.rows.length : 0), 0)
    }
    return null
  }
  return Array.isArray(structured.rows) ? structured.rows.length : null
}

/** The size and fingerprint of a tool answer. The answer text itself is never kept. */
export function answerSummary(result: unknown): CallAnswer {
  const content = isRecord(result) && Array.isArray(result.content) ? result.content : []
  const text = content
    .filter((item): item is { type: 'text'; text: string } =>
      isRecord(item) && item.type === 'text' && typeof item.text === 'string')
    .map((item) => item.text)
    .join('\n')
  const structured = isRecord(result) ? result.structuredContent : undefined
  const rows = rowsOf(structured)
  return {
    rows,
    tokens: Math.ceil(text.length / 4),
    sha256: createHash('sha256').update(text, 'utf8').digest('hex'),
  }
}

export interface RecordedTurn {
  turn?: number
  request: string
  plan?: string
  model?: string
  skills?: string[]
}
export interface RecordedCall {
  tool: string
  arguments: unknown
  outcome: CallEvent['outcome']
  answer: CallAnswer | null
  durationMs: number
  served: ServedCall[]
}

// The served calls of the tool call that is running now. Each tool call gets
// its own list, carried along its own chain of awaits, so two tool calls
// that run at the same time never share one.
const servedOfThisCall = new AsyncLocalStorage<ServedCall[]>()

/** Runs one tool call. Every answer of the hosted server it gets is added to `served`. */
export function runCollectingServed<T>(served: ServedCall[], run: () => Promise<T>): Promise<T> {
  return servedOfThisCall.run(served, run)
}

/** Adds one answer of the hosted server to the tool call that is running. */
export function noteServed(tool: string, args: unknown, result: unknown): void {
  servedOfThisCall.getStore()?.push(...servedCalls(tool, args, result))
}

export interface MiningRecorder {
  turn(input: RecordedTurn): Promise<void>
  why(reason: string): Promise<void>
  call(input: RecordedCall): Promise<void>
}

export interface MiningSession {
  readonly id: UUID
  readonly host: () => { name: string; version: string } | undefined
}

/**
 * The recorder of one proxy session. The switch is read at every event, so
 * `cia mining off` in another terminal stops the recording at once. With the
 * switch off an event is dropped. A write failure is reported and never
 * reaches the tool call it describes.
 */
export function createMiningRecorder(
  session: MiningSession,
  toolsRelease: () => string | undefined,
  report: (error: unknown) => void = () => {}
): MiningRecorder {
  let turn = 0
  let queue: Promise<void> = Promise.resolve()

  async function append(event: TurnEvent | WhyEvent | CallEvent): Promise<void> {
    const dir = miningDir()
    const file = sessionFile(session.id)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await chmod(dir, 0o700)
    const started = await stat(file).then(() => true, () => false)
    const header: HeaderEvent = {
      event: 'header',
      format_version: MINING_FORMAT_VERSION,
      session: session.id,
      cia_version: PACKAGE_VERSION,
      tools_release: toolsRelease() ?? null,
      host: session.host() ?? null,
      at: event.at,
    }
    const lines = (started ? [event] : [header, event]).map((line) => JSON.stringify(line) + '\n')
    await appendFile(file, lines.join(''), { mode: 0o600 })
    if (!started) await chmod(file, 0o600)
  }

  // One event at a time, in the order the proxy saw them.
  function record(build: () => TurnEvent | WhyEvent | CallEvent): Promise<void> {
    queue = queue.then(async () => {
      try {
        if ((await readMining()) === 'on') await append(build())
      } catch (error) {
        report(error)
      }
    })
    return queue
  }

  const now = () => new Date().toISOString()
  return {
    turn: (input) =>
      record(() => {
        turn = input.turn ?? turn + 1
        return {
          event: 'turn',
          turn,
          request: input.request,
          plan: input.plan ?? null,
          model: input.model ?? null,
          skills: input.skills ?? [],
          at: now(),
        }
      }),
    why: (reason) => record(() => ({ event: 'why', turn, why: reason, at: now() })),
    call: (input) =>
      record(() => ({
        event: 'call',
        turn,
        tool: input.tool,
        network:
          isRecord(input.arguments) && typeof input.arguments.network === 'string'
            ? input.arguments.network
            : null,
        arguments: input.arguments,
        outcome: input.outcome,
        answer: input.answer,
        duration_ms: input.durationMs,
        at: now(),
        served: input.served,
      })),
  }
}

export interface SessionSummary {
  session: string
  /** The format version of the session file, from its header line. */
  format_version: number
  started_at: string
  turns: number
  calls: number
  networks: string[]
  bytes: number
  path: string
}

function parseEvents(raw: string): MiningEvent[] {
  const events: MiningEvent[] = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const event: unknown = JSON.parse(line)
      if (isRecord(event) && typeof event.event === 'string') events.push(event as unknown as MiningEvent)
    } catch {
      // A line cut short by a crash is skipped; the rest of the file still reads.
    }
  }
  return events
}

async function sessionIds(): Promise<UUID[]> {
  let names: string[]
  try {
    names = await readdir(miningDir())
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  return names.flatMap((name) => {
    const match = SESSION_FILE.exec(name)
    return match ? [match[1] as UUID] : []
  })
}

/** Every recorded session, newest first. A file with no header line is skipped. */
export async function listSessions(): Promise<SessionSummary[]> {
  const sessions: SessionSummary[] = []
  for (const id of await sessionIds()) {
    const file = sessionFile(id)
    const raw = await readFile(file, 'utf8')
    const events = parseEvents(raw)
    const header = events.find((event) => event.event === 'header')
    if (!header) continue
    const calls = events.filter((event) => event.event === 'call')
    sessions.push({
      session: id,
      format_version: header.format_version,
      started_at: header.at,
      turns: events.filter((event) => event.event === 'turn').length,
      calls: calls.length,
      networks: [...new Set(calls.flatMap((call) => (call.network ? [call.network] : [])))].sort(),
      bytes: Buffer.byteLength(raw, 'utf8'),
      path: file,
    })
  }
  return sessions.sort((a, b) => b.started_at.localeCompare(a.started_at))
}

/** The path of one recorded session. Refuses a session that has no file. */
export async function sessionPath(session: UUID): Promise<string> {
  const file = sessionFile(session)
  if (!(await stat(file).then((entry) => entry.isFile(), () => false))) {
    throw new Error(`No recorded session ${session}.`)
  }
  return file
}

export async function readSession(session: UUID): Promise<MiningEvent[]> {
  return parseEvents(await readFile(await sessionPath(session), 'utf8'))
}

export async function deleteSession(session: UUID): Promise<void> {
  await rm(await sessionPath(session))
}

/** Removes every session file and returns how many. Other files in the folder stay. */
export async function deleteAllSessions(): Promise<number> {
  const ids = await sessionIds()
  for (const id of ids) await rm(sessionFile(id), { force: true })
  return ids.length
}

/** Every served call of a session, in order. A format 1 file has none. */
export function servedOfSession(events: readonly MiningEvent[]): ServedCall[] {
  return events.flatMap((event) => (event.event === 'call' && Array.isArray(event.served) ? event.served : []))
}

export interface SessionReceipts {
  /** False when the public keys could not be read: nothing was checked. */
  checked: boolean
  /** The served calls whose receipt holds, or null when nothing was checked. */
  valid: number | null
  /** The served calls of the session. */
  total: number
  /** The wallet each receipt names, with the number of receipts that name it. */
  wallets: Record<string, number>
}

/**
 * Checks every served call of a session against the public keys: the key is
 * listed, the signature holds, the stored arguments hash to the receipt's.
 * `keys` is null when they could not be read.
 */
export function sessionReceipts(
  events: readonly MiningEvent[],
  keys: readonly ReceiptKey[] | null
): SessionReceipts {
  const served = servedOfSession(events)
  const wallets: Record<string, number> = {}
  for (const { receipt } of served) {
    if (receipt && typeof receipt.wallet === 'string') wallets[receipt.wallet] = (wallets[receipt.wallet] ?? 0) + 1
  }
  if (!keys) return { checked: false, valid: null, total: served.length, wallets }
  const trusted = trustedKeys(keys)
  const valid = served.filter((call) => checkServedCall(call, trusted) === 'valid').length
  return { checked: true, valid, total: served.length, wallets }
}

export function formatSessionReceipts(receipts: SessionReceipts): string {
  if (receipts.total === 0) return 'receipts: none recorded'
  const named = Object.entries(receipts.wallets).sort((a, b) => b[1] - a[1])
  const wallet =
    named.length === 0
      ? []
      : named.length === 1
        ? [`wallet: ${named[0]![0]}`]
        : [`wallet: mixed: ${named.map(([address, count]) => `${count} of ${address}`).join(', ')}`]
  return [
    receipts.checked
      ? `receipts: ${receipts.valid} of ${receipts.total} valid`
      : 'receipts: not checked (keys unavailable)',
    ...wallet,
  ].join('\n')
}

export function formatSessionList(sessions: SessionSummary[]): string {
  if (sessions.length === 0) return 'No recorded sessions.'
  return sessions
    .map((entry) =>
      [
        entry.session,
        entry.started_at,
        `${entry.turns} turns`,
        `${entry.calls} calls`,
        entry.networks.join(',') || '-',
        `${entry.bytes} bytes`,
      ].join('  ')
    )
    .join('\n')
}

export function formatSession(events: MiningEvent[]): string {
  return events
    .map((event) => {
      switch (event.event) {
        case 'header':
          return [
            `Session ${event.session}`,
            `Started ${event.at}`,
            `cia ${event.cia_version}, tools ${event.tools_release ?? 'unknown'}, host ${
              event.host ? `${event.host.name} ${event.host.version}` : 'unknown'
            }`,
          ].join('\n')
        case 'turn':
          return [
            '',
            `Turn ${event.turn}: ${event.request}`,
            ...(event.plan ? [`  plan: ${event.plan}`] : []),
            ...(event.model ? [`  model: ${event.model}`] : []),
            ...(event.skills.length ? [`  skills: ${event.skills.join(', ')}`] : []),
          ].join('\n')
        case 'why':
          return `  why: ${event.why}`
        case 'call':
          return `  call: ${event.tool} ${event.network ?? '-'} ${event.outcome} ${
            event.answer ? `${event.answer.rows ?? '-'} rows, ~${event.answer.tokens} tokens` : 'no answer'
          }, ${event.duration_ms} ms`
      }
    })
    .join('\n')
}
