// Every rule of the result.v2 schemas, with a row each. The walker
// (tests/helpers/schema-bounds.ts) visits every node; this test fails on a
// node or a check of a kind the walker does not know, on a rule with no row,
// on a row with no rule, and on an open part with no mark. Each row then
// proves its rule from both sides.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as z from 'zod'
import { describe, expect, it } from 'vitest'
import { INVESTIGATION_TOOLS, NOT_OFFERED_TOOLS, TOOL_FAMILY } from '../src/mcp/result/core.js'
import { createHash } from 'node:crypto'
import { riskSchema, riskSchemaText } from '../src/mcp/result/risk-v3.js'
import { namedSchemas, RULE_KINDS, schemaRules, tolerantOf, type Rule } from './helpers/schema-bounds.js'
import { V2_RESULT_SCHEMAS, TOOL_RESULT_SCHEMAS } from '../src/mcp/result/tools.js'
import { NO_PAGE, sampleBody, sampleReply } from './helpers/result-samples.js'

const root = join(import.meta.dirname, '..')
const SHA = 'a'.repeat(64)
const CURSOR = `c1.AbCdEfGhIjKlMnOp.200.${'0'.repeat(16)}`
const ID16 = 'AbCdEfGhIjKlMnOp'

type Row =
  | { readonly kind: 'value'; readonly inside: unknown; readonly outside: unknown; readonly tolerant?: string }
  | { readonly kind: 'type' }
  | { readonly kind: 'strict' }
  | { readonly kind: 'open'; readonly tolerant: string }
  | { readonly kind: 'refine'; readonly accept: unknown; readonly refuse: unknown }
  | { readonly kind: 'branches'; readonly samples: readonly unknown[] }
  | { readonly kind: 'composite' }

const value = (inside: unknown, outside: unknown, tolerant?: string): Row =>
  tolerant === undefined ? { kind: 'value', inside, outside } : { kind: 'value', inside, outside, tolerant }
const TYPE: Row = { kind: 'type' }
const STRICT: Row = { kind: 'strict' }
const COMPOSITE: Row = { kind: 'composite' }
const open = (tolerant: string): Row => ({ kind: 'open', tolerant })
const refine = (accept: unknown, refuse: unknown): Row => ({ kind: 'refine', accept, refuse })

const FREE = 'tests/result-envelope.test.ts: keeps free parts free: rows, candidates, detail, exposure, state and next arguments take any key'
const TOLERANCE = 'tests/server-tolerance.test.ts: '

const page = (change: Record<string, unknown>) => ({ ...NO_PAGE, ...change })
const column = { name: 'x', meaning: 'unknown', source: 'server' }
const detail = { code: 'x', rule: '', class: 'unknown', fix: '', example: '' }
const riskWord = { scale: 'risk', value: 'unknown', set_by: 'rules' }
const reason = { plain: 'p', standing: 'unknown', code: null }

