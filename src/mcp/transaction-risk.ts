/**
 * aml_transaction_risk: who is on each side of one mined transaction, and how
 * risky is each? (know your transaction)
 *
 * A local tool of the proxy, built on the address answer of aml_address_risk.
 * It reads; it writes nothing. The reads, in rounds of graph_query_batch:
 *
 *   1  the chain Transaction row and the facts rows of the hash (TRANSFER,
 *      SWAP, LIQUIDITY_ADD, LIQUIDITY_REMOVE, BRIDGE_CROSSING), at most 200
 *      each. A Bittensor extrinsic has no Transaction row: its Block row gives
 *      the day, and the facts are read by the id and that day; with `me`, two TRANSFER reads anchored on the hash and on me, so
 *      me's counterparty is a party whatever the 200-row cut leaves out. A hash
 *      with no chain row ends here.
 *   2  the screen: one list read per 25 parties, with the node columns of the
 *      address read, so each party's word is the word a direct call gives.
 *   3  the full check of the parties that need it: the rest of a direct
 *      aml_address_risk call (the partner reads, never for a hub, the marks
 *      read and the delegation reads), then the delegate's Contract read.
 *
 * Who gets the full check: the transaction sender, every counterparty of me,
 * and every checked-side party with any risk, with no cap; from the rest of
 * the checked side, dust is dropped and the 20 that moved the most USD get it.
 *
 * The side comes from me: me received checks who paid (input), me sent checks
 * who was paid (output), otherwise both. A party on the other side is
 * screened and never raises the word. The transaction word is the highest of
 * each checked-side account's word and each other checked-side party's label
 * or mark level: a model score of a contract, a token or a pool is shown and
 * never raises it. A touch (a malicious case, a sanctions listing, a mixer, a
 * pattern, at the party or one partner away) never changes a word.
 *
 * The decide part is pure (readTransaction, screenQueries, fullChecksOf,
 * fullCheckQueries, transactionRiskOf); handleAmlTransactionRisk only sends the
 * reads and hands every member to it. The tool states, the host judges: no
 * summary, no advice and no verdict.
 */

import { RISK_V3_READING } from './result/risk-v3.js'
import { mayResubmitGraphCall } from '../gamma/transport.js'
import { cardDictionariesOf, type LoadedAddressCard } from './address-card.js'
import { TWIN_RAISE_RULE } from './body-risk.js'
import { MALICIOUS_LABEL_RULE } from './malicious-labels.js'
import {
  ADDRESS_INPUT,
  EXPOSURE_FLOOR_USD,
  addressFactQueries,
  addressNodeColumns,
  addressPartnerQuery,
  addressRiskFromMembers,
  delegateQueries,
  hubOf,
  isZeroAddress,
  kindOf,
  rowRisk,
  type AddressKind,
  type AmlAddressRiskResult,
  type ExchangeEnd,
  type RiskyPartner,
} from './address-risk.js'
import { assertReadAddress } from './address-read.js'
import { findNetworkCapability, mirrorGraphNetworkCapabilities } from './capabilities.js'
import { cardMarksOf, hasMaliciousAct } from './card-marks.js'
import { DexRegistryError, normalizeDexNetwork } from './dex-registry.js'
import { parseNetworkAddress } from './network-address.js'
import type { ExchangeEntry, LoadedExchangeRegistry } from './exchange-registry.js'
import {
  levelRank,
  riskWordRank,
  type CardWords,
  type ModelWord,
  type Reason,
  type RiskWord,
  type SetBy,
} from './risk-word.js'
import {
  addressOrNull,
  isRecord,
  memberAnswered,
  memberRefusal,
  memberRows,
  numberOrNull,
  strings,
  textOrNull,
  utcOrNull,
} from './row-values.js'
import { membersOf, refusalOf, type GraphAnswer, type Member } from './token-lookup.js'
import { ADDRESS_LIST_LIMIT, BATCH_MEMBER_LIMIT } from './volume-origin.js'
import { answered, failedWith, respond, type ToolOutcome, type ToolReply } from './result/decide.js'

export const AML_TRANSACTION_RISK_TOOL = 'aml_transaction_risk' as const
export const AML_TRANSACTION_RISK_SCHEMA = 'chain-insights.aml-transaction-risk.v1' as const
export const AML_TRANSACTION_RISK_TITLE = 'Know your transaction'

/** How a host reads the answer: the one text every host reads, in the tool description. */
export const TRANSACTION_RISK_READING_RULE =
  'The tool states facts and measures; you write the judgement: say which party raised the word and which reasons you rely on, ' +
  'say when a word comes from the model alone (set_by model) that it is a prediction, never call a transaction, a payment or a party safe, ' +
  'and name a part listed in not_read as not read, never as none found.'

/** How a host reads a peak in a transaction answer. */
export const TRANSACTION_RISK_PEAK_RULE =
  'A screen that carries model_reading, or a full answer whose risk carries peak_day, holds the highest risk the model ever saw for that party, with its day: ' +
  'report that peak as the word, with its day, and the current reading as context beside it ' +
  '("highest risk ever seen: HIGH (0.92), on 2024-05-14; current: LOW (0.08) as of 2026-12-08"); with neither, name no day.'

export const AML_TRANSACTION_RISK_DESCRIPTION =
  `${RISK_V3_READING} When found is false, report the missing transaction without a risk word. Otherwise read body.word for the verdict and body.parties for each wallet’s risk, exposure and counterparties. A contract prediction alone cannot raise the transaction word. The following field names describe version 2 (default). ` +
  'Know your transaction (KYT): answers who is on each side of one mined transaction and how risky each is, before you accept a payment or after you sent one. ' +
  'Name it by its hash, or on Bittensor by its extrinsic, such as 5913583-11: the payer is then a party and no signer is named. ' +
  'It reads the transaction (its sender, the contract it called or created), its movements (transfers, swaps, liquidity, bridge crossings, mints and burns) and every party with its roles and the risk word aml_address_risk gives it. ' +
  'Pass me, your own address: me received checks who paid you (side_checked input), me sent checks who you paid (output); without me, or when me did both, both sides are checked. A party of the other side is screened only and never raises the word. ' +
  'Every party is screened. The sender, every counterparty of me (a zero-value transfer from a look-alike included) and every checked-side party with any risk get the full aml_address_risk answer, with no cap; of the rest, dust (under 1 USD in all) is dropped and the 20 that moved the most USD get it. ' +
  'risk.word is the highest of each checked-side account word and each other checked-side party label or mark level, and raised_by names the party; the model score of a contract, a token or a pool is shown beside it and never raises the word. unscored is not low and not safe. ' +
  `${TRANSACTION_RISK_PEAK_RULE} ` +
  `${MALICIOUS_LABEL_RULE} ` +
  `${TWIN_RAISE_RULE} ` +
  'touches lists the parties with a malicious case, a sanctions listing, a mixer or a pattern, at the party (step 0) or one partner away (step 1, via the party); a touch never changes a word. ' +
  'A facts read is cut at 200 rows: movements_truncated is true and not_read names it; me rows are read by me past the cut. A transaction newer than the warehouse has its parties from the chain row only and not_read names movements. ' +
  'A payment not signed yet is no transaction: before you send, use aml_address_risk on the recipient. ' +
  `${TRANSACTION_RISK_READING_RULE} ` +
  'USD figures are tokens worth at day prices; null is unpriced, never 0. Write every address in full, all 42 characters. Pass surroundings: true for the nodes and money links behind each full answer, to draw.'

