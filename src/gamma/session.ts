import { readJson } from './http.js'
import {
  beginLogin,
  CURRENT_PUBLISHER,
  gammaOrigin,
  GammaError,
  isWalletEndpoint,
  WALLET_ORIGIN,
  type GammaCredential,
  type GammaSession,
} from './identity.js'
import {
  changeSelection,
  osCredentials,
  readSelection,
  saveSelection,
  type GammaSelection,
} from './storage.js'

export type { GammaSession } from './identity.js'
export type { GammaSelection } from './storage.js'

type Blocked = { kind: 'blocked'; message: string }
type Unselected = { kind: 'unselected' }
type Active = { kind: 'active'; session: GammaSession }

export type GammaAccess = Unselected | Blocked | (Active & { fetch: typeof fetch })

type Command =
  | { kind: 'login'; now: number }
  | { kind: 'logout'; now: number }
  | {
      kind: 'access'
      now: number
      endpoint: string
      credential: 'unchecked' | 'available' | 'missing' | 'unavailable'
    }
  | { kind: 'revocation'; result: 'offline' | 'confirmed' }

type Pending = { kind: 'revoking'; session: GammaSession }
type Decision =
  | Blocked
  | Unselected
  | Active
  | { kind: 'begin' }
  | { kind: 'clear' }
  | { kind: 'lookup'; session: GammaSession }
  | { kind: 'revoke'; pending: Pending }

const signIn = 'Run cia credits status in your terminal to check prepaid access.'
const browserAccess = 'For this earlier browser account, run cia login --gamma.'
function recovery(session: GammaSession) {
  return session.method === 'wallet-v1' ? signIn : browserAccess
}
const pending = 'Gamma logout is pending. Reconnect and run cia logout again.'
function storageError(handle: Pick<GammaSession, 'method'>) {
  return handle.method === 'wallet-v1'
    ? 'CIA could not access its temporary wallet session. Check cia credits status before retrying.'
    : 'Unlock the system password manager and run cia credits status.'
}
const changedEndpoint =
  'Gamma is selected for another endpoint. Run cia logout before changing services.'
const blocked = (message: string): Blocked => ({ kind: 'blocked', message })
const now = () => Math.floor(Date.now() / 1000)

/** Recheck under the same lock as disconnect. A late balance read cannot select a wallet. */
export function renewsWallet(
  state: GammaSelection,
  request: { endpoint: string; payer: string; attempt: string; now: number }
) {
  if (state?.kind !== 'active') return false
  const { session } = state
  return (
    session.method === 'wallet-v1' &&
    session.expires_at <= request.now &&
    session.attempt === request.attempt &&
    session.publisher === CURRENT_PUBLISHER &&
    session.hotkey === request.payer &&
    session.origin === WALLET_ORIGIN &&
    isWalletEndpoint(request.endpoint)
  )
}

/** Only the absence of a selection allows the ordinary payment client. */
export function decide(state: GammaSelection, command: Command): Decision {
  if (command.kind === 'revocation') {
    return state?.kind === 'revoking' && command.result === 'confirmed'
      ? { kind: 'clear' }
      : blocked(pending)
  }
  const live = state && state.kind !== 'selected' && state.session.expires_at > command.now
  if (
    command.kind === 'logout' ||
    (command.kind === 'login' && live && state.kind === 'rejected')
  ) {
    return live && state.kind !== 'revoked'
      ? { kind: 'revoke', pending: { kind: 'revoking', session: state.session } }
      : { kind: 'clear' }
  }
  if (live && state.kind === 'revoking') return blocked(pending)
  if (command.kind === 'login') {
    return live && state.kind === 'active'
      ? blocked('This device already has prepaid access. Run cia logout before changing accounts.')
      : { kind: 'begin' }
  }
  if (!state) return { kind: 'unselected' }
  if (state.kind === 'selected') return blocked(signIn)
  if (!live || state.kind !== 'active') return blocked(recovery(state.session))
  try {
    if (gammaOrigin(command.endpoint) !== state.session.origin) return blocked(changedEndpoint)
  } catch {
    return blocked(changedEndpoint)
  }
  if (state.session.method === 'wallet-v1' && !isWalletEndpoint(command.endpoint))
    return blocked(changedEndpoint)
  if (command.credential === 'unchecked') return { kind: 'lookup', session: state.session }
  if (command.credential === 'unavailable')
    return blocked(storageError(state.session))
  if (command.credential === 'missing') {
    return blocked(
      'Prepaid access is unavailable. Wait for this session to expire. ' + recovery(state.session)
    )
  }
  return { kind: 'active', session: state.session }
}

