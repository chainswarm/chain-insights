import { createHash, randomBytes } from 'node:crypto'
import type { Account } from 'viem'
import { z } from 'zod'
import { STAGING_GRAPH_MCP_ENDPOINT } from '../../config/mcp-endpoint.js'
import { isSs58Key } from '../../mcp/network-address.js'
import {
  CURRENT_PUBLISHER,
  FINNEY,
  GammaCredential,
  GammaError,
  gammaOrigin,
  sessionSchema,
  type GammaSession,
} from '../identity.js'
import { readJson } from '../http.js'
import type { Signer } from './vault.js'

const origin = new URL(STAGING_GRAPH_MCP_ENDPOINT).origin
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
export const hex32 = z.string().regex(/^[a-f0-9]{64}$/)
const digest = (data: string) => createHash('sha256').update(data).digest('hex')

function publicBinding(hotkey: string, publisher: string) {
  return { audience: origin, ...FINNEY, publisher, hotkey }
}
export type Reservation = Readonly<{
  phase: 'fund' | 'mint' | 'spend'
  terms_digest: string
  amount: string
  fee_rao: string
  height: number
  call_hash: string
}>
type Binding = ReturnType<typeof publicBinding>
type Challenge = {
  path: '/gamma/device'
  body: Binding & { attempt: string; token_digest: string }
}
type DeviceProof = Challenge & {
  body: { allowance_wallet: string; allowance_signature: string }
}
type PurchaseProof = {
  path: '/gamma/purchase'
  body: Binding & Reservation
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
    target !== origin ||
    ![origin, origin + '/', origin + '/mcp', origin + '/mcp/'].includes(endpoint) ||
    !config.success ||
    new Set([CURRENT_PUBLISHER, payer, ...config.data.previous_publishers]).size !==
      config.data.previous_publishers.length + 2 ||
    !address.safeParse(payer).success ||
    publisher === payer ||
    payer === CURRENT_PUBLISHER ||
    (publisher !== CURRENT_PUBLISHER && !config.data.previous_publishers.includes(publisher))
  )
    throw new GammaError('This service cannot authorize your local Gamma wallet.')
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
    throw new GammaError('Cannot authorize the allowance for this device.')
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
export function signedRequest(signer: Signer, request: DeviceProof | PurchaseProof) {
  const { path, body } = request
  if (signer.type !== 'sr25519' || signer.address !== body.hotkey || body.audience !== origin) {
    throw new GammaError('This request belongs to a different wallet or service.')
  }
  const bytes = JSON.stringify(body)
  const nonce = nextNonce()
  const message = [
    'btauth/1',
    'sr25519',
    'POST',
    path,
    digest(bytes),
    nonce,
    signer.address,
    body.publisher,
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
      'X-Bittensor-Receiver': body.publisher,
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
    result.data.expires_at > now + 3600
  ) {
    throw new GammaError('The service did not confirm the requested wallet and device.')
  }
  const session: GammaSession = Object.freeze({ ...result.data, origin: login.origin, method })
  return { session, credential: login.bind(session) }
}

export async function connectDevice(login: Device, signer: Signer, request: DeviceProof) {
  if (
    request.body.attempt !== login.attempt ||
    request.body.token_digest !== login.request.body.token_digest
  )
    throw new GammaError('This allowance belongs to another device.')
  const response = await readJson(signedRequest(signer, request))
  return confirmDevice(login, response, Math.floor(Date.now() / 1000))
}

export async function reserve(signer: Signer, value: Reservation) {
  const request = signedRequest(signer, {
    path: '/gamma/purchase',
    body: { ...publicBinding(signer.address, CURRENT_PUBLISHER), ...value },
  })
  const response = await fetch(request, { signal: AbortSignal.timeout(10_000) }).catch(() => null)
  await response?.body?.cancel().catch(() => undefined)
  if (response?.status !== 204)
    throw new GammaError(
      'Cannot confirm the purchase reservation. Check cia credits status before continuing.'
    )
}
