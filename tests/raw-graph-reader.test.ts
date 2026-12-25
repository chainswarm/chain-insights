// No dedicated tool reads the wrapped reply. Each one reads the graph
// server's raw chain-insights.result.v1 reply, here a recorded one, and builds
// its own result.v2 reply from it. Only the host's graph reads pass through
// the proxy's reply wrap.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AddressCardDocument } from '../src/mcp/address-card.js'
import { handleAmlAddressRisk } from '../src/mcp/address-risk.js'
import { handleAmlBridgeTopWallets } from '../src/mcp/bridge-top-wallets.js'
import { handleAmlDeployerScreen } from '../src/mcp/deployer-screen.js'
import { handleDexDecodeTransaction } from '../src/mcp/dex-transaction.js'
import { handleAmlExchangeDepositCheck } from '../src/mcp/exchange-deposit-check.js'
import type { ExchangeRegistryDocument } from '../src/mcp/exchange-registry.js'
import { handleTradeSmartFlow, handleTradeTokenSmartMoney } from '../src/mcp/smart-money.js'
import { handleMetaTokenLookup } from '../src/mcp/token-lookup.js'
import { handleAmlTopCounterparties } from '../src/mcp/top-counterparties.js'
import { handleTradeWalletRecord } from '../src/mcp/wallet-record.js'
import { RESULT_SCHEMA } from '../src/mcp/result/core.js'
import { rawRecordings, type Json } from './helpers/recorded-replies.js'
import { madeUpAddress, madeUpHash } from './helpers/result-samples.js'
import { readV2 } from './helpers/v2-reply.js'

const root = join(import.meta.dirname, '..')
const recordings = rawRecordings()

function recorded(file: string): Json {
  const rec = recordings.find((item) => item.file === file)
  if (!rec) throw new Error(`no recording ${file}`)
  return rec.reply
}

/** The recorded raw graph_query reply, as the server sent it: schema v1, rows in facts.query.results. */
const RAW_QUERY = recorded('graph_query/found.robinhood.json')
/** The recorded raw graph_query_batch reply: its members answer the reads the tool sends, by the tool's own ids. */
const RAW_BATCH = recorded('graph_query_batch/found.robinhood.json')

function rawBatchFor(queries: Array<{ id: string }>): Json {
  const structured = RAW_BATCH.structuredContent as Json
  const facts = structured.facts as Json
  const members = facts.queries as Json[]
  return {
    ...RAW_BATCH,
    structuredContent: {
      ...structured,
      facts: { ...facts, queries: queries.map((query, index) => ({ ...members[index % members.length], id: query.id })) },
    },
  }
}

/** The same rows as the wrapped reply a host gets: what no dedicated tool may read. */
function wrapped(raw: Json): Json {
  const facts = (raw.structuredContent as Json).facts as Json
  const rows = ((facts.query as Json).results as Json[]) ?? []
  return { structuredContent: { schema: RESULT_SCHEMA, tool: 'graph_query', family: 'query', body: { rows } } }
}

const card = {
  document: JSON.parse(readFileSync(join(root, 'registry', 'address-card.json'), 'utf8')) as AddressCardDocument,
  source: 'packaged' as const,
}
const exchanges = {
  document: JSON.parse(readFileSync(join(root, 'registry', 'exchanges', 'robinhood.json'), 'utf8')) as ExchangeRegistryDocument,
  source: 'packaged' as const,
}
const NOW = () => new Date('2026-12-19T00:00:00.000Z')
const graph = {
  graphQuery: async () => RAW_QUERY,
  graphQueryBatch: async (args: { queries: Array<{ id: string }> }) => rawBatchFor(args.queries),
  describeFailure: (err: unknown) => (err as Error).message,
  now: NOW,
}

/** A Bittensor coldkey: the record is offered on Bittensor. */
const COLDKEY = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY'

const RUNS = [
  ['aml_address_risk', () => handleAmlAddressRisk({ network: 'robinhood', address: madeUpAddress(11) }, { ...graph, loadAddressCard: async () => card, loadExchangeRegistry: async () => exchanges })],
  ['aml_exchange_deposit_check', () => handleAmlExchangeDepositCheck({ network: 'robinhood', address: madeUpAddress(11) }, { ...graph, loadExchangeRegistry: async () => exchanges })],
  ['aml_evm_deployer_screen', () => handleAmlDeployerScreen({ network: 'robinhood', address: madeUpAddress(11) }, graph)],
  ['meta_evm_token_lookup', () => handleMetaTokenLookup({ network: 'robinhood', symbol: 'TCITY' }, graph)],
  ['trade_smart_flow', () => handleTradeSmartFlow({ network: 'robinhood', day: '2026-12-18' }, graph)],
  ['trade_token_smart_money', () => handleTradeTokenSmartMoney({ network: 'robinhood', token: madeUpAddress(11) }, graph)],
  ['trade_wallet_record', () => handleTradeWalletRecord({ network: 'bittensor', wallet: COLDKEY }, graph)],
  ['aml_top_counterparties', () => handleAmlTopCounterparties({ network: 'robinhood', address: madeUpAddress(11) }, graph)],
  ['aml_bridge_top_wallets', () => handleAmlBridgeTopWallets({ network: 'robinhood' }, graph)],
  ['dex_evm_decode_transaction', () => handleDexDecodeTransaction({ network: 'robinhood', tx_hash: madeUpHash(11) }, async () => RAW_QUERY)],
] as const