async function currentAccess(endpoint: string) {
  let state: GammaSelection
  try {
    state = await readSelection()
  } catch {
    return blocked('Cannot read the Gamma selection. Check the local settings and try again.')
  }
  const command = { kind: 'access', now: now(), endpoint, credential: 'unchecked' } as const
  const lookup = decide(state, command)
  if (lookup.kind === 'unselected' || lookup.kind === 'blocked') return lookup
  if (lookup.kind !== 'lookup') return blocked(signIn)
  try {
    const credential = await osCredentials.read(lookup.session).catch(() => undefined)
    // Unlocking the store can take time. A logout or another login may have completed meanwhile.
    const latest = await readSelection()
    const result = decide(latest, {
      ...command,
      now: now(),
      credential:
        credential === undefined ? 'unavailable' : credential === null ? 'missing' : 'available',
    })
    if (result.kind === 'blocked') return result
    if (
      result.kind !== 'active' ||
      !credential ||
      result.session.attempt !== credential.attempt ||
      result.session.origin !== credential.origin
    )
      return blocked(signIn)
    return { ...result, credential }
  } catch {
    return blocked(storageError(lookup.session))
  }
}

async function rejectSession(session: GammaSession) {
  await changeSelection(async (state) => {
    if (state?.kind === 'active' && state.session.attempt === session.attempt) {
      await saveSelection({ kind: 'rejected', session })
    }
  })
}

/** A long-running proxy cannot reuse an old login after expiry, rejection or sign-out. */
export async function readGammaAccess(endpoint: string): Promise<GammaAccess> {
  const access = await currentAccess(endpoint)
  if (access.kind !== 'active') return access
  const session = Object.freeze(access.session)
  return {
    kind: 'active',
    session,
    fetch: async (input, init) => {
      const current = await currentAccess(endpoint)
      if (current.kind === 'blocked') throw new GammaError(current.message)
      if (current.kind !== 'active' || current.session.attempt !== session.attempt) {
        throw new GammaError(recovery(session))
      }
      const request = current.credential.request(input, init)
      const target = new URL(request.url)
      const keys = target.searchParams.getAll('hotkey')
      const balance =
        target.pathname === '/gamma/balance' &&
        request.method === 'GET' &&
        (keys.length === 0 || (keys.length === 1 && keys[0] === session.hotkey))
      const purchase =
        session.method === 'wallet-v1' &&
        request.method === 'GET' &&
        target.href === session.origin + '/gamma/purchase'
      if (target.href !== new URL(endpoint).href && !balance && !purchase) {
        throw new GammaError('This destination does not accept a Gamma session.')
      }
      const response = await fetch(request)
      if (response.status === 401) {
        await rejectSession(session)
        if (session.method !== 'wallet-v1') throw new GammaError(browserAccess)
      }
      return response
    },
  }
}

async function revoke(credential: GammaCredential) {
  try {
    const request = credential.request(credential.origin + '/gamma/logout', {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
    })
    const response = await fetch(request)
    await response.body?.cancel()
    if (response.status === 200 || response.status === 204) return 'confirmed'
  } catch {
    // A failed request might have reached the service. Keep the handle for a retry.
  }
  return 'offline'
}

async function clear(state: GammaSelection) {
  if (state && state.kind !== 'selected') {
    await osCredentials.forget(state.session).catch(() => {
      throw new GammaError(storageError(state.session))
    })
  }
  await saveSelection(null)
}

async function revokeSelected(previous: Pending) {
  await saveSelection(previous)
  const credential = await osCredentials.read(previous.session).catch(() => null)
  if (!credential) throw new GammaError(pending)
  const complete = decide(previous, {
    kind: 'revocation',
    result: await revoke(credential),
  })
  if (complete.kind !== 'clear') throw new GammaError(pending)
  // A 401 alone cannot prove revocation. Only a confirmed logout permits local cleanup.
  await saveSelection({ kind: 'revoked', session: previous.session })
}