export const AML_TRANSACTION_RISK_ANNOTATIONS = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: false,
} as const
export const AML_TRANSACTION_RISK_ARGS = ['network', 'tx_hash', 'me', 'surroundings', 'result_version'] as const

/** Parties with no risk that get the full check, the most USD moved first. */
export const PLAIN_PARTY_LIMIT = 20
/** Under this many USD moved in the transaction, all of a party's rows are dust. Same floor as aml_address_risk. */
export const DUST_FLOOR_USD = EXPOSURE_FLOOR_USD
/** Addresses per screen read. Same as the list read of trade_evm_volume_origin. */
export const SCREEN_LIST_LIMIT = ADDRESS_LIST_LIMIT
/** The rows of one facts read by hash. */
export const FACTS_ROW_LIMIT = 200
/**
 * The most USE chain reads in one batch. A host serves one caller 3 chain node
 * calls a second, and an Address read costs 2 of them (its code and its state),
 * so one batch carries one chain read.
 */
export const CHAIN_READS_PER_BATCH = 1

/** The least time between two batches that carry USE chain reads, so the next stays inside the per-second share. */
export const CHAIN_BATCH_SPACING_MS = 1000
/** A transaction hash as a caller may type it: 0x plus 64 hex characters, any case. */
export const TX_HASH_INPUT = /^0x[0-9a-fA-F]{64}$/
/** A Bittensor extrinsic as its transfers name it: the block, a dash, and its index in the block. */
const EXTRINSIC_INPUT = /^(0|[1-9]\d{0,9})-(0|[1-9]\d{0,5})$/
/** The one text for what names a transaction. */
export const TRANSACTION_ID_TEXT =
  '0x plus 64 hex characters, or on Bittensor the block and the extrinsic number, such as 5913583-11'

export type TransactionId = { kind: 'hash'; id: string } | { kind: 'extrinsic'; id: string; block: number }

/** The transaction a caller names, or null. An extrinsic names one on Bittensor only. */
export function parseTransactionId(network: string, raw: unknown): TransactionId | null {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (TX_HASH_INPUT.test(text)) return { kind: 'hash', id: text.toLowerCase() }
  const extrinsic = network === 'bittensor' ? EXTRINSIC_INPUT.exec(text) : null
  return extrinsic ? { kind: 'extrinsic', id: text, block: Number(extrinsic[1]) } : null
}

export type Side = 'input' | 'output' | 'both'
export type Direction = 'received' | 'sent' | 'both' | 'not_a_party'
export type Role =
  | 'sender'
  | 'called'
  | 'created'
  | 'payer'
  | 'payee'
  | 'swapper'
  | 'swap_recipient'
  | 'pool'
  | 'asset'
  | 'bridge_sender'
  | 'bridge_recipient'
  | 'liquidity_party'
export type Check = 'screen' | 'full'
export type FullCheckReason = 'sender' | 'counterparty_of_me' | 'risk' | 'top_by_usd'
export type FactsRelationship = 'TRANSFER' | 'SWAP' | 'LIQUIDITY_ADD' | 'LIQUIDITY_REMOVE' | 'BRIDGE_CROSSING'

/** The order roles are listed in. */
const ROLE_ORDER: readonly Role[] = [
  'sender',
  'called',
  'created',
  'payer',
  'payee',
  'swapper',
  'swap_recipient',
  'pool',
  'asset',
  'bridge_sender',
  'bridge_recipient',
  'liquidity_party',
]

export interface Transaction {
  tx_hash: string
  status: number | null
  from_address: string | null
  to_address: string | null
  created_contract: string | null
  block_height: number | null
  block_date: string | null
  block_utc: string | null
  /** The native value sent, in wei, as text. */
  value: string | null
  input_selector: string | null
}

/** One facts row of the transaction. */
export interface Movement {
  relationship: FactsRelationship
  from_address: string | null
  to_address: string | null
  /** TRANSFER: token, native or internal. */
  kind: string | null
  /** The asset moved; a swap's sold asset. */
  asset: string | null
  asset_symbol: string | null
  /** The amount as the row gives it: decimal units, or base units on a bridge crossing. */
  amount: string | null
  /** The USD the row is worth at the day price; a swap's sold side; null is unpriced. */
  usd: number | null
  price_missing: boolean
  /** A row from or to the zero or dead address. */
  mint_or_burn: 'mint' | 'burn' | null
  /** hash: the read by hash; me: the read by me, a row past the 200-row cut. */
  read_by: 'hash' | 'me'
  bought_asset?: string | null
  bought_usd?: number | null
  direction?: string | null
}

export interface Screen {
  word: RiskWord
  set_by: SetBy
  /** What the labels and marks prove, without the model: the level a party that is no account raises the word by. */
  rules_word: string
  kind: AddressKind
  reasons: Reason[]
  model_level: ModelWord
  /** On a graph fed from risk peaks: the model's peak with its day and the current reading (risk.reading of aml_address_risk). */
  model_reading?: string
  /** False when the graph holds no node for the address. */
  found: boolean
}

export interface Party {
  address: string
  roles: Role[]
  side: Side
  /** USD received in TRANSFER rows; null when none is priced. */
  usd_in: number | null
  /** USD sent in TRANSFER rows; null when none is priced. */
  usd_out: number | null
  dust: boolean
  check: Check
  full_check_reason: FullCheckReason | null
  screen: Screen
  /** The whole aml_address_risk answer, for a party with the full check. */
  answer: AmlAddressRiskResult | null
}

export interface TransactionRisk {
  word: RiskWord
  raised_by: string | null
  raised_by_role: Role | null
  set_by: SetBy
}

export interface Touch {
  address: string
  /** The address's roles in the transaction; empty for a partner that is no party. */
  roles: Role[]
  /** 0: the party itself; 1: a risky partner in a party's exposure. */
  step: 0 | 1
  /** The party a step-1 touch was found through. */
  via: string | null
  reason: Reason
}

export interface Touches {
  malicious: Touch[]
  sanctioned: Touch[]
  mixer: Touch[]
  pattern: Touch[]
}

export interface SourceOfFunds {
  address: string
  roles: Role[]
  /** False when the party's senders were not read: a hub, or a read named in not_read. */
  senders_read: boolean
  /** The exchange wallets whose money reached the party, among its 25 newest senders of 1 USD or more. */
  exchanges: ExchangeEnd[]
  /** Its senders with a word of medium or above, among the same. */
  risky_senders: RiskyPartner[]
}

export interface TransactionNotRead {
  part: string
  code: string
  reason: string
  /** A part of one party's answer: the party. */
  address?: string
}

export interface ReadCount {
  batches: number
  queries: number
}

export interface AmlTransactionRiskResult {
  schema: typeof AML_TRANSACTION_RISK_SCHEMA
  tool: typeof AML_TRANSACTION_RISK_TOOL
  network: string
  /** false when the chain holds no transaction of the hash. */
  found: boolean
  transaction: Transaction
  me: string | null
  direction: Direction | null
  side_checked: Side
  movements: Movement[]
  movements_truncated: boolean
  parties: Party[]
  risk: TransactionRisk
  touches: Touches
  source_of_funds: SourceOfFunds[]
  not_read: TransactionNotRead[]
  reads: ReadCount
}

