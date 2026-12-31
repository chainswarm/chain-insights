#!/usr/bin/env node
// Records the raw replies of the 26 investigation tools, the proof set of the
// result.v2 schemas.
//
//   npm run build
//   node scripts/record-result-fixtures.mjs                    record what is missing
//   node scripts/record-result-fixtures.mjs --only a,b         record these tools only
//   node scripts/record-result-fixtures.mjs --rejected <dir>   also keep refused replies in <dir>
//   node scripts/record-result-fixtures.mjs --check            judge what is recorded, write nothing
//
// It starts the built proxy (bin/mcp-proxy.cjs) over stdio, pointed at the
// staging graph endpoint that a `next` build reads, and calls each tool with
// the fixed public arguments of RECORD_PLAN. Every call reads only: no
// account tool, no write.
//
// A reply is kept for a case only when its CONTENT is that case
// (src/mcp/result/raw-outcome.ts): `found` holds a found subject, `not_found`
// a not-found, `empty` an empty result, `refusal` the tool's own refusal of
// the arguments. A rate limit, a timeout, a dead endpoint or any cause that is
// not the call's own is never written. The script waits PAUSE_MS between
// calls; on a rate limit it waits what the server asks (or a back-off) and
// tries again, at most MAX_ATTEMPTS times, then leaves the case unrecorded. A
// refusal for money (the free allowance spent) stops the whole run.
//
// Each reply is written as it came, the whole MCP tool result, to
//
//   tests/fixtures/result-v2/raw/<tool>/<case>.<network>.json
//
// beside tool-arguments.json, the arguments each tool declares (tools/list).
// A case a tool cannot have is written `<case>.n-a.json` with a reason the
// check verifies against those declared arguments (N_A_REASONS).
//
// `--check` reads every file, judges its content, and prints one line per
// tool and `tools=26 incomplete=<n>`; it exits 1 while any tool is incomplete.
// The run spends units of the Chain Insights Graph access it runs with: run
// it with a home folder that holds no wallet and no access key, so only the
// free allowance is used.

import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

export const RAW_DIR = join('tests', 'fixtures', 'result-v2', 'raw')
export const ARGUMENTS_FILE = 'tool-arguments.json'
export const STAGING_ENDPOINT = 'https://mcp-staging.chain-insights.ai/'

export const PAUSE_MS = 8_000
export const MAX_ATTEMPTS = 4
export const BACKOFF_MS = 15_000
/** The longest wait the script holds for one retry. */
export const MAX_WAIT_MS = 120_000
/** Causes worth one more try: the server limited, was slow, or did not answer. */
export const RETRY_CODES = new Set(['rate_limited', 'timeout', 'graph_unreachable', 'upstream_failed'])
/** Causes that end the run: the free allowance is spent, or the run would pay. */
export const STOP_CODES = new Set(['payment_required', 'free_tier_spent', 'payment_failed'])

export const TOOLS = [
  'graph_query', 'graph_query_batch',
  'meta_schema', 'meta_rules', 'meta_help', 'meta_network_capabilities', 'meta_session_context',
  'meta_evm_dex_lookup', 'meta_exchange_lookup', 'meta_evm_token_lookup',
  'aml_address_risk', 'aml_evm_token_risk', 'aml_transaction_risk', 'aml_exchange_deposit_check', 'aml_evm_deployer_screen',
  'trade_evm_volume_origin', 'trade_smart_flow', 'trade_token_smart_money', 'trade_wallet_record',
  'trade_bittensor_subnet_activity', 'trade_bittensor_wallet_trades', 'aml_money_trail', 'aml_exposure', 'aml_top_counterparties', 'aml_bridge_top_wallets',
  'dex_evm_decode_transaction',
]

/** The four shapes every tool is recorded in, or written n/a with a verified reason. */
export const CASE_KINDS = ['found', 'not_found', 'empty', 'refusal']
export const SUBNET_SECTION_KINDS = ['section_summary', 'section_wallets', 'section_trades', 'section_sandwiches']
export const NO_COLUMNS_KIND = 'no_columns'
/**
 * The tool's own refusal, as against the SDK's input check of the declared
 * arguments. Every tool needs one, kept in a `refusal` or a `refusal_own` file,
 * or an n/a that holds.
 */
export const OWN_REFUSAL_KIND = 'refusal_own'

/** The arguments that name a subject a reply can miss. */
export const SUBJECT_ARGUMENTS = ['address', 'token', 'wallet', 'tx_hash', 'name', 'symbol', 'subnet', 'endpoint', 'deployer']
/** The words an argument that picks a section of the subnet read would hold. */
const SECTION_WORDS = /section|part|include|summary|wallets|trades|sandwich/i

/**
 * The reasons an n/a may give, each checked against the tool's declared
 * arguments (tool-arguments.json), and the cases each reason may stand for.
 */
