import { createHash, randomBytes } from 'node:crypto'
import type { Account } from 'viem'
import { z } from 'zod'
import { isSs58Key } from '../../mcp/network-address.js'
import {
  CURRENT_PUBLISHER,
  FINNEY,
  GammaCredential,
  GammaError,
  gammaOrigin,
  isWalletEndpoint,
  WALLET_ORIGIN as origin,
  sessionSchema,
  type GammaSession,
} from '../identity.js'
import { request as serviceRequest, type ServiceCode } from '../service.js'
import type { Signer } from './vault.js'

const address = z
  .string()
  .length(48)
  .refine((value) => isSs58Key(value, 42))
const method = 'wallet-v1'
const terms = z.strictObject({
  version: z.literal(2),
  method: z.literal(method),
  audience: z.literal(origin),
  network_genesis: z.literal(FINNEY.network_genesis),
  netuid: z.literal(FINNEY.netuid),
  registration: z.literal(FINNEY.registration),
  publisher: z.literal(CURRENT_PUBLISHER),
  previous_publishers: z.array(address).max(32),
})
const digest = (data: string) => createHash('sha256').update(data).digest('hex')

function publicBinding(hotkey: string, publisher: string) {
  return { audience: origin, ...FINNEY, publisher, hotkey }
}
type Binding = ReturnType<typeof publicBinding>
type Challenge = {
  path: '/gamma/device'
  body: Binding & { attempt: string; token_digest: string }
}
type DeviceProof = Challenge & {
  body: { allowance_wallet: string; allowance_signature: string }
}
export function checkDeviceService(
  endpoint: string,
  raw: unknown,
  payer: string,
  requested?: string
) {
  const config = terms.safeParse(raw)
  const target = gammaOrigin(endpoint)
  const publisher = requested ?? CURRENT_PUBLISHER
  if (
    !isWalletEndpoint(endpoint) ||
    !config.success ||
    new Set([CURRENT_PUBLISHER, payer, ...config.data.previous_publishers]).size !==
      config.data.previous_publishers.length + 2 ||
    !address.safeParse(payer).success ||
    publisher === payer ||
    payer === CURRENT_PUBLISHER ||
    (publisher !== CURRENT_PUBLISHER && !config.data.previous_publishers.includes(publisher))
  )
    throw new GammaError('This Chain Insights service does not offer prepaid credit to this version. Run `cia update`.')
  return { target, publisher }
}

export function beginDevice(endpoint: string, raw: unknown, payer: string, requested?: string) {
  const { target, publisher } = checkDeviceService(endpoint, raw, payer, requested)
  const attempt = randomBytes(32).toString('hex')
  const token = 'gw1.' + randomBytes(32).toString('hex')
  const request: Challenge = {
    path: '/gamma/device',
    body: { ...publicBinding(payer, publisher), attempt, token_digest: digest(token) },
  }
  // The token never leaves this closure until it is bound to the returned account.
  return {
    origin: target,
    attempt,
    request,
    bind: (session: GammaSession) => new GammaCredential(session, token),
  }
}

// Bind the free and subscription allowance to this grant once. A query
// gets only the session. No transfer or other login can reuse this message.
export async function authorizeAllowance(
  request: Challenge,
  account: Pick<Account, 'address' | 'signMessage'>
): Promise<DeviceProof> {
  const b = request.body
  const wallet = account.address.toLowerCase()
  if (!account.signMessage || !/^0x[0-9a-f]{40}$/u.test(wallet) || b.audience !== origin)
    throw new GammaError('Cannot sign in: the Base key of this wallet cannot sign. Check it with `cia wallet balance`.')
  const message = [
    'cia-gamma-allowance-v1',
    origin,
    b.network_genesis,
    b.netuid,
    b.registration,
    b.publisher,
    b.hotkey,
    b.attempt,
    b.token_digest,
    wallet,
  ].join('\n')
  const signature = await account.signMessage({ message })
  return {
    path: request.path,
    body: { ...b, allowance_wallet: wallet, allowance_signature: signature },
  }
}