export interface TransactionRiskDependencies {
  riskView?: import('./risk-view.js').RiskViewCall
  loadAddressCard: () => Promise<LoadedAddressCard | null>
  loadAddressCardNext?: () => Promise<LoadedAddressCard | null>
  /** The severity words' dictionary (registry/address-card-v5.json), the same way. Without it a card of version 5 is read by the next words. */
  loadAddressCardV5?: () => Promise<LoadedAddressCard | null>
  loadExchangeRegistry: (network: string) => Promise<LoadedExchangeRegistry>
  graphQueryBatch: (args: {
    network: string
    queries: Array<{ id: string; query: string }>
  }) => Promise<GraphAnswer>
  /** The block the warehouse holds facts through, or null when not known. Asked only when a found transaction has no facts row. */
  warehouseThrough?: (network: string) => Promise<number | null>
  unavailable?: () => Promise<string | undefined> | string | undefined
  describeFailure: (err: unknown) => string
}

type Batch = Array<{ id: string; query: string }>

// ---------------------------------------------------------------- the reads

const FACTS_READS: ReadonlyArray<{ id: string; relationship: FactsRelationship; columns: string }> = [
  {
    id: 'transfer',
    relationship: 'TRANSFER',
    columns:
      'a.address AS from_address, b.address AS to_address, t.kind AS kind, t.asset_contract AS asset_contract, ' +
      't.asset_symbol AS asset_symbol, t.amount AS amount, t.amount_usd AS amount_usd, t.price_missing AS price_missing, ' +
      't.event_index AS event_index, t.edge_index AS edge_index',
  },
  {
    id: 'swap',
    relationship: 'SWAP',
    columns:
      't.payer AS payer, t.recipient AS recipient, t.sold_asset AS sold_asset, t.sold_usd AS sold_usd, ' +
      't.bought_asset AS bought_asset, t.bought_usd AS bought_usd',
  },
  { id: 'liquidity_add', relationship: 'LIQUIDITY_ADD', columns: 't.party AS party, t.pool AS pool, t.usd AS usd' },
  { id: 'liquidity_remove', relationship: 'LIQUIDITY_REMOVE', columns: 't.party AS party, t.pool AS pool, t.usd AS usd' },
  {
    id: 'bridge',
    relationship: 'BRIDGE_CROSSING',
    columns: 't.sender AS sender, t.recipient AS recipient, t.direction AS direction, t.amount_raw AS amount_raw',
  },
]

/**
 * The columns of the chain Transaction read, returned without an alias: a chain
 * lookup is one node with a RETURN of its properties, and the row names each
 * column by the property (a row that names it `t.<property>` is read too).
 */
const CHAIN_COLUMNS = [
  'status',
  'from_address',
  'to_address',
  'created_contract',
  'block_height',
  'block_date',
  'block_timestamp',
  'value',
  'input_selector',
] as const

const ME_COLUMNS =
  'a.address AS from_address, b.address AS to_address, t.kind AS kind, t.asset_contract AS asset_contract, ' +
  't.amount AS amount, t.amount_usd AS amount_usd, t.price_missing AS price_missing'

function assertTxHash(txHash: string): void {
  if (!/^0x[0-9a-f]{64}$/.test(txHash)) {
    throw new Error(`transaction risk: ${JSON.stringify(txHash)} is not a lowercase 0x transaction hash`)
  }
}

/** Batch 1: the chain row and the facts rows by hash; with me, me's TRANSFER rows each way. */
export function transactionReadQueries(txHash: string, me: string | null): Batch {
  assertTxHash(txHash)
  return [
    {
      id: 'chain',
      query:
        `USE chain MATCH (t:Transaction {tx_id: "${txHash}"}) ` +
        `RETURN ${CHAIN_COLUMNS.map((column) => `t.${column}`).join(', ')}`,
    },
    ...factsQueries(`t.tx_id = "${txHash}"`, me),
  ]
}

/** The Block row of an extrinsic, in place of the Transaction row: it holds the height, the day and the time. */
function extrinsicBlockQueries(block: number): Batch {
  return [
    {
      id: 'chain',
      query: `USE chain MATCH (b:Block {block_height: ${block}}) RETURN b.block_height, b.block_date, b.block_timestamp`,
    },
  ]
}

/** The facts rows of one transaction; with me, me's TRANSFER rows each way. */
function factsQueries(filter: string, me: string | null): Batch {
  const queries: Batch = FACTS_READS.map(({ id, relationship, columns }) => ({
    id,
    query:
      `USE facts MATCH (a:Address)-[t:${relationship}]->(b:Address) WHERE ${filter} ` +
      `RETURN ${columns} LIMIT ${FACTS_ROW_LIMIT}`,
  }))
  if (me !== null) {
    assertReadAddress(me)
    queries.push(
      {
        id: 'me_out',
        query:
          `USE facts MATCH (a:Address {address: "${me}"})-[t:TRANSFER]->(b:Address) WHERE ${filter} ` +
          `RETURN ${ME_COLUMNS} LIMIT ${FACTS_ROW_LIMIT}`,
      },
      {
        id: 'me_in',
        query:
          `USE facts MATCH (a:Address)-[t:TRANSFER]->(b:Address {address: "${me}"}) WHERE ${filter} ` +
          `RETURN ${ME_COLUMNS} LIMIT ${FACTS_ROW_LIMIT}`,
      }
    )
  }
  return queries
}

/** The screen: one list read per 25 addresses, with the node columns of the address read. */
export function screenQueries(addresses: readonly string[]): Array<{ id: string; query: string; addresses: string[] }> {
  const reads: Array<{ id: string; query: string; addresses: string[] }> = []
  for (let start = 0; start < addresses.length; start += SCREEN_LIST_LIMIT) {
    const chunk = addresses.slice(start, start + SCREEN_LIST_LIMIT)
    for (const address of chunk) assertReadAddress(address)
    reads.push({
      id: `screen${reads.length}`,
      addresses: chunk,
      query:
        `USE topology MATCH (a:Address) WHERE a.address IN [${chunk.map((address) => `"${address}"`).join(', ')}] ` +
        `RETURN a.address AS address, ${addressNodeColumns()} LIMIT ${chunk.length}`,
    })
  }
  return reads
}

/** The member id prefix of one party's full check. */
export function fullCheckPrefix(address: string): string {
  return `${address}:`
}

/**
 * The full check of one party: the rest of a direct aml_address_risk call
 * after its node read. The partner reads, never for a hub, then the marks read
 * and the delegation reads. The screen row is the node.
 */
export function fullCheckQueries(
  address: string,
  row: Record<string, unknown> | undefined,
  dictionary: CardWords
): Batch {
  if (!row) return []
  const prefix = fullCheckPrefix(address)
  return [
    ...(hubOf(address, row) === null
      ? [
          { id: `${prefix}in`, query: addressPartnerQuery(address, 'in') },
          { id: `${prefix}out`, query: addressPartnerQuery(address, 'out') },
        ]
      : []),
    ...addressFactQueries(address, row, dictionary, prefix),
  ]
}