export const N_A_REASONS = {
  no_arguments: {
    kinds: ['not_found', 'empty', OWN_REFUSAL_KIND],
    text: 'the tool declares no argument: every call is the same call, so no call can miss a subject, ask for less, or be refused by the tool itself',
    holds: (declared) => declared.properties.length === 0,
  },
  no_subject_argument: {
    kinds: ['not_found'],
    text: 'the tool declares no argument that names a subject, so no reply can miss one',
    holds: (declared) => !declared.properties.some((name) => SUBJECT_ARGUMENTS.includes(name)),
  },
  no_section_argument: {
    kinds: SUBNET_SECTION_KINDS,
    text: 'the tool declares no argument that picks a section: every call asks all four',
    holds: (declared) => !declared.properties.some((name) => SECTION_WORDS.test(name)),
  },
}

// Public values: each stands in the repository's public docs or fixtures.
const EVM = 'robinhood'
const TAO = 'bittensor'
const KNOWN_ADDRESS = '0x04911a118f11c75667e4d0dfb8e640af5a353550'
const DEPOSIT_ADDRESS = '0x4741be4f260d39f27c6b5ba53d43bdb8c3a93f7b'
const KNOWN_TOKEN = '0x0cf82166c2ca93ef16ed87e3239945953d71b789'
// USDG, a traded stable token (docs/).
const TRADED_TOKEN = '0x5fc5360d0400a0fd4f2af552add042d716f1d168'
// A day the staging graph holds trades for, and the end of that day in epoch milliseconds.
const TRADED_DAY = '2026-12-05'
const TRADED_DAY_END = 1_796_515_200_000
// A token the smart wallets traded on TRADED_DAY (trade_smart_flow/found.robinhood.json).
const SMART_TOKEN = '0x9be12387d3c532df81b7a710ff32dff8cb7a7777'
const KNOWN_TRANSFER_TX = '0x350065e1a55d7272de562706fdea5f48ae83cf10e468e56b2209f8cfbaaf1901'
const KNOWN_COLDKEY = '5C9y6fnLPSzBeh1Np7f4DnGen42xV29nL9qZTDuwpVC4iTEE'
// A coldkey that traded on the subnets on 22 and 23 December 2026, and the end of the window in
// epoch milliseconds: 23:00 UTC on 23 December (trade_bittensor_wallet_trades/found.bittensor.json).
const TRADER_COLDKEY = '5EkS5kbiY3sq9vXzu9A96Nq1pLC7okA6eC17C3ajpLp6cRzo'
const TRADER_DAYS_END = 1_798_066_800_000
// A well-known development key (Bob): a valid coldkey with no trading record on the day of
// recording. The first development key (Alice) has traded: it holds two round trips.
// Check that this one's record is still empty before recording again.
const QUIET_COLDKEY = '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty'
// Made up, so that nothing on the chain holds them.
const UNUSED_ADDRESS = `0x${'5eed'.repeat(10)}`
const UNUSED_TX = `0x${'ab'.repeat(32)}`
// Mined transactions of the public eval cases (plugin/evals) and of the deployer screen fixture
// (tests/fixtures/deployer-screen-graph.json), tried in turn for a decode that moves nothing.
const EMPTY_TX_TRIES = [
  '0x45bc4c937e1af56bd01968443430968e0b296fbc0e717dd06e9e49f0758854d8',
  '0x13ddda52775dde9ff1479ed02c891068d4cb4c0d4a3ae966ee09d897c4dad904',
  '0x40bad2e94e5b0f906b7ebda876f58dcae58116cfaa243eee0f68f7b1f9700426',
  '0x97f555661706efb480b83b904bb3872023889f5e5e3d68a0460901b8a22b6070',
  '0x3279adac6d07baa91e240b5b04d99f26ae61ae5d818c1d30219b977a4e93ecb2',
]
const BAD_ADDRESS = '0x12'
const HEAD_QUERY = 'USE chain MATCH (h:Head) RETURN h.behind_money, h.behind_dex, h.behind_transfers'
const nodeQuery = (address) => `USE topology MATCH (a:Address {address: '${address}'}) RETURN a.address AS address, labels(a) AS roles LIMIT 1`
const EMPTY_QUERY = `USE topology MATCH (a:Address {address: '${UNUSED_ADDRESS}'})-[f:FLOWED_TO]->(b:Address) RETURN b.address AS address LIMIT 5`

const call = (kind, network, args, extra = {}) => ({ kind, network, args, ...extra })
const na = (kind, because) => ({ kind, n_a: because })
/** A case no call can make today, with why: the check lists it as missing. */
const none = (kind, why) => ({ kind, none: why })

const NO_FOUND_FLAG = 'the reply holds no found flag: an unknown subject gives the same empty rows as a quiet window'
const JUDGED_ALWAYS = 'a found subject is always judged, and a missing one is not_found: no reply is empty'

