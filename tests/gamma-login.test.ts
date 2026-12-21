import { linuxSessionStore } from '../src/gamma/storage.js'
import { createHash } from 'node:crypto'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { expect, it } from 'vitest'

import {
  GammaCredential,
  FINNEY,
  beginLogin,
  bindSession,
  decideCallback,
  gammaOrigin,
  verifyTokens,
} from '../src/gamma/identity.js'
import { decide, renewsWallet, type GammaSelection } from '../src/gamma/session.js'

// Public development payer and the approved Finney service publisher.
const payer = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY'
const publisher = '5GzwfES3peBuoZ9tdSj21vaemYBgCFwzVdKhKpih7itZGhB6'
const origin = 'https://mcp.chain-insights.ai'
const now = 2_000_000_000
const config = {
  ...FINNEY,
  version: 1,
  issuer: 'https://example.eu.auth0.com/',
  client_id: 'native',
  connection: 'browser',
  audience: origin,
  publisher,
  previous_publishers: [payer],
}

it('limits discovery, publisher choice and login to the configured service and one browser attempt', () => {
  for (const endpoint of [
    'http://mcp.chain-insights.ai/',
    'https://mcp.chain-insights.ai.example.org/',
    'https://mcp.chain-insights.ai:444/',
    'https://example.org@mcp.chain-insights.ai/',
    'http://127.0.0.1:39189/callback',
    'https://example.org',
  ])
    expect(() => gammaOrigin(endpoint)).toThrow()
  for (const change of [
    { issuer: 'https://example.auth0.com.example.org/' },
    { issuer: 'https://example.auth0.com/a/' },
    { issuer: 'https://example.auth0.com@other.auth0.com/' },
    { audience: 'https://example.org' },
    { publisher: payer.toLowerCase() },
    { publisher: payer },
    { netuid: 1 },
    { registration: 2 },
    { network_genesis: 'untrusted' },
    { previous_publishers: undefined },
    { connection: '' },
  ])
    expect(() => beginLogin(origin, { ...config, ...change }, undefined, now)).toThrow()
  expect(() => beginLogin(origin, { ...config, previous_publishers: [] }, payer, now)).toThrow()
  const login = beginLogin(origin, config, payer, now)
  const second = beginLogin(origin, config, payer, now)
  const url = new URL(login.authorize)
  const params = url.searchParams
  expect(url.origin + url.pathname).toBe(config.issuer + 'authorize')
  expect(login.attempt).toMatch(/^[a-f0-9]{64}$/)
  expect(Object.fromEntries(params)).toMatchObject({
    login_hint: `gamma.${login.attempt}.${payer}`,
    scope: 'openid gamma:query',
    response_type: 'code',
    prompt: 'login',
    max_age: '0',
    audience: origin,
    connection: config.connection,
    redirect_uri: 'http://127.0.0.1:39189/callback',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(login.verifier).digest('base64url'),
  })
  expect(params.has('code_verifier')).toBe(false)
  for (const key of ['state', 'nonce', 'attempt', 'verifier'] as const) {
    expect(login[key]).not.toBe(second[key])
  }

  const callback = {
    host: '127.0.0.1:39189',
    address: '127.0.0.1',
    method: 'GET',
    target: `/callback?code=one&state=${login.state}`,
  }
  for (const change of [
    { address: '127.0.0.2' },
    { method: 'POST' },
    { host: 'example.org' },
    { target: '/other' },
    { target: '/other/../' + callback.target.slice(1) },
    { target: '/callback?code=one&state=wrong' },
    { target: callback.target + '&code=two' },
    { target: callback.target + '&state=wrong' },
    { target: callback.target + '&error=denied' },
  ])
    expect(decideCallback(login, { ...callback, ...change }, now).kind).not.toBe('accepted')
  expect(decideCallback(login, callback, now + 300).kind).toBe('timeout')
  const result = decideCallback(login, callback, now)
  expect(result).toMatchObject({ kind: 'accepted', code: 'one' })
  expect(decideCallback(result.next, callback, now).kind).toBe('refused')
})