/** The batches of a list of reads: at most 20 reads, and at most one USE chain read, each. */
export function packBatches(queries: Batch): Batch[] {
  const batches: Batch[] = []
  let current: Batch = []
  let chain = 0
  for (const query of queries) {
    const isChain = query.query.startsWith('USE chain')
    if (current.length >= BATCH_MEMBER_LIMIT || (isChain && chain >= CHAIN_READS_PER_BATCH)) {
      batches.push(current)
      current = []
      chain = 0
    }
    current.push(query)
    if (isChain) chain += 1
  }
  if (current.length > 0) batches.push(current)
  return batches
}

/** The block the warehouse holds facts through, from a network_capabilities answer: the chain head minus how far the warehouse is behind. */
export function warehouseThroughOf(answer: unknown, network: string): number | null {
  const structured = isRecord(answer) ? answer.structuredContent : undefined
  const facts = isRecord(structured) ? structured.facts : undefined
  const capabilities = isRecord(facts) ? facts.capabilities : undefined
  const networks =
    isRecord(capabilities) && Array.isArray(capabilities.networks) ? capabilities.networks : []
  const capability = findNetworkCapability(mirrorGraphNetworkCapabilities({ networks }), network)
  const head = numberOrNull(capability?.freshness?.chain_head_block)
  const behind = numberOrNull(capability?.freshness?.warehouse_blocks_behind_head)
  return head !== null && behind !== null ? head - behind : null
}

// ---------------------------------------------------------------- the parties

/** A party of the transaction before it is screened. */
export interface PartyDraft {
  address: string
  roles: Role[]
  side: Side
  usd_in: number | null
  usd_out: number | null
  /** USD of the party's rows, for the order of checks: its TRANSFER USD in and out. */
  usd_moved: number
  dust: boolean
}

export interface TransactionRead {
  found: boolean
  transaction: Transaction
  direction: Direction | null
  side_checked: Side
  movements: Movement[]
  movements_truncated: boolean
  /** Every party except me, the zero and the dead address, in the order first met. */
  parties: PartyDraft[]
  /** The other end of each of me's rows. */
  me_counterparties: string[]
  /** True when every facts read answered and none held a row. */
  no_movements: boolean
  not_read: TransactionNotRead[]
}

const emptyTransaction = (txHash: string): Transaction => ({
  tx_hash: txHash,
  status: null,
  from_address: null,
  to_address: null,
  created_contract: null,
  block_height: null,
  block_date: null,
  block_utc: null,
  value: null,
  input_selector: null,
})

const amountText = (value: unknown): string | null =>
  typeof value === 'number' && Number.isFinite(value) ? String(value) : textOrNull(value)

/** False only for an amount that reads as zero. An amount not given is not zero. */
const nonZero = (amount: string | null): boolean => {
  if (amount === null) return true
  const value = Number(amount)
  return !Number.isFinite(value) || value !== 0
}

function transactionOf(txHash: string, raw: Record<string, unknown>): Transaction {
  const row: Record<string, unknown> = Object.fromEntries(
    CHAIN_COLUMNS.map((column) => [column, raw[column] ?? raw[`t.${column}`]])
  )
  return {
    tx_hash: txHash,
    status: numberOrNull(row.status),
    from_address: addressOrNull(row.from_address),
    to_address: addressOrNull(row.to_address),
    created_contract: addressOrNull(row.created_contract),
    block_height: numberOrNull(row.block_height),
    block_date: textOrNull(row.block_date),
    block_utc: utcOrNull(row.block_timestamp),
    value: amountText(row.value),
    input_selector: textOrNull(row.input_selector),
  }
}

function mintOrBurn(from: string | null, to: string | null): Movement['mint_or_burn'] {
  if (from !== null && isZeroAddress(from)) return 'mint'
  if (to !== null && isZeroAddress(to)) return 'burn'
  return null
}

function transferOf(row: Record<string, unknown>, readBy: Movement['read_by']): Movement {
  const from = addressOrNull(row.from_address)
  const to = addressOrNull(row.to_address)
  return {
    relationship: 'TRANSFER',
    from_address: from,
    to_address: to,
    kind: textOrNull(row.kind),
    asset: addressOrNull(row.asset_contract),
    asset_symbol: textOrNull(row.asset_symbol),
    amount: amountText(row.amount),
    usd: numberOrNull(row.amount_usd),
    price_missing: row.price_missing === true,
    mint_or_burn: mintOrBurn(from, to),
    read_by: readBy,
  }
}

function movementOf(relationship: FactsRelationship, row: Record<string, unknown>): Movement {
  const base = { kind: null, asset_symbol: null, price_missing: false, read_by: 'hash' as const }
  switch (relationship) {
    case 'TRANSFER':
      return transferOf(row, 'hash')
    case 'SWAP': {
      const from = addressOrNull(row.payer)
      const to = addressOrNull(row.recipient)
      const usd = numberOrNull(row.sold_usd)
      return {
        ...base,
        relationship,
        from_address: from,
        to_address: to,
        asset: addressOrNull(row.sold_asset),
        amount: null,
        usd,
        price_missing: usd === null,
        mint_or_burn: mintOrBurn(from, to),
        bought_asset: addressOrNull(row.bought_asset),
        bought_usd: numberOrNull(row.bought_usd),
      }
    }
    case 'LIQUIDITY_ADD':
    case 'LIQUIDITY_REMOVE': {
      const party = addressOrNull(row.party)
      const pool = addressOrNull(row.pool)
      const [from, to] = relationship === 'LIQUIDITY_ADD' ? [party, pool] : [pool, party]
      const usd = numberOrNull(row.usd)
      return {
        ...base,
        relationship,
        from_address: from,
        to_address: to,
        asset: null,
        amount: null,
        usd,
        price_missing: usd === null,
        mint_or_burn: mintOrBurn(from, to),
      }
    }
    case 'BRIDGE_CROSSING': {
      const from = addressOrNull(row.sender)
      const to = addressOrNull(row.recipient)
      return {
        ...base,
        relationship,
        from_address: from,
        to_address: to,
        asset: null,
        amount: amountText(row.amount_raw),
        usd: null,
        mint_or_burn: mintOrBurn(from, to),
        direction: textOrNull(row.direction),
      }
    }
  }
}

/** The roles of the two ends of a row, the sending end first. */
const END_ROLES: Record<FactsRelationship, [Role, Role]> = {
  TRANSFER: ['payer', 'payee'],
  SWAP: ['swapper', 'swap_recipient'],
  LIQUIDITY_ADD: ['liquidity_party', 'pool'],
  LIQUIDITY_REMOVE: ['pool', 'liquidity_party'],
  BRIDGE_CROSSING: ['bridge_sender', 'bridge_recipient'],
}

const movementKey = (movement: Movement): string =>
  [movement.from_address, movement.to_address, movement.kind, movement.asset, movement.amount].join('|')

/**
 * True when the read's rows were cut: a full page of FACTS_ROW_LIMIT rows, or
 * a truncated flag. A read that stops at its own LIMIT says truncated false,
 * so the row count decides.
 */
function cutAt200(member: Member | undefined): boolean {
  const flag = isRecord(member) ? (member as Record<string, unknown>).truncated : undefined
  return flag === true || memberRows(member).length >= FACTS_ROW_LIMIT
}

interface Tally {
  roles: Set<Role>
  sends: boolean
  receives: boolean
  usdIn: number | null
  usdOut: number | null
  otherUsd: number
  unpriced: boolean
}

/**
 * The transaction, its movements and its parties from the first batch. Pure.
 * A chain read that did not answer is a failure: the transaction is not known.
 */