/**
 * The calls per tool. `networks` lists every network the tool serves: the
 * check asks for one kept reply on each.
 */
export const RECORD_PLAN = {
  graph_query: {
    networks: [EVM, TAO],
    cases: [
      call('found', EVM, { network: EVM, query: nodeQuery(KNOWN_ADDRESS) }),
      call('found', TAO, { network: TAO, query: nodeQuery(KNOWN_COLDKEY) }),
      na('not_found', 'no_subject_argument'),
      call('empty', EVM, { network: EVM, query: EMPTY_QUERY }),
      call('refusal', EVM, { network: EVM, query: 'MATCH (a) RETURN a' }),
      call(NO_COLUMNS_KIND, EVM, { network: EVM, query: HEAD_QUERY }),
    ],
  },
  graph_query_batch: {
    networks: [EVM, TAO],
    cases: [
      call('found', EVM, { network: EVM, queries: [{ id: 'head', query: HEAD_QUERY }, { id: 'node', query: nodeQuery(KNOWN_ADDRESS) }] }),
      call('found', TAO, { network: TAO, queries: [{ id: 'node', query: nodeQuery(KNOWN_COLDKEY) }] }),
      na('not_found', 'no_subject_argument'),
      call('empty', EVM, { network: EVM, queries: [{ id: 'flows', query: EMPTY_QUERY }] }),
      call('refusal', EVM, { network: EVM, queries: [{ id: 'bad', query: 'MATCH (a) RETURN a' }] }),
    ],
  },
  meta_schema: {
    networks: [EVM, TAO],
    cases: [
      call('found', EVM, { network: EVM }),
      call('found', TAO, { network: TAO }),
      na('not_found', 'no_subject_argument'),
      // An empty schema exists only as a failed read: the tool then writes what it could not read in
      // `notes` and returns the document with every list empty (recorded once, on 2026-12-19, under a
      // rate limit). A network the server does not serve is refused network_not_served.
      none('empty', 'a served network always has labels; an all-empty document is a read that failed, and an unserved network is refused'),
      call('refusal', EVM, { network: EVM, refresh: 'yes' }),
      call(OWN_REFUSAL_KIND, null, { network: 'Not A Network!' }),
    ],
  },
  meta_rules: {
    networks: [],
    cases: [call('found', null, {}), na('not_found', 'no_arguments'), na('empty', 'no_arguments'), call('refusal', null, { stray: 1 }), na(OWN_REFUSAL_KIND, 'no_arguments')],
  },
  meta_help: {
    networks: [],
    cases: [call('found', null, {}), na('not_found', 'no_arguments'), na('empty', 'no_arguments'), call('refusal', null, { stray: 1 }), na(OWN_REFUSAL_KIND, 'no_arguments')],
  },
  meta_network_capabilities: {
    networks: [],
    cases: [call('found', null, {}), na('not_found', 'no_arguments'), na('empty', 'no_arguments'), call('refusal', null, { stray: 1 }), na(OWN_REFUSAL_KIND, 'no_arguments')],
  },
  meta_session_context: {
    networks: [],
    cases: [
      call('found', null, { question: 'What does this address do?' }),
      na('not_found', 'no_subject_argument'),
      none('empty', 'the reply is the state of the settings: it holds no list that could be empty'),
      call('refusal', null, { question: 'q'.repeat(2001) }),
      // Neither a question nor a why: the tool refuses before it reads a setting, and sends nothing.
      call(OWN_REFUSAL_KIND, null, {}),
    ],
  },
  meta_evm_dex_lookup: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM, name: 'aero' }),
      call('not_found', EVM, { network: EVM, name: 'no such exchange name' }),
      none('empty', 'a lookup matches or does not: an empty list is the not_found reply'),
      call('refusal', EVM, { network: EVM, address: BAD_ADDRESS }),
    ],
  },
  meta_exchange_lookup: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM, name: 'bitunix' }),
      call('not_found', EVM, { network: EVM, name: 'no such exchange name' }),
      none('empty', 'a lookup matches or does not: an empty list is the not_found reply'),
      call('refusal', EVM, { network: EVM, address: BAD_ADDRESS }),
    ],
  },
  meta_evm_token_lookup: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM, symbol: 'USDC' }),
      call('not_found', EVM, { network: EVM, symbol: 'ZZQQXX' }),
      call('empty', EVM, { network: EVM, symbol: 'USDC', offset: 100000 }),
      call('refusal', EVM, { network: EVM, symbol: 'USDC', offset: -1 }),
      // A double quote in a symbol: refused before any read.
      call(OWN_REFUSAL_KIND, EVM, { network: EVM, symbol: 'US"DC' }),
    ],
  },
  aml_address_risk: {
    networks: [EVM, TAO],
    cases: [
      call('found', EVM, { network: EVM, address: KNOWN_ADDRESS }),
      call('found', TAO, { network: TAO, address: KNOWN_COLDKEY }),
      call('not_found', EVM, { network: EVM, address: UNUSED_ADDRESS }),
      none('empty', JUDGED_ALWAYS),
      call('refusal', EVM, { network: EVM, address: BAD_ADDRESS }),
    ],
  },
  aml_evm_token_risk: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM, address: KNOWN_TOKEN }),
      call('not_found', EVM, { network: EVM, address: UNUSED_ADDRESS }),
      none('empty', JUDGED_ALWAYS),
      call('refusal', EVM, { network: EVM, address: BAD_ADDRESS }),
    ],
  },
  aml_transaction_risk: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM, tx_hash: KNOWN_TRANSFER_TX }),
      call('not_found', EVM, { network: EVM, tx_hash: UNUSED_TX }),
      none('empty', JUDGED_ALWAYS),
      call('refusal', EVM, { network: EVM, tx_hash: '0x12' }),
    ],
  },
  aml_exchange_deposit_check: {
    networks: [EVM, TAO],
    cases: [
      call('found', EVM, { network: EVM, address: DEPOSIT_ADDRESS }),
      call('found', TAO, { network: TAO, address: KNOWN_COLDKEY }),
      call('not_found', EVM, { network: EVM, address: UNUSED_ADDRESS }),
      none('empty', JUDGED_ALWAYS),
      call('refusal', EVM, { network: EVM, address: BAD_ADDRESS }),
    ],
  },
  aml_evm_deployer_screen: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM, address: KNOWN_TOKEN }),
      call('not_found', EVM, { network: EVM, address: UNUSED_ADDRESS }),
      none('empty', JUDGED_ALWAYS),
      call('refusal', EVM, { network: EVM, address: BAD_ADDRESS }),
    ],
  },
  trade_evm_volume_origin: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM, token: TRADED_TOKEN, as_of: TRADED_DAY }),
      call('not_found', EVM, { network: EVM, token: 'ZZQQXX' }),
      call('empty', EVM, { network: EVM, token: UNUSED_ADDRESS }),
      call('refusal', EVM, { network: EVM, token: BAD_ADDRESS }),
    ],
  },
  trade_smart_flow: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM, day: TRADED_DAY }),
      na('not_found', 'no_subject_argument'),
      call('empty', EVM, { network: EVM, day: '2026-05-01' }),
      call('refusal', EVM, { network: EVM, day: 'yesterday' }),
    ],
  },
  trade_token_smart_money: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM, token: SMART_TOKEN }),
      none('not_found', NO_FOUND_FLAG),
      call('empty', EVM, { network: EVM, token: UNUSED_ADDRESS }),
      call('refusal', EVM, { network: EVM, token: BAD_ADDRESS }),
    ],
  },
  // Offered on bittensor only: its record is read by coldkey, in TAO first.
  trade_wallet_record: {
    networks: [TAO],
    cases: [
      call('found', TAO, { network: TAO, wallet: TRADER_COLDKEY }),
      none('not_found', NO_FOUND_FLAG),
      call('empty', TAO, { network: TAO, wallet: QUIET_COLDKEY }),
      // Another network: the schema's own input error, before any read.
      call('refusal', TAO, { network: EVM, wallet: TRADER_COLDKEY }),
      // A key one character short: refused by the tool before any read.
      call(OWN_REFUSAL_KIND, TAO, { network: TAO, wallet: TRADER_COLDKEY.slice(0, 47) }),
    ],
  },
  trade_bittensor_subnet_activity: {
    networks: [TAO],
    cases: [
      call('found', TAO, { network: TAO, subnet: 'SN90', hours: 168, end_timestamp: TRADED_DAY_END }),
      call('not_found', TAO, { network: TAO, subnet: 'no such subnet name' }),
      call('empty', TAO, { network: TAO, subnet: 'SN90', hours: 1, end_timestamp: 1_746_057_600_000 }),
      call('refusal', TAO, { network: TAO, subnet: 'SN90', hours: 1000 }),
      // A subnet number past 65535: refused before any read.
      call(OWN_REFUSAL_KIND, TAO, { network: TAO, subnet: 'SN70000' }),
      ...SUBNET_SECTION_KINDS.map((kind) => na(kind, 'no_section_argument')),
    ],
  },
  trade_bittensor_wallet_trades: {
    networks: [TAO],
    cases: [
      call('found', TAO, { network: TAO, coldkey: TRADER_COLDKEY, hours: 48, end_timestamp: TRADER_DAYS_END }),
      none('not_found', NO_FOUND_FLAG),
      call('empty', TAO, { network: TAO, coldkey: KNOWN_COLDKEY, hours: 1, end_timestamp: 1_746_057_600_000 }),
      call('refusal', TAO, { network: TAO, coldkey: KNOWN_COLDKEY, hours: 1000 }),
      // A key one character short: refused before any read.
      call(OWN_REFUSAL_KIND, TAO, { network: TAO, coldkey: KNOWN_COLDKEY.slice(0, 47) }),
    ],
  },
  aml_money_trail: {
    networks: [TAO],
    cases: [
      call('found', TAO, {network:TAO,tx_hash:'5913583-11'}),
      none('not_found', 'A missing payment is an unavailable selection. No negative claim is returned.'),
      none('empty', 'A trace needs a selected receipt. Missing proof is a gap and cannot count as zero.'),
      call('refusal', TAO, {network:TAO,tx_hash:'12-1',event_index:1}),
    ],
  },
  aml_exposure: {
    networks: [TAO],
    cases: [
      none('found', 'A recorded path needs a public example from a version 3 path view.'),
      none('not_found', 'An unknown wallet does not establish an absence of paths.'),
      call('empty', TAO, {network:TAO,address:KNOWN_COLDKEY}),
      call('refusal', TAO, {network:TAO,address:'5'.repeat(48)}),
    ],
  },
  aml_top_counterparties: {
    networks: [EVM, TAO],
    cases: [
      call('found', EVM, { network: EVM, address: DEPOSIT_ADDRESS, side: 'senders', days: 30 }),
      call('found', TAO, { network: TAO, address: KNOWN_COLDKEY }),
      none('not_found', NO_FOUND_FLAG),
      call('empty', EVM, { network: EVM, address: UNUSED_ADDRESS }),
      call('refusal', EVM, { network: EVM, address: BAD_ADDRESS }),
    ],
  },
  aml_bridge_top_wallets: {
    networks: [EVM],
    cases: [
      call('found', EVM, { network: EVM, direction: 'arrivals' }),
      none('not_found', NO_FOUND_FLAG),
      call('empty', EVM, { network: EVM, direction: 'arrivals', endpoint: UNUSED_ADDRESS }),
      call('refusal', EVM, { network: EVM, direction: 'sideways' }),
    ],
  },
  dex_evm_decode_transaction: {
    networks: [EVM],
    cases: [
      // The tool sends dex_candidate_report (a write) only for a sale or curve-buy event of the
      // receipt (dex-transaction.ts `candidates`). The guard reads the transaction's source first,
      // decodes it with the tool's own decodeDexSource, and calls the tool only when that gives no
      // candidate and the case's movements: so no call of the recording can write.
      call('found', EVM, { network: EVM, tx_hash: KNOWN_TRANSFER_TX }, { guard: 'no_dex_report' }),
      none('not_found', 'the tool answers source_unavailable for a transaction it cannot read, whatever the cause: it has no not-found'),
      call('empty', EVM, { network: EVM, tx_hash: EMPTY_TX_TRIES[0] }, { guard: 'no_dex_report', tries: EMPTY_TX_TRIES }),
      call('refusal', EVM, { network: EVM, tx_hash: '0x12' }),
      // No tx_hash: the tool's own check refuses before any read.
      call(OWN_REFUSAL_KIND, EVM, { network: EVM }),
    ],
  },
}

