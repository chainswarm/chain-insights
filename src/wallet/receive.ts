import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { writeReceivePage } from '../gamma/wallet/files.js'
import qrcode from 'qrcode-generator'
import { bgPatternPng, logoPng } from './mcp-proxy/topup-assets.js'
import { generateQrSvg, qrTerminalText, terminalMatrix } from './mcp-proxy/qr.js'
import { copyAddressScript, escapeHtml, walletCard } from './topup-card.js'
import { topupText } from './topup-text.js'

type Receive = { address: string; balance: string | null } & (
  { asset: 'TAO' } | { asset: 'Gamma'; call: string; hotkey: string; command: string }
)

const copyScript =
  copyAddressScript + "document.getElementById('addr').addEventListener('click', selectAndCopy);"
const scriptHash = createHash('sha256').update(copyScript).digest('base64')

function qrFor(request: Receive) {
  if (request.asset === 'TAO') {
    return {
      svg: generateQrSvg(request.address, { cellSize: 8 }),
      terminal: qrTerminalText(request.address, { invert: true }),
    }
  }
  // An address alone would leave Gamma unallocated. Encode both destinations
  // in the unsigned call. Its URL exceeds the address encoder's byte limit.
  if (!/^0x(?:[\da-f]{2})+$/i.test(request.call)) throw new Error('Invalid transfer call.')
  const url =
    'https://polkadot.js.org/apps/?rpc=wss%3A%2F%2Fentrypoint-finney.opentensor.ai#/extrinsics/decode/' +
    request.call
  const qr = qrcode(0, 'M')
  qr.addData(url)
  qr.make()
  const size = qr.getModuleCount()
  const matrix = Array.from({ length: size }, (_, i) =>
    Array.from({ length: size }, (_, j) => Number(qr.isDark(i, j)))
  )
  return {
    url,
    terminal: terminalMatrix(matrix, { invert: true }),
    svg: qr.createSvgTag({ scalable: true }),
  }
}

export function receiveView(request: Receive, url?: string) {
  const qr = qrFor(request)
  const gamma = request.asset === 'Gamma'
  const network = gamma ? 'Bittensor (Finney, SN134)' : 'Bittensor (Finney)'
  const text = topupText({
    token: request.asset,
    address: request.address,
    network,
    url,
    qr: qr.terminal,
    ...(gamma ? { hotkey: request.hotkey } : {}),
  })
  const card = walletCard({
    logo: 'data:image/png;base64,' + logoPng.toString('base64'),
    background: 'data:image/png;base64,' + bgPatternPng.toString('base64'),
    subtitle: gamma ? 'Deposit 1 Gamma on Bittensor' : 'Fund your wallet with TAO on Bittensor',
    badge: gamma ? 'Bittensor SN134 &middot; Gamma' : 'Bittensor Network &middot; TAO',
    qrSvg: qr.svg,
    address: request.address,
    hint: gamma ? 'Coldkey · use both destinations' : undefined,
    styles: gamma
      ? `  .qr svg { max-width: 100%; width: 264px; height: auto; }
  .address { cursor: text; }
  a { color: #f2dda6; }
  details { margin-top: 12px; font-size: 13px; overflow-wrap: anywhere; }
  summary { cursor: pointer; margin-bottom: 8px; }
`
      : undefined,
  })
  const destinations = gamma
    ? `<div class="address-wrap"><div class="address">${escapeHtml(request.hotkey)}</div>
       <div class="address-hint">Hotkey</div></div>
       <a href="${escapeHtml(qr.url!)}" target="_blank" rel="noreferrer">Review 1 Gamma in Polkadot.js ↗</a>
       <details><summary>Transfer with btcli</summary><code>${escapeHtml(request.command)}</code></details>`
    : ''
  const balance =
    request.balance === null
      ? 'Unavailable'
      : '<span class="amount" id="bal">' + escapeHtml(request.balance) + '</span> ' + request.asset
  const html = `${card}  <p class="balance-line" id="balLine">Current balance: ${balance}</p>
  ${destinations}
</div>
${gamma ? '' : '<script>' + copyScript + '</script>'}
</body></html>`
  return { text, html }
}

export async function receivePage(request: Receive) {
  const policy =
    "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'sha256-" +
    scriptHash +
    "'; base-uri 'none'; form-action 'none'"
  const html = receiveView(request).html.replace(
    '<head>',
    '<head><meta http-equiv="Content-Security-Policy" content="' +
      policy +
      '">' +
      '<meta name="referrer" content="no-referrer"><title>Chain Insights · ' +
      request.asset +
      '</title>'
  )
  return pathToFileURL(await writeReceivePage(request.asset, html))
}

export async function showReceive(request: Receive, openBrowser: boolean) {
  const url = openBrowser ? await receivePage(request) : undefined
  console.log(receiveView(request, url?.href).text)
  if (url) {
    const open = (await import('open')).default
    await open(url.href).catch(() => console.error('Open the top-up URL above.'))
  }
}