export function readTransaction(
  txHash: string,
  me: string | null,
  members: Map<string, Member>
): TransactionRead | { failure: string } {
  const chain = members.get('chain')
  const missing = (notRead: TransactionNotRead[] = []): TransactionRead => ({
    found: false,
    transaction: emptyTransaction(txHash),
    direction: me === null ? null : 'not_a_party',
    side_checked: 'both',
    movements: [],
    movements_truncated: false,
    parties: [],
    me_counterparties: [],
    no_movements: true,
    not_read: notRead,
  })
  const extrinsic = EXTRINSIC_INPUT.test(txHash)
  if (!memberAnswered(chain)) {
    const refusal = memberRefusal('chain', chain)
    return extrinsic && refusal.reason.includes('chain_block_out_of_range')
      ? missing([{ part: 'movements', code: 'block_not_mined', reason: 'the block of this id is above the head of the chain' }])
      : { failure: refusal.reason }
  }
  const chainRow = memberRows(chain)[0]
  if (!chainRow) return missing()
  const transaction = transactionOf(txHash, chainRow)
  const notRead: TransactionNotRead[] = []
  const movements: Movement[] = []
  let truncated = false
  let allAnswered = true
  for (const { id, relationship } of FACTS_READS) {
    const member = members.get(id)
    if (!memberAnswered(member)) {
      allAnswered = false
      notRead.push({ part: relationship, ...memberRefusal(id, member) })
      continue
    }
    for (const row of memberRows(member)) movements.push(movementOf(relationship, row))
    if (cutAt200(member)) {
      truncated = true
      notRead.push({
        part: relationship,
        code: 'truncated',
        reason:
          `the ${relationship} read by hash came back full at ${FACTS_ROW_LIMIT} rows: a party past them is not read` +
          (relationship === 'TRANSFER' && me !== null ? "; me's rows were read by me" : ''),
      })
    }
  }
  // The Block row proves the block, never the extrinsic: only a movement does.
  if (extrinsic && movements.length === 0) {
    const unread = notRead[0]
    if (unread) return { failure: unread.reason }
    return missing([
      {
        part: 'movements',
        code: 'no_movements',
        reason:
          `block ${transaction.block_height} holds no movement of extrinsic ${txHash}: ` +
          'the id is wrong, the extrinsic moved no funds, or its rows are not written yet',
      },
    ])
  }
  // me's rows past the cut: each row of the reads by me that the read by hash does not hold.
  if (me !== null) {
    const held = new Map<string, number>()
    for (const movement of movements.filter((entry) => entry.relationship === 'TRANSFER')) {
      const key = movementKey(movement)
      held.set(key, (held.get(key) ?? 0) + 1)
    }
    for (const id of ['me_out', 'me_in']) {
      const member = members.get(id)
      if (!memberAnswered(member)) {
        allAnswered = false
        notRead.push({ part: 'me_transfers', ...memberRefusal(id, member) })
        continue
      }
      for (const row of memberRows(member)) {
        const movement = transferOf(row, 'me')
        // A row of me to me sits in both reads: it counts once.
        if (id === 'me_in' && movement.from_address === me) continue
        const key = movementKey(movement)
        const count = held.get(key) ?? 0
        if (count > 0) held.set(key, count - 1)
        else movements.push(movement)
      }
    }
  }

  const tallies = new Map<string, Tally>()
  const tally = (address: string | null): Tally | null => {
    if (address === null || isZeroAddress(address) || address === me) return null
    let entry = tallies.get(address)
    if (!entry) {
      entry = { roles: new Set(), sends: false, receives: false, usdIn: null, usdOut: null, otherUsd: 0, unpriced: false }
      tallies.set(address, entry)
    }
    return entry
  }
  const chainRoles: Array<[string | null, Role, 'sends' | 'receives']> = [
    [transaction.from_address, 'sender', 'sends'],
    [transaction.to_address, 'called', 'receives'],
    [transaction.created_contract, 'created', 'receives'],
  ]
  for (const [address, role, flag] of chainRoles) {
    const entry = tally(address)
    if (!entry) continue
    entry.roles.add(role)
    entry[flag] = true
  }
  // A token contract is the asset, never a payer or a payee.
  const assets = new Set<string>()
  for (const movement of movements) {
    if (movement.relationship === 'TRANSFER' && (movement.kind === 'native' || movement.kind === 'internal')) continue
    for (const asset of [movement.asset, movement.bought_asset ?? null]) {
      if (asset !== null && !isZeroAddress(asset)) assets.add(asset)
    }
  }
  for (const movement of movements) {
    const [fromRole, toRole] = END_ROLES[movement.relationship]
    const ends: Array<[string | null, Role, 'sends' | 'receives', number | null]> = [
      [movement.from_address, fromRole, 'sends', movement.usd],
      [
        movement.to_address,
        toRole,
        'receives',
        movement.relationship === 'SWAP' ? (movement.bought_usd ?? null) : movement.usd,
      ],
    ]
    for (const [address, role, flag, usd] of ends) {
      const entry = tally(address)
      if (!entry) continue
      const transfer = movement.relationship === 'TRANSFER'
      if (!(transfer && assets.has(address!))) {
        entry.roles.add(role)
        entry[flag] = true
      }
      if (transfer) {
        if (usd !== null) {
          if (flag === 'sends') entry.usdOut = (entry.usdOut ?? 0) + usd
          else entry.usdIn = (entry.usdIn ?? 0) + usd
        }
        if (nonZero(movement.amount) && (usd === null || movement.price_missing)) entry.unpriced = true
      } else if (usd !== null) {
        entry.otherUsd = Math.max(entry.otherUsd, usd)
      } else if (movement.relationship !== 'BRIDGE_CROSSING' || nonZero(movement.amount)) {
        entry.unpriced = true
      }
    }
    for (const asset of [movement.asset, movement.bought_asset ?? null]) {
      if (asset === null || !assets.has(asset)) continue
      tally(asset)?.roles.add('asset')
    }
  }

  const parties: PartyDraft[] = [...tallies.entries()].map(([address, entry]) => {
    const usdMoved = (entry.usdIn ?? 0) + (entry.usdOut ?? 0)
    const side: Side =
      entry.roles.has('asset') || (entry.sends && entry.receives) || (!entry.sends && !entry.receives)
        ? 'both'
        : entry.sends
          ? 'input'
          : 'output'
    return {
      address,
      roles: ROLE_ORDER.filter((role) => entry.roles.has(role)),
      side,
      usd_in: entry.usdIn,
      usd_out: entry.usdOut,
      usd_moved: usdMoved,
      dust: !entry.unpriced && usdMoved < DUST_FLOOR_USD && entry.otherUsd < DUST_FLOOR_USD,
    }
  })

  let direction: Direction | null = null
  const counterparties: string[] = []
  if (me !== null) {
    let sent = false
    let received = false
    for (const movement of movements) {
      const other: string | null =
        movement.from_address === me ? movement.to_address : movement.to_address === me ? movement.from_address : null
      if (movement.from_address === me) sent = true
      if (movement.to_address === me) received = true
      if (other !== null && other !== me && tallies.has(other) && !counterparties.includes(other)) counterparties.push(other)
    }
    direction =
      sent && received
        ? 'both'
        : sent
          ? 'sent'
          : received
            ? 'received'
            : transaction.from_address === me
              ? 'sent'
              : transaction.to_address === me || transaction.created_contract === me
                ? 'received'
                : 'not_a_party'
  }
  return {
    found: true,
    transaction,
    direction,
    side_checked: direction === 'received' ? 'input' : direction === 'sent' ? 'output' : 'both',
    movements,
    movements_truncated: truncated,
    parties,
    me_counterparties: counterparties,
    no_movements: allAnswered && movements.length === 0,
    not_read: notRead,
  }
}