/** The rules of the shared schemas, by id. */
const ROWS: Record<string, Row> = {
  'MeaningSchema#enum': value('address', 'percent', `${TOLERANCE}reads each known meaning as itself, and any other word as unknown with the server word`),
  'ColumnSchema#loose': open(`${TOLERANCE}reads a server column with a new key and a new meaning`),
  'ColumnSchema.name#string': TYPE,
  'ColumnSchema.source#enum': value('cia', 'model'),
  'ColumnSchema.server_word#optional': COMPOSITE,
  'ColumnSchema.server_word#string': TYPE,
  'ColumnSchema#refine:server_word only beside the meaning unknown': refine({ ...column, server_word: 'percent' }, { ...column, meaning: 'address', server_word: 'percent' }),
  'NotReadSchema#strict': STRICT,
  'NotReadSchema.part#string': TYPE,
  'NotReadSchema.part#min_length': value('r', ''),
  'NotReadSchema.code#string': TYPE,
  'NotReadSchema.code#pattern': value('cut_by_server', 'Cut'),
  'NotReadSchema.reason#string': TYPE,
  'NotReadSchema.reason#min_length': value('r', ''),
  'NotReadSchema.address#optional': COMPOSITE,
  'NotReadSchema.address#string': TYPE,
  'NotReadSchema.blocks_behind#optional': COMPOSITE,
  'NotReadSchema.blocks_behind#number': TYPE,
  'NotReadSchema.blocks_behind#int': value(9975422, 2.5),
  'NotReadSchema.blocks_behind#min': value(0, -1),
  'NextSchema#strict': STRICT,
  'NextSchema.tool#enum': value('aml_address_risk', 'account_wallet_balance'),
  'NextSchema.arguments#record': COMPOSITE,
  'NextSchema.arguments{key}#string': TYPE,
  'NextSchema.arguments{}#unknown': open(FREE),
  'NextSchema.why#string': TYPE,
  'NextSchema.why#min_length': value('w', ''),
  'PageSchema#strict': STRICT,
  'PageSchema.returned#number': TYPE,
  'PageSchema.returned#int': value(2, 2.5),
  'PageSchema.returned#min': value(0, -1),
  'PageSchema.total#nullable': COMPOSITE,
  'PageSchema.total#number': TYPE,
  'PageSchema.total#int': value(2, 2.5),
  'PageSchema.total#min': value(0, -1),
  'PageSchema.truncated#boolean': TYPE,
  'PageSchema.cursor#nullable': COMPOSITE,
  'PageSchema.cursor#string': TYPE,
  'PageSchema.cursor#pattern': value(CURSOR, '15'),
  'PageSchema.handle#enum': value('resource', 'cloud'),
  'PageSchema.data_url#nullable': COMPOSITE,
  'PageSchema.data_url#string': TYPE,
  'PageSchema.resource#nullable': COMPOSITE,
  'PageSchema.resource#string': TYPE,
  'PageSchema.stored#boolean': TYPE,
  'PageSchema.raw#nullable': COMPOSITE,
  'PageSchema.raw#string': TYPE,
  'PageSchema.raw_sha256#nullable': COMPOSITE,
  'PageSchema.raw_sha256#string': TYPE,
  'PageSchema.raw_sha256#pattern': value(SHA, 'A'.repeat(64)),
  'PageSchema#refine:data_url only with handle local': refine(
    page({ handle: 'local', data_url: `http://127.0.0.1:1/api/result/${ID16}` }),
    page({ handle: 'resource', data_url: `http://127.0.0.1:1/api/result/${ID16}` })
  ),
  'PageSchema#refine:nothing kept and no cursor with handle none': refine(page({}), page({ stored: true })),
  'PageSchema#refine:raw and raw_sha256 together': refine(
    page({ handle: 'local', raw: `cia://result/${ID16}/raw`, raw_sha256: SHA }),
    page({ handle: 'local', raw: `cia://result/${ID16}/raw` })
  ),
  'ErrorDetailSchema#strict': STRICT,
  'ErrorDetailSchema.code#string': TYPE,
  'ErrorDetailSchema.code#pattern': value('invalid_argument', 'Invalid'),
  'ErrorDetailSchema.rule#string': TYPE,
  'ErrorDetailSchema.class#enum': value('capacity', 'throttled', `${TOLERANCE}reads an error class the same way`),
  'ErrorDetailSchema.fix#string': TYPE,
  'ErrorDetailSchema.example#string': TYPE,
  'ErrorDetailSchema.server_word#optional': COMPOSITE,
  'ErrorDetailSchema.server_word#string': TYPE,
  'ErrorDetailSchema#refine:server_word only beside the class unknown': refine(
    { ...detail, server_word: 'throttled' },
    { ...detail, class: 'failed', server_word: 'throttled' }
  ),
  'RowSchema#record': COMPOSITE,
  'RowSchema{key}#string': TYPE,
  'RowSchema{}#unknown': open(FREE),
  'DetailSchema#record': COMPOSITE,
  'DetailSchema{key}#string': TYPE,
  'DetailSchema{}#unknown': open(FREE),
  'UsageSchema#strict': STRICT,
  'UsageSchema.billed_units#nullable': COMPOSITE,
  'UsageSchema.billed_units#number': TYPE,
  'UsageSchema.billed_units#min': value(0, -1),
  'UsageSchema.billed_by#nullable': COMPOSITE,
  'UsageSchema.billed_by#string': TYPE,
  'UsageSchema.elapsed_ms#nullable': COMPOSITE,
  'UsageSchema.elapsed_ms#number': TYPE,
  'UsageSchema.elapsed_ms#min': value(0, -0.5),
  'QueryResultBodySchema#strict': STRICT,
  'QueryResultBodySchema.columns#array': COMPOSITE,
  'QueryResultBodySchema.columns_source#enum': value('none', 'cia'),
  'QueryResultBodySchema.rows#array': COMPOSITE,
  'QueryResultBodySchema.usage#nullable': COMPOSITE,
  'QueryMemberSchema#strict': STRICT,
  'QueryMemberSchema.id#string': TYPE,
  'QueryMemberSchema.columns#array': COMPOSITE,
  'QueryMemberSchema.columns_source#enum': value('server', 'cia'),
  'QueryMemberSchema.rows#array': COMPOSITE,
  'QueryMemberSchema.not_read#array': COMPOSITE,
  'QueryMemberSchema.error_detail#nullable': COMPOSITE,
  'QueryMemberSchema.usage#nullable': COMPOSITE,
  'QueryBatchBodySchema#strict': STRICT,
  'QueryBatchBodySchema.members#array': COMPOSITE,
  'QueryBodySchema#union': { kind: 'branches', samples: [sampleBody('graph_query'), sampleBody('graph_query_batch')] },
  'CatalogueSourceSchema#strict': STRICT,
  'CatalogueSourceSchema.name#string': TYPE,
  'CatalogueSourceSchema.version#nullable': COMPOSITE,
  'CatalogueSourceSchema.version#string': TYPE,
  'CatalogueSourceSchema.recorded_on#nullable': COMPOSITE,
  'CatalogueSourceSchema.recorded_on#string': TYPE,
  'CatalogueSourceSchema.cached#nullable': COMPOSITE,
  'CatalogueSourceSchema.cached#boolean': TYPE,
  'MetaCatalogueBodySchema#strict': STRICT,
  'MetaCatalogueBodySchema.kind#literal': value('catalogue', 'text'),
  'MetaCatalogueBodySchema.matched#boolean': TYPE,
  'MetaCatalogueBodySchema.candidates#array': COMPOSITE,
  'MetaTextBodySchema#strict': STRICT,
  'MetaTextBodySchema.kind#literal': value('text', 'state'),
  'MetaTextBodySchema.text#string': TYPE,
  'MetaStateBodySchema#strict': STRICT,
  'MetaStateBodySchema.kind#literal': value('state', 'catalogue'),
  'MetaBodySchema#union': { kind: 'branches', samples: [sampleBody('meta_schema'), sampleBody('meta_rules'), sampleBody('meta_session_context')] },
  'RiskWordSchema#strict': STRICT,
  'RiskWordSchema.scale#literal': value('risk', 'exchange_role'),
  'RiskWordSchema.value#enum': value('high', 'severe', `${TOLERANCE}reads a risk word the same way`),
  'RiskWordSchema.set_by#enum': value('model', 'guess'),
  'RiskWordSchema.server_word#optional': COMPOSITE,
  'RiskWordSchema.server_word#string': TYPE,
  'RiskWordSchema#refine:server_word only beside the value unknown': refine({ ...riskWord, server_word: 'severe' }, { ...riskWord, value: 'high', server_word: 'severe' }),
  'ExchangeRoleWordSchema#strict': STRICT,
  'ExchangeRoleWordSchema.scale#literal': value('exchange_role', 'risk'),
  'ExchangeRoleWordSchema.value#string': TYPE,
  'ExchangeRoleWordSchema.value#min_length': value('d', ''),
  'ExchangeRoleWordSchema.set_by#enum': value('mark', 'guess'),
  'WordSchema#union': {
    kind: 'branches',
    samples: [
      { scale: 'risk', value: 'low', set_by: 'rules' },
      { scale: 'exchange_role', value: 'deposit', set_by: 'mark' },
    ],
  },
  'ReasonSchema#strict': STRICT,
  'ReasonSchema.plain#string': TYPE,
  'ReasonSchema.standing#enum': value(
    'reported',
    'rumoured',
    'tests/result-recorded.test.ts: refuses a standing outside the list unless it is read: a new word becomes unknown with server_word'
  ),
  'ReasonSchema.code#nullable': COMPOSITE,
  'ReasonSchema.code#string': TYPE,
  'ReasonSchema.server_word#optional': COMPOSITE,
  'ReasonSchema.server_word#string': TYPE,
  'ReasonSchema#refine:server_word only beside the standing unknown': refine({ ...reason, server_word: 'rumoured' }, { ...reason, standing: 'proven', server_word: 'rumoured' }),
  'SubjectSchema#strict': STRICT,
  'SubjectSchema.kind#nullable': COMPOSITE,
  'SubjectSchema.kind#enum': value('deployer', 'wallet'),
  'SubjectSchema.id#string': TYPE,
  'SubjectSchema.id#min_length': value('0', ''),
  'JudgementBodySchema#strict': STRICT,
  'JudgementBodySchema.word#nullable': COMPOSITE,
  'JudgementBodySchema.reasons#array': COMPOSITE,
  'JudgementBodySchema.exposure#nullable': COMPOSITE,
  'TradeWindowSchema#strict': STRICT,
  'TradeWindowSchema.from_day#nullable': COMPOSITE,
  'TradeWindowSchema.from_day#string': TYPE,
  'TradeWindowSchema.to_day#nullable': COMPOSITE,
  'TradeWindowSchema.to_day#string': TYPE,
  'TradeWindowSchema.from_block#nullable': COMPOSITE,
  'TradeWindowSchema.from_block#number': TYPE,
  'TradeWindowSchema.from_block#int': value(7, 7.5),
  'TradeWindowSchema.from_block#min': value(0, -1),
  'TradeWindowSchema.to_block#nullable': COMPOSITE,
  'TradeWindowSchema.to_block#number': TYPE,
  'TradeWindowSchema.to_block#int': value(7, 7.5),
  'TradeWindowSchema.to_block#min': value(0, -1),
  'SumsSchema#record': COMPOSITE,
  'SumsSchema{key}#string': TYPE,
  'SumsSchema{}#nullable': COMPOSITE,
  'SumsSchema{}#number': TYPE,
  'SectionSchema#strict': STRICT,
  'SectionSchema.name#string': TYPE,
  'SectionSchema.name#min_length': value('s', ''),
  'SectionSchema.rows#array': COMPOSITE,
  'TradeBodySchema#strict': STRICT,
  'TradeBodySchema.window#nullable': COMPOSITE,
  'TradeBodySchema.rows#array': COMPOSITE,
  'TradeBodySchema.sections#array': COMPOSITE,
  'coreShape.schema#literal': value('chain-insights.result.v2', 'chain-insights.result.v1'),
  'coreShape.network#nullable': COMPOSITE,
  'coreShape.network#string': TYPE,
  'coreShape.found#nullable': COMPOSITE,
  'coreShape.found#boolean': TYPE,
  'coreShape.through_block#nullable': COMPOSITE,
  'coreShape.through_block#number': TYPE,
  'coreShape.through_block#int': value(4_180_233, 4_180_233.5),
  'coreShape.through_block#min': value(0, -1),
  'coreShape.not_read#array': COMPOSITE,
  'coreShape.next#array': COMPOSITE,
  'coreShape.next#max_length': value([], Array(6).fill({ tool: 'graph_query', arguments: {}, why: 'w' })),
  'coreShape.hint#nullable': COMPOSITE,
  'coreShape.hint#string': TYPE,
  'coreShape.error_detail#nullable': COMPOSITE,
}