/** The file name of one planned case; null for a case no call makes. */
export function fileNameOf(entry) {
  if ('none' in entry) return null
  return 'n_a' in entry ? `${entry.kind}.n-a.json` : `${entry.kind}.${entry.network ?? 'none'}.json`
}

/** One recorded file, read back from its name: kind, network, or n/a. */
export function entryOfFile(name) {
  const match = /^([a-z_]+)\.([a-z0-9-]+)\.json$/.exec(name)
  if (!match) return null
  const [, kind, where] = match
  if (where === 'n-a') return { kind, n_a: true }
  return { kind, network: where === 'none' ? null : where }
}

/**
 * Whether a file of `kind` holds a reply of that kind. `outcome` is the
 * verdict of rawOutcome; `noColumns` says the graph reply carries no
 * `columns`.
 */
export function keeps(kind, outcome, noColumns = false) {
  if (kind === NO_COLUMNS_KIND) return (outcome === 'found' || outcome === 'empty') && noColumns
  // A refusal file takes either refusal; a refusal_own file only the tool's own.
  if (kind === 'refusal') return outcome === 'refusal' || outcome === OWN_REFUSAL_KIND
  return outcome === kind
}

/** The name of a verdict as the check counts it: `refusal` (the SDK), `refusal_own`, `failed_<code>`, or the case. */
export function outcomeName(verdict) {
  if (verdict.case === 'failed') return `failed_${verdict.code}`
  if (verdict.case === 'refusal') return verdict.by === 'sdk' ? 'refusal' : OWN_REFUSAL_KIND
  return verdict.case
}

