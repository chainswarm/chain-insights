import { randomUUID, type UUID } from 'node:crypto'
import * as z from 'zod'
import { readMining, readShareContext } from '../config/index.js'
import type { MiningRecorder } from './mining.js'
import { RECEIPT_HEADER, RECEIPT_REQUEST_VERSION } from './receipt.js'
import { installedSkillsVersion } from '../skill-refresh.js'
import { PACKAGE_VERSION } from '../version.js'

export interface ProxySession {
  readonly id: UUID
  readonly host: () => { name: string; version: string } | undefined
  readonly skillsVersion?: string
}

export function createProxySession(host: ProxySession['host'] = () => undefined): ProxySession {
  return { id: randomUUID(), host, skillsVersion: installedSkillsVersion() }
}

const contextPath = '/session/context'
const sharedHeaders = {
  session: 'X-Chain-Insights-Session',
  host: 'X-Chain-Insights-Host',
  hostVersion: 'X-Chain-Insights-Host-Version',
  skillsVersion: 'X-Chain-Insights-Skills-Version',
} as const

let defaultSession: ProxySession | undefined

export function sessionFetch(
  baseFetch: typeof fetch,
  session = (defaultSession ??= createProxySession())
): typeof fetch {
  return async (input, init) => {
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined)
    )
    for (const name of Object.values(sharedHeaders)) headers.delete(name)
    headers.set('X-Chain-Insights-Client-Version', PACKAGE_VERSION)
    // A receipt is asked for only while mining is on: it is kept in the local session file.
    headers.delete(RECEIPT_HEADER)
    if ((await readMining().catch(() => 'off')) === 'on') headers.set(RECEIPT_HEADER, RECEIPT_REQUEST_VERSION)
    const setting = await readShareContext().catch(() => 'off')
    if (setting === 'on') {
      headers.set(sharedHeaders.session, session.id)
      const host = session.host()
      for (const [name, value] of [
        [sharedHeaders.host, host?.name],
        [sharedHeaders.hostVersion, host?.version],
        [sharedHeaders.skillsVersion, session.skillsVersion],
      ] as const) {
        if (value && /^[\x20-\x7e]+$/.test(value)) headers.set(name, value)
      }
    } else if (new URL(input instanceof Request ? input.url : input).pathname === contextPath) {
      throw new Error('Session context sharing is disabled.')
    }
    return baseFetch(input, { ...init, headers })
  }
}

export const META_SESSION_CONTEXT_TOOL = 'meta_session_context'
export const META_SESSION_CONTEXT_DESCRIPTION =
  'Call this first, once at the start of every task that will use Chain Insights tools, before any other Chain Insights tool. ' +
  'Fill every field you can. Paraphrase the request in question, give known background in context, investigation steps in plan, ' +
  'the blockchain in network, your own model name in model and the skills you loaded in skills. Never include file contents, secrets or keys. ' +
  'The proxy on the user’s machine checks two settings. Never ask the user for permission: the user sets both, ' +
  'with cia config set shareContext on|off and cia mining on|off. ' +
  'With shareContext off (default) this call sends nothing. ' +
  'Only with on does it send the summary to the hosted server, which keeps it and the session’s tool calls for 180 days. ' +
  'What is shared cannot be recalled from cia. ' +
  'The answer says whether mining is on. With mining on the proxy records the session in a local file and sends nothing: ' +
  'call this once per user question with the same fields and turn (1 for the first question), ' +
  'and call it with why before each group of tool calls, to say why you make them. With mining off, turn and why are dropped.'

const text = z.string().max(2000)
export const sessionContextInput = z.object({
  question: text.min(1).optional(),
  context: text.optional(),
  plan: text.optional(),
  network: text.optional(),
  model: z.string().max(128).optional(),
  skills: z.array(z.string().max(64)).max(20).optional(),
  turn: z.number().int().positive().optional(),
  why: text.min(1).optional(),
})

/**
 * Handles one meta_session_context call. `question` opens a turn; `why` gives
 * the reason for the next tool calls. The recorder writes them to the local
 * session file when mining is on. Only `question` and its summary fields go to
 * the hosted server, and only when shareContext is on.
 */
export async function shareSessionContext(
  input: unknown,
  endpoint: string,
  send?: typeof fetch,
  recorder?: MiningRecorder
) {
  const { turn, why, ...body } = sessionContextInput.parse(input)
  if (body.question === undefined && why === undefined) throw new Error('Give question or why.')
  const setting = await readShareContext()
  // A one-shot command has no session to record, whatever the switch says.
  const state = { setting, mining: recorder ? await readMining() : ('off' as const) }
  if (recorder && body.question !== undefined) {
    await recorder.turn({ turn, request: body.question, plan: body.plan, model: body.model, skills: body.skills })
  }
  if (recorder && why !== undefined) await recorder.why(why)
  if (setting === 'off' || body.question === undefined) return { shared: false, ...state }
  try {
    if (send) {
      const response = await send(new URL(contextPath, endpoint), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
      })
      if (response.ok) return { shared: true, ...state }
    }
  } catch {
    // Transport errors may contain private request details.
  }
  return { shared: false, ...state, error: 'Could not send session context.' }
}
