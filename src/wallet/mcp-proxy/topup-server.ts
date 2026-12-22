import { copyAddressScript, escapeHtml, walletCard } from '../topup-card.js'
import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { logoPng, bgPatternPng } from './topup-assets.js'
import { isAddress } from 'viem'
import type { WalletData } from './types.js'
import { generateQrSvg, qrModules } from './qr.js'
import { getBalanceEth, getBalanceUsdc } from './tools.js'
import { isSs58Key } from '../../mcp/network-address.js'
import {
  CIA_SYMBOL,
  CIA_TOKEN_ADDRESS,
  ROBINHOOD_CHAIN_ID,
  ROBINHOOD_NETWORK_DISPLAY,
  getCiaBalance,
  getRobinhoodEthBalance,
} from '../robinhood.js'
import {
  SUBSCRIPTION_TOPUP_DESCRIPTION,
  SUBSCRIPTION_TOPUP_TOOL,
  WALLET_TOPUP_DESCRIPTION,
} from '../../subscription/rules.js'

const USDC_ADDRESS = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'

/**
 * The top-up rails. base-usdc funds pay-per-call queries with USDC on Base;
 * robinhood-cia funds the subscription with $CIA and ETH on Robinhood Chain;
 * bittensor-tao and bittensor-gamma show the Bittensor owner key, which holds
 * TAO and Gamma. One page for all four: only the text below differs.
 */
export type TopupRail = 'base-usdc' | 'robinhood-cia' | 'bittensor-tao' | 'bittensor-gamma'

/**
 * The text of the browser top-up page, per rail. The page is the wallet
 * top-up page of `cia wallet topup --asset usdc`: the logo, the background,
 * the layout and the script never fork by rail.
 */
const RAILS: Record<
  TopupRail,
  {
    subtitle: string
    badge: string
    currency: string
    balanceField: string
    /** Decimals shown; null shows the amount as read, trailing zeros cut. */
    decimals: number | null
    /** Base and Robinhood Chain pay gas in ETH. */
    gasNote?: string
    /** The small note under the balance where the EVM rails put their gas line. */
    note?: string
    refreshMs: number
  }
> = {
  'base-usdc': {
    subtitle: 'Fund your wallet with USDC on Base',
    badge: 'Base Network &middot; USDC',
    currency: 'USDC',
    balanceField: 'balance_usdc',
    decimals: 2,
    gasNote: 'Base ETH is used for one-time payment setup gas.',
    refreshMs: 10_000,
  },
  'robinhood-cia': {
    subtitle: 'Fund your wallet with $CIA on Robinhood Chain',
    badge: 'Robinhood Chain &middot; $CIA',
    currency: '$CIA',
    balanceField: 'balance_cia',
    decimals: 2,
    gasNote: 'Robinhood Chain ETH is used for the buy transaction gas.',
    refreshMs: 10_000,
  },
  'bittensor-tao': {
    subtitle: 'Fund your wallet with TAO on Bittensor',
    badge: 'Bittensor Network &middot; TAO',
    currency: 'TAO',
    note: 'TAO is also used for network fees.',
    balanceField: 'balance_tao',
    decimals: null,
    refreshMs: 12_000,
  },
  'bittensor-gamma': {
    subtitle: 'Fund your wallet with Gamma on Bittensor',
    badge: 'Bittensor Network &middot; Gamma',
    currency: 'Gamma',
    note: 'Subnet 134 only. Send without a hotkey.',
    balanceField: 'balance_gamma',
    decimals: null,
    refreshMs: 12_000,
  },
}

const bittensor = (rail: TopupRail) => rail.startsWith('bittensor-')

function assertWalletAddress(wallet: WalletData | string, rail: TopupRail = 'base-usdc'): string {
  const walletAddress = typeof wallet === 'string' ? wallet : wallet.address
  if (bittensor(rail)) {
    if (!isSs58Key(walletAddress, 42)) throw new Error('Wallet address must be a Bittensor address')
  } else if (!isAddress(walletAddress)) {
    throw new Error('Wallet address must be a valid 0x-prefixed 20-byte EVM address')
  }
  return walletAddress
}