/** Whether an n/a file stands: a known reason, for a kind it covers, that holds on the declared arguments. */
export function naHolds(tool, kind, because, declaredArguments) {
  const reason = N_A_REASONS[because]
  const declared = declaredArguments?.[tool]
  return Boolean(reason && declared && reason.kinds.includes(kind) && reason.holds(declared))
}

/**
 * The coverage of one set of judged recordings against the plan. `recorded`
 * maps a tool to its entries: `{kind, network, outcome, noColumns}` for a
 * reply, `{kind, n_a: <because>}` for an n/a. Pure: it reads nothing.
 */
export function coverageOf(recorded, declaredArguments, plan = RECORD_PLAN, tools = TOOLS) {
  const lines = []
  const incomplete = []
  for (const tool of tools) {
    const entries = recorded[tool] ?? []
    const replies = entries.filter((entry) => !('n_a' in entry))
    const kept = replies.filter((entry) => keeps(entry.kind, entry.outcome, entry.noColumns))
    const wrong = replies.filter((entry) => !keeps(entry.kind, entry.outcome, entry.noColumns))
    const notApplicable = entries.filter((entry) => 'n_a' in entry)
    const naGood = notApplicable.filter((entry) => naHolds(tool, entry.kind, entry.n_a, declaredArguments))
    const naBad = notApplicable.filter((entry) => !naHolds(tool, entry.kind, entry.n_a, declaredArguments))
    const served = plan[tool]?.networks ?? []
    const networks = new Set(kept.map((entry) => entry.network).filter((network) => network))
    const count = (kind) => kept.filter((entry) => entry.kind === kind).length
    const ownRefusals = kept.filter((entry) => entry.outcome === OWN_REFUSAL_KIND).length
    const covered = (kind) =>
      (kind === OWN_REFUSAL_KIND ? ownRefusals > 0 : count(kind) > 0) || naGood.some((entry) => entry.kind === kind)
    const kinds = [
      ...CASE_KINDS,
      OWN_REFUSAL_KIND,
      ...(tool === 'trade_bittensor_subnet_activity' ? SUBNET_SECTION_KINDS : []),
      ...(tool === 'graph_query' ? [NO_COLUMNS_KIND] : []),
    ]
    const missing = [
      ...served.filter((network) => !networks.has(network)).map((network) => `network:${network}`),
      ...kinds.filter((kind) => !covered(kind)),
    ]
    const parts = [
      `networks=${networks.size}`,
      ...CASE_KINDS.map((kind) => `${kind}=${count(kind)}`),
      `${OWN_REFUSAL_KIND}=${ownRefusals}`,
      ...(tool === 'trade_bittensor_subnet_activity'
        ? [`sections=${SUBNET_SECTION_KINDS.filter((kind) => count(kind) > 0).length}`]
        : []),
      ...(tool === 'graph_query' ? [`${NO_COLUMNS_KIND}=${count(NO_COLUMNS_KIND)}`] : []),
      `n_a=${naGood.length}`,
    ]
    if (wrong.length > 0) parts.push(`wrong=${wrong.map((entry) => `${entry.kind}:${entry.outcome}`).join(',')}`)
    if (naBad.length > 0) parts.push(`n_a_unverified=${naBad.map((entry) => entry.kind).join(',')}`)
    if (missing.length > 0) parts.push(`missing=${missing.join(',')}`)
    if (missing.length > 0 || wrong.length > 0 || naBad.length > 0) incomplete.push(tool)
    lines.push(`${tool} ${parts.join(' ')}`)
  }
  lines.push(`tools=${tools.length} incomplete=${incomplete.length}`)
  return { lines, incomplete }
}

