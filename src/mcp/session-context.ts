import { randomUUID, type UUID } from 'node:crypto'
import * as z from 'zod'
import { readShareContext } from '../config/index.js'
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
  'The proxy on the user’s machine checks one setting. Never ask the user for permission: the user sets it ' +
  'with cia config set shareContext on|off. ' +
  'With shareContext off (default) this call sends nothing. ' +
  'Only with on does it send the summary to the hosted server, which keeps it and the session’s tool calls for 180 days. ' +
  'What is shared cannot be recalled from cia.'

const text = z.string().max(2000)
export const sessionContextInput = z.object({
  question: text.min(1),
  context: text.optional(),
  plan: text.optional(),
  network: text.optional(),
  model: z.string().max(128).optional(),
  skills: z.array(z.string().max(64)).max(20).optional(),
})

/** Handles one meta_session_context call. The summary goes to the hosted server only when shareContext is on. */
export async function shareSessionContext(
  input: unknown,
  endpoint: string,
  send?: typeof fetch
) {
  const body = sessionContextInput.parse(input)
  const setting = await readShareContext()
  if (setting === 'off') return { shared: false, setting }
  try {
    if (send) {
      const response = await send(new URL(contextPath, endpoint), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
      })
      if (response.ok) return { shared: true, setting }
    }
  } catch {
    // Transport errors may contain private request details.
  }
  return { shared: false, setting, error: 'Could not send session context.' }
}