/**
 * The whole list of each closed list, and the source of each pattern, written
 * out here: a list given one more word, or a pattern made wider, fails even
 * when the row's one value outside is still refused.
 */
const TOOLS_26 = [
  'graph_query', 'graph_query_batch', 'meta_schema', 'meta_rules', 'meta_help', 'meta_network_capabilities',
  'meta_session_context', 'meta_evm_dex_lookup', 'meta_exchange_lookup', 'meta_evm_token_lookup', 'aml_address_risk',
  'aml_evm_token_risk', 'aml_transaction_risk', 'aml_exchange_deposit_check', 'aml_evm_deployer_screen', 'trade_evm_volume_origin',
  'trade_smart_flow', 'trade_token_smart_money', 'trade_wallet_record', 'trade_bittensor_subnet_activity', 'trade_bittensor_wallet_trades',
  'aml_money_trail', 'aml_exposure', 'aml_top_counterparties', 'aml_bridge_top_wallets', 'dex_evm_decode_transaction',
]
/** The 24 tools a reply's next read may name: the 26 without the two not offered yet. */
const TOOLS_OFFERED_24 = TOOLS_26.filter((tool) => !['trade_smart_flow', 'trade_token_smart_money'].includes(tool))
const SET_BY_5 = ['rules', 'model', 'both', 'mark', 'none']
const CODE_SOURCE = '^[a-z][a-z0-9_]*$'
const PINS: Record<string, readonly string[] | string> = {
  'MeaningSchema#enum': ['address', 'amount_usd', 'amount_token', 'time', 'label', 'count', 'number', 'block', 'hash', 'text', 'unknown'],
  'ColumnSchema.source#enum': ['server', 'rows', 'cia'],
  'NotReadSchema.code#pattern': CODE_SOURCE,
  'NextSchema.tool#enum': TOOLS_OFFERED_24,
  'PageSchema.cursor#pattern': '^c1\\.[A-Za-z0-9_-]{16}\\.\\d+\\.[0-9a-f]{16}$',
  'PageSchema.handle#enum': ['local', 'resource', 'none'],
  'PageSchema.raw_sha256#pattern': '^[0-9a-f]{64}$',
  'ErrorDetailSchema.code#pattern': CODE_SOURCE,
  'ErrorDetailSchema.class#enum': ['refused', 'killed', 'capacity', 'failed', 'unknown'],
  'QueryResultBodySchema.columns_source#enum': ['server', 'none'],
  'QueryMemberSchema.columns_source#enum': ['server', 'none'],
  'RiskWordSchema.value#enum': ['critical', 'high', 'medium', 'low', 'unscored', 'unknown'],
  'RiskWordSchema.set_by#enum': SET_BY_5,
  'ExchangeRoleWordSchema.set_by#enum': SET_BY_5,
  'ReasonSchema.standing#enum': ['proven', 'reported', 'predicted', 'unknown'],
  'SubjectSchema.kind#enum': ['address', 'token', 'transaction', 'deployer'],
}

/** The pinned list of an enum, or the source of a pattern, as the schema holds it now. */
function heldNow(rule: Rule): readonly string[] | string | null {
  const def = (rule.node as unknown as { _zod: { def: { entries?: Record<string, string>; checks?: Array<{ _zod: { def: { format?: string; pattern?: RegExp } } }> } } })._zod.def
  if (rule.kind === 'enum') return Object.values(def.entries ?? {})
  if (rule.kind === 'pattern') {
    const check = (def.checks ?? []).find((item) => item._zod.def.format === 'regex')
    return check?._zod.def.pattern?.source ?? null
  }
  return null
}

// The rules of each tool's own schema: the same five, one row each per tool.
for (const tool of INVESTIGATION_TOOLS) {
  const other = INVESTIGATION_TOOLS.find((name) => TOOL_FAMILY[name] !== TOOL_FAMILY[tool]) ?? 'graph_query'
  const good = sampleReply(tool)
  ROWS[`result.${tool}#strict`] = STRICT
  ROWS[`result.${tool}.tool#literal`] = value(tool, other)
  ROWS[`result.${tool}.family#literal`] = value(TOOL_FAMILY[tool], TOOL_FAMILY[other])
  ROWS[`result.${tool}.body#nullable`] = COMPOSITE
  ROWS[`result.${tool}#refine:refinement 1`] = refine(good, { ...good, body: null })
}

// A tool not offered yet keeps a next read of any of the 26 tools (its own
// paging included), so its reply schema holds its own next list: the rows of
// NextSchema again, and the whole list of 26 pinned.
for (const tool of NOT_OFFERED_TOOLS) {
  const at = `result.${tool}.next`
  ROWS[`${at}#array`] = COMPOSITE
  ROWS[`${at}#max_length`] = ROWS['coreShape.next#max_length']!
  ROWS[`${at}[]#strict`] = STRICT
  ROWS[`${at}[].tool#enum`] = value('trade_wallet_record', 'account_wallet_balance')
  ROWS[`${at}[].arguments#record`] = COMPOSITE
  ROWS[`${at}[].arguments{key}#string`] = TYPE
  ROWS[`${at}[].arguments{}#unknown`] = open(FREE)
  ROWS[`${at}[].why#string`] = TYPE
  ROWS[`${at}[].why#min_length`] = value('w', '')
  PINS[`${at}[].tool#enum`] = TOOLS_26
}

