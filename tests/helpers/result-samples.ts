// Made-up result.v2 replies, one per investigation tool, for the schema tests.
// Every address and hash here is built from a number: none is a real one.

import { TOOL_FAMILY, type InvestigationTool } from '../../src/mcp/result/core.js'

export type Json = Record<string, unknown>

export function madeUpAddress(n: number): string {
  return `0x${n.toString(16).padStart(40, '0')}`
}

export function madeUpHash(n: number): string {
  return `0x${n.toString(16).padStart(64, '0')}`
}

export const NO_PAGE = {
  returned: 0,
  total: null,
  truncated: false,
  cursor: null,
  handle: 'none',
  data_url: null,
  resource: null,
  stored: false,
  raw: null,
  raw_sha256: null,
} as const

export function pageOf(returned: number, total: number | null = returned, truncated = false): Json {
  return { ...NO_PAGE, returned, total, truncated }
}

const NETWORKLESS = new Set<InvestigationTool>([
  'meta_rules',
  'meta_help',
  'meta_network_capabilities',
  'meta_session_context',
])

export function coreOf(tool: InvestigationTool, overrides: Json = {}): Json {
  return {
    schema: 'chain-insights.result.v2',
    tool,
    family: TOOL_FAMILY[tool],
    network: NETWORKLESS.has(tool) ? null : 'robinhood',
    found: true,
    through_block: 4_180_233,
    not_read: [],
    next: [],
    page: pageOf(0),
    hint: null,
    error_detail: null,
    ...overrides,
  }
}

const usage = { billed_units: 3, billed_by: 'topology', elapsed_ms: 412 }

function rowsOf(n: number): Json[] {
  return Array.from({ length: n }, (_, i) => ({ receiver: madeUpAddress(i + 1), worth: 10 + i }))
}

const queryColumns = [
  { name: 'receiver', meaning: 'address', source: 'server' },
  { name: 'worth', meaning: 'amount_usd', source: 'server' },
]

const catalogue = (detail: Json = {}): Json => ({
  kind: 'catalogue',
  matched: true,
  candidates: [{ id: 'one', name: 'One' }],
  source: { name: 'registry', version: '34', recorded_on: null, cached: null },
  detail,
})

const judgement = (kind: 'address' | 'token' | 'transaction' | 'deployer', word: Json | null): Json => ({
  subject: { kind, id: kind === 'transaction' ? madeUpHash(1) : madeUpAddress(1) },
  word,
  reasons: [{ plain: 'A label of the address names it.', standing: 'proven', code: null }],
  exposure: null,
  detail: { labels: [] },
})

const riskWord = { scale: 'risk', value: 'medium', set_by: 'rules' }

const trade = (overrides: Json = {}): Json => ({
  window: { from_day: '2026-10-01', to_day: '2026-10-02', from_block: null, to_block: null },
  rows: [{ wallet: madeUpAddress(2), net_usd: 12.5 }],
  sums: { buy_usd: 40, sell_usd: null },
  sections: [],
  detail: {},
  ...overrides,
})

/** The body of a made-up good reply of each tool. */
export function sampleBody(tool: InvestigationTool): Json {
  switch (tool) {
    case 'graph_query':
      return { columns: queryColumns, columns_source: 'server', rows: rowsOf(2), usage }
    case 'graph_query_batch':
      return {
        members: [
          {
            id: 'head',
            columns: [{ name: 'behind_money', meaning: 'number', source: 'server' }],
            columns_source: 'server',
            rows: [{ behind_money: 545 }],
            page: pageOf(1),
            not_read: [],
            error_detail: null,
            usage,
          },
          {
            id: 'refused',
            columns: [],
            columns_source: 'none',
            rows: [],
            page: pageOf(0, null),
            not_read: [],
            error_detail: { code: 'invalid_scope', rule: 'scope', class: 'refused', fix: 'Start with USE.', example: '' },
            usage: null,
          },
        ],
      }
    case 'meta_rules':
    case 'meta_help':
      return { kind: 'text', text: 'The rules, as plain text.' }
    case 'meta_session_context':
      return { kind: 'state', state: { shared: false, setting: 'off' } }
    case 'meta_schema':
    case 'meta_network_capabilities':
    case 'meta_evm_dex_lookup':
    case 'meta_exchange_lookup':
    case 'meta_evm_token_lookup':
      return catalogue()
    case 'aml_address_risk':
      return judgement('address', riskWord)
    case 'aml_evm_token_risk':
      return judgement('token', riskWord)
    case 'aml_transaction_risk':
      return judgement('transaction', riskWord)
    case 'aml_exchange_deposit_check':
      return judgement('address', { scale: 'exchange_role', value: 'deposit', set_by: 'mark' })
    case 'aml_evm_deployer_screen':
      return judgement('deployer', null)
    case 'trade_bittensor_subnet_activity':
      return trade({
        rows: [],
        sums: {},
        sections: ['summary', 'wallets', 'trades', 'sandwiches'].map((name) => ({ name, rows: [], sums: {} })),
      })
    case 'dex_evm_decode_transaction':
      return trade({ window: null, sums: {}, sections: [{ name: 'swaps', rows: [], sums: {} }] })
    case 'trade_wallet_record':
      return trade({ sections: [{ name: 'round_trips', rows: [], sums: {} }] })
    case 'aml_money_trail':
      return trade({window:null,rows:[],detail:{tx_hash:'12-1',event_index:null,edge_index:null,
        state:'unavailable',day:null,continuation:null,transactions:0,scope:'Native TAO'}})
    case 'aml_exposure':
      return trade({window:null,rows:[],detail:{address:'5C9y6fnLPSzBeh1Np7f4DnGen42xV29nL9qZTDuwpVC4iTEE',
        state:'updating',profile:null,evidence_revision:null,contacts_checked:null,contacts_omitted:null,
        contacts_flagged:null,contacts_undated:null,senders_read:null,contact_limits:[]}})
    case 'trade_evm_volume_origin':
    case 'trade_smart_flow':
    case 'trade_token_smart_money':
    case 'aml_top_counterparties':
    case 'aml_bridge_top_wallets':
    case 'trade_bittensor_wallet_trades':
      return trade()
  }
}

/** A made-up good reply of `tool`, with a page that counts its main rows. */
export function sampleReply(tool: InvestigationTool): Json {
  const body = sampleBody(tool)
  const rows = Array.isArray(body.rows) ? body.rows.length : 0
  return coreOf(tool, { body, page: pageOf(rows) })
}

/** A made-up error reply of `tool`. */
export function sampleErrorReply(tool: InvestigationTool, errorDetail: Json): Json {
  return coreOf(tool, { found: null, error_detail: errorDetail, body: null })
}