let previous = 0n
function nextNonce() {
  const timestamp =
    BigInt(Date.now()) * 1_000_000n + BigInt(randomBytes(3).readUIntBE(0, 3) % 1_000_000)
  previous = timestamp > previous ? timestamp : previous + 1n
  return previous.toString()
}

/** Bittensor signed requests. The receiver and scheme come from the verified account. */
export function signedRequest(signer: Signer, request: DeviceProof) {
  const { path, body } = request
  if (signer.type !== 'sr25519' || signer.address !== body.hotkey || body.audience !== origin) {
    throw new GammaError('This sign-in belongs to another wallet. Nothing was sent.')
  }
  return signedPost(signer, path, JSON.stringify(body), body.publisher)
}

/**
 * One POST signed by the Bittensor payment key, with the headers of `/gamma/device`. The path is
 * in the signed lines, so a signature for one route never opens another.
 */
export function signedPost(signer: Signer, path: '/gamma/device' | '/gamma/link' | '/gamma/claim', bytes: string, publisher: string) {
  if (signer.type !== 'sr25519' || !address.safeParse(signer.address).success)
    throw new GammaError('This sign-in belongs to another wallet. Nothing was sent.')
  const nonce = nextNonce()
  const message = [
    'btauth/1',
    'sr25519',
    'POST',
    path,
    digest(bytes),
    nonce,
    signer.address,
    publisher,
  ].join('\n')
  const signature = Buffer.from(signer.sign(Buffer.from(message))).toString('hex')
  return new Request(origin + path, {
    method: 'POST',
    redirect: 'error',
    credentials: 'omit',
    body: bytes,
    headers: {
      'Content-Type': 'application/json',
      'X-Bittensor-Version': '1',
      'X-Bittensor-Hotkey': signer.address,
      'X-Bittensor-Receiver': publisher,
      'X-Bittensor-Nonce': nonce,
      'X-Bittensor-Signature': '0x' + signature,
    },
  })
}

type Device = ReturnType<typeof beginDevice>
const reply = sessionSchema.omit({ origin: true, method: true }).strict()
export function confirmDevice(login: Device, raw: unknown, now: number) {
  const result = reply.safeParse(raw)
  const expected = login.request.body
  if (
    !result.success ||
    result.data.attempt !== login.attempt ||
    result.data.hotkey !== expected.hotkey ||
    result.data.publisher !== expected.publisher ||
    result.data.expires_at <= now ||
    // 15 minutes, plus the 5 minutes of clock difference the service accepts.
    result.data.expires_at > now + 900 + 300
  ) {
    throw new GammaError('Chain Insights did not confirm the sign-in of this wallet. Nothing was charged. Try again.')
  }
  const session: GammaSession = Object.freeze({ ...result.data, origin: login.origin, method })
  return { session, credential: login.bind(session) }
}

export type SignInResult =
  | { kind: 'signed-in'; session: GammaSession; credential: GammaCredential }
  | { kind: 'refused'; code: ServiceCode | null; status: number; retryAfter: number | null }

/** A refusal is a typed answer. A network fault throws. */
export async function connectDevice(
  login: Device,
  signer: Signer,
  request: DeviceProof
): Promise<SignInResult> {
  if (
    request.body.attempt !== login.attempt ||
    request.body.token_digest !== login.request.body.token_digest
  )
    throw new GammaError('This sign-in belongs to another device. Nothing was sent.')
  const reply = await serviceRequest(signedRequest(signer, request))
  if (!reply.ok) return { kind: 'refused', code: reply.code, status: reply.status, retryAfter: reply.retryAfter }
  return { kind: 'signed-in', ...confirmDevice(login, reply.body, Math.floor(Date.now() / 1000)) }
}
