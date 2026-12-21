import { z } from 'zod'
import {
  PRODUCTION_GRAPH_MCP_ENDPOINT,
  STAGING_GRAPH_MCP_ENDPOINT,
} from '../config/mcp-endpoint.js'
import { isSs58Key } from '../mcp/network-address.js'
import { testServiceOrigin } from './seams.js'

// A changed destination requires an explicit client update before new spends.
export const CURRENT_PUBLISHER = '5GzwfES3peBuoZ9tdSj21vaemYBgCFwzVdKhKpih7itZGhB6'
export const FINNEY = {
  network_genesis: '0x2f0555cc76fc2840a25a6ea3b9637146806f1f44b090c175ffde2a7e5ab36c03',
  netuid: 134,
  registration: 1,
} as const

const network = {
  network_genesis: z.literal(FINNEY.network_genesis),
  netuid: z.literal(FINNEY.netuid),
  registration: z.literal(FINNEY.registration),
}
/** The service that takes prepaid sign-ins: production, or a loopback service in a test. */
export const WALLET_ORIGIN = testServiceOrigin() ?? new URL(PRODUCTION_GRAPH_MCP_ENDPOINT).origin
/** Plain HTTP is allowed only for the loopback test service. */
const secure = (url: URL) => url.protocol === 'https:' || url.origin === testServiceOrigin()
const originSchema = z
  .enum([...new Set([WALLET_ORIGIN, new URL(PRODUCTION_GRAPH_MCP_ENDPOINT).origin, new URL(STAGING_GRAPH_MCP_ENDPOINT).origin])])
  .brand<'GammaOrigin'>()
type GammaOrigin = z.infer<typeof originSchema>

export class GammaError extends Error {}


/** Match the whole configured endpoint before asking a local wallet to sign. */
export function isWalletEndpoint(endpoint: string) {
  return ['', '/', '/mcp', '/mcp/'].some((path) => endpoint === WALLET_ORIGIN + path)
}

/** A custom Graph endpoint must never receive browser credentials. */
export function gammaOrigin(endpoint: string): GammaOrigin {
  const url = URL.parse(endpoint)
  const origin = originSchema.safeParse(url?.origin)
  if (
    !url ||
    !origin.success ||
    !secure(url) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !['/', '/mcp', '/mcp/'].includes(url.pathname)
  ) {
    throw new GammaError(
      'Prepaid credit works only with the default Chain Insights endpoint. Run `cia config reset`.'
    )
  }
  return origin.data
}

const hotkey = z.string().refine((value) => isSs58Key(value, 42))
const registration = z.object({
  ...network,
  publisher: hotkey,
  hotkey,
  attempt: z.string().regex(/^[a-f0-9]{64}$/),
  expires_at: z.int().positive(),
})
export const sessionSchema = registration.extend({
  origin: originSchema,
  method: z.literal('wallet-v1').optional(),
})
export type GammaSession = Readonly<z.infer<typeof sessionSchema>>

/** The transport can send an authorized request without receiving a token string. */
export class GammaCredential {
  readonly #token: string
  readonly origin: GammaOrigin
  readonly attempt: string
  readonly expiresAt: number

  constructor(session: Pick<GammaSession, 'origin' | 'attempt' | 'expires_at'>, token: string) {
    if (session.origin !== WALLET_ORIGIN || !/^gw1\.[a-f0-9]{64}$/.test(token))
      throw new GammaError('This prepaid sign-in belongs to another service. Run `cia logout`.')
    this.origin = session.origin
    this.attempt = session.attempt
    this.expiresAt = session.expires_at
    this.#token = token
  }

  save(store: { setPassword(value: string): Promise<void> }): Promise<void> {
    return store.setPassword(this.#token)
  }

  request(input: Parameters<typeof fetch>[0], init?: RequestInit): Request {
    const request = new Request(input, { ...init, credentials: 'omit', redirect: 'error' })
    const target = new URL(request.url)
    if (!secure(target) || target.origin !== this.origin)
      throw new GammaError('This prepaid sign-in belongs to another service. Run `cia logout`.')
    for (const header of [
      'X-MCP-Debug-Token',
      'X-MCP-Test-Key',
      'X-Chain-Insights-Test-Key',
      'X-Payment',
      'Payment-Signature',
      'Cookie',
      'Host',
    ])
      request.headers.delete(header)
    request.headers.set('Authorization', 'Bearer ' + this.#token)
    return request
  }
}
