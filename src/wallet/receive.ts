import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { writeReceivePage } from '../gamma/wallet/files.js'
import qrcode from 'qrcode-generator'
import { bgPatternPng, logoPng } from './mcp-proxy/topup-assets.js'
import { generateQrSvg, qrTerminalText, terminalMatrix } from './mcp-proxy/qr.js'
import { copyAddressScript, escapeHtml, walletCard } from './topup-card.js'
import { topupText } from './topup-text.js'

type Receive = { address: string; feeLimit: string } & (
  | { asset: 'TAO'; amount: string; source: string }
  | { asset: 'Gamma'; call: string; hotkey: string; command: string }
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
  const amount = gamma ? '1 Gamma' : request.amount + ' TAO'
  const next = gamma ? 'cia credits buy --gamma 1' : 'cia credits buy --usd 1 --pay-with tao'
  const limit = request.feeLimit + ' TAO'
  const sender = gamma ? '' : request.source.slice(0, 6) + '…' + request.source.slice(-6)
  const instruction = gamma
    ? 'Check both destinations in Polkadot.js. Sign once.'
    : 'Send this exact amount once from ' + sender + '.'
  const text = [
    topupText({
      token: request.asset,
      address: request.address,
      network,
      url,
      qr: qr.terminal,
      ...(gamma ? { hotkey: request.hotkey } : {}),
    }),
    'Send:       ' + amount,
    'Max fee:    ' + limit,
    '',
    instruction,
    ...(gamma ? [request.command] : []),
    'After deposit: ' + next,
  ].join('\n')

  const card = walletCard({
    logo: 'data:image/png;base64,' + logoPng.toString('base64'),
    background: 'data:image/png;base64,' + bgPatternPng.toString('base64'),
    subtitle: gamma ? 'Deposit Gamma on Bittensor SN134' : 'Fund your wallet with TAO on Bittensor',
    badge: network + ' &middot; ' + request.asset,
    qrSvg: qr.svg,
    address: request.address,
    hint: gamma ? 'Coldkey · also include the hotkey below' : undefined,
    styles: `
  .qr svg { max-width: 100%; width: 264px; height: auto; }
  .address, code { overflow-wrap: anywhere; }
  .address-hint, .hint, .badge, .subtitle, .balance-line { color: #b6b8bf; }
  .balance-line { margin-bottom: 12px; }
  .hint { margin-top: 8px; }
  code, a { color: #f2dda6; user-select: all; }
  details { margin-top: 12px; font-size: 13px; overflow-wrap: anywhere; }
  summary { cursor: pointer; margin-bottom: 8px; }
  ${gamma ? '.address { cursor: text; }' : ''}
`,
  })
  const transfer = gamma
    ? `<div class="address-wrap"><div class="address">${escapeHtml(request.hotkey)}</div>
       <div class="address-hint">Hotkey</div></div>
       <a href="${escapeHtml(qr.url!)}" target="_blank" rel="noreferrer">Review in Polkadot.js ↗</a>
       <details><summary>Transfer with btcli</summary><code>${escapeHtml(request.command)}</code></details>`
    : `<details><summary>Sending wallet · ${escapeHtml(sender)}</summary><code>${escapeHtml(request.source)}</code></details>`
  const html = `${card}
  <p class="balance-line">Send exactly <span class="amount">${escapeHtml(amount)}</span><br>
  Maximum transfer fee <span class="gas">${escapeHtml(limit)}</span></p>
  ${transfer}
  <p class="hint">${gamma ? 'Check both destinations and sign once.' : 'Send once from the wallet above.'}</p>
  <p class="hint">After deposit, buy query credit<br><code>${next}</code></p>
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
