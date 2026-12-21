import { createHash, randomBytes } from 'node:crypto'
import { createLocalJWKSet, jwtVerify } from 'jose'
import { z } from 'zod'
import {
  PRODUCTION_GRAPH_MCP_ENDPOINT,
  STAGING_GRAPH_MCP_ENDPOINT,
} from '../config/mcp-endpoint.js'
import { base58Decode, isSs58Key } from '../mcp/network-address.js'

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
const originSchema = z
  .enum([new URL(PRODUCTION_GRAPH_MCP_ENDPOINT).origin, new URL(STAGING_GRAPH_MCP_ENDPOINT).origin])
  .brand<'GammaOrigin'>()
type GammaOrigin = z.infer<typeof originSchema>

export class GammaError extends Error {}

export const WALLET_ORIGIN = new URL(PRODUCTION_GRAPH_MCP_ENDPOINT).origin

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
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !['/', '/mcp', '/mcp/'].includes(url.pathname)
  ) {
    throw new GammaError('Gamma needs an HTTPS Chain Insights Graph endpoint.')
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

const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
const tenant = new RegExp(`^https://${label}(?:[.]${label})?[.]auth0[.]com/$`)
const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
const configSchema = z.object({
  ...network,
  version: z.literal(1),
  issuer: z.string().regex(tenant),
  client_id: identifier,
  connection: identifier,
  audience: originSchema,
  publisher: z.literal(CURRENT_PUBLISHER),
  previous_publishers: z.array(hotkey).max(32),
})

export const CALLBACK = 'http://127.0.0.1:39189/callback'
export const LOGIN_SECONDS = 120

/** Only the challenge, never the PKCE verifier, enters the system browser. */
export function beginLogin(
  endpoint: string,
  data: unknown,
  requested: string | undefined,
  now: number
) {
  const origin = gammaOrigin(endpoint)
  const parsed = configSchema.safeParse(data)
  if (!parsed.success || parsed.data.audience !== origin) {
    throw new GammaError('The Gamma sign-in settings do not match this service and network.')
  }
  const config = parsed.data
  const publisher = requested ?? config.publisher
  if (publisher !== config.publisher && !config.previous_publishers.includes(publisher)) {
    throw new GammaError('Choose the current publisher or a previous publisher of this service.')
  }
  const attempt = randomBytes(32).toString('hex')
  const state = randomBytes(32).toString('base64url')
  const nonce = randomBytes(32).toString('base64url')
  const verifier = randomBytes(32).toString('base64url')
  const url = new URL('/authorize', config.issuer)
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: config.client_id,
    redirect_uri: CALLBACK,
    audience: origin,
    connection: config.connection,
    scope: 'openid gamma:query',
    prompt: 'login',
    max_age: '0',
    login_hint: `gamma.${attempt}.${publisher}`,
    state,
    nonce,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  }).toString()
  return {
    origin,
    config,
    publisher,
    state,
    nonce,
    verifier,
    attempt,
    started: now,
    authorize: url.href,
  }
}

export type Login = ReturnType<typeof beginLogin>

type Callback = { address?: string; host?: string; method?: string; target?: string }
type CallbackDecision =
  | { kind: 'accepted'; code: string; next: null }
  | { kind: 'refused' | 'timeout'; next: null }
  | { kind: 'ignore'; next: Login }

export function decideCallback(
  login: Login | null,
  input: Callback,
  now: number
): CallbackDecision {
  if (!login) return { kind: 'refused', next: null }
  if (now >= login.started + LOGIN_SECONDS) return { kind: 'timeout', next: null }
  const url = new URL(CALLBACK)
  if (
    input.method !== 'GET' ||
    input.host !== url.host ||
    input.address !== url.hostname ||
    !input.target?.startsWith(url.pathname + '?') ||
    input.target.includes('#')
  ) {
    return { kind: 'ignore', next: login }
  }
  const query = new URLSearchParams(input.target.slice(url.pathname.length))
  const code = query.get('code')
  if (
    query.has('error') ||
    query.getAll('state').length !== 1 ||
    query.get('state') !== login.state ||
    query.getAll('code').length !== 1 ||
    !code ||
    !/^[!-~]{1,2048}$/.test(code) ||
    (query.has('iss') &&
      (query.getAll('iss').length !== 1 || query.get('iss') !== login.config.issuer))
  ) {
    return { kind: 'refused', next: null }
  }
  return { kind: 'accepted', code, next: null }
}

const compactToken = z
  .string()
  .max(16384)
  .regex(/^[A-Za-z0-9_-]+[.][A-Za-z0-9_-]+[.][A-Za-z0-9_-]+$/)
const tokenSet = z.object({
  token_type: z.string().regex(/^Bearer$/i),
  access_token: compactToken,
  id_token: compactToken,
})
const publicKeys = z.object({
  keys: z
    .array(z.looseObject({ kty: z.string() }))
    .min(1)
    .max(64),
})

/** The transport can send an authorized request without receiving a token string. */
export class GammaCredential {
  readonly #token: string
  readonly #logoutOnly: boolean
  readonly origin: GammaOrigin
  readonly attempt: string
  readonly expiresAt: number
  readonly method: GammaSession['method']