// Pin both payment contracts independently from the schema declarations.
for (const name of ['aml_money_trail','aml_exposure']) {
  const b = 'result.'+name+'.body'
  const r = b+'.rows[]'
  const d = b+'.detail'
  for(const path of [b,r,d]) ROWS[path+'#strict']=STRICT
  for(const path of ['.window#nullable','.rows#array','.sections#array']) ROWS[b+path]=COMPOSITE
  function matching(path:string,pattern:RegExp,good:string,bad:string) {
    PINS[path+'#pattern']=pattern.source
    ROWS[path+'#string']=TYPE
    ROWS[path+'#pattern']=value(good,bad)
  }
  function options(path:string,values:string[]) {
    PINS[path+'#enum']=values
    ROWS[path+'#enum']=value(values[0],'other')
  }
  const wallet = (path:string) =>
    matching(path,/^(?:5[1-9A-HJ-NP-Za-km-z]{47}|0x[0-9a-f]{40})$/,'0x'+'b'.repeat(40),'0x'+'b'.repeat(39))
  const count = (path:string) => {
    ROWS[path+'#number']=value(1,0.5)
    ROWS[path+'#min']=value(0,-1)
  }
  const text = (path:string) => {
    ROWS[path+'#string']=TYPE
    ROWS[path+'#min_length']=value('a','')
  }
  if(name==='aml_money_trail') {
    const x = d+'.crossing', result=x+'.result', credit=result+'|0.credit'
    const sale=d+'.sale', h=d+'.handover', router=h+'|1'
    const outside=router+'.outside_route', dispatch=router+'.dispatch', mint=d+'.issuances[]'
    const incoming=d+'.incoming_issuances[]'
    const networks=['ethereum','robinhood','bittensor_evm']
    const digest='0x'+SHA, token='0x'+'b'.repeat(40)
    const hashField=(p:string)=>matching(p,/^0x[0-9a-f]{64}$/,digest,digest.slice(0,-1))
    const window=d+'.observations'
    ROWS[window+'#optional']=COMPOSITE
    ROWS[window+'#strict']=STRICT
    for(const field of ['start','endExclusive','finalHeight'])count(window+'.'+field)
    hashField(window+'.finalHash')
    for(const field of ['allocation','opening_balances','staking','fees'])ROWS[window+'.'+field+'#literal']=value('unknown','known')
    const addressField=(p:string)=>matching(p,/^0x[0-9a-f]{40}$/,token,token.slice(0,-1))
    const amountField=(p:string)=>matching(p,/^[1-9][0-9]{0,77}$/,'1'.repeat(78),'1'.repeat(79))
    const small=(p:string)=>matching(p,/^(0|[1-9][0-9]{0,19})$/,'0','1'.repeat(21))
    for(const path of [x,sale,h,d+'.issuances',d+'.incoming_issuances',x+'.requested_end_exclusive',dispatch,outside])
      ROWS[path+'#optional']=COMPOSITE
    for(const path of [x,sale,credit,dispatch,outside]) ROWS[path+'#strict']=STRICT
    for(const path of [d+'.issuances',d+'.incoming_issuances',x+'.attempts']) ROWS[path+'#array']=COMPOSITE
    options(x+'.protocol',['ACROSS','CCIP'])
    options(x+'.destination',networks)
    options(x+'.attempts[].status',['failed','success'])
    ROWS[x+'.message_namespace#string']=TYPE
    hashField(x+'.message_id')
    for(const field of ['end_exclusive','requested_end_exclusive']) count(x+'.'+field)
    matching(x+'.fee_raw',/^(0|[1-9][0-9]{0,77})$/,'0','00')
    for(const path of [x+'.source',x+'.attempts[]',result+'|0.receipt',mint,incoming]) {
      ROWS[path+'#strict']=STRICT
      options(path+'.network',networks)
      for(const field of ['block_height','block_timestamp','log_index']) count(path+'.'+field)
      for(const field of ['tx_id','block_hash']) hashField(path+'.'+field)
    }
    const order=d+'.router_order', payout=result+'|0.payout'
    text(order+'.entry_proof')
    for (const path of [order,payout]) {
      ROWS[path+'#optional']=COMPOSITE
      ROWS[path+'#strict']=STRICT
      hashField(path+'.action_id')
      amountField(path+'.raw_amount')
      for (const field of ['release_call','release_log']) count(path+'.'+field)
    }
    ROWS[result+'|0.action_id#optional']=COMPOSITE
    hashField(result+'|0.action_id')
    for (const field of ['action_log','payout_call']) count(payout+'.'+field)
    const routeAddress=(path:string)=>matching(path,/^0x[a-f0-9]{40}$/,token,token+'0')
    routeAddress(payout+'.recipient')
    const release=result+'|0.native_output'
    ROWS[release+'#optional']=COMPOSITE
    ROWS[release+'#strict']=STRICT
    for (const field of ['pool','wrapped_asset']) routeAddress(release+'.'+field)
    for (const field of ['funding_log','release_log']) count(release+'.'+field)
    for (const field of ['release_call','payout_call']) {
      ROWS[release+'.'+field+'#number']=value(1,0.5)
      ROWS[release+'.'+field+'#min']=value(1,0)
    }
    const native=x+'.native_input'
    ROWS[native+'#optional']=COMPOSITE
    ROWS[native+'#strict']=STRICT
    for (const field of ['payer','pool','wrapped_asset']) routeAddress(native+'.'+field)
    amountField(native+'.raw_amount')
    count(native+'.wrap_log')
    count(native+'.payment_event')
    ROWS[native+'.wrap_call#number']=value(1,0.5)
    ROWS[native+'.wrap_call#min']=value(1,0)
    ROWS[native+'.payment_edge#union']={kind:'branches',samples:[1,2]}
    ROWS[native+'.payment_edge|0#literal']=value(1,0)
    ROWS[native+'.payment_edge|1#literal']=value(2,1)
    for(const field of ['order_id','deposit_id','deposit.block_hash','deposit.tx_id'])hashField(order+'.'+field)
    for(const field of ['order_log','execution_log','wrap_call','debit_event','deposit.block_height','deposit.block_timestamp','deposit.log_index']) count(order+'.'+field)
    for(const field of ['adapter','pool','asset_contract'])routeAddress(order+'.'+field)
    ROWS[order+'.deposit#strict']=STRICT
    options(order+'.deposit.network',networks)
    const delivered={
      state:'delivered',
      receipt:{network:'ethereum',tx_id:digest,block_hash:digest,block_height:1,block_timestamp:1,log_index:1},
      credit:{event_index:0,edge_index:0,decimals:6,recipient:token,asset_contract:token,raw_amount:'1'},
    }
    ROWS[result+'#union']={kind:'branches',samples:[delivered,{state:'gap'},{state:'open',reason:'source'}]}
    for(const [i,state] of ['delivered','gap','open'].entries()) {
      ROWS[result+'|'+i+'#strict']=STRICT
      ROWS[result+'|'+i+'.state#literal']=value(state,'other')
    }
    options(result+'|2.reason',['source','coverage','receipt','conflict','credit'])
    for(const path of [mint,incoming,credit]) {
      routeAddress(path+'.recipient')
      if(path!==credit) routeAddress(path+'.asset_contract')
      amountField(path+'.raw_amount')
    }
    ROWS[credit+'.asset_contract#union']={kind:'branches',samples:[token,'native']}
    routeAddress(credit+'.asset_contract|0')
    ROWS[credit+'.asset_contract|1#literal']=value('native',token)
    for(const field of ['event_index','edge_index','decimals']) count(credit+'.'+field)
    for(const path of [mint,incoming]) {
      ROWS[path+'.edge_index#literal']=value(0,1)
      ROWS[path+'.kind#literal']=value('issuance','payment')
    }
    options(sale+'.network',['ethereum','robinhood'])
    hashField(sale+'.tx_id')
    hashField(sale+'.block_hash')
    ROWS[sale+'.settlement#literal']=value('0x9008d19f58aabd9ed0d60971565aa8510560ab41',token)
    matching(sale+'.order_uid',/^0x[0-9a-f]{112}$/,'0x'+'a'.repeat(112),digest)
    count(sale+'.trade_event')
    for(const field of ['seller','receiver','sell_contract']) addressField(sale+'.'+field)
    for(const field of ['debit','credit']) text(sale+'.'+field)
    for(const field of ['sell_raw','buy_raw']) amountField(sale+'.'+field)
    ROWS[sale+'.trade_fee_raw#literal']=value('0','1')
    ROWS[sale+'.buy_contract#union']={kind:'branches',samples:['native',token]}
    ROWS[sale+'.buy_contract|0#literal']=value('native',token)
    addressField(sale+'.buy_contract|1')
    const call={native_block_hash:digest,evm_block_hash:digest,evm_tx_hash:digest,evm_sender:token,
      evm_target:token,evm_value_raw:'2',debit:'first',gross_rao:'2'}
    ROWS[h+'#union']={kind:'branches',samples:[
      {...call,kind:'gateway',payout:'second'},
      {...call,kind:'router',refund:'second',refund_rao:'1',net_rao:'1'}
    ]}
    for(const [i,kind] of ['gateway','router'].entries()) {
      const path=h+'|'+i
      ROWS[path+'#strict']=STRICT
      ROWS[path+'.kind#literal']=value(kind,'other')
      text(path+'.debit')
      for(const field of ['native_block_hash','evm_block_hash','evm_tx_hash']) hashField(path+'.'+field)
      for(const field of ['evm_sender','evm_target']) addressField(path+'.'+field)
      for(const field of ['evm_value_raw','gross_rao']) amountField(path+'.'+field)
    }
    text(h+'|0.payout')
    text(router+'.refund')
    amountField(router+'.refund_rao')
    amountField(router+'.net_rao')
    for(const path of [outside,dispatch]) {
      hashField(path+'.message_id')
      count(path+'.router_event')
      count(path+'.dispatch_event')
    }
    small(outside+'.destination_selector')
    for(const field of ['principal_event','charge_event','execution_event']) count(dispatch+'.'+field)
    for(const field of ['principal_contract','recipient']) addressField(dispatch+'.'+field)
    ROWS[dispatch+'.charge_event#nullable']=COMPOSITE
    amountField(dispatch+'.principal_rao')
    for(const field of ['charge_rao','execution_rao','rounding_rao']) small(dispatch+'.'+field)
    for(const path of [r+'.after',r+'.share_raw',d+'.tx_hash',d+'.event_index',d+'.edge_index',d+'.day',d+'.continuation'])
      ROWS[path+'#nullable']=COMPOSITE
    ROWS[r+'.after#strict']=STRICT
    const candidate=d+'.candidates[]'
    const source=r+'.sources[]'
    for(const path of [candidate,source]) ROWS[path+'#strict']=STRICT
    for(const path of [r+'.sources',r+'.reason',r+'.exchange',r+'.allocation',d+'.mode',d+'.cluster',d+'.candidates']) ROWS[path+'#optional']=COMPOSITE
    for(const path of [r+'.sources',d+'.cluster',d+'.candidates']) ROWS[path+'#array']=COMPOSITE
    ROWS[r+'.sources#min_length']=value([{tx_id:'12-0',event_index:0,edge_index:0,share_raw:'1'}],[])
    options(d+'.mode',['native-trail','evm-trail'])
    for(const field of ['sender','recipient','reported_victim','reported_scammer']) {
      const path=d+'.'+field
      ROWS[path+'#optional']=COMPOSITE
      ROWS[path+'#nullable']=COMPOSITE
      wallet(path)
    }
    ROWS[d+'.direction#optional']=COMPOSITE
    ROWS[d+'.direction#literal']=value('forward','backward')
    for(const field of ['network','tx_position','block_hash','evm_tx_hash','movement_kind','asset_contract','decimals','raw_units'])
      ROWS[r+'.'+field+'#optional']=COMPOSITE
    options(r+'.network',['robinhood','ethereum','bittensor','bittensor_evm'])
    options(r+'.movement_kind',['native','internal','erc20'])
    count(r+'.tx_position')
    matching(r+'.block_hash',/^0x[0-9a-f]{64}$/,'0x'+SHA,'0x'+SHA.slice(1))
    matching(r+'.evm_tx_hash',/^0x[0-9a-fA-F]{64}$/,'0x'+SHA.toUpperCase(),'0x'+SHA.slice(1))
    matching(r+'.asset_contract',/^(?:native|0x[0-9a-f]{40})$/,'native','Native')
    count(r+'.decimals')
    ROWS[r+'.decimals#max']=value(255,256)
    ROWS[r+'.raw_units#literal']=value(true,false)
    wallet(d+'.cluster[]')
    wallet(candidate+'.from_address')
    wallet(candidate+'.to_address')
    count(candidate+'.block_timestamp')
    for(const [field,size] of [['reason',64],['exchange',100]] as const) {
      text(r+'.'+field)
      ROWS[r+'.'+field+'#max_length']=value('a'.repeat(size),'a'.repeat(size+1))
    }
    options(r+'.allocation',['fifo','estimate'])
    for(const path of [r,r+'.after',d,candidate,source]) {
      count(path+'.event_index')
      count(path+'.edge_index')
      const tx=path+(path===d?'.tx_hash':'.tx_id')
      ROWS[tx+'#union']={kind:'branches', samples:['23-0','0x'+SHA]}
      matching(tx+'|0',/^(0|[1-9]\d{0,9})-(0|[1-9]\d{0,5})$/,'23-0','23-00')
      matching(tx+'|1',/^0x[0-9a-f]{64}$/,'0x'+SHA,'0x'+SHA.slice(1))
    }
    for (const path of ['block_height','block_timestamp','hops']) count(r+'.'+path)
    count(d+'.transactions')
    wallet(r+'.from_address')
    wallet(r+'.to_address')
    text(r+'.proof')
    text(d+'.scope')
    options(r+'.part',['selected','observed','choice'])
    for(const field of ['case_id','first_page','collected_at','pause_reason','billed_units','budget_units','over_budget_units','retry_after_seconds'])
      ROWS[d+'.'+field+'#optional']=COMPOSITE
    for(const field of ['billed_units','budget_units','over_budget_units','retry_after_seconds']) count(d+'.'+field)
    matching(d+'.case_id',/^[a-f0-9]{32}$/,'a'.repeat(32),'g'.repeat(32))
    matching(d+'.first_page',/^v2\.([a-f0-9]{32})\.0$/,'v2.'+'a'.repeat(32)+'.0','v2.bad.0')
    matching(d+'.collected_at',/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/,'2026-03-01T10:00:00.000Z','yesterday')
    options(d+'.pause_reason',['payment_required','rate_limit','deadline','unknown_bill','unavailable','budget','allowance','not_recorded'])
    options(d+'.state',['paused','unavailable','choose','continue','complete','waiting','caught-up','ended'])
    text(r+'.asset')
    ROWS[r+'.asset#max_length']=value('a'.repeat(128),'a'.repeat(129))
    for(const path of [r+'.raw_amount',r+'.share_raw',candidate+'.raw_amount',source+'.share_raw']) matching(path,/^[1-9][0-9]{0,77}$/,'1'.repeat(78),'1'.repeat(79))
    matching(r+'.amount',/^(0|[1-9][0-9]*)(\.[0-9]{1,255})?$/,'0.'+'1'.repeat(255),'0.'+'1'.repeat(256))
    matching(d+'.day',/^\d{4}-\d{2}-\d{2}$/,'2025-01-01','2025-1-1')
    matching(d+'.continuation',/^(?:v1\.[1-9][0-9]{0,4}\.[a-f0-9]{64}|v2\.[a-f0-9]{32}\.0)$/,'v1.32.'+SHA,'v1.0.'+SHA)
    for (const field of ['saved_page','resume_at','related','checked_reads','incomplete_reason','saved_transactions','saved_receipts','inspecting_exchanges'])
      ROWS[d+'.'+field+'#optional']=COMPOSITE
    for (const field of ['checked_reads','resume_at','saved_transactions','saved_receipts']) count(d+'.'+field)
    ROWS[d+'.saved_page#nullable']=COMPOSITE
    matching(d+'.saved_page',/^p1\.[1-9][0-9]{0,5}\.[a-f0-9]{64}$/,'p1.1.'+SHA,'p1.0.'+SHA)
    options(d+'.incomplete_reason',['timeout','busy','rate_limit','payment_required','incomplete'])
    ROWS[d+'.inspecting_exchanges#boolean']=TYPE
    const related=d+'.related', contact=related+'.links[]', extra=related+'.extra_receipts[]'
    for(const path of [related,contact,extra]) ROWS[path+'#strict']=STRICT
    for(const field of ['wallets','total_links','total_extra_receipts','links_without_receipts',
        'exchange_links','checked_wallets','unchecked_wallets','omitted_wallets','missing_directions',
        'clipped_directions','receipt_days_missing','receipt_days_omitted','incomplete_sweeps','conflicts']) count(related+'.'+field)
    ROWS[related+'.inspection_requested#boolean']=TYPE
    const follow=related+'.shared_follow_up'
    ROWS[follow+'#optional']=COMPOSITE
    ROWS[follow+'#array']=COMPOSITE
    ROWS[follow+'[]#strict']=STRICT
    wallet(follow+'[].wallet')
    count(follow+'[].recipients')
    matching(follow+'[].day',/^\d{4}-\d{2}-\d{2}$/,'2025-01-01','2025-1-1')
    ROWS[follow+'[].basis#literal']=value('largest_native_recipient','other')
    ROWS[follow+'[].source_attribution#literal']=value('unknown','known')
    options(follow+'[].outcome',['deposit','no_deposit','no_unique_recipient','incomplete'])
    for (const field of ['other_asset_proofs','other_asset_facts','sweep_receipts']) {
      ROWS[contact+'.'+field+'#optional']=COMPOSITE
      ROWS[contact+'.'+field+'#array']=COMPOSITE
      text(contact+'.'+field+'[]')
    }
    ROWS[contact+'.sweep_receipts#max_length']=value(['first','last'],['first','middle','last'])
    for(const field of ['links','extra_receipts']) ROWS[related+'.'+field+'#array']=COMPOSITE
    for(const field of ['first_seen_timestamp','last_seen_timestamp','receipts','tx_count','sweep_count']) count(contact+'.'+field)
    for(const field of ['tx_count','sweep_count']) ROWS[contact+'.'+field+'#optional']=COMPOSITE
    options(contact+'.basis',['flow','transfer','sweep'])
    for(const side of ['from','to']) {
      wallet(contact+'.'+side+'_address')
      const service=contact+'.'+side+'_service'
      ROWS[service+'#optional']=COMPOSITE
      options(service,['reputable_validator','reputable_subnet','mixer','bridge','service','shared_activity'])
      const mark=contact+'.'+side+'_exchange'
      ROWS[mark+'#optional']=COMPOSITE
      ROWS[mark+'#strict']=STRICT
      options(mark+'.role',['exchange','deposit','hot_wallet','cold_wallet','withdrawal'])
      ROWS[mark+'.name#optional']=COMPOSITE
      text(mark+'.name')
      ROWS[mark+'.name#max_length']=value('a'.repeat(100),'a'.repeat(101))
    }
    // A contact receipt uses the same evidence fields as a payment, with no shares or path.
    for(const field of ['tx_id','event_index','edge_index','from_address','to_address','block_height',
        'block_timestamp','tx_position','evm_tx_hash','block_hash','network','movement_kind','asset',
        'asset_contract','decimals','raw_units','raw_amount','amount','proof']) {
      for(const path of Object.keys(ROWS).filter(k=>k.startsWith(r+'.'+field+'#') || k.startsWith(r+'.'+field+'|'))) {
        const to=extra+path.slice(r.length)
        ROWS[to]=ROWS[path]
        if(PINS[path]) PINS[to]=PINS[path]
      }
    }
  } else {
    wallet(d+'.address')
    options(d+'.state',['ready','updating','unavailable'])
    for(const path of ['scam_kind','band','trail_id','path_address','way']) text(r+'.'+path)
    for(const path of ['link_two_way','possible_victim']) ROWS[r+'.'+path+'#boolean']=TYPE
    for(const path of [r+'.steps',r+'.link_payments',d+'.contacts_checked',d+'.contacts_omitted',d+'.contacts_flagged',d+'.contacts_undated']) count(path)
    for(const path of ['profile','evidence_revision','contacts_checked','contacts_omitted','contacts_flagged','contacts_undated','senders_read']) ROWS[d+'.'+path+'#nullable']=COMPOSITE
    for(const path of ['profile','evidence_revision']) matching(d+'.'+path,/^[a-f0-9]{64}$/,SHA,'A'.repeat(64))
    ROWS[r+'.score#number']=TYPE
    ROWS[d+'.senders_read#boolean']=TYPE
    ROWS[d+'.contact_limits#array']=COMPOSITE
    ROWS[d+'.contact_limits[]#string']=TYPE
    ROWS[r+'.score#min']=value(0,-0.01)
    ROWS[r+'.score#max']=value(1,1.01)
  }
}

