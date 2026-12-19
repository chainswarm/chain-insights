import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { onTestFinished } from 'vitest'

export const address = (digit = 'a') => '0x' + digit.repeat(40)
export const key = () => '5' + 'K'.repeat(47)
export const call = (name: string) => ({
  type: 'tool_used',
  tool: 'mcp__plugin_chain-insights_chain-insights__' + name,
})
export const sample = {
  schema_version: '1.0',
  name: 'sample',
  tags: ['plan-only'],
  execution: { prompt: 'Plan a graph_query on Robinhood' },
  graders: [call('account_wallet_balance')],
}

export function smallTree() {
  const root = mkdtempSync(join(tmpdir(), 'eval-coverage-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  function put(path: string, data: unknown) {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data))
    return file
  }
  put(
    'src/mcp/proxy.ts',
    `export const LOCAL_TOOL_NAMES = new Set(['meta_evm_dex_lookup','meta_help','view','account_wallet_balance','account_wallet_topup','account_subscription_topup','account_usage_status','account_subscription_status'])
 export const APP_ONLY_LOCAL_TOOL_NAMES = new Set(['view'])`
  )
  put(
    'src/mcp/tool-visibility.ts',
    'export const PUBLIC_MCP_TOOL_REQUIRED_ARGS = {graph_query: [], graph_query_batch: []}'
  )
  put('package.json', { version: '1.0.0' })
  put('src/mcp/families.json', { families: [{ name: 'money', layers: ['flows'] }] })
  const skill = 'skills/chain-insights-test/SKILL.md'
  put(skill, 'door: meta_help, meta_evm_dex_lookup')
  put('skills/chain-insights-test/more/info.md', 'graph_query_batch')
  const caseFile = 'plugin/evals/sample/case.yaml'
  put(caseFile, sample)
  put('plugin/evals/mocks/chain-insights/fixtures/graph_query/info.txt', address() + ' ' + key())
  return { root, put, skill, caseFile, out: join(root, '.tmp/eval-coverage') }
}