function jsonForScript(value: string): string {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
}

/** The /api/balance fields of one rail; 'unknown' when a read fails. */
type BalanceReader = { read: () => Promise<Record<string, string>>; close: () => void }

async function railBalance(
  rail: TopupRail,
  walletAddress: string,
  payer?: string
): Promise<BalanceReader> {
  if (bittensor(rail)) {
    const { bittensorBalances } = await import('../bittensor-balance.js')
    const reader = bittensorBalances(walletAddress, payer)
    const field = RAILS[rail].balanceField
    return {
      read: async () => {
        const read = await reader.read()
        return { [field]: rail === 'bittensor-tao' ? read.tao : read.gamma }
      },
      close: reader.close,
    }
  }
  const unknown = (value: Promise<string>) => value.catch(() => 'unknown')
  const read =
    rail === 'robinhood-cia'
      ? async () => {
          const [cia, eth] = await Promise.all([
            unknown(getCiaBalance(walletAddress)),
            unknown(getRobinhoodEthBalance(walletAddress)),
          ])
          return { balance_cia: cia, balance_eth: eth }
        }
      : async () => {
          const [usdc, eth] = await Promise.all([
            unknown(getBalanceUsdc(walletAddress)),
            unknown(getBalanceEth(walletAddress)),
          ])
          return { balance_usdc: usdc, balance_eth: eth }
        }
  return { read, close: () => {} }
}

let running: {
  rail: TopupRail
  address: string
  url: string
  server: Server
  balance: BalanceReader
} | null = null

/** The URL of the running top-up page, or null. */
export function getTopupUrl(): string | null {
  return running?.url ?? null
}

/** Stop the top-up page and close its port and its network connection. */
export async function stopTopupServer(): Promise<void> {
  if (!running) return
  const { server, balance } = running
  running = null
  balance.close()
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

function pageScript(html: string) {
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? ''
  return createHash('sha256').update(script).digest('base64')
}

/**
 * The one local top-up page of `cia wallet topup` and `cia subscription
 * topup`: one server on one port, open until the process stops. It answers
 * only for its own localhost name, so another web page cannot read it.
 * `payer` adds the Gamma deposit of that key to the Gamma balance.
 */
export async function startTopupServer(
  wallet: WalletData | string,
  rail: TopupRail = 'base-usdc',
  options: { payer?: string } = {}
): Promise<string> {
  const walletAddress = assertWalletAddress(wallet, rail)
  if (!bittensor(rail)) {
    // No top-up page is ever opened for the free-tier key: it holds no money.
    const { assertNotThisFreeTierKey } = await import('../free-key.js')
    await assertNotThisFreeTierKey(walletAddress)
  }
  if (running?.rail === rail && running.address === walletAddress) return running.url
  await stopTopupServer()

  const balance = await railBalance(rail, walletAddress, options.payer)
  let host = ''
  let page = ''
  let policy = ''
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]
    if (
      req.method !== 'GET' ||
      req.headers.host !== host ||
      req.headers['sec-fetch-site'] === 'cross-site'
    ) {
      res.writeHead(404).end()
      return
    }
    if (path === '/' || path === '/index.html') {
      res
        .writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy': policy,
        })
        .end(page)
      return
    }
    if (path === '/api/balance') {
      const field = RAILS[rail].balanceField
      balance
        .read()
        .catch(() => ({ [field]: 'unknown' }))
        .then((body) => {
          res
            .writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
            .end(JSON.stringify(body))
        })
      return
    }
    const asset = { '/assets/logo.png': logoPng, '/assets/bg-pattern.png': bgPatternPng }[path]
    if (asset) {
      res
        .writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' })
        .end(asset)
      return
    }
    res.writeHead(404).end()
  })

  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address && typeof address === 'object') resolve(address.port)
      else reject(new Error('Failed to start the top-up server'))
    })
  }).catch((error: unknown) => {
    balance.close()
    throw error
  })
  host = `localhost:${port}`
  const url = `http://${host}`
  page = generateArtifactHtml(walletAddress, url, rail)
  policy =
    "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; " +
    `script-src 'sha256-${pageScript(page)}'; base-uri 'none'; form-action 'none'`
  running = { rail, address: walletAddress, url, server, balance }
  return url
}