// ---------------------------------------------------------------- the screen and the order of checks

/** The screen of one node row: the word of the same rule as aml_address_risk. No row: unscored, never low. */
export function screenOf(row: Record<string, unknown> | undefined, dictionary: CardWords): Screen {
  const risk = rowRisk(row, dictionary)
  return {
    word: risk.word,
    set_by: risk.set_by,
    rules_word: risk.rules_word,
    kind: row ? kindOf(strings(row.node_labels)) : 'unknown',
    reasons: risk.reasons,
    model_level: risk.model_word,
    ...(risk.reading ? { model_reading: risk.reading } : {}),
    found: row !== undefined,
  }
}

export interface ScreenRows {
  rows: Map<string, Record<string, unknown>>
  /** The addresses whose screen read did not answer. */
  unread: Set<string>
  not_read: TransactionNotRead[]
}

/** The screen rows of the parties, by address. */
export function screenRowsOf(addresses: readonly string[], members: Map<string, Member>): ScreenRows {
  const rows = new Map<string, Record<string, unknown>>()
  const unread = new Set<string>()
  const notRead: TransactionNotRead[] = []
  for (const { id, addresses: chunk } of screenQueries(addresses)) {
    const member = members.get(id)
    if (!memberAnswered(member)) {
      for (const address of chunk) unread.add(address)
      const refusal = memberRefusal(id, member)
      notRead.push({ part: 'screen', code: refusal.code, reason: `${refusal.reason} (${chunk.length} parties not screened)` })
      continue
    }
    for (const row of memberRows(member)) {
      const address = addressOrNull(row.address)
      if (address !== null && chunk.includes(address)) rows.set(address, row)
    }
  }
  return { rows, unread, not_read: notRead }
}

const MEDIUM_RANK = levelRank('medium')

/** Any risk: a word of medium or above, or any label or mark that carries a level, or any pattern. */
export function hasRisk(screen: Pick<Screen,'word'|'reasons'>): boolean {
  if (riskWordRank(screen.word) >= MEDIUM_RANK) return true
  return screen.reasons.some(
    (reason) => reason.question !== 'model' && (levelRank(reason.level) > 0 || reason.question === 'judgement')
  )
}

const onSide = (side: Side, checked: Side): boolean => checked === 'both' || side === 'both' || side === checked

/**
 * Who gets the full check, and why. The sender, every counterparty of me and
 * every checked-side party with any risk, with no cap; then, of the rest of
 * the checked side, the dust is dropped and the 20 that moved the most USD.
 * A party whose screen did not answer gets none.
 */
export function fullChecksOf(
  read: TransactionRead,
  screens: ScreenRows,
  dictionary: CardWords
): Map<string, FullCheckReason> {
  return selectFullChecks(
    read.parties.filter((p) => !screens.unread.has(p.address)),
    read.side_checked,
    (p) => read.me_counterparties.includes(p.address),
    (p) => screenOf(screens.rows.get(p.address), dictionary)
  )
}

export function selectFullChecks<
  T extends { address: string; roles: string[]; side: Side; dust: boolean; usd_moved: number },
>(
  parties: T[],
  side: Side,
  isCounterparty: (party: T) => boolean,
  screen: (party: T) => Pick<Screen, 'word' | 'reasons'>
) {
  const checks = new Map<string, FullCheckReason>()
  const rest: T[] = []
  for (const party of parties) {
    if (party.roles.includes('sender')) checks.set(party.address, 'sender')
    else if (isCounterparty(party)) checks.set(party.address, 'counterparty_of_me')
    else if (!onSide(party.side, side)) continue
    else if (hasRisk(screen(party))) checks.set(party.address, 'risk')
    else if (!party.dust) rest.push(party)
  }
  rest
    .sort(
      (a, b) =>
        b.usd_moved - a.usd_moved || (a.address < b.address ? -1 : a.address > b.address ? 1 : 0)
    )
    .slice(0, PLAIN_PARTY_LIMIT)
    .forEach((party) => checks.set(party.address, 'top_by_usd'))
  return checks
}

// ---------------------------------------------------------------- the roll-up

const isSanctionedReason = (reason: Reason): boolean =>
  reason.word === 'sanctioned' ||
  (reason.word === 'malicious' && reason.value?.toLowerCase() === 'sanctioned') ||
  (reason.word === 'mark' && reason.value === 'SANCTIONED')

const isMaliciousReason = (reason: Reason): boolean =>
  !isSanctionedReason(reason) &&
  reason.word !== 'claim' &&
  (reason.word === 'malicious' || (reason.question === 'evidence' && reason.level === 'critical'))

const MIXER_VALUES = new Set(['mixer_withdrawer', 'mixer_depositor', 'mixer'])
const isMixerReason = (reason: Reason): boolean =>
  reason.word === 'mixer' ||
  (reason.question === 'judgement' && MIXER_VALUES.has((reason.value ?? '').toLowerCase()))

const isPatternReason = (reason: Reason): boolean => reason.question === 'judgement' && !isMixerReason(reason)

type TouchKind = keyof Touches

/** The touch kinds of a list of reasons, each with the first reason that gives it. */
function touchReasonsOf(reasons: readonly Reason[]): Map<TouchKind, Reason> {
  const found = new Map<TouchKind, Reason>()
  const tests: Array<[TouchKind, (reason: Reason) => boolean]> = [
    ['malicious', isMaliciousReason],
    ['sanctioned', isSanctionedReason],
    ['mixer', isMixerReason],
    ['pattern', isPatternReason],
  ]
  for (const [kind, test] of tests) {
    const reason = reasons.find(test)
    if (reason) found.set(kind, reason)
  }
  return found
}

/**
 * The touch kinds of a party itself. A card of the next words names its
 * malicious and sanctioned cases in case_judgements; a node label Mixer is a
 * mixer.
 */
function partyTouchReasonsOf(row: Record<string, unknown> | undefined, screen: Pick<Screen, 'reasons'>): Map<TouchKind, Reason> {
  const found = touchReasonsOf(screen.reasons)
  if (!row) return found
  const marks = cardMarksOf(row)
  const fallback = screen.reasons.find((reason) => reason.question !== 'model') ?? screen.reasons[0]
  if (marks.next_words) {
    const caseReason = screen.reasons.find((reason) => reason.word === 'malicious') ?? fallback
    if (marks.sanctioned && caseReason) found.set('sanctioned', caseReason)
    if (!marks.sanctioned) found.delete('sanctioned')
    if (hasMaliciousAct(marks) && caseReason) found.set('malicious', caseReason)
    else if (!hasMaliciousAct(marks)) found.delete('malicious')
  }
  if (!found.has('mixer') && strings(row.node_labels).some((label) => label.toLowerCase() === 'mixer')) {
    found.set('mixer', {
      word: 'mixer',
      question: 'identity',
      level: 'none',
      plain: 'The graph marks this address as a mixer.',
    })
  }
  return found
}