  constructor(
    session: Pick<GammaSession, 'origin' | 'attempt' | 'expires_at' | 'method'>,
    token: string
  ) {
    this.#logoutOnly =
      session.method === 'wallet-v1' &&
      session.origin === new URL(STAGING_GRAPH_MCP_ENDPOINT).origin
    const valid =
      session.method === 'wallet-v1'
        ? (session.origin === WALLET_ORIGIN || this.#logoutOnly) &&
          /^gw1\.[a-f0-9]{64}$/.test(token)
        : compactToken.safeParse(token).success
    if (!valid) throw new GammaError('Prepaid access is unavailable. Check cia credits status.')
    this.method = session.method
    this.origin = session.origin
    this.attempt = session.attempt
    this.expiresAt = session.expires_at
    this.#token = token
  }

  save(store: { setPassword(value: string): Promise<void> }): Promise<void> {
    if (this.#logoutOnly) throw new GammaError('Run cia logout before changing services.')
    return store.setPassword(this.#token)
  }

  request(input: Parameters<typeof fetch>[0], init?: RequestInit): Request {
    const request = new Request(input, { ...init, credentials: 'omit', redirect: 'error' })
    const target = new URL(request.url)
    if (
      target.protocol !== 'https:' ||
      target.origin !== this.origin ||
      (this.#logoutOnly &&
        (request.method !== 'POST' ||
          target.href !== this.origin + '/gamma/logout' ||
          request.body !== null))
    ) {
      throw new GammaError('The Gamma session belongs to another service.')
    }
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

// A credential read back from storage cannot bind a new browser session.
const verified = Symbol('verified')
type VerifiedLogin = GammaCredential & { [verified]: string }

// The provider binds the publisher and payer account bytes to this registration.
// Login accepts only checksum-checked addresses with the one-byte Finney prefix.
function accountSubject(publisher: string, payer: string) {
  const identity = Buffer.alloc(42)
  identity.set(Buffer.from(FINNEY.network_genesis.slice(2), 'hex'))
  identity.writeUInt16BE(FINNEY.netuid, 32)
  identity.writeBigUInt64BE(BigInt(FINNEY.registration), 34)
  const digest = createHash('sha256').update(identity)
  for (const address of [publisher, payer]) {
    const bytes = base58Decode(address)
    if (!bytes || bytes.length !== 35) throw new GammaError('Cannot verify the Gamma account.')
    digest.update(bytes.subarray(1, 33))
  }
  return digest.digest('hex')
}

/** Neither key discovery nor token errors may print the provider's raw response. */
export async function verifyTokens(
  login: Login,
  data: unknown,
  jwks: unknown,
  now: number
): Promise<VerifiedLogin> {
  try {
    const tokens = tokenSet.parse(data)
    const keys = createLocalJWKSet(publicKeys.parse(jwks))
    const { client_id, issuer } = login.config
    const options = {
      algorithms: ['RS256'],
      issuer,
      requiredClaims: ['sub', 'iat', 'exp'],
      currentDate: new Date(now * 1000),
      maxTokenAge: LOGIN_SECONDS,
    }
    const { payload: access } = await jwtVerify(tokens.access_token, keys, {
      ...options,
      audience: login.origin,
    })
    const { payload: id } = await jwtVerify(tokens.id_token, keys, {
      ...options,
      audience: client_id,
    })
    const authenticated = id.auth_time
    const subject = access['https://chain-insights.ai/gamma/subject']
    const client = access.azp === undefined ? access.client_id : access.azp
    if (
      typeof access.sub !== 'string' ||
      typeof subject !== 'string' ||
      !/^[0-9a-f]{64}$/.test(subject) ||
      access.sub !== 'oidc|' + login.config.connection + '|' + subject ||
      access['https://chain-insights.ai/gamma/attempt'] !== login.attempt ||
      access.sub !== id.sub ||
      client !== client_id ||
      (access.client_id !== undefined && access.client_id !== client_id) ||
      (id.azp !== undefined && id.azp !== client_id) ||
      (Array.isArray(id.aud) && id.aud.some((value) => value !== client_id)) ||
      typeof access.scope !== 'string' ||
      !access.scope.split(' ').includes('gamma:query') ||
      typeof authenticated !== 'number' ||
      !Number.isSafeInteger(authenticated) ||
      authenticated < login.started - 30 ||
      authenticated > now ||
      id.nonce !== login.nonce ||
      typeof access.exp !== 'number' ||
      !Number.isSafeInteger(access.exp) ||
      typeof access.iat !== 'number' ||
      !Number.isSafeInteger(access.iat) ||
      access.exp <= access.iat ||
      access.exp - access.iat > 900 ||
      (id.at_hash !== undefined &&
        id.at_hash !==
          createHash('sha256')
            .update(tokens.access_token)
            .digest()
            .subarray(0, 16)
            .toString('base64url'))
    ) {
      throw new GammaError()
    }
    const credential = new GammaCredential(
      {
        origin: login.origin,
        attempt: login.attempt,
        expires_at: access.exp,
      },
      tokens.access_token
    )
    return Object.assign(credential, { [verified]: subject })
  } catch {
    throw new GammaError('The browser did not prove this Gamma login. Run cia login --gamma again.')
  }
}

export function bindSession(
  login: Login,
  grant: VerifiedLogin,
  data: unknown,
  now: number
): GammaSession {
  const parsed = registration.safeParse(data)
  if (
    !parsed.success ||
    grant.origin !== login.origin ||
    grant.attempt !== login.attempt ||
    parsed.data.attempt !== login.attempt ||
    parsed.data.publisher !== login.publisher ||
    parsed.data.publisher === parsed.data.hotkey ||
    grant[verified] !== accountSubject(parsed.data.publisher, parsed.data.hotkey) ||
    parsed.data.expires_at > grant.expiresAt ||
    parsed.data.expires_at <= now ||
    now >= login.started + LOGIN_SECONDS
  ) {
    throw new GammaError('The service did not confirm the requested Gamma login.')
  }
  return Object.freeze({ ...parsed.data, origin: login.origin })
}