export function generateArtifactHtml(
  walletAddressInput: string,
  topupUrl: string,
  rail: TopupRail = 'base-usdc'
): string {
  const text = RAILS[rail]
  const walletAddress = assertWalletAddress(walletAddressInput, rail)
  const safeTopupUrl = escapeHtml(topupUrl)
  const topupUrlJson = jsonForScript(topupUrl)

  // Generate QR code SVG server-side — standard B&W, 2x size
  const qrSvg = generateQrSvg(walletAddress, { cellSize: 8 })

  const card = walletCard({
    logo: safeTopupUrl + '/assets/logo.png',
    background: safeTopupUrl + '/assets/bg-pattern.png',
    subtitle: text.subtitle,
    badge: text.badge,
    qrSvg,
    address: walletAddress,
    narrowAddress: bittensor(rail),
  })
  const gas = text.gasNote
    ? `<br>Gas balance: <span class="gas" id="gas">--</span><span> ETH</span><br>${text.gasNote}`
    : ''
  const note = text.note ? `<br>${text.note}` : ''
  return `${card}  <p class="balance-line" id="balLine">Current balance: <span class="amount" id="bal">--</span><span> ${text.currency}</span>${gas}${note}<span id="stopped" hidden><br>The top-up command has stopped. Run it again to see your balance.</span></p>
</div>
<script>
// MCP Apps protocol handshake for the wallet top-up page.
(function() {
  var initId = 1;

  // Listen for host messages
  window.addEventListener('message', function(event) {
    var data = event.data;
    if (!data || data.jsonrpc !== '2.0') return;

    // Initialize response
    if (data.id === initId && data.result) {
      // Send initialized notification
      window.parent.postMessage({
        jsonrpc: '2.0',
        method: 'ui/notifications/initialized',
        params: {}
      }, '*');

      // Send initial size
      var rect = document.documentElement.getBoundingClientRect();
      window.parent.postMessage({
        jsonrpc: '2.0',
        method: 'ui/notifications/size-changed',
        params: { width: Math.ceil(rect.width), height: Math.ceil(rect.height) }
      }, '*');
    }

    // Respond to pings
    if (data.method === 'ping' && data.id != null) {
      window.parent.postMessage({
        jsonrpc: '2.0',
        id: data.id,
        result: {}
      }, '*');
    }
  });

  // Send initialize request (must match App class protocol)
  window.parent.postMessage({
    jsonrpc: '2.0',
    id: initId,
    method: 'ui/initialize',
    params: {
      appInfo: { name: 'Chain Insights Topup', version: '1.0.0' },
      appCapabilities: {},
      protocolVersion: '2026-01-26'
    }
  }, '*');
})();

// Live balance polling. A failed read shows Unavailable, never zero.
var lastBal = null;
var TOPUP_URL = ${topupUrlJson};
var DECIMALS = ${JSON.stringify(text.decimals)};
// 0 reads 0.00 as on every rail; a small amount such as 0.0071 keeps its digits.
function atLeastCents(value) {
  return /^[0-9]+([.][0-9])?$/.test(value) ? parseFloat(value).toFixed(2) : value;
}
function show(el, value, decimals) {
  var known = value !== undefined && value !== null && value !== 'unknown';
  el.textContent = !known ? 'Unavailable' : decimals === null ? atLeastCents(value) : parseFloat(value).toFixed(decimals);
  el.nextElementSibling.hidden = !known;
  return known ? el.textContent : null;
}
function fetchBal() {
  fetch(TOPUP_URL + '/api/balance')
    .then(function(r) { return r.json(); })
    .then(function(d) {
      var line = document.getElementById('balLine');
      var gas = document.getElementById('gas');
      document.getElementById('stopped').hidden = true;
      if (gas) show(gas, d.balance_eth, 6);
      var val = show(document.getElementById('bal'), d.${text.balanceField}, DECIMALS);
      if (val !== null && lastBal !== null && val !== lastBal) {
        line.classList.remove('flash');
        void line.offsetWidth;
        line.classList.add('flash');
      }
      if (val !== null) lastBal = val;
    })
    .catch(function() {
      var gas = document.getElementById('gas');
      if (gas) show(gas, null, 6);
      show(document.getElementById('bal'), null, DECIMALS);
      document.getElementById('stopped').hidden = false;
    });
}
fetchBal();
setInterval(fetchBal, ${text.refreshMs});

${copyAddressScript}document.getElementById('addr').addEventListener('click', selectAndCopy);
</script>
</body>
</html>`
}