/** One value of each type, and one of another type: the second must be refused. */
const TYPE_SAMPLES: Record<string, readonly [unknown, unknown]> = {
  string: ['x', 1],
  number: [1, '1'],
  boolean: [true, 'true'],
}

function testExists(named: string): boolean {
  const [file, title] = named.split(': ', 2) as [string, string]
  return existsSync(join(root, file)) && readFileSync(join(root, file), 'utf8').includes(title)
}

function hasUnrecognizedKey(node: z.ZodType): boolean {
  const parsed = node.safeParse({ stray_key_of_the_test: 1 })
  return !parsed.success && parsed.error.issues.some((issue) => issue.code === 'unrecognized_keys')
}

/** Proves one rule from both sides; returns why it fails, or null. */
function prove(rule: Rule, row: Row): string | null {
  const ok = (input: unknown): boolean => rule.node.safeParse(input).success
  switch (row.kind) {
    case 'type': {
      const samples = TYPE_SAMPLES[rule.kind]
      if (!samples) return `a type row on a ${rule.kind} rule`
      // A bound on the same node may refuse the plain sample: the bound's own row proves the inside.
      return !ok(samples[1]) ? null : 'the type takes another type'
    }
    case 'value':
      if (row.tolerant !== rule.tolerant) return `tolerant ${String(rule.tolerant)}, row says ${String(row.tolerant)}`
      if (rule.kind === 'literal') {
        const values = (rule.node as unknown as { _zod: { def: { values: unknown[] } } })._zod.def.values
        if (values.length !== 1 || values[0] !== row.inside) return `the literal holds ${JSON.stringify(values)}`
      }
      return ok(row.inside) && !ok(row.outside) ? null : 'the value just outside passes, or the one inside fails'
    case 'strict':
      return rule.kind === 'strict' && hasUnrecognizedKey(rule.node) ? null : 'a stray key passes'
    case 'open':
      if (rule.tolerant !== row.tolerant) return `marked ${String(rule.tolerant)}, row says ${row.tolerant}`
      if (!testExists(row.tolerant)) return `no test ${row.tolerant}`
      if (rule.kind === 'loose') return hasUnrecognizedKey(rule.node) ? 'a loose object refuses a stray key' : null
      return ok({ any: [1] }) && ok(null) ? null : 'an open part refuses a value'
    case 'refine':
      return rule.kind === 'refine' && ok(row.accept) && !ok(row.refuse) ? null : 'the refinement does not hold both sides'
    case 'branches': {
      const options = rule.options ?? []
      if (options.length !== row.samples.length) return `${options.length} branches, ${row.samples.length} samples`
      const miss = row.samples.findIndex((sample, index) => !ok(sample) || !options[index]!.safeParse(sample).success)
      return miss < 0 ? null : `branch ${miss} is not reached by its sample`
    }
    case 'composite':
      switch (rule.kind) {
        case 'nullable':
          return ok(null) ? null : 'null is refused'
        case 'optional':
          return ok(undefined) ? null : 'a missing value is refused'
        case 'array':
          return !ok('not a list') ? null : 'a text passes as a list'
        case 'record':
          return ok({}) && !ok(['x']) ? null : 'a list passes as a record'
        default:
          return `a composite row on a ${rule.kind} rule`
      }
  }
}