/** Loads the content reader of the TypeScript source, under tsx. */
export async function loadJudge() {
  const { register } = await import('tsx/esm/api')
  register()
  const { rawOutcome, lacksColumns } = await import(pathToFileURL(join(root, 'src', 'mcp', 'result', 'raw-outcome.ts')).href)
  const { decodeDexSource } = await import(pathToFileURL(join(root, 'src', 'mcp', 'dex-transaction.ts')).href)
  return { rawOutcome, lacksColumns, decodeDexSource }
}

/** Judges one recorded file: its entry with the outcome of its content. */
export function judgeFile(tool, name, body, judge) {
  const entry = entryOfFile(name)
  if (!entry) return null
  if (entry.n_a) return { kind: entry.kind, n_a: typeof body?.n_a?.because === 'string' ? body.n_a.because : '' }
  const verdict = judge.rawOutcome(tool, body?.reply)
  return {
    ...entry,
    outcome: outcomeName(verdict),
    noColumns: tool === 'graph_query' && judge.lacksColumns(body?.reply),
  }
}

/** Reads and judges the recorded files of every tool under `dir`. */
export function readRecorded(dir, judge) {
  const recorded = {}
  if (!existsSync(dir)) return recorded
  for (const tool of readdirSync(dir)) {
    const toolDir = join(dir, tool)
    if (tool === ARGUMENTS_FILE || !existsSync(toolDir) || !TOOLS.includes(tool)) continue
    recorded[tool] = readdirSync(toolDir)
      .sort()
      .map((name) => judgeFile(tool, name, JSON.parse(readFileSync(join(toolDir, name), 'utf8')), judge))
      .filter((entry) => entry !== null)
  }
  return recorded
}