/** The word a party raises the transaction word by: an account its whole word; any other party its label or mark level only. */
export function raisingWordOf(party: { screen: Pick<Screen, 'kind' | 'word' | 'rules_word' | 'set_by'> }): { word: RiskWord; set_by: SetBy } {
  const screen = party.screen
  if (screen.kind === 'account') return { word: screen.word, set_by: screen.set_by }
  if (screen.set_by === 'mark') return { word: screen.word, set_by: 'mark' }
  // rules_word is a level of the rules questions: none, or a word a label proves.
  const rules = screen.rules_word
  return rules === 'none' ? { word: 'unscored', set_by: 'none' } : { word: rules as RiskWord, set_by: 'rules' }
}

const usdMovedOf = (party: Party): number => (party.usd_in ?? 0) + (party.usd_out ?? 0)

/** risk.word: the highest raising word over the checked side, the most USD moved first on a tie; unscored when none speaks. */
export function rollUp(parties: readonly Party[], sideChecked: Side): TransactionRisk {
  let best: { party: Party; word: RiskWord; set_by: SetBy } | null = null
  for (const party of parties) {
    if (!onSide(party.side, sideChecked)) continue
    const raised = raisingWordOf(party)
    if (raised.word === 'unscored') continue
    const rank = riskWordRank(raised.word)
    if (
      !best ||
      rank > riskWordRank(best.word) ||
      (rank === riskWordRank(best.word) && usdMovedOf(party) > usdMovedOf(best.party))
    ) {
      best = { party, ...raised }
    }
  }
  return {
    word: best?.word ?? 'unscored',
    raised_by: best?.party.address ?? null,
    raised_by_role: best?.party.roles[0] ?? null,
    set_by: best?.set_by ?? 'none',
  }
}

// ---------------------------------------------------------------- the answer

export interface TransactionRiskInput {
  network: string
  txHash: string
  me: string | null
  /** Every member read: batch 1, the screen and the full checks. */
  members: Map<string, Member>
  dictionary: CardWords
  exchangeRows: ExchangeEntry[]
  /** The block the warehouse holds facts through, or null when not known. */
  warehouseThrough?: number | null
  surroundings?: boolean
  reads: ReadCount
}

const emptyTouches = (): Touches => ({ malicious: [], sanctioned: [], mixer: [], pattern: [] })

/** The answer from every member read. Pure: the shell sends the reads, this decides. */
export function transactionRiskOf(
  input: TransactionRiskInput
): { result: AmlTransactionRiskResult } | { failure: string } {
  const { network, txHash, me, dictionary, exchangeRows } = input
  const read = readTransaction(txHash, me, input.members)
  if ('failure' in read) return { failure: read.failure }
  const result: AmlTransactionRiskResult = {
    schema: AML_TRANSACTION_RISK_SCHEMA,
    tool: AML_TRANSACTION_RISK_TOOL,
    network,
    found: read.found,
    transaction: read.transaction,
    me,
    direction: read.direction,
    side_checked: read.side_checked,
    movements: read.movements,
    movements_truncated: read.movements_truncated,
    parties: [],
    risk: { word: 'unscored', raised_by: null, raised_by_role: null, set_by: 'none' },
    touches: emptyTouches(),
    source_of_funds: [],
    not_read: [...read.not_read],
    reads: input.reads,
  }
  if (!read.found) return { result }

  const through = input.warehouseThrough ?? null
  const height = read.transaction.block_height
  if (read.no_movements && through !== null && height !== null && height > through) {
    result.not_read.push({
      part: 'movements',
      code: 'warehouse_behind',
      reason: `the transaction is in block ${height} and the facts warehouse holds blocks through ${through}: its movements are not read yet, and its parties come from the chain row only`,
    })
  }

  const addresses = read.parties.map((party) => party.address)
  const screens = screenRowsOf(addresses, input.members)
  result.not_read.push(...screens.not_read)
  const checks = fullChecksOf(read, screens, dictionary)
  const members = new Map(input.members)
  const rowsByAddress = screens.rows

  for (const draft of read.parties) {
    const row = rowsByAddress.get(draft.address)
    const screen = screenOf(row, dictionary)
    const reason = checks.get(draft.address) ?? null
    let answer: AmlAddressRiskResult | null = null
    if (reason !== null) {
      const prefix = fullCheckPrefix(draft.address)
      members.set(`${prefix}node`, { id: `${prefix}node`, ok: true, results: row ? [row] : [] })
      const built = addressRiskFromMembers(network, draft.address, members, dictionary, exchangeRows, prefix, {
        surroundings: input.surroundings === true,
        hubGuard: true,
        facts: true,
      })
      if ('failure' in built) {
        result.not_read.push({ part: 'full_check', code: 'not_answered', reason: built.failure, address: draft.address })
      } else {
        answer = built.result
        for (const entry of answer.not_read) result.not_read.push({ ...entry, address: draft.address })
      }
    }
    result.parties.push({
      address: draft.address,
      roles: draft.roles,
      side: draft.side,
      usd_in: draft.usd_in,
      usd_out: draft.usd_out,
      dust: draft.dust,
      check: answer ? 'full' : 'screen',
      full_check_reason: answer ? reason : null,
      screen,
      answer,
    })
  }

  result.risk = rollUp(result.parties, read.side_checked)
  result.touches = touchesOf(result.parties, rowsByAddress)
  result.source_of_funds = sourceOfFundsOf(result.parties)
  return { result }
}

/** The touches: each party's own (step 0), then each risky partner of a full check (step 1, via the party). */
export function touchesOf(
  parties: readonly Party[],
  rows: Map<string, Record<string, unknown>>
): Touches {
  return groupedTouches(
    parties.map((p) => ({
      address: p.address,
      roles: p.roles,
      screen: p.screen,
      partners: p.answer?.exposure?.with_risk ?? [],
    })),
    rows
  )
}

/** Both versions screen the party itself and only its direct money partners. */
export function groupedTouches<R extends string>(
  parties: readonly {
    address: string
    roles: R[]
    screen: Pick<Screen, 'reasons'>
    partners: readonly { address: string; reasons: Reason[] }[]
  }[],
  rows: Map<string, Record<string, unknown>>
) {
  type Finding = Omit<Touch, 'roles'> & { roles: R[] }
  const touches: Record<TouchKind, Finding[]> = {
    malicious: [],
    sanctioned: [],
    mixer: [],
    pattern: [],
  }
  const rolesOf = new Map(parties.map((party) => [party.address, party.roles]))
  const seen = new Set<string>()
  const add = (kind: TouchKind, touch: Finding) => {
    const key = `${kind}|${touch.address}|${touch.step}|${touch.via ?? ''}`
    if (seen.has(key)) return
    seen.add(key)
    touches[kind].push(touch)
  }
  for (const party of parties) {
    for (const [kind, reason] of partyTouchReasonsOf(rows.get(party.address), party.screen)) {
      add(kind, { address: party.address, roles: party.roles, step: 0, via: null, reason })
    }
  }
  for (const party of parties) {
    for (const partner of party.partners) {
      for (const [kind, reason] of touchReasonsOf(partner.reasons)) {
        add(kind, {
          address: partner.address,
          roles: rolesOf.get(partner.address) ?? [],
          step: 1,
          via: party.address,
          reason,
        })
      }
    }
  }
  return touches
}