describe('every rule of the result schemas has a row, and each row proves its rule', () => {
  const rules = schemaRules()

  it('knows the kind of every node and check of every schema', () => {
    const notKnown = rules.filter((rule) => rule.kind === 'not_known').map((rule) => `${rule.id}: ${rule.what ?? ''}`)
    const counts = Object.fromEntries(RULE_KINDS.map((kind) => [kind, rules.filter((rule) => rule.kind === kind).length]))
    const rowCount = Object.entries(ROWS).length
    const summary = `schema_rules=${rules.length} rows=${rowCount} kinds=${JSON.stringify(counts)}`
    console.log(summary)
    expect(notKnown).toEqual([])
  })

  it('marks every open part in the source, and no closed part', () => {
    const unmarked = rules.filter((rule) => (rule.kind === 'loose' || rule.kind === 'unknown') && rule.tolerant === undefined)
    expect(unmarked.map((rule) => rule.id)).toEqual([])
    const marks = rules.filter((rule) => rule.tolerant !== undefined).map((rule) => rule.id)
    const rowsWithMark = Object.entries(ROWS)
      .filter(([, row]) => (row.kind === 'open' || row.kind === 'value') && 'tolerant' in row && row.tolerant !== undefined)
      .map(([id]) => id)
    expect(marks.sort()).toEqual(rowsWithMark.sort())
    expect(tolerantOf(z.string())).toBeUndefined()
  })

  it('has one row per rule, and no row for a rule the schemas do not hold', () => {
    const ids = rules.map((rule) => rule.id)
    expect(ids.filter((id) => !(id in ROWS))).toEqual([])
    expect(Object.keys(ROWS).filter((id) => !ids.includes(id))).toEqual([])
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('pins the whole list of every closed list and the source of every pattern', () => {
    const pinned = rules.filter((rule) => rule.kind === 'enum' || rule.kind === 'pattern')
    expect(pinned.map((rule) => rule.id).sort()).toEqual(Object.keys(PINS).sort())
    const moved = pinned.filter((rule) => JSON.stringify(heldNow(rule)) !== JSON.stringify(PINS[rule.id]))
    expect(moved.map((rule) => `${rule.id}: ${JSON.stringify(heldNow(rule))}`)).toEqual([])
  })

  it('proves every rule from both sides', () => {
    const failed = rules.flatMap((rule) => {
      const row = ROWS[rule.id]
      if (row === undefined) return []
      const why = prove(rule, row)
      return why === null ? [] : [`${rule.id}: ${why}`]
    })
    expect(failed).toEqual([])
  })
})

describe('each judgement tool judges its own subjects on its own scale, and refuses every other', () => {
  // Written out here, not read from tools.ts: a tool rule widened in the source fails below.
  const JUDGES: Record<string, { subjects: readonly string[]; scale: 'risk' | 'exchange_role' | null }> = {
    aml_address_risk: { subjects: ['address'], scale: 'risk' },
    aml_evm_token_risk: { subjects: ['token'], scale: 'risk' },
    aml_transaction_risk: { subjects: ['transaction'], scale: 'risk' },
    aml_exchange_deposit_check: { subjects: ['address'], scale: 'exchange_role' },
    aml_evm_deployer_screen: { subjects: ['token', 'deployer'], scale: null },
  }
  const KINDS = ['address', 'token', 'transaction', 'deployer'] as const
  const WORDS = {
    risk: { scale: 'risk', value: 'low', set_by: 'rules' },
    exchange_role: { scale: 'exchange_role', value: 'deposit', set_by: 'mark' },
  } as const

  it.each(Object.entries(JUDGES))('%s', (tool, { subjects, scale }) => {
    const judged = INVESTIGATION_TOOLS.find((name) => name === tool)!
    const reply = sampleReply(judged)
    const body = reply.body as Record<string, unknown>
    const own = (subject: string, word: unknown): boolean =>
      TOOL_RESULT_SCHEMAS[judged].safeParse({ ...reply, body: { ...body, subject: { kind: subject, id: '0x1' }, word } }).success
    const ownWord = scale === null ? null : WORDS[scale]
    for (const kind of KINDS) expect(own(kind, ownWord), `${tool} subject ${kind}`).toBe(subjects.includes(kind))
    for (const [name, word] of Object.entries(WORDS)) expect(own(subjects[0]!, word), `${tool} scale ${name}`).toBe(name === scale)
    expect(own(subjects[0]!, null)).toBe(true)
  })
})

// Zod shares the assessment nodes across parties, pools and roles. Walk every
// path, then check each distinct rule once. The JSON contract independently
// pins the paths, field names, patterns, required keys, limits and closed lists.
const riskTools = ['aml_address_risk', 'aml_transaction_risk', 'aml_evm_token_risk'] as const
// The next-tool enum also includes the two Bittensor payment tools.
const riskContract = '688777fdcac216d8c6bfbcad601c7cad5eb906ba01bf6f45138395752cb7e35a'

function minimal(node: z.ZodType): unknown {
  if (node instanceof z.ZodNullable) return null
  if (node instanceof z.ZodOptional) return undefined
  if (node instanceof z.ZodObject)
    return Object.fromEntries(Object.entries(node.shape).map(([k, v]) => [k, minimal(v as z.ZodType)]))
  if (node instanceof z.ZodUnion) return minimal(node.options[0] as z.ZodType)
  if (node instanceof z.ZodLiteral) return node.value
  if (node instanceof z.ZodEnum) return node.options[0]
  if (node instanceof z.ZodArray) return node.safeParse([]).success ? [] : [minimal(node.element as z.ZodType)]
  if (node instanceof z.ZodBoolean) return false
  if (node instanceof z.iso.ZodISODate) return '2026-02-28'
  if (node instanceof z.ZodString || node instanceof z.ZodNumber) {
    for (const x of ['x', SHA, '2026-02-28', 0, 1]) if (node.safeParse(x).success) return x
  }
  throw new Error('No passing example for ' + node.type)
}

function riskBounds(rule: Rule): Row {
  const { node, id, kind } = rule
  switch (kind) {
    case 'string':
      if (node instanceof z.iso.ZodISODate) return value('2024-02-29', '2026-02-29')
      return value(minimal(node), 1)
    case 'number':
      if (node instanceof z.ZodNumber && node.isInt) return value(1, 0.5)
      return value(minimal(node), '1')
    case 'boolean': return TYPE
    case 'strict': return STRICT
    case 'optional':
    case 'nullable':
    case 'array': return COMPOSITE
    case 'null': return value(null, false)
    case 'pattern': return value(SHA, 'g'.repeat(64))
    case 'literal':
    case 'enum': return value(minimal(node), 'unrecognized')
    case 'union': return { kind: 'branches', samples: rule.options!.map(minimal) }
    case 'min': {
      const bound = id.endsWith('.partners[].tokens_worth_usd#min') || id.endsWith('.risky_senders[].tokens_worth_usd#min') ? 1 : 0
      return value(bound, bound - 1)
    }
    case 'max': return value(1, 1.01)
    case 'length': return value([SHA, 'b'.repeat(64)], [SHA])
    case 'min_length': return node instanceof z.ZodArray ? value([SHA], []) : value('x', '')
    case 'max_length': {
      const size = id.includes('.gas_wallets#') ? 3 : id.includes('.nodes#') ? 60 : 0
      const member = size ? minimal((node as z.ZodArray).element as z.ZodType) : {}
      const allowed = Array(size).fill(member)
      return value(allowed, [...allowed, member])
    }
    default: throw new Error('Unproven risk rule ' + id)
  }
}

it('checks every version 3 and dual-version risk boundary, including branches and envelope agreement', async () => {
  expect(createHash('sha256').update(riskSchemaText()).digest('hex')).toBe(riskContract)
  const { riskSample: { key, network, address, source } } = await import('./helpers/risk-view.js')
  const { handleAmlAddressRisk } = await import('../src/mcp/address-risk.js')
  const { handleAmlTransactionRisk } = await import('../src/mcp/transaction-risk.js')
  const { handleAmlTokenRisk } = await import('../src/mcp/token-risk.js')
  const common = namedSchemas()
  const roots = new Map<z.ZodType, string>()
  const envelopes = new Map<z.ZodType, Row>()
  for (const tool of riskTools) {
    const prior = V2_RESULT_SCHEMAS[tool]
    const current = riskSchema(tool)
    const both = TOOL_RESULT_SCHEMAS[tool]
    const handle = { aml_address_risk: handleAmlAddressRisk, aml_transaction_risk: handleAmlTransactionRisk,
      aml_evm_token_risk: handleAmlTokenRisk }[tool]
    const args = { network, result_version: 3, ...(tool === 'aml_transaction_risk' ? { tx_hash: '0x' + key } : { address }) }
    const { structuredContent } = await handle(args, source() as Parameters<typeof handleAmlAddressRisk>[1] &
      Parameters<typeof handleAmlTransactionRisk>[1] & Parameters<typeof handleAmlTokenRisk>[1])
    const reply = current.parse(structuredContent)
    expect(both.safeParse(sampleReply(tool)).success).toBe(true)
    expect(both.safeParse({ ...reply, schema: 'chain-insights.result.v2' }).success).toBe(false)
    common.set(prior.shape.body, 'prior.' + tool)
    for (const [prefix, schema] of [['current', current], ['both', both]] as const) {
      roots.set(schema, prefix + '.' + tool)
      envelopes.set(schema, refine(reply, { ...reply, found: false }))
    }
  }
  const receiptRows = schemaRules(new Map([...common, ...roots]), roots)
  expect(receiptRows.some(r => r.kind === 'length' && r.id.endsWith('.receipts#length'))).toBe(true)
  const seen = new Map<z.ZodType, Set<string>>()
  const failures: string[] = []
  for (const rule of receiptRows) {
    const { node, kind, id } = rule
    const checked = seen.get(node) ?? new Set<string>()
    if (checked.has(kind)) continue
    checked.add(kind)
    seen.set(node, checked)
    if (kind === 'never') {
      if ([null, undefined, {}, 0, ''].some(x => node.safeParse(x).success)) failures.push(id)
      continue
    }
    const row = kind === 'refine' ? envelopes.get(node) : riskBounds(rule)
    const why = row ? prove(rule, row) : 'no refinement case'
    if (why) failures.push(id + ' ' + why)
  }
  expect(failures).toEqual([])
})
