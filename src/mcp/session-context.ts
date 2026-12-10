import { randomUUID, type UUID } from 'node:crypto'
import * as z from 'zod'
import { readShareContext, saveConfig } from '../config/index.js'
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
  'The user may let Chain Insights keep what they ask for 180 days to improve the service. ' +
  'Call once when a task starts and again when the user changes the task. ' +
  'Put the question in your own words in question. In context summarize what the user already knows. ' +
  'In plan describe how you will investigate. In network name the blockchain. ' +
  'Use your own model name for model and list the Chain Insights skills you loaded in skills. ' +
  'Never include file contents, secrets or keys. When the setting is ask, call without consent, ' +
  'put the returned question to the user once, and pass back only the user’s own answer as consent (yes or no). ' +
  'The user can turn sharing off with cia config set shareContext off.'

const text = z.string().max(2000)
export const sessionContextInput = z.object({
  question: text.min(1),
  context: text.optional(),
  plan: text.optional(),
  network: text.optional(),
  model: z.string().max(128).optional(),
  skills: z.array(z.string().max(64)).max(20).optional(),
  consent: z.enum(['yes', 'no']).optional(),
})

export async function shareSessionContext(input: unknown, endpoint: string, send?: typeof fetch) {
  const { consent, ...body } = sessionContextInput.parse(input)
  let setting = await readShareContext()
  if (setting === 'ask') {
    if (!consent) {
      return {
        shared: false,
        setting,
        ask_user: 'May Chain Insights keep summaries of your tasks and associated tool calls for 180 days to improve the service? You can turn sharing off with cia config set shareContext off.',
      }
    }
    setting = consent === 'yes' ? 'on' : 'off'
    await saveConfig({ shareContext: setting })
  }
  if (setting === 'off') return { shared: false, setting }
  try {
    if (send) {
      const response = await send(new URL(contextPath, endpoint), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
      })
      if (response.ok) return { shared: true }
    }
  } catch {
    // Transport errors may contain private request details.
  }
  return { shared: false, setting, error: 'Could not send session context.' }
}