// The local top-up view: an MCP App drawn by Claude Desktop next to the
// account_wallet_topup answer of the local proxy. It shows the wallet address, its QR
// code, Base Mainnet and USDC. It fetches nothing, signs nothing and sends
// nothing: the page holds no wallet code, only an address to read.
// The hosted connector never serves it (ruling 2026-10-05).
// ---------------------------------------------------------------------------

export const TOPUP_TOOL_NAME = 'account_wallet_topup'
export const TOPUP_VIEW_URI = 'ui://chain-insights/topup'
export const TOPUP_NETWORK_DISPLAY = 'Base Mainnet'
const TOPUP_CHAIN_ID = 8453
const EXT_APPS_GLOBAL = '__chainInsightsExtApps'
const NO_WALLET_TEXT =
  'No local payment wallet exists yet. Run `cia wallet create` to make one, then ask to top up again.'

export interface TopupViewFacts {
  wallet_address: string
  network: 'Base'
  network_display: typeof TOPUP_NETWORK_DISPLAY
  chain_id: typeof TOPUP_CHAIN_ID
  token: 'USDC'
  token_contract: typeof USDC_ADDRESS
}

export interface TopupToolResult {
  [key: string]: unknown
  content: Array<{ type: 'text'; text: string }>
  structuredContent: {
    schema: 'chain-insights.result.v1'
    tool: typeof TOPUP_TOOL_NAME
    hint: string | null
    facts: { wallet_configured: boolean; topup: TopupViewFacts | null }
  }
  isError: false
}

/**
 * The account_wallet_topup answer. The text is complete on its own, for hosts that
 * draw no view. `walletAddress` null means no local wallet exists.
 */
export function topupToolResult(walletAddress: string | null): TopupToolResult {
  if (walletAddress === null) {
    return {
      content: [{ type: 'text', text: NO_WALLET_TEXT }],
      structuredContent: {
        schema: 'chain-insights.result.v1',
        tool: TOPUP_TOOL_NAME,
        hint: 'Run `cia wallet create`.',
        facts: { wallet_configured: false, topup: null },
      },
      isError: false,
    }
  }
  const address = assertWalletAddress(walletAddress)
  const topup: TopupViewFacts = {
    wallet_address: address,
    network: 'Base',
    network_display: TOPUP_NETWORK_DISPLAY,
    chain_id: TOPUP_CHAIN_ID,
    token: 'USDC',
    token_contract: USDC_ADDRESS,
  }
  return {
    content: [
      {
        type: 'text',
        text: [
          `Payment wallet: ${address}`,
          `Network: ${TOPUP_NETWORK_DISPLAY} (chain ID ${TOPUP_CHAIN_ID})`,
          `Token: USDC (contract ${USDC_ADDRESS})`,
          `To top up, send USDC on ${TOPUP_NETWORK_DISPLAY} to the wallet address. Chain Insights makes no payment from here.`,
        ].join('\n'),
      },
    ],
    structuredContent: {
      schema: 'chain-insights.result.v1',
      tool: TOPUP_TOOL_NAME,
      hint: null,
      facts: { wallet_configured: true, topup },
    },
    isError: false,
  }
}

export interface SubscriptionTopupViewFacts {
  wallet_address: string
  network: typeof ROBINHOOD_NETWORK_DISPLAY
  network_display: typeof ROBINHOOD_NETWORK_DISPLAY
  chain_id: typeof ROBINHOOD_CHAIN_ID
  token: typeof CIA_SYMBOL
  token_contract: typeof CIA_TOKEN_ADDRESS
  gas_token: 'ETH'
  cia_balance: string
  eth_balance: string
}

