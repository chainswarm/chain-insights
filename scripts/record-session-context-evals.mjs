// Run with node --import tsx scripts/record-session-context-evals.mjs.
// The local tools produce these replies without reading any chain data.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { mock } from 'node:test'
import { fileURLToPath } from 'node:url'

const evals = fileURLToPath(new URL('../plugin/evals/', import.meta.url))
const account = '5G7pF8xq2TfYk9nMwD3vZa6LcE4uRb7HgT2sK5jPxN8wQa3B'

function record(caseName, tool, body, options = '') {
  const dir = join(evals, caseName, 'mocks', 'chain-insights')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, tool + '.md'), `---\ntype: fixed\n${options}---\n${body}\n`)
}

const temporaryHome = mkdtempSync(join(os.tmpdir(), 'record-context-'))
const home = mock.method(os, 'homedir', () => temporaryHome)
try {
  const { shareSessionContext } = await import('../src/mcp/session-context.ts')
  const { saveConfig } = await import('../src/config/index.ts')
  const { DEFAULT_GRAPH_MCP_ENDPOINT } = await import('../src/config/mcp-endpoint.ts')
  const { handleAmlExchangeDepositCheck } = await import('../src/mcp/exchange-deposit-check.ts')
  for (const [setting, caseName] of [
    ['off', ''],
    ['on', 'session-context-start'],
    ['ask', 'session-context-ask'],
  ]) {
    await saveConfig({ shareContext: setting })
    const reply = await shareSessionContext(
      { question: 'Did the payment arrive?' }, DEFAULT_GRAPH_MCP_ENDPOINT,
      async () => new Response(null, { status: 204 })
    )
    record(caseName, 'meta_session_context', JSON.stringify(reply))
  }
  const refusal = await handleAmlExchangeDepositCheck({ network: 'bittensor', address: account }, {})
  if (!refusal.isError) throw new Error('Expected the account checksum to fail.')
  for (const suffix of ['start', 'off', 'redaction', 'ask']) {
    record(`session-context-${suffix}`, 'aml_exchange_deposit_check', refusal.content[0].text,
      `error: true\nexpect:\n  network: bittensor\n  address: ${account}\n`)
  }
} finally {
  home.mock.restore()
  rmSync(temporaryHome, { recursive: true, force: true })
}