it('requires signed, fresh tokens for the same subject, trusted client and nonce', async () => {
  const login = beginLogin(origin, config, undefined, now)
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const keys = { keys: [{ ...(await exportJWK(publicKey)), kid: 'one' }] }
  // SHA-256 of the fixed-width Finney account tuple in network byte order.
  const subject = '4f7bb23d039c8d81ead63bf6d5d6a7dcc2a66c59749576c3f431d843309ede8f'
  const claims = { sub: 'oidc|browser|' + subject, iss: config.issuer, iat: now, exp: now + 900 }
  const sign = (attributes: Record<string, unknown>) =>
    new SignJWT({ ...claims, ...attributes })
      .setProtectedHeader({ alg: 'RS256', kid: 'one' })
      .sign(privateKey)
  const access = {
    aud: [origin, config.issuer + 'userinfo'],
    scope: 'openid gamma:query',
    azp: config.client_id,
    'https://chain-insights.ai/gamma/subject': subject,
    'https://chain-insights.ai/gamma/attempt': login.attempt,
  }
  const id = { aud: config.client_id, nonce: login.nonce, auth_time: now }
  const tokens = {
    token_type: 'Bearer',
    access_token: await sign(access),
    id_token: await sign(id),
  }
  const verified = await verifyTokens(login, tokens, keys, now)
  expect(verified.expiresAt).toBe(claims.exp)
  expect(JSON.stringify(verified)).not.toContain(tokens.access_token)
  for (const change of [
    { aud: 'other' },
    { exp: now },
    { iss: 'https://other.auth0.com/' },
    { sub: 'different' },
    { iat: now + 100 },
    { scope: 'openid' },
    { azp: 'other' },
    { 'https://chain-insights.ai/gamma/subject': 'b'.repeat(64) },
    { 'https://chain-insights.ai/gamma/attempt': 'd'.repeat(64) },
    { exp: now + 901 },
  ]) {
    const access_token = await sign({ ...access, ...change })
    await expect(verifyTokens(login, { ...tokens, access_token }, keys, now)).rejects.toThrow()
  }
  for (const change of [
    { nonce: 'wrong' },
    { aud: 'other' },
    { sub: 'different' },
    { auth_time: now - 900 },
  ]) {
    const id_token = await sign({ ...id, ...change })
    await expect(verifyTokens(login, { ...tokens, id_token }, keys, now)).rejects.toThrow()
  }
  const other = await generateKeyPair('RS256')
  const otherKeys = { keys: [{ ...(await exportJWK(other.publicKey)), kid: 'one' }] }
  await expect(verifyTokens(login, tokens, otherKeys, now)).rejects.toThrow()

  const binding = {
    ...FINNEY,
    attempt: login.attempt,
    hotkey: payer,
    publisher,
    expires_at: now + 800,
  }
  expect(bindSession(login, verified, binding, now)).toEqual({ origin, ...binding })
  for (const change of [
    { hotkey: payer.toLowerCase() },
    { hotkey: '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty' },
    { publisher: payer },
    { attempt: '0'.repeat(64) },
    { expires_at: now },
    { expires_at: now + 901 },
    { expires_at: 'later' },
    { netuid: 1 },
    { registration: 2 },
    { network_genesis: 'another' },
  ])
    expect(() => bindSession(login, verified, { ...binding, ...change }, now)).toThrow()
  const request = verified.request(origin + '/gamma/session')
  expect(request.redirect).toBe('error')
  expect(request.headers.has('authorization')).toBe(true)
  for (const target of [
    'https://example.org',
    config.issuer,
    'http://127.0.0.1:39189/',
    origin + '.example.org',
  ]) {
    expect(() => verified.request(target)).toThrow()
  }
})

it('only renews the expired wallet selected when the customer checked the balance', () => {
  const otherOrigin = 'https://mcp-staging.chain-insights.ai/'
  const endpoint = origin + '/'
  const session = {
    ...FINNEY,
    method: 'wallet-v1' as const,
    origin: gammaOrigin(endpoint),
    attempt: 'a'.repeat(64),
    hotkey: payer,
    publisher,
    expires_at: now,
  }
  const previous = { ...session, origin: gammaOrigin(otherOrigin), expires_at: now + 60 }
  const credential = new GammaCredential(previous, 'gw1.' + 'a'.repeat(64))
  const logout = previous.origin + '/gamma/logout'
  expect(credential.request(logout, { method: 'POST' }).redirect).toBe('error')
  expect(() => credential.request(logout)).toThrow()
  for (const target of [origin + '/gamma/logout', previous.origin + '/mcp', logout + '?other'])
    expect(() => credential.request(target, { method: 'POST' })).toThrow()
  const active = { kind: 'active', session: previous } as const
  expect(
    decide(active, { kind: 'access', endpoint: otherOrigin, now, credential: 'available' }).kind
  ).toBe('blocked')
  expect(decide(active, { kind: 'logout', now }).kind).toBe('revoke')
  const request = { endpoint, payer, attempt: session.attempt, now }
  expect(renewsWallet({ kind: 'active', session }, request)).toBe(true)
  expect(renewsWallet(null, request)).toBe(false)
  expect(renewsWallet({ kind: 'selected' }, request)).toBe(false)
  for (const kind of ['rejected', 'revoking', 'revoked'] as const)
    expect(renewsWallet({ kind, session }, request)).toBe(false)
  for (const change of [
    { expires_at: now + 60 },
    { publisher: payer },
    { hotkey: publisher },
    { origin: gammaOrigin(otherOrigin) },
    { method: undefined },
    { attempt: 'b'.repeat(64) },
  ])
    expect(renewsWallet({ kind: 'active', session: { ...session, ...change } }, request)).toBe(
      false
    )
  for (const other of [otherOrigin, endpoint + '?target=other', 'https://other.example.org'])
    expect(renewsWallet({ kind: 'active', session }, { ...request, endpoint: other })).toBe(false)
})