export interface SubscriptionTopupToolResult {
  [key: string]: unknown
  content: Array<{ type: 'text'; text: string }>
  structuredContent: {
    schema: 'chain-insights.result.v1'
    tool: typeof SUBSCRIPTION_TOPUP_TOOL
    hint: string | null
    facts: { wallet_configured: boolean; topup: SubscriptionTopupViewFacts | null }
  }
  isError: false
}

/** The rule the account_subscription_topup answer ends with. */
export const SUBSCRIPTION_TOPUP_RULE =
  'Fund this wallet. The user buys days in a terminal with `cia subscription buy --days N`. An agent cannot buy. Never send $CIA by hand to any other address: it is not credited.'

/**
 * The account_subscription_topup answer: the local wallet on Robinhood Chain, $CIA,
 * the balances ('unknown' when no RPC answers). It names the user's own
 * wallet only. `walletAddress` null means no local wallet exists.
 */
export function subscriptionTopupToolResult(
  walletAddress: string | null,
  balances: { cia: string; eth: string } = { cia: 'unknown', eth: 'unknown' }
): SubscriptionTopupToolResult {
  if (walletAddress === null) {
    return {
      content: [{ type: 'text', text: 'No local wallet exists yet. Run `cia wallet create` to make one, then ask to top up again.' }],
      structuredContent: {
        schema: 'chain-insights.result.v1',
        tool: SUBSCRIPTION_TOPUP_TOOL,
        hint: 'Run `cia wallet create`.',
        facts: { wallet_configured: false, topup: null },
      },
      isError: false,
    }
  }
  const address = assertWalletAddress(walletAddress)
  const topup: SubscriptionTopupViewFacts = {
    wallet_address: address,
    network: ROBINHOOD_NETWORK_DISPLAY,
    network_display: ROBINHOOD_NETWORK_DISPLAY,
    chain_id: ROBINHOOD_CHAIN_ID,
    token: CIA_SYMBOL,
    token_contract: CIA_TOKEN_ADDRESS,
    gas_token: 'ETH',
    cia_balance: balances.cia,
    eth_balance: balances.eth,
  }
  return {
    content: [
      {
        type: 'text',
        text: [
          `Subscription wallet: ${address}`,
          `Network: ${ROBINHOOD_NETWORK_DISPLAY} (chain ID ${ROBINHOOD_CHAIN_ID})`,
          `Token: ${CIA_SYMBOL} (contract ${CIA_TOKEN_ADDRESS}), with ETH for gas`,
          `Balance: ${balances.cia} ${CIA_SYMBOL}, ${balances.eth} ETH`,
          SUBSCRIPTION_TOPUP_RULE,
        ].join('\n'),
      },
    ],
    structuredContent: {
      schema: 'chain-insights.result.v1',
      tool: SUBSCRIPTION_TOPUP_TOOL,
      hint: null,
      facts: { wallet_configured: true, topup },
    },
    isError: false,
  }
}

let extAppsScript: string | null = null

/**
 * The browser build of the ext-apps App client (the same 1.x pin as
 * the Chain Insights UI package), turned from an ES module into a script that publishes
 * its exports on globalThis, so the view stays one self-contained file.
 */
export function extAppsBrowserScript(): string {
  if (extAppsScript !== null) return extAppsScript
  const require = createRequire(import.meta.url)
  const source = readFileSync(
    require.resolve('@modelcontextprotocol/ext-apps/app-with-deps'),
    'utf8'
  )
  const match = /export\s*\{([^}]*)\}\s*;?\s*(?:\/\/# sourceMappingURL=\S*\s*)?$/.exec(source)
  if (!match) throw new Error('The ext-apps app bundle does not end with one export list')
  const fields = match[1]
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [local, exported] = part.split(/\s+as\s+/)
      return `${JSON.stringify(exported ?? local)}:${local}`
    })
  extAppsScript = `${source.slice(0, match.index)}\nglobalThis.${EXT_APPS_GLOBAL}={${fields.join(',')}};\n`
  extAppsScript = extAppsScript.replaceAll('</script', '<\\/script')
  return extAppsScript
}