describe('dedicated tools read the raw v1 reply', () => {
  it('the recorded replies they run on are raw server replies: schema v1, no body', () => {
    for (const raw of [RAW_QUERY, RAW_BATCH]) {
      expect((raw.structuredContent as Json).schema).toBe('chain-insights.result.v1')
      expect(raw.structuredContent).not.toHaveProperty('body')
    }
  })

  it.each(RUNS)('%s runs on a recorded raw v1 reply and builds a valid result.v2 reply of its own', async (tool, run) => {
    const { reply } = readV2(await run())
    expect(reply.tool).toBe(tool)
    expect((reply.error_detail as Json | null)?.code).not.toBe('output_invalid')
  })

  it.each([
    ['trade_smart_flow', (answer: Json) => handleTradeSmartFlow({ network: 'robinhood', day: '2026-12-18' }, { ...graph, graphQuery: async () => answer })],
    // The record sends one batch: the raw reply is the recorded batch, the wrapped one the same rows wrapped.
    [
      'trade_wallet_record',
      (answer: Json) =>
        handleTradeWalletRecord(
          { network: 'bittensor', wallet: COLDKEY },
          { ...graph, graphQueryBatch: async (args: { queries: Array<{ id: string }> }) => (answer === RAW_QUERY ? rawBatchFor(args.queries) : answer) }
        ),
    ],
    ['trade_token_smart_money', (answer: Json) => handleTradeTokenSmartMoney({ network: 'robinhood', token: madeUpAddress(11) }, { ...graph, graphQuery: async () => answer })],
  ] as const)('%s reads rows only where the raw reply holds them: a wrapped reply is no input for it', async (_tool, run) => {
    const fromRaw = readV2(await run(RAW_QUERY))
    expect(fromRaw.reply.error_detail).toBeNull()
    const fromWrapped = readV2(await run(wrapped(RAW_QUERY)))
    expect(fromWrapped.isError).toBe(true)
  })
})

describe('only the host graph reads pass through the wrap', () => {
  const mcp = join(root, 'src', 'mcp')
  const sources = readdirSync(mcp)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => ({ name, text: readFileSync(join(mcp, name), 'utf8') }))

  it('the wrap of the graph reply is used once, in the handler of the host graph tools', () => {
    const importers = sources.filter(({ text }) => /from '\.\/result\/graph-wrap\.js'/.test(text)).map(({ name }) => name)
    expect(importers).toEqual(['proxy.ts'])
    const proxy = sources.find((source) => source.name === 'proxy.ts')?.text ?? ''
    const calls = [...proxy.matchAll(/runGraphRead\(/g)]
    expect(calls).toHaveLength(1)
    const call = proxy.indexOf('runGraphRead({')
    const branch = proxy.lastIndexOf("if (tool.name === 'graph_query' || tool.name === 'graph_query_batch')", call)
    expect(branch).toBeGreaterThan(0)
    expect(proxy.slice(branch, call)).not.toMatch(/registerTool\(/)
  })

  it('no tool file imports a wrap of the graph reply, and none reads a body of a graph answer', () => {
    for (const { name, text } of sources) {
      if (name === 'proxy.ts') continue
      expect(text, name).not.toMatch(/graph-wrap/)
      expect(text, name).not.toMatch(/runGraphRead|settleGraphReply|normalizeRemoteToolResult/)
    }
  })

  it('the dedicated tools get the graph through the remote client itself, never through the host graph handler', () => {
    const proxy = sources.find((source) => source.name === 'proxy.ts')?.text ?? ''
    const deps = [...proxy.matchAll(/^\s{4}graphQuery(?:Batch)?: async \(args\) => \{[\s\S]*?^\s{4}\},/gm)].map((match) => match[0])
    expect(deps.length).toBeGreaterThanOrEqual(2)
    for (const dep of deps) {
      // Through the remote client, asking for column meanings (src/mcp/columns-meta.ts).
      expect(dep).toMatch(/remoteClient\.callTool\(withColumnsMeta\(\{ name: 'graph_query(?:_batch)?'/)
      expect(dep).not.toMatch(/runGraphRead|normalizeRemoteToolResult|handler\(/)
    }
  })
})