export async function logoutGamma(): Promise<void> {
  await changeSelection(async (state) => {
    const action = decide(state, { kind: 'logout', now: now() })
    if (action.kind === 'clear') return clear(state)
    if (action.kind !== 'revoke') throw new GammaError(pending)
    await revokeSelected(action.pending)
    await clear(action.pending)
  })
}

export async function loginGamma(
  endpoint: string,
  publisher: string | undefined,
  show: (line: string) => void,
  wallet?: {
    data: import('./wallet/vault.js').NativeWallet
    passphrase: string | null
    renew?: string
  }
): Promise<GammaSession> {
  return changeSelection(async (state) => {
    if (
      wallet?.renew !== undefined &&
      !renewsWallet(state, {
        endpoint,
        payer: wallet.data.payer.address,
        attempt: wallet.renew,
        now: now(),
      })
    )
      throw new GammaError('The selected wallet changed. Check cia wallet balance.')
    const action = decide(state, { kind: 'login', now: now() })
    if (action.kind === 'blocked') throw new GammaError(action.message)
    // An unsupported or unavailable service must not change the selected payment method.
    const origin = gammaOrigin(endpoint)
    const data = await readJson(origin + '/gamma/config')
    if (wallet) {
      const { checkDeviceService } = await import('./wallet/device.js')
      checkDeviceService(endpoint, data, wallet.data.payer.address, publisher)
    }
    if (action.kind === 'revoke') await revokeSelected(action.pending)
    if (state && state.kind !== 'selected') {
      await osCredentials.forget(state.session).catch(() => {
        throw new GammaError(storageError(state.session))
      })
    }
    await saveSelection({ kind: 'selected' })
    const check = async (handle: Pick<GammaSession, 'origin' | 'attempt' | 'method'>) => {
      await osCredentials.check(handle).catch(() => {
        throw new GammaError(storageError(handle))
      })
    }
    const signInDevice = async () => {
      const { authorizeAllowance, beginDevice, connectDevice } = await import('./wallet/device.js')
      const { withSigner } = await import('./wallet/vault.js')
      const local = wallet?.data ?? (await (await import('./wallet/files.js')).requireWallet())
      const login = beginDevice(endpoint, data, local.payer.address, publisher)
      await check({ ...login, method: 'wallet-v1' })
      if (!wallet) (await import('./wallet/prompt.js')).requireTerminal()
      const password =
        wallet?.passphrase ?? (await (await import('./wallet/keychain.js')).unlockLocal(local))
      const { isWalletConfigured } = await import('../wallet/index.js')
      const installationOnly = local.version !== 2 && !(await isWalletConfigured())
      const allowance = installationOnly
        ? (await (await import('../wallet/free-key.js')).ensureFreeKey()).account
        : await (await import('../wallet/free-key-link.js')).paymentAccount()
      const request = await authorizeAllowance(login.request, allowance).catch(() => {
        throw new GammaError('Cannot verify your query allowance. Your wallet was not charged.')
      })
      return withSigner(local, password, 'payer', (key) => connectDevice(login, key, request))
    }
    const signInBrowser = async () => {
      const login = beginLogin(origin, data, publisher, now())
      await check(login)
      const { browserLogin } = await import('./browser.js')
      return browserLogin(login, show)
    }
    const legacy =
      data !== null &&
      typeof data === 'object' &&
      'version' in data &&
      data.version === 1 &&
      !('method' in data)
    if (
      legacy &&
      !wallet &&
      ((state && state.kind !== 'selected' && state.session.method === 'wallet-v1') ||
        (await (await import('./wallet/files.js')).readWallet()))
    ) {
      throw new GammaError('This service cannot authorize your local Gamma wallet.')
    }
    const { session, credential } = legacy && !wallet ? await signInBrowser() : await signInDevice()
    // Interrupting either write leaves queries blocked. A stored credential can still be revoked.
    try {
      await saveSelection({ kind: 'revoking', session })
      await osCredentials.save(credential)
      if (session.expires_at <= now()) throw new GammaError(signIn)
      await saveSelection({ kind: 'active', session })
    } catch {
      const expired = session.expires_at <= now()
      if (!expired && (await revoke(credential)) !== 'confirmed') throw new GammaError(pending)
      await osCredentials.forget(session).catch(() => undefined)
      await saveSelection({ kind: 'selected' })
      throw new GammaError(expired ? signIn : storageError(session))
    }
    return session
  })
}