const TOPUP_VIEW_STYLE = `
:root {
  color-scheme: light;
  --ci-text: var(--color-text-primary, #1d1b16);
  --ci-muted: var(--color-text-secondary, #5c5647);
  --ci-surface: var(--color-background-secondary, #f7f4ec);
  --ci-border: var(--color-border-primary, #d9d2c0);
  --ci-accent: #8a6a12;
  --ci-on-accent: #ffffff;
  --ci-qr-dark: #000000;
  --ci-qr-light: #ffffff;
  --ci-font: var(--font-sans, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif);
  --ci-mono: var(--font-mono, ui-monospace, 'SF Mono', Menlo, Consolas, monospace);
}
html[data-theme='dark'] {
  color-scheme: dark;
  --ci-text: var(--color-text-primary, #f2eee4);
  --ci-muted: var(--color-text-secondary, #b8b09c);
  --ci-surface: var(--color-background-secondary, #1f1d19);
  --ci-border: var(--color-border-primary, #3d392f);
  --ci-accent: #e3c46a;
  --ci-on-accent: #1d1b16;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { background: transparent; }
body { font-family: var(--ci-font); color: var(--ci-text); font-size: 14px; line-height: 1.45; padding: 4px; }
.card { max-width: 420px; margin: 0 auto; padding: 20px; border: 1px solid var(--ci-border); border-radius: 12px; background: var(--ci-surface); }
h1 { font-size: 16px; font-weight: 600; margin-bottom: 4px; }
.lead, .note, .muted { color: var(--ci-muted); }
.lead { margin-bottom: 16px; }
.qr-tile { display: flex; justify-content: center; margin-bottom: 16px; }
.qr { width: 200px; height: 200px; border-radius: 8px; }
.qr-dark { fill: var(--ci-qr-dark); }
.qr-light { fill: var(--ci-qr-light); }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 6px 12px; margin-bottom: 16px; }
dt { color: var(--ci-muted); }
dd { overflow-wrap: anywhere; }
code { font-family: var(--ci-mono); font-size: 12px; }
.address { display: block; margin-bottom: 6px; }
button { font: inherit; font-size: 13px; padding: 4px 12px; border-radius: 6px; border: 0; background: var(--ci-accent); color: var(--ci-on-accent); cursor: pointer; }
button:focus-visible { outline: 2px solid var(--ci-accent); outline-offset: 2px; }
.copy-state { margin-left: 8px; font-size: 12px; color: var(--ci-muted); }
.skeleton { height: 14px; border-radius: 4px; background: var(--ci-border); margin-bottom: 10px; }
.skeleton.short { width: 60%; }
`

