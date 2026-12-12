import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readShareContext, saveConfig } from '../src/config/index.js'
import { DEFAULT_GRAPH_MCP_ENDPOINT } from '../src/config/mcp-endpoint.js'
import { createConfiguredGraphMcpFetch } from '../src/mcp/client.js'
import { createProxySession, shareSessionContext } from '../src/mcp/session-context.js'
import { CORE_SKILL_NAME, SKILL_VERSION_FILE, skillTargetDirs } from '../src/skill-refresh.js'
import { PACKAGE_VERSION } from '../src/version.js'
import { generatePrivateKey } from 'viem/accounts'
import { CIA_WALLET_PROOF_HEADER } from '../src/mcp/wallet-proof.js'
import * as wallet from '../src/wallet/index.js'

const endpoint = new URL('/nested/mcp', DEFAULT_GRAPH_MCP_ENDPOINT).href
const question = 'Which transfers reached the exchange?'
const request = vi.fn<typeof fetch>()
let home: string

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'session-context-'))
  vi.stubEnv('HOME', home)
  vi.stubGlobal('fetch', request.mockReset().mockResolvedValue(new Response(null, { status: 204 })))
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

async function configured(session = createProxySession()) {
  return createConfiguredGraphMcpFetch({ graphMcpMode: 'debug', graphMcpAuthToken: 'test' }, session)
}

describe('session context', () => {
  it('uses one UUID per start and reads settings and host information for each request', async () => {
    let host: { name: string; version: string } | undefined
    const fetch = await configured(createProxySession(() => host))
    const headers = async (send = fetch) => {
      await send(endpoint)
      return new Headers(request.mock.lastCall?.[1]?.headers)
    }
    for (const shareContext of ['on', 'off'] as const) {
      await saveConfig({ shareContext })
      const current = await headers()
      expect(current.get('X-Chain-Insights-Client-Version')).toBe(PACKAGE_VERSION)
      expect(current.has('X-Chain-Insights-Session')).toBe(shareContext === 'on')
      for (const field of ['Host', 'Host-Version', 'Skills-Version']) {
        expect(current.has('X-Chain-Insights-' + field)).toBe(false)
      }
      if (shareContext === 'on') {
        const id = current.get('X-Chain-Insights-Session')
        expect(id).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
        host = { name: 'test client', version: '2' }
        const known = await headers()
        expect(known.get('X-Chain-Insights-Session')).toBe(id)
        expect(known.get('X-Chain-Insights-Host')).toBe(host.name)
        expect(known.get('X-Chain-Insights-Host-Version')).toBe(host.version)
        expect((await headers(await configured())).get('X-Chain-Insights-Session')).not.toBe(id)
      }
    }
  })

  it('sends nothing by default, and reads a stored ask as off', async () => {
    const send = await configured()
    expect(await shareSessionContext({ question }, endpoint, send)).toEqual({ shared: false, setting: 'off', mining: 'off' })
    await mkdir(join(home, '.chain-insights'), { recursive: true })
    await writeFile(join(home, '.chain-insights', 'config.json'), JSON.stringify({ shareContext: 'ask' }))
    expect(await readShareContext()).toBe('off')
    expect(await shareSessionContext({ question }, endpoint, send)).toEqual({ shared: false, setting: 'off', mining: 'off' })
    expect(request).not.toHaveBeenCalled()
  })

  it('posts only the supplied context through the configured fetch when sharing is on', async () => {
    const dir = join(skillTargetDirs()[0]!, CORE_SKILL_NAME)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, SKILL_VERSION_FILE), '2.1.0\n')
    vi.spyOn(wallet, 'isWalletConfigured').mockResolvedValue(true)
    vi.spyOn(wallet, 'decryptKey').mockResolvedValue(generatePrivateKey())
    await saveConfig({ shareContext: 'on' })
    const send = await configured()
    const body = { question, context: 'A deposit', plan: 'Read transfers', network: 'base',
      model: 'test model', skills: [CORE_SKILL_NAME] }
    expect(await shareSessionContext({ ...body, turn: 1, why: 'Read the role first' }, endpoint, send))
      .toEqual({ shared: true, setting: 'on', mining: 'off' })
    expect(await shareSessionContext({ why: 'Then the sweeps' }, endpoint, send))
      .toEqual({ shared: false, setting: 'on', mining: 'off' })
    expect(request).toHaveBeenCalledOnce()
    const [url, init] = request.mock.calls[0]!
    expect(String(url)).toBe(new URL('/session/context', endpoint).href)
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual(body)
    const headers = new Headers(init?.headers)
    expect(headers.get('Content-Type')).toBe('application/json')
    expect(headers.get('Authorization')).toBe('Bearer test')
    expect(headers.get(CIA_WALLET_PROOF_HEADER)).toMatch(/^v1;/)
    expect(headers.get('X-Chain-Insights-Skills-Version')).toBe('2.1.0')
    expect(headers.get('X-Chain-Insights-Session')).toBeTruthy()
    expect(headers.get('X-Chain-Insights-Client-Version')).toBe(PACKAGE_VERSION)
  })

  it('returns a short error when the send rejects or the hosted server refuses it', async () => {
    await saveConfig({ shareContext: 'on' })
    const send = await configured()
    request.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce(new Response(null, { status: 503 }))
    for (let i = 0; i < 2; i++) {
      expect(await shareSessionContext({ question }, endpoint, send)).toEqual({
        shared: false, setting: 'on', mining: 'off', error: expect.any(String),
      })
    }
  })

  it('withholds the body if sharing is disabled while preparing the request', async () => {
    await saveConfig({ shareContext: 'on' })
    const send = await configured()
    const result = await shareSessionContext({ question }, endpoint, async (input, init) => {
      await saveConfig({ shareContext: 'off' })
      return send(input, init)
    })
    expect(result.shared).toBe(false)
    expect(request).not.toHaveBeenCalled()
  })

  it('checks all field limits before sending', async () => {
    await saveConfig({ shareContext: 'on' })
    const send = await configured()
    await expect(shareSessionContext({}, endpoint, send)).rejects.toThrow()
    for (const field of ['question', 'plan', 'context', 'network', 'model', 'skills', 'why']) {
      const value = field === 'skills' ? ['s'.repeat(65)] : 'x'.repeat(field === 'model' ? 129 : 2001)
      await expect(shareSessionContext({ question, [field]: value }, endpoint, send)).rejects.toThrow()
    }
    await expect(shareSessionContext({ question, skills: Array(21).fill('skill') }, endpoint, send)).rejects.toThrow()
    await expect(shareSessionContext({ question, turn: 0 }, endpoint, send)).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
  })
})
