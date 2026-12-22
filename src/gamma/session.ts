import { gammaOrigin, GammaError, isWalletEndpoint, type GammaCredential, type GammaSession } from './identity.js'
import { request, parseCredit, hasCredit, isRateLimited, rateLimitedText, type Credit, type ServiceCode } from './service.js'
import { changeSelection, osCredentials, readSelection, saveSelection, type GammaSelection } from './storage.js'
import type { SignInResult } from './wallet/device.js'
import type { NativeWallet } from './wallet/vault.js'

export type { GammaSession } from './identity.js'
export type { GammaSelection } from './storage.js'

// A sign-in signs a device login with the Bittensor payment key and the Base key. It never signs
// a payment. It changes the payment method only when the caller selects prepaid credit with it.

export const TEXT = {
  closed:
    'Prepaid credit is closed now. Your credit is kept. To pay per query with USDC, run `cia credits off`.',
  usedUp:
    'Your prepaid credit is used up. Buy more with `cia credits buy`. To pay per query with USDC, run `cia credits off`.',
  held: 'Other queries are using your credit now. Nothing was charged. Try again in a minute.',
  signInAgain: 'Run `cia credits status` to sign in again.',
  refused:
    'Chain Insights did not accept the sign-in of this wallet. Nothing was charged. Check the clock of this computer and try again. To pay per query with USDC, run `cia credits off`.',
  otherWallet:
    'This device uses prepaid credit of another wallet. Run `cia credits off`, then `cia credits on`.',
  endpoint:
    'Prepaid credit works only with the default Chain Insights endpoint. Run `cia config reset`, or run `cia credits off` to pay per query with USDC.',
  setting: 'Cannot read the prepaid credit setting in ~/.chain-insights. Run `cia credits off`.',
} as const

const now = () => Math.floor(Date.now() / 1000)
/** A session that ends within half a minute is renewed before use. */
const fresh = (session: GammaSession) => session.expires_at - 30 > now()

/** Sign in this wallet. A refusal by the service is a typed answer; a network fault throws. */
export async function signIn(endpoint: string, wallet: NativeWallet, passphrase: string | null): Promise<SignInResult> {
  const origin = gammaOrigin(endpoint)
  const config = await request(origin + '/gamma/config')
  if (!config.ok)
    return { kind: 'refused', code: config.code ?? 'closed', status: config.status, retryAfter: config.retryAfter }
  const { authorizeAllowance, beginDevice, connectDevice } = await import('./wallet/device.js')
  const { withSigner } = await import('./wallet/vault.js')
  const login = beginDevice(endpoint, config.body, wallet.payer.address)
  const { isWalletConfigured } = await import('../wallet/index.js')
  // The Base signature ties the free allowance to the wallet. Older Bittensor-only files use the
  // installation's free key.
  const allowance =
    wallet.version !== 2 && !(await isWalletConfigured())
      ? (await (await import('../wallet/free-key.js')).ensureFreeKey()).account
      : await (await import('../wallet/free-key-link.js')).paymentAccount()
  const proof = await authorizeAllowance(login.request, allowance)
  return withSigner(wallet, passphrase, 'payer', (key) => connectDevice(login, key, proof))
}

/** Keep the sign-in on this device. `select`: make prepaid credit the payment method. */
async function keep(state: GammaSelection, session: GammaSession, credential: GammaCredential) {
  await osCredentials.save(credential)
  await saveSelection({ kind: 'prepaid', session })
  if (state?.kind === 'prepaid' && state.session.attempt !== session.attempt)
    await osCredentials.forget(state.session).catch(() => undefined)
}

export type CreditRead =
  | { kind: 'credit'; credit: Credit; session: GammaSession; prepaid: boolean }
  | { kind: 'refused'; code: ServiceCode | null; status: number; retryAfter: number | null }

/**
 * Sign in and read the credit, for `cia credits status`, `cia wallet balance` and a purchase.
 * The payment method changes only by `select` (a finished purchase) or a waiting purchase.
 * A device that already uses this wallet's credit keeps the new sign-in.
 */
export async function readCredit(
  endpoint: string,
  wallet: NativeWallet,
  passphrase: string | null,
  select = false
): Promise<CreditRead> {
  const result = await signIn(endpoint, wallet, passphrase)
  if (result.kind === 'refused') return result
  const { session, credential } = result
  const reply = await request(session.origin + '/gamma/balance', {}, (input, init) =>
    fetch(credential.request(input as string, init))
  )
  if (!reply.ok) return { kind: 'refused', code: reply.code, status: reply.status, retryAfter: reply.retryAfter }
  const credit = parseCredit(session, reply.body)
  const prepaid = await changeSelection(async (state) => {
    const mine =
      (state?.kind === 'prepaid' && state.session.hotkey === session.hotkey) ||
      (state?.kind === 'awaiting' && state.hotkey === session.hotkey && hasCredit(credit)) ||
      (select && hasCredit(credit))
    if (!mine) return state?.kind === 'prepaid'
    await keep(state, session, credential)
    return true
  })
  return { kind: 'credit', credit, session, prepaid }
}