const TOPUP_VIEW_SCRIPT = `
(function () {
  var extApps = globalThis.${EXT_APPS_GLOBAL};
  var qrModules = __QR_MODULES__;
  var root = document.getElementById('topup');
  var ADDRESS = /^0x[0-9a-fA-F]{40}$/;

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (key) {
      if (key === 'text') node.textContent = attrs[key];
      else node.setAttribute(key, attrs[key]);
    });
    (children || []).forEach(function (child) {
      node.append(typeof child === 'string' ? document.createTextNode(child) : child);
    });
    return node;
  }

  function qrSvg(address) {
    var modules = qrModules(address);
    var quiet = 4;
    var total = modules.length + quiet * 2;
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'qr');
    svg.setAttribute('viewBox', '0 0 ' + total + ' ' + total);
    svg.setAttribute('shape-rendering', 'crispEdges');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'QR code of the wallet address ' + address);
    var light = document.createElementNS(ns, 'rect');
    light.setAttribute('class', 'qr-light');
    light.setAttribute('width', String(total));
    light.setAttribute('height', String(total));
    svg.appendChild(light);
    var d = '';
    for (var row = 0; row < modules.length; row++) {
      for (var col = 0; col < modules.length; col++) {
        if (modules[row][col] === 1) d += 'M' + (col + quiet) + ' ' + (row + quiet) + 'h1v1h-1z';
      }
    }
    var dark = document.createElementNS(ns, 'path');
    dark.setAttribute('class', 'qr-dark');
    dark.setAttribute('d', d);
    svg.appendChild(dark);
    return svg;
  }

  function show(children) {
    root.replaceChildren(el('div', { class: 'card' }, children));
  }

  function resultText(result) {
    return ((result && result.content) || [])
      .filter(function (item) { return item && item.type === 'text' && typeof item.text === 'string'; })
      .map(function (item) { return item.text; })
      .join('\\n');
  }

  function copyButton(address, target) {
    var state = el('span', { class: 'copy-state', 'aria-live': 'polite' });
    var button = el('button', { type: 'button', text: 'Copy address' });
    button.addEventListener('click', function () {
      function selectIt(message) {
        var range = document.createRange();
        range.selectNodeContents(target);
        var selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        state.textContent = message;
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(address).then(
          function () { state.textContent = 'Copied'; },
          function () { selectIt('Selected. Press Ctrl+C to copy.'); }
        );
      } else {
        selectIt('Selected. Press Ctrl+C to copy.');
      }
    });
    return el('div', {}, [button, state]);
  }

  function render(result) {
    var structured = result && result.structuredContent;
    var facts = structured && (structured.tool === '${TOPUP_TOOL_NAME}' || structured.tool === '${SUBSCRIPTION_TOPUP_TOOL}') ? structured.facts : null;
    if (!result || result.isError || !facts) {
      show([el('h1', { text: 'Wallet top-up' }), el('p', { class: 'muted', text: resultText(result) || 'The wallet details did not arrive.' })]);
      return;
    }
    if (!facts.topup) {
      show([
        el('h1', { text: 'No payment wallet yet' }),
        el('p', { class: 'lead' }, ['Create one with ', el('code', { text: 'cia wallet create' }), ', then ask to top up again.'])
      ]);
      return;
    }
    var topup = facts.topup;
    if (!ADDRESS.test(topup.wallet_address)) {
      show([el('h1', { text: 'Wallet top-up' }), el('p', { class: 'muted', text: 'The wallet address is not a valid 0x address.' })]);
      return;
    }
    var address = el('code', { class: 'address', text: topup.wallet_address });
    show([
      el('h1', { text: 'Top up your Chain Insights wallet' }),
      el('p', { class: 'lead', text: 'Send ' + topup.token + ' on ' + topup.network_display + ' to this address.' }),
      el('div', { class: 'qr-tile' }, [qrSvg(topup.wallet_address)]),
      el('dl', {}, [
        el('dt', { text: 'Network' }), el('dd', { text: topup.network_display + ' (chain ID ' + topup.chain_id + ')' }),
        el('dt', { text: 'Token' }), el('dd', { text: topup.token }),
        el('dt', { text: 'Token contract' }), el('dd', {}, [el('code', { text: topup.token_contract })]),
        el('dt', { text: 'Wallet' }), el('dd', {}, [address, copyButton(topup.wallet_address, address)])
      ]),
      el('p', { class: 'note', text: 'This view shows an address only. It signs nothing and sends nothing.' })
    ]);
  }

  function applyContext(context) {
    if (!context) return;
    if (context.theme === 'light' || context.theme === 'dark') extApps.applyDocumentTheme(context.theme);
    var styles = context.styles;
    if (styles && styles.variables) extApps.applyHostStyleVariables(styles.variables);
    if (styles && styles.css && styles.css.fonts) extApps.applyHostFonts(styles.css.fonts);
  }

  // Until the host names its theme, follow the system; the host's theme wins.
  if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
    document.documentElement.setAttribute('data-theme', 'dark');
  }

  var app = new extApps.App({ name: 'chain-insights-topup', version: '1.0.0' }, {});
  app.ontoolresult = function (result) { render(result); };
  app.onhostcontextchanged = function (change) { applyContext(change); };
  app.onteardown = function () { return {}; };
  app.connect(new extApps.PostMessageTransport(window.parent, window.parent)).then(
    function () { applyContext(app.getHostContext()); },
    function () {
      show([el('h1', { text: 'Wallet top-up' }), el('p', { class: 'muted', text: 'This view opens inside Claude, next to the ${TOPUP_TOOL_NAME} answer.' })]);
    }
  );
})();
`