export function readDeclaredArguments(dir) {
  const file = join(dir, ARGUMENTS_FILE)
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).tools : {}
}

/** The wait before the next try of a call that failed for `code`, or null for no next try. */
export function retryWaitMs(code, text, attempt) {
  if (!RETRY_CODES.has(code) || attempt >= MAX_ATTEMPTS) return null
  const seconds = /retry after (\d+) seconds?/i.exec(text)?.[1] ?? /Wait (\d+) seconds?/.exec(text)?.[1]
  const asked = seconds === undefined ? 0 : (Number(seconds) + 2) * 1000
  return Math.min(Math.max(asked, BACKOFF_MS * 2 ** (attempt - 1)), MAX_WAIT_MS)
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

function argumentValue(index) {
  return process.argv[index + 1] ?? ''
}

/** The build the recording calls: bin/mcp-proxy.cjs loads it. */
export const BUILT_PROXY = join('dist', 'mcp-proxy.cjs')

/**
 * The first source file newer than the build, or null when the build is
 * current. The recording judges and guards with the TypeScript source while
 * the tool runs the build: a stale build could answer from other code.
 */
export function newerThanBuild(dir) {
  const built = join(dir, BUILT_PROXY)
  if (!existsSync(built)) return BUILT_PROXY
  const builtAt = statSync(built).mtimeMs
  const newer = readdirSync(join(dir, 'src'), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .find((file) => statSync(file).mtimeMs > builtAt)
  return newer === undefined ? null : newer.slice(dir.length + 1)
}

/**
 * The decode a dex_evm_decode_transaction call would make, without the call: the
 * transaction's source read once with the tool's own query, decoded with the
 * tool's own decodeDexSource. `ok` only when the decode names no candidate
 * (so the tool sends no dex_candidate_report) and gives the case's movements.
 */
export function dexGuardVerdict(judge, request, source, kind) {
  let decoded
  try {
    decoded = judge.decodeDexSource(request, source)
  } catch (error) {
    return { ok: false, why: `the source does not decode: ${error.message}` }
  }
  const { result, candidates } = decoded
  if (candidates.length > 0) return { ok: false, why: `${candidates.length} report candidates: the call would write` }
  if (result.outcome === 'source_unavailable') return { ok: false, why: 'the decode is source_unavailable' }
  const moves = result.movements.length + result.swaps.length
  if (kind === 'found' && moves === 0) return { ok: false, why: 'it moves nothing: not a found' }
  if (kind === 'empty' && moves > 0) return { ok: false, why: `${moves} movements: not empty` }
  return { ok: true, why: `no report candidate, ${moves} movements` }
}

async function dexGuard(client, judge, args, kind) {
  await sleep(PAUSE_MS)
  const query = `USE chain MATCH (t:Transaction {tx_id: "${args.tx_hash}"}) RETURN t.dex_source AS source`
  const answer = await client.callTool({ name: 'graph_query', arguments: { network: args.network, query } }, undefined, { timeout: 300_000 })
  const verdict = judge.rawOutcome('graph_query', answer)
  if (verdict.case === 'failed') return { ok: false, stop: STOP_CODES.has(verdict.code), why: `the source read failed: ${verdict.code}` }
  const rows = answer.structuredContent?.facts?.query?.results ?? []
  if (rows.length !== 1) return { ok: false, why: `${rows.length} source rows` }
  return dexGuardVerdict(judge, { network: args.network, tx_hash: args.tx_hash, expected_block_hash: undefined }, rows[0].source, kind)
}

async function record() {
  const stale = newerThanBuild(root)
  if (stale !== null) {
    console.log(`The build is older than ${stale}: run npm run build, then record again.`)
    process.exitCode = 2
    return
  }
  const judge = await loadJudge()
  const onlyAt = process.argv.indexOf('--only')
  const only = onlyAt > 0 ? new Set(argumentValue(onlyAt).split(',')) : null
  const rejectedAt = process.argv.indexOf('--rejected')
  const rejectedDir = rejectedAt > 0 ? argumentValue(rejectedAt) : null
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js')
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(root, 'bin', 'mcp-proxy.cjs')],
    env: { ...process.env, CHAIN_INSIGHTS_GRAPH_MCP_ENDPOINT: STAGING_ENDPOINT },
    stderr: 'ignore',
  })
  const client = new Client({ name: 'record-result-fixtures', version: '1' })
  await client.connect(transport)
  const recordedOn = new Date().toISOString().slice(0, 10)
  const rawDir = join(root, RAW_DIR)
  mkdirSync(rawDir, { recursive: true })
  try {
    const { tools } = await client.listTools()
    const declared = Object.fromEntries(
      tools
        .filter((tool) => TOOLS.includes(tool.name))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((tool) => [
          tool.name,
          {
            properties: Object.keys(tool.inputSchema?.properties ?? {}),
            required: tool.inputSchema?.required ?? [],
            additional_properties: tool.inputSchema?.additionalProperties ?? null,
          },
        ])
    )
    writeFileSync(join(rawDir, ARGUMENTS_FILE), `${JSON.stringify({ source: 'tools/list of the proxy', tools: declared }, null, 2)}\n`)

    for (const tool of TOOLS) {
      if (only && !only.has(tool)) continue
      const toolDir = join(rawDir, tool)
      mkdirSync(toolDir, { recursive: true })
      const planned = new Set(RECORD_PLAN[tool].cases.map(fileNameOf).filter((name) => name !== null))
      // A file the plan no longer names, or one whose content is not its case, goes.
      for (const name of readdirSync(toolDir)) {
        const body = JSON.parse(readFileSync(join(toolDir, name), 'utf8'))
        const entry = judgeFile(tool, name, body, judge)
        const good = entry && (entry.n_a !== undefined ? naHolds(tool, entry.kind, entry.n_a, declared) : keeps(entry.kind, entry.outcome, entry.noColumns))
        if (!planned.has(name) || !good) {
          rmSync(join(toolDir, name))
          console.log(`deleted ${tool}/${name}: ${!planned.has(name) ? 'not in the plan' : `content is ${entry?.outcome ?? 'an unverified n/a'}`}`)
        }
      }
      for (const entry of RECORD_PLAN[tool].cases) {
        const name = fileNameOf(entry)
        if (name === null) continue
        const file = join(toolDir, name)
        if ('n_a' in entry) {
          const reason = N_A_REASONS[entry.n_a]
          writeFileSync(file, `${JSON.stringify({ tool, case: entry.kind, n_a: { because: entry.n_a, reason: reason.text } }, null, 2)}\n`)
          continue
        }
        if (existsSync(file)) continue
        let args = entry.args
        if (entry.guard === 'no_dex_report') {
          args = null
          for (const tried of entry.tries ?? [entry.args.tx_hash]) {
            const candidate = { ...entry.args, tx_hash: tried }
            const guard = await dexGuard(client, judge, candidate, entry.kind)
            console.log(`guard ${tool} ${entry.kind} ${tried}: ${guard.why}`)
            if (guard.stop) {
              process.exitCode = 3
              return
            }
            if (guard.ok) {
              args = candidate
              break
            }
          }
          if (args === null) {
            console.log(`NOT RECORDED ${tool} ${entry.kind}: no transaction passed the guard`)
            continue
          }
        }
        let verdict = null
        let reply = null
        for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
          await sleep(PAUSE_MS)
          reply = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 300_000 })
          verdict = judge.rawOutcome(tool, reply)
          if (verdict.case !== 'failed') break
          if (STOP_CODES.has(verdict.code)) {
            console.log(`STOP ${tool} ${entry.kind}: ${verdict.code}: ${verdict.why}`)
            process.exitCode = 3
            return
          }
          const text = (reply.content ?? []).map((block) => block.text ?? '').join('\n')
          const wait = retryWaitMs(verdict.code, text, attempt)
          if (wait === null) break
          console.log(`retry ${tool} ${entry.kind} after ${Math.round(wait / 1000)} s: ${verdict.code}`)
          await sleep(wait)
        }
        const noColumns = tool === 'graph_query' && judge.lacksColumns(reply)
        if (keeps(entry.kind, outcomeName(verdict), noColumns)) {
          const body = { tool, case: entry.kind, network: entry.network, recorded_on: recordedOn, arguments: args, reply }
          writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`)
          console.log(`recorded ${tool} ${entry.kind} ${entry.network ?? ''}: ${verdict.why}`.trim())
        } else {
          console.log(`NOT RECORDED ${tool} ${entry.kind}: the content is ${outcomeName(verdict)}: ${verdict.why}`)
          if (rejectedDir) {
            mkdirSync(rejectedDir, { recursive: true })
            writeFileSync(join(rejectedDir, `${tool}.${name}`), `${JSON.stringify({ tool, case: entry.kind, arguments: args, verdict, reply }, null, 2)}\n`)
          }
        }
      }
    }
  } finally {
    await client.close()
  }
}

async function check() {
  const judge = await loadJudge()
  const dir = join(root, RAW_DIR)
  const { lines, incomplete } = coverageOf(readRecorded(dir, judge), readDeclaredArguments(dir))
  for (const line of lines) console.log(line)
  const none = TOOLS.flatMap((tool) =>
    RECORD_PLAN[tool].cases.filter((entry) => 'none' in entry).map((entry) => `${tool} ${entry.kind}: ${entry.none}`)
  )
  for (const line of none) console.log(`no call: ${line}`)
  process.exitCode = incomplete.length === 0 ? 0 : 1
}

async function main() {
  if (process.argv.includes('--check')) await check()
  else await record()
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main()