/** Where the paying side's money came from: each fully checked party of the input side, its exchange and risky senders. */
export function sourceOfFundsOf(parties: readonly Party[]): SourceOfFunds[] {
  return parties
    .filter((party) => party.answer?.found === true && party.side !== 'output')
    .map((party) => {
      const answer = party.answer!
      const sendersRead =
        answer.exposure !== null &&
        !answer.exposure.hub &&
        !answer.not_read.some((entry) => entry.part === 'senders')
      return {
        address: party.address,
        roles: party.roles,
        senders_read: sendersRead,
        exchanges: answer.exchange_ends.filter((end) => end.direction === 'sent_to_subject'),
        risky_senders: (answer.exposure?.with_risk ?? []).filter(
          (partner) => partner.direction === 'sent_to_subject'
        ),
      }
    })
}

// ---------------------------------------------------------------- the shell

/** aml_transaction_risk, {network, tx_hash, me?, surroundings?}. Every argument is checked before a read is sent. */
async function readAmlTransactionRisk(
  args: unknown,
  deps: TransactionRiskDependencies
): Promise<ToolOutcome> {
  const record = isRecord(args) ? args : {}
  let network: string
  try {
    network = normalizeDexNetwork(record.network)
  } catch (err) {
    return failedWith(
      err instanceof DexRegistryError ? err.message : `invalid_network: ${(err as Error).message}`
    )
  }
  const transactionId = parseTransactionId(network, record.tx_hash)
  if (transactionId === null) {
    return failedWith(`invalid_tx_hash: tx_hash is required: ${TRANSACTION_ID_TEXT}. It names a mined transaction.`)
  }
  let me: string | null = null
  if (record.me !== undefined && record.me !== null && record.me !== '') {
    const rawMe = typeof record.me === 'string' ? record.me.trim() : ''
    const key = transactionId.kind === 'extrinsic' ? parseNetworkAddress(network, rawMe) : null
    if (key ? !key.ok : !ADDRESS_INPUT.test(rawMe)) {
      return failedWith(
        `invalid_me: me is your own address, ${key ? 'the full Bittensor account key of 48 characters' : '0x plus 40 hex characters'}, or left out.`
      )
    }
    me = key?.ok ? key.address : rawMe.toLowerCase()
  }
  if (record.surroundings !== undefined && typeof record.surroundings !== 'boolean') {
    return failedWith('invalid_surroundings: surroundings is true or false.')
  }
  const txHash = transactionId.id
  const surroundings = record.surroundings === true

  const unavailable = await deps.unavailable?.()
  if (unavailable) {
    return failedWith(
      `No transaction risk read was sent: ${unavailable} There is no answer yet, which is not "no risk": try again later.`
    )
  }
  let dictionary: CardWords
  try {
    dictionary = await cardDictionariesOf(deps.loadAddressCard, {
      next: deps.loadAddressCardNext,
      severity: deps.loadAddressCardV5,
    })
  } catch (err) {
    return failedWith(
      `No transaction risk read was sent: the address card dictionary did not load (${(err as Error).message}). ` +
        'There is no answer yet, which is not "no risk".'
    )
  }
  let exchangeRows: ExchangeEntry[] = []
  try {
    exchangeRows = (await deps.loadExchangeRegistry(network)).document.rows
  } catch {
    // The lookup only names an exchange; the graph reads still answer.
  }

  const reads: ReadCount = { batches: 0, queries: 0 }
  const members = new Map<string, Member>()
  let lastChainBatchAt: number | null = null
  // One batch at a time: the hosted free tier lets a caller hold one request open.
  // A batch with chain reads waits until a second has passed since the last one.
  const sendOnce = async (queries: Batch): Promise<void> => {
    for (const batch of packBatches(queries)) {
      if (batch.some((query) => query.query.startsWith('USE chain'))) {
        const wait = lastChainBatchAt === null ? 0 : lastChainBatchAt + CHAIN_BATCH_SPACING_MS - Date.now()
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
        lastChainBatchAt = Date.now()
      }
      reads.batches += 1
      reads.queries += batch.length
      let answer: GraphAnswer
      let failure: string | null = null
      try {
        answer = await deps.graphQueryBatch({ network, queries: batch })
        const answered = membersOf(answer)
        if (answered.size > 0) {
          for (const [id, member] of answered) members.set(id, member)
          continue
        }
        failure = answer.isError === true ? refusalOf(answer).text : 'the batch answer held no reads'
      } catch (err) {
        failure = deps.describeFailure(err)
      }
      for (const { id } of batch) members.set(id, { id, ok: false, error: failure })
    }
  }
  // A read the host refused as chain_busy (other callers share its chain calls) is sent once more.
  const send = async (queries: Batch): Promise<void> => {
    await sendOnce(queries)
    const busy = queries.filter(({ id }) => {
      const member = members.get(id)
      return member?.ok === false && JSON.stringify(member.error ?? '').includes('chain_busy')
    })
    if (busy.length > 0 && mayResubmitGraphCall()) await sendOnce(busy)
  }

  // Batch 1: the chain row and the facts rows by hash, and me's rows.
  if (transactionId.kind === 'hash') await send(transactionReadQueries(txHash, me))
  else {
    // The facts of an extrinsic are read by its id and its day, which the block gives.
    await send(extrinsicBlockQueries(transactionId.block))
    const day = textOrNull(memberRows(members.get('chain'))[0]?.block_date)
    if (day !== null && /^\d{4}-\d{2}-\d{2}$/.test(day)) {
      await send(factsQueries(`t.tx_id = "${txHash}" AND t.block_date = "${day}"`, me))
    }
  }
  const read = readTransaction(txHash, me, members)
  if ('failure' in read) {
    return failedWith(
      `The transaction risk read failed: ${read.failure} This is not "no risk": send the same call again once.`
    )
  }
  let warehouseThrough: number | null = null
  if (read.found) {
    if (read.no_movements && deps.warehouseThrough) {
      try {
        warehouseThrough = await deps.warehouseThrough(network)
      } catch {
        warehouseThrough = null
      }
    }
    // The screen: every party, 25 to a read.
    const addresses = read.parties.map((party) => party.address)
    await send(screenQueries(addresses).map(({ id, query }) => ({ id, query })))
    const screens = screenRowsOf(addresses, members)
    const checks = fullChecksOf(read, screens, dictionary)
    // The full checks: the rest of a direct call, then the delegate's Contract read.
    const full = [...checks.keys()]
    await send(full.flatMap((address) => fullCheckQueries(address, screens.rows.get(address), dictionary)))
    await send(full.flatMap((address) => delegateQueries(members, fullCheckPrefix(address))))
  }
  const built = transactionRiskOf({
    network,
    txHash,
    me,
    members,
    dictionary,
    exchangeRows,
    warehouseThrough,
    surroundings,
    reads,
  })
  if ('failure' in built) {
    return failedWith(
      `The transaction risk read failed: ${built.failure} This is not "no risk": send the same call again once.`
    )
  }
  return answered(built.result)
}

/** aml_transaction_risk: version 2 by default, version 3 on request. */
export async function handleAmlTransactionRisk(args: unknown, deps: TransactionRiskDependencies): Promise<ToolReply> {
  const { handleRiskVersion } = await import('./versioned-risk.js')
  return handleRiskVersion('aml_transaction_risk', args, deps.riskView, async () =>
    respond('aml_transaction_risk', args, await readAmlTransactionRisk(args, deps))
  )
}
