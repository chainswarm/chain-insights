import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import qrcode from 'qrcode-generator'
import { terminalMatrix } from './mcp-proxy/qr.js'

type Receive =
  | { asset: 'TAO'; address: string; details: string }
  | { asset: 'Gamma'; call: string; details: string }

export function receiveView(request: Receive) {
  const gamma = request.asset === 'Gamma'
  if (gamma && !/^0x(?:[\da-f]{2})+$/i.test(request.call)) throw new Error('Invalid transfer call.')
  const target = gamma
    ? 'https://polkadot.js.org/apps/?rpc=wss%3A%2F%2Fentrypoint-finney.opentensor.ai#/extrinsics/decode/' +
      request.call
    : request.address
  const hint = gamma
    ? 'Scan to review the unsigned transfer in Polkadot.js. Check both destinations before signing once.'
    : 'Scan the address in your wallet. Check the network, address, amount and fee.'
  const title = gamma ? '1 Gamma · Bittensor SN134' : 'TAO · Bittensor'
  const qr = qrcode(0, 'M')
  qr.addData(target)
  qr.make()
  const size = qr.getModuleCount()
  const matrix = Array.from({ length: size }, (_, i) =>
    Array.from({ length: size }, (_, j) => Number(qr.isDark(i, j)))
  )
  const text = [
    'Chain Insights  ·  ' + title,
    '',
    hint,
    '',
    terminalMatrix(matrix, { invert: true }),
    '',
    request.details,
  ].join('\n')
  const escape = (s: string) =>
    s
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
  const link = gamma
    ? '<a href="' +
      escape(target) +
      '" target="_blank" rel="noreferrer">Review in Polkadot.js ↗</a>'
    : ''
  const html = `<!doctype html><html lang="en"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Chain Insights · Top up</title><style>
  body{margin:0;background:#101824;color:#eef6ff;font:16px/1.5 system-ui}
  main{max-width:660px;margin:4vh auto;padding:24px;text-align:center}
  strong,a{color:#7be5cb}h1{font-size:26px;margin:12px auto}
  svg{display:block;width:min(100%,360px);margin:22px auto;border-radius:12px;shape-rendering:crispEdges}
  pre{background:#192637;padding:18px;border-radius:14px;text-align:left;white-space:pre-wrap;overflow-wrap:anywhere;font:14px/1.6 monospace}
  </style><main><strong>Chain Insights · Top up</strong><h1>${title}</h1>${hint}
  ${qr.createSvgTag({ scalable: true })}${link}<pre>${escape(request.details)}</pre></main></html>`
  return { text, html }
}

export async function showReceive(request: Receive, openBrowser: boolean) {
  const { text, html } = receiveView(request)
  console.log(text)
  if (!openBrowser) return
  const path = '/' + randomUUID()
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== path || req.headers.host !== host) {
      res.writeHead(404).end()
      return
    }
    res
      .writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      })
      .end(html)
    server.close()
  })
  let host = ''
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    return
  }
  host = '127.0.0.1:' + address.port
  const url = 'http://' + host + path
  setTimeout(() => server.close(), 120_000).unref()
  console.log('\nTop-up URL: ' + url)
  const open = (await import('open')).default
  await open(url).catch(() => console.error('Open the top-up URL above.'))
}