/** A finished purchase whose credit has not appeared yet: the next sign-in with credit selects it. */
export async function awaitCredit(hotkey: string) {
  await changeSelection(async (state) => {
    if (state?.kind !== 'prepaid') await saveSelection({ kind: 'awaiting', hotkey })
  })
}

type Blocked = { kind: 'blocked'; message: string }
export type GammaAccess =
  | { kind: 'unselected' }
  | Blocked
  | { kind: 'active'; session: GammaSession; fetch: typeof fetch }

async function renew(endpoint: string, expired: GammaSession): Promise<GammaSession | Blocked> {
  const { readWallet } = await import('./wallet/files.js')
  const wallet = await readWallet()
  if (!wallet || wallet.payer.address !== expired.hotkey) return { kind: 'blocked', message: TEXT.otherWallet }
  if (wallet.version !== 2) return { kind: 'blocked', message: TEXT.signInAgain }
  return changeSelection(async (state) => {
    if (state?.kind !== 'prepaid') return { kind: 'blocked', message: TEXT.signInAgain }
    // Another process may have renewed it already.
    if (state.session.attempt !== expired.attempt && fresh(state.session)) return state.session
    const result = await signIn(endpoint, wallet, null)
    if (result.kind === 'refused')
      return {
        kind: 'blocked',
        message: isRateLimited(result)
          ? rateLimitedText(result.retryAfter)
          : result.code === 'closed' || result.status === 404
            ? TEXT.closed
            : TEXT.refused,
      }
    await keep(state, result.session, result.credential)
    return result.session
  })
}

async function credential(session: GammaSession) {
  return osCredentials.read(session).catch(() => null)
}

/**
 * The payment route of one graph call. A missing or expired sign-in of a version 2 wallet is
 * renewed silently; a 401 renews once and sends the same request again.
 */
export async function readGammaAccess(endpoint: string): Promise<GammaAccess> {
  let state: GammaSelection
  try {
    state = await readSelection()
  } catch {
    return { kind: 'blocked', message: TEXT.setting }
  }
  if (state?.kind !== 'prepaid') return { kind: 'unselected' }
  if (!isWalletEndpoint(endpoint)) return { kind: 'blocked', message: TEXT.endpoint }
  let session = state.session
  let grant = fresh(session) ? await credential(session) : null
  if (!grant) {
    const renewed = await renew(endpoint, session).catch((error: unknown) => ({
      kind: 'blocked' as const,
      message: error instanceof GammaError ? error.message : TEXT.signInAgain,
    }))
    if ('kind' in renewed) return renewed
    session = renewed
    grant = await credential(session)
    if (!grant) return { kind: 'blocked', message: TEXT.signInAgain }
  }
  let current: GammaCredential = grant
  let renewals = 0
  const send: typeof fetch = async (input, init) => {
    const target = new URL(input instanceof Request ? input.url : input.toString())
    if (target.href !== new URL(endpoint).href && target.href !== session.origin + '/gamma/balance')
      throw new GammaError('This destination does not accept a prepaid sign-in.')
    const response = await fetch(current.request(input, init))
    if (response.status !== 401 || renewals > 0) return response
    // One renewal per call. It signs a sign-in, never a payment.
    renewals++
    await response.body?.cancel().catch(() => undefined)
    const renewed = await renew(endpoint, session)
    if ('kind' in renewed) throw new GammaError(renewed.message)
    session = renewed
    const next = await credential(session)
    if (!next) throw new GammaError(TEXT.signInAgain)
    current = next
    return fetch(current.request(input, init))
  }
  return { kind: 'active', session, fetch: send }
}

/** Stop using prepaid credit on this device. The credit stays with the wallet. Works on a broken setting. */
export async function logoutGamma(): Promise<void> {
  await changeSelection(async (state) => {
    if (state?.kind === 'prepaid') {
      const grant = await credential(state.session)
      if (grant) {
        // The sign-in ends by itself within 15 minutes. A failed revoke never blocks the logout.
        await fetch(grant.request(grant.origin + '/gamma/logout', { method: 'POST', signal: AbortSignal.timeout(10_000) }))
          .then((response) => response.body?.cancel())
          .catch(() => undefined)
      }
    }
    await osCredentials.forgetAll().catch(() => undefined)
    await saveSelection(null)
  }, true)
}
