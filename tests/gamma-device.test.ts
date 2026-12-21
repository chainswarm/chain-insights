import { createHash, randomBytes } from 'node:crypto'
import { decodeAddress, encodeAddress, sr25519Verify } from '@polkadot/util-crypto'
import { verifyMessage } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { expect, it } from 'vitest'
import { parseJson } from '../src/gamma/http.js'
import { CURRENT_PUBLISHER, FINNEY } from '../src/gamma/identity.js'
import { PRODUCTION_GRAPH_MCP_ENDPOINT } from '../src/config/mcp-endpoint.js'
import {
  authorizeAllowance,
  beginDevice,
  confirmDevice,
  signedRequest,
} from '../src/gamma/wallet/device.js'
import { createWallet, withSigner } from '../src/gamma/wallet/vault.js'

const origin = new URL(PRODUCTION_GRAPH_MCP_ENDPOINT).origin
const config = {
  ...FINNEY,
  audience: origin,
  version: 2,
  method: 'wallet-v1',
  publisher: CURRENT_PUBLISHER,
  previous_publishers: [],
}

it('binds an opaque query grant to the exact device, body and receiver without sending the token', async () => {
  const password = randomBytes(22).toString('hex')
  const wallet = await createWallet(password)
  const login = beginDevice(origin, config, wallet.payer.address)
  await withSigner(wallet, password, 'payer', async (signer) => {
    const base = privateKeyToAccount(generatePrivateKey())
    const request = await authorizeAllowance(login.request, base)
    const signed = signedRequest(signer, request)
    const headers = signed.headers
    const text = await signed.text()
    const content = JSON.parse(text)
    expect(content.hotkey).toBe(wallet.payer.address)
    expect(content.allowance_wallet).toBe(base.address.toLowerCase())
    const proof = {
      address: base.address,
      signature: content.allowance_signature,
      message: [
        'cia-gamma-allowance-v1',
        origin,
        FINNEY.network_genesis,
        134,
        1,
        CURRENT_PUBLISHER,
        signer.address,
        login.attempt,
        content.token_digest,
        base.address.toLowerCase(),
      ].join('\n'),
    }
    expect(await verifyMessage(proof)).toBe(true)
    for (const text of [
      login.attempt,
      origin,
      content.token_digest,
      signer.address,
      base.address.toLowerCase(),
    ])
      expect(await verifyMessage({ ...proof, message: proof.message.replace(text, 'other') })).toBe(
        false
      )
    expect(headers.get('Authorization')).toBeNull()
    expect(headers.get('X-Bittensor-Crypto')).toBeNull()
    expect(headers.get('X-Bittensor-Receiver')).toBe(CURRENT_PUBLISHER)
    const message = [
      'btauth/1',
      'sr25519',
      'POST',
      '/gamma/device',
      createHash('sha256').update(text).digest('hex'),
      headers.get('X-Bittensor-Nonce'),
      signer.address,
      CURRENT_PUBLISHER,
    ].join('\n')
    const signature = Buffer.from(headers.get('X-Bittensor-Signature')?.slice(2) ?? '', 'hex')
    const key = decodeAddress(signer.address)
    expect(sr25519Verify(Buffer.from(message), signature, key)).toBe(true)
    expect(
      sr25519Verify(Buffer.from(message.replace('/device', '/purchase')), signature, key)
    ).toBe(false)
    const reply = {
      ...FINNEY,
      publisher: CURRENT_PUBLISHER,
      hotkey: signer.address,
      attempt: content.attempt,
      expires_at: 1700000900,
    }
    const { credential } = confirmDevice(login, reply, 1700000000)
    const authorization = credential.request(origin + '/mcp').headers.get('Authorization') ?? ''
    const value = authorization.slice(7)
    expect(value.startsWith('gw1.')).toBe(true)
    expect(text.includes(value)).toBe(false)
    expect(content.token_digest).toBe(createHash('sha256').update(value).digest('hex'))
    expect(() => confirmDevice(login, reply, reply.expires_at)).toThrow()
    expect(() =>
      confirmDevice(login, { ...reply, expires_at: reply.expires_at + 301 }, 1700000000)
    ).toThrow()
    // 15 minutes plus the 5 minutes of clock difference the service accepts: a clock 1 s slow signs in.
    expect(() => confirmDevice(login, { ...reply, expires_at: reply.expires_at + 300 }, 1700000000)).not.toThrow()
    expect(() =>
      confirmDevice(login, { ...reply, hotkey: wallet.owner.address }, 1700000000)
    ).toThrow()
    expect(() => credential.request('https://example.net/mcp')).toThrow()
  })
}, 12000)

it('refuses another network, an untrusted service or a browser downgrade before signing', () => {
  const payer = encodeAddress(randomBytes(32), 42)
  expect(beginDevice(origin, config, payer).request.body.hotkey).toBe(payer)
  for (const bad of [
    'https://mcp-staging.chain-insights.ai/',
    origin + ':443',
    origin + '//',
    origin + '/?',
    origin + '/mcp/..',
  ]) {
    expect(() => beginDevice(bad, config, payer)).toThrow()
  }
  expect(() =>
    beginDevice(origin, { ...config, previous_publishers: [payer, payer] }, payer)
  ).toThrow()
  expect(() => parseJson('{"phase":"mint","phase":"spend"}')).toThrow()
  expect(() => parseJson('{"orders":[{"fee":1,"\\u0066ee":2}]}')).toThrow()
  expect(parseJson('{"items":[{"x":1},{"x":2}],"memo":"a:b"}')).toEqual({
    items: [{ x: 1 }, { x: 2 }],
    memo: 'a:b',
  })
  for (const candidate of [
    { ...config, netuid: 1 },
    { ...config, registration: 2 },
    { ...config, audience: 'https://example.net' },
    { ...config, version: 1 },
    { ...config, issuer: 'https://example.net' },
  ]) {
    expect(() => beginDevice(origin, candidate, payer)).toThrow()
  }
})
