import {
  generateArtifactHtml,
  getTopupUrl as getCopiedTopupUrl,
  startTopupServer as startCopiedTopupServer,
  type TopupRail,
} from './mcp-proxy/topup-server.js'
import { createServer, type Server, type ServerResponse } from 'node:http'
import { isAddress } from 'viem'
import type { PaymentWalletAccount } from './tools.js'

interface ArtifactServerState {
  address: string
  rail: TopupRail
  assetServerUrl: string
  server: Server
  url: string
}

let artifactServerState: ArtifactServerState | null = null
const REQUEST_TARGET_BASE = 'http://localhost'

class ProxyRequestError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ProxyRequestError'
    this.status = status
  }
}

interface NormalizedProxyTarget {
  pathAndSearch: string
  pathname: string
}

function toWalletAddress(account: PaymentWalletAccount | string): string {
  const address = typeof account === 'string' ? account : account.address
  if (!isAddress(address)) {
    throw new Error('Wallet address must be a valid 0x-prefixed 20-byte EVM address')
  }
  return address
}

function send(
  res: ServerResponse,
  status: number,
  body: string | Buffer,
  contentType: string
): void {
  res.writeHead(status, {
    'content-type': contentType,
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
  })
  res.end(body)
}

function normalizeProxyTarget(reqUrl: string): NormalizedProxyTarget {
  if (!reqUrl.startsWith('/') || reqUrl.startsWith('//')) {
    throw new ProxyRequestError(400, 'Proxy request target must be an origin-form path')
  }

  const parsed = new URL(reqUrl, REQUEST_TARGET_BASE)
  if (parsed.origin !== REQUEST_TARGET_BASE) {
    throw new ProxyRequestError(400, 'Absolute and protocol-relative proxy targets are not allowed')
  }

  let decodedPathname: string
  try {
    decodedPathname = decodeURIComponent(parsed.pathname)
  } catch {
    throw new ProxyRequestError(400, 'Proxy request target contains invalid encoding')
  }

  if (decodedPathname.startsWith('//') || /^\/[a-z][a-z0-9+.-]*:\/\//i.test(decodedPathname)) {
    throw new ProxyRequestError(400, 'Encoded host override targets are not allowed')
  }

  return {
    pathAndSearch: `${parsed.pathname}${parsed.search}`,
    pathname: parsed.pathname,
  }
}

async function proxyToCopiedServer(
  proxyTarget: NormalizedProxyTarget,
  res: ServerResponse,
  assetServerUrl: string
): Promise<void> {
  const allowedOrigin = new URL(assetServerUrl).origin
  const upstreamUrl = new URL(proxyTarget.pathAndSearch, assetServerUrl)
  if (upstreamUrl.origin !== allowedOrigin) {
    throw new ProxyRequestError(403, 'Upstream origin is not allowed')
  }

  const upstream = await fetch(upstreamUrl)
  const contentType = upstream.headers.get('content-type') ?? 'application/octet-stream'
  const body = Buffer.from(await upstream.arrayBuffer())
  send(res, upstream.status, body, contentType)
}

export { generateArtifactHtml }

export function getTopupArtifactUrl(): string | null {
  return artifactServerState?.url ?? null
}

export function getTopupUrl(): string | null {
  return getTopupArtifactUrl() ?? getCopiedTopupUrl()
}

export async function stopTopupServer(): Promise<void> {
  if (!artifactServerState) {
    return
  }

  const { server } = artifactServerState
  artifactServerState = null
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

// Both browser flows use the same loopback binding and public URL format.
function listenTopup(server: Server) {
  return new Promise<string>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addressInfo = server.address()
      if (!addressInfo || typeof addressInfo === 'string') {
        reject(new Error('Failed to start topup artifact server'))
        return
      }
      resolve(`http://localhost:${addressInfo.port}`)
    })
  })
}

// The Bittensor card includes its logo, QR and public balance. Once it is
// delivered, the browser can display and copy the address without a server.
export async function serveTopupOnce(html: string, policy: string): Promise<string> {
  let served = false
  const server = createServer((req, res) => {
    res.setHeader('Connection', 'close')
    if (
      served ||
      req.method !== 'GET' ||
      req.url !== '/' ||
      req.headers.host !== 'localhost:' + req.socket.localPort ||
      req.headers['sec-fetch-site'] === 'cross-site'
    ) {
      res.writeHead(404).end()
      return
    }
    served = true
    clearTimeout(expiry)
    server.close()
    res
      .writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': policy,
      })
      .end(html)
  })
  const url = await listenTopup(server)
  // If the browser could not launch, allow time to open the printed URL.
  const expiry = setTimeout(() => {
    server.close()
    server.closeAllConnections()
  }, 60_000)
  return url
}

/**
 * The browser top-up page of `cia wallet topup` (rail base-usdc) and of
 * `cia subscription topup` (rail robinhood-cia): one page, only its text
 * differs by rail.
 */
export async function startTopupServer(
  account: PaymentWalletAccount | string,
  rail: TopupRail = 'base-usdc'
): Promise<string> {
  const walletAddress = toWalletAddress(account)
  // No top-up page is ever opened for the free-tier key: it holds no money.
  const { assertNotThisFreeTierKey } = await import('./free-key.js')
  await assertNotThisFreeTierKey(walletAddress)

  if (
    artifactServerState &&
    artifactServerState.rail === rail &&
    artifactServerState.address.toLowerCase() === walletAddress.toLowerCase()
  ) {
    return artifactServerState.url
  }

  const assetServerUrl = await startCopiedTopupServer(walletAddress, rail)

  if (artifactServerState) {
    await stopTopupServer()
  }

  const server = createServer((req, res) => {
    const reqUrl = req.url ?? '/'
    let proxyTarget: NormalizedProxyTarget
    try {
      proxyTarget = normalizeProxyTarget(reqUrl)
    } catch (err) {
      if (err instanceof ProxyRequestError) {
        send(
          res,
          err.status,
          JSON.stringify({ error: err.message }) + '\n',
          'application/json; charset=utf-8'
        )
        return
      }
      send(
        res,
        400,
        JSON.stringify({ error: 'Invalid request target' }) + '\n',
        'application/json; charset=utf-8'
      )
      return
    }
    const { pathname } = proxyTarget

    if (pathname === '/' || pathname === '/index.html') {
      const artifactUrl = artifactServerState?.url ?? assetServerUrl
      send(
        res,
        200,
        generateArtifactHtml(walletAddress, artifactUrl, rail),
        'text/html; charset=utf-8'
      )
      return
    }

    if (pathname.startsWith('/assets/') || pathname.startsWith('/api/')) {
      void proxyToCopiedServer(proxyTarget, res, assetServerUrl).catch((err) => {
        if (err instanceof ProxyRequestError) {
          send(
            res,
            err.status,
            JSON.stringify({ error: err.message }) + '\n',
            'application/json; charset=utf-8'
          )
          return
        }
        send(
          res,
          502,
          JSON.stringify({ error: (err as Error).message }) + '\n',
          'application/json; charset=utf-8'
        )
      })
      return
    }

    send(res, 404, JSON.stringify({ error: 'Not found' }) + '\n', 'application/json; charset=utf-8')
  })

  const url = await listenTopup(server)

  artifactServerState = {
    address: walletAddress,
    rail,
    assetServerUrl,
    server,
    url,
  }

  return url
}
