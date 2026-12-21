import { readJson } from './http.js'
import { createServer } from 'node:http'
import open from 'open'
import {
  beginLogin,
  bindSession,
  CALLBACK,
  decideCallback,
  gammaOrigin,
  GammaError,
  LOGIN_SECONDS,
  verifyTokens,
  type GammaCredential,
  type GammaSession,
  type Login,
} from './identity.js'

const now = () => Math.floor(Date.now() / 1000)
const timedOut = () => new GammaError('Gamma login timed out. Run cia login --gamma again.')

function browserCode(login: Login): Promise<string> {
  const callback = new URL(CALLBACK)
  const remaining = login.started + LOGIN_SECONDS - now()
  if (remaining <= 0) return Promise.reject(timedOut())
  return new Promise((resolve, reject) => {
    let pending: Login | null = login
    const server = createServer((request, response) => {
      const result = decideCallback(
        pending,
        {
          address: request.socket.remoteAddress,
          host: request.headers.host,
          method: request.method,
          target: request.url,
        },
        now()
      )
      pending = result.next
      response.setHeader('Content-Type', 'text/plain; charset=utf-8')
      response.setHeader('Cache-Control', 'no-store')
      response.setHeader('Referrer-Policy', 'no-referrer')
      response.setHeader('Content-Security-Policy', "default-src 'none'")
      response.setHeader('Connection', 'close')
      response.statusCode = result.kind === 'accepted' ? 200 : 400
      if (result.kind === 'ignore') {
        response.end('Invalid request.')
        return
      }
      clearTimeout(timer)
      server.close()
      response.end('Return to Chain Insights in your terminal to check the login result.')
      if (result.kind === 'accepted') resolve(result.code)
      else
        reject(result.kind === 'timeout' ? timedOut() : new GammaError('Gamma login was refused.'))
    })
    server.headersTimeout = 5000
    server.requestTimeout = 5000
    server.setTimeout(5000, (socket) => socket.destroy())

    function fail(error: GammaError) {
      if (!pending) return
      pending = null
      clearTimeout(timer)
      server.close()
      server.closeAllConnections()
      reject(error)
    }
    const timer = setTimeout(() => fail(timedOut()), remaining * 1000)
    server.on('error', () => fail(new GammaError('Cannot open the local Gamma sign-in callback.')))
    server.listen({ host: callback.hostname, port: Number(callback.port), exclusive: true }, () => {
      const failed = () =>
        fail(new GammaError('Could not open the system browser for Gamma login.'))
      void open(login.authorize).then((child) => {
        child.once('error', failed)
        child.once('exit', (status) => {
          if (status) failed()
        })
      }, failed)
    })
  })
}

export async function prepareLogin(endpoint: string, publisher?: string) {
  const origin = gammaOrigin(endpoint)
  const data = await readJson(origin + '/gamma/config')
  return beginLogin(origin, data, publisher, now())
}

export async function browserLogin(
  login: Login,
  show: (line: string) => void
): Promise<{ session: GammaSession; credential: GammaCredential }> {
  const { origin } = login
  show(`Sign in to ${origin} with the paying Bittensor hotkey in your browser.`)
  show(`Finney subnet ${login.config.netuid}, publisher ${login.publisher}`)
  for (const previous of login.config.previous_publishers) {
    if (previous === login.publisher) continue
    show(
      `For existing credit at a previous publisher, use cia login --gamma --publisher ${previous}`
    )
  }
  const code = await browserCode(login)
  const { issuer, client_id } = login.config
  const tokens = await readJson(issuer + 'oauth/token', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id,
      code,
      redirect_uri: CALLBACK,
      code_verifier: login.verifier,
    }),
  })
  const keys = await readJson(issuer + '.well-known/jwks.json')
  if (now() >= login.started + LOGIN_SECONDS) throw timedOut()
  const credential = await verifyTokens(login, tokens, keys, now())
  const response = await readJson(credential.request(origin + '/gamma/session'))
  return { session: bindSession(login, credential, response, now()), credential }
}