it('keeps Gamma selected on credential failures and allows only the matching active session', () => {
  const session = {
    ...FINNEY,
    origin: gammaOrigin(origin),
    attempt: 'a'.repeat(64),
    hotkey: payer,
    publisher,
    expires_at: now + 60,
  }
  const selected: GammaSelection = { kind: 'active', session }
  const read = { kind: 'access', now, endpoint: origin, credential: 'available' } as const
  expect(decide(null, read).kind).toBe('unselected')
  expect(decide(selected, read).kind).toBe('active')
  expect(decide(selected, { ...read, now: now + 60 })).toMatchObject({
    kind: 'blocked',
    message: expect.stringContaining('cia login --gamma'),
  })
  expect(
    decide(
      { kind: 'active', session: { ...session, method: 'wallet-v1' } },
      {
        ...read,
        now: now + 60,
      }
    )
  ).toMatchObject({ kind: 'blocked', message: expect.stringContaining('cia credits status') })
  expect(decide(selected, { kind: 'login', now }).kind).toBe('blocked')
  expect(decide(selected, { kind: 'login', now: now + 60 }).kind).toBe('begin')
  for (const change of [
    { endpoint: 'https://other.example.com' },
    { now: now + 60 },
    { credential: 'missing' },
    { credential: 'unavailable' },
  ] as const)
    expect(decide(selected, { ...read, ...change }).kind).toBe('blocked')
  for (const kind of ['rejected', 'revoking', 'selected'] as const) {
    expect(decide({ kind, session }, read).kind).toBe('blocked')
  }
  const logout = decide(selected, { kind: 'logout', now })
  expect(decide({ kind: 'rejected', session }, { kind: 'logout', now }).kind).toBe('revoke')
  expect(decide({ kind: 'revoked', session }, { kind: 'logout', now }).kind).toBe('clear')
  expect(decide({ kind: 'rejected', session }, { kind: 'login', now }).kind).toBe('revoke')
  if (logout.kind !== 'revoke') throw new Error('The active session must be revoked first.')
  expect(decide(logout.pending, read).kind).toBe('blocked')
  expect(decide(logout.pending, { kind: 'login', now }).kind).toBe('blocked')
  expect(decide(logout.pending, { kind: 'revocation', result: 'offline' }).kind).toBe('blocked')
  expect(decide(logout.pending, { kind: 'logout', now }).kind).toBe('revoke')
  expect(decide(logout.pending, { kind: 'revocation', result: 'confirmed' }).kind).toBe('clear')
})

it('keeps Linux wallet sessions off the desktop password manager throughout the grant', () => {
  const session = {
    ...FINNEY,
    origin: gammaOrigin(origin),
    attempt: 'a'.repeat(64),
    hotkey: payer,
    publisher,
    expires_at: now + 60,
    method: 'wallet-v1' as const,
  }
  const grant = new GammaCredential(session, 'gw1.' + 'a'.repeat(64))
  expect(linuxSessionStore(session)).toBe('keyutils')
  expect(linuxSessionStore(grant)).toBe('keyutils')
  expect(linuxSessionStore({ origin: session.origin, attempt: session.attempt })).toBe('secret-service')
  expect(linuxSessionStore({ ...session, origin: gammaOrigin('https://mcp-staging.chain-insights.ai/') })).toBe('secret-service')
  const result = decide(
    { kind: 'active', session },
    { kind: 'access', now, endpoint: origin, credential: 'unavailable' }
  )
  expect(result.kind).toBe('blocked')
  if (result.kind === 'blocked') {
    expect(result.message).not.toContain('password manager')
    expect(result.message).toContain('cia credits status')
  }
})