/**
 * The QR encoder as browser source: an expression that evaluates to
 * `qrModules`. A transform that keeps function names (esbuild keepNames, as
 * tsx runs it) wraps inner functions in `__name(...)`; the wrapper gives that
 * helper a do-nothing body so the source runs anywhere.
 */
export function qrModulesSource(): string {
  return `(function () { var __name = function (target) { return target; }; return (${qrModules.toString()}); })()`
}

/** The one self-contained HTML file of ui://chain-insights/topup. */
export function topupViewHtml(): string {
  const script = TOPUP_VIEW_SCRIPT.replace('__QR_MODULES__', () => qrModulesSource())
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Wallet top-up</title>
<style>${TOPUP_VIEW_STYLE}</style>
</head>
<body>
<main id="topup" aria-live="polite"><div class="card"><div class="skeleton"></div><div class="skeleton short"></div><p class="muted">Waiting for the wallet details.</p></div></main>
<script type="module">${extAppsBrowserScript()}</script>
<script type="module">${script.replaceAll('</script', '<\\/script')}</script>
</body>
</html>`
}

/** The parts of McpServer the top-up view registers on. */
export type TopupViewServer = Pick<
  import('@modelcontextprotocol/sdk/server/mcp.js').McpServer,
  'registerTool' | 'registerResource'
>

export interface TopupViewDependencies {
  /** The local wallet address, or null when no wallet exists. Throws when it cannot be read. */
  walletAddress: () => Promise<string | null>
  /** The $CIA and ETH balances on Robinhood Chain, 'unknown' when no RPC answers. */
  robinhoodBalances?: (address: string) => Promise<{ cia: string; eth: string }>
}

async function readRobinhoodBalances(address: string): Promise<{ cia: string; eth: string }> {
  const [cia, eth] = await Promise.all([getCiaBalance(address), getRobinhoodEthBalance(address)])
  return { cia, eth }
}

/**
 * Register the account_wallet_topup tool and its view on the local proxy. The tool
 * reads the local wallet address and nothing else.
 */
export async function registerTopupView(
  server: TopupViewServer,
  deps: TopupViewDependencies
): Promise<void> {
  const { registerAppTool, RESOURCE_MIME_TYPE } = await import('@modelcontextprotocol/ext-apps/server')
  const uiMeta = { prefersBorder: false, csp: { resourceDomains: ['https://assets.claude.ai'] } }

  registerAppTool(
    server,
    TOPUP_TOOL_NAME,
    {
      title: 'Top Up Wallet',
      description: WALLET_TOPUP_DESCRIPTION,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: TOPUP_VIEW_URI } },
    },
    async () => {
      try {
        return topupToolResult(await deps.walletAddress())
      } catch (err) {
        return {
          content: [{ type: 'text' as const, text: `Top-up failed: ${(err as Error).message}` }],
          isError: true,
        }
      }
    }
  )

  registerAppTool(
    server,
    SUBSCRIPTION_TOPUP_TOOL,
    {
      title: 'Top Up Subscription Wallet',
      description: SUBSCRIPTION_TOPUP_DESCRIPTION,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        // It reads the balances on Robinhood Chain.
        openWorldHint: true,
      },
      _meta: { ui: { resourceUri: TOPUP_VIEW_URI } },
    },
    async () => {
      try {
        const address = await deps.walletAddress()
        if (address === null) return subscriptionTopupToolResult(null)
        const balances = await (deps.robinhoodBalances ?? readRobinhoodBalances)(address)
        return subscriptionTopupToolResult(address, balances)
      } catch (err) {
        return {
          content: [{ type: 'text' as const, text: `Top-up failed: ${(err as Error).message}` }],
          isError: true,
        }
      }
    }
  )

  server.registerResource(
    'Chain Insights wallet top-up',
    TOPUP_VIEW_URI,
    {
      mimeType: RESOURCE_MIME_TYPE,
      description:
        'The local wallet address and its QR code: on Base Mainnet with USDC, or on Robinhood Chain with $CIA.',
      _meta: { ui: uiMeta },
    },
    async () => ({
      contents: [
        {
          uri: TOPUP_VIEW_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: topupViewHtml(),
          _meta: { ui: uiMeta },
        },
      ],
    })
  )
}
