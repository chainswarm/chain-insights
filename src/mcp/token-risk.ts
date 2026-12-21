/**
 * aml_evm_token_risk: what about this token, or this pool?
 *
 * A local tool of the proxy, built on the address answer of aml_address_risk.
 * At most six graph_query_batch calls, each of at most 20 reads, on USE
 * topology (and, for the buy check, USE facts and USE chain):
 *
 *   1  the subject's node alone (card, model, token facts, pool sums, link
 *      count): not found, or a wallet, ends here;
 *   2  its money senders and receivers (never for a hub: a zero address, or
 *      more than HUB_DEGREE links), its deployment, and its pool parts and assets;
 *   3  a token: its pools and providers (four whole-chain reads by asset,
 *      first in the batch), its founder (the full address answer), its
 *      factory and the founder's gas wallets. A pool: its tokens and its
 *      deployer;
 *   4  a token: the node and the deployment of each of the 10 biggest pools
 *      that has its own address. A pool manager is one row and is not read.
 *      Beside it, in its own batch, the liquidity pull of the 5 biggest of
 *      them: the first adder's removal and the pool's first trade;
 *   5  the block time of each removal that came after the first trade.
 *
 * Batch 3 of a token also carries the buy check (src/mcp/token-buy-check.ts):
 * the Contract read and the Holder read of USE facts, and the first adder of
 * each pool. Each is a fact, named in not_read when its read fails, and never
 * changes the word.
 *
 * The founder is the wallet that sent the deployment (`tx_origin`), never the
 * factory contract every launchpad token shares. The token's word is the
 * highest of the token's own, the founder's and each detailed pool's own; a
 * pool manager, a factory, a gas wallet, an adder and a remover carry their
 * own word or none and never raise it. A part that was not read is named in not_read and never shown as
 * "none found".
 *
 * The tool states, the host judges: no hint, no summary, no verdict. The only
 * prose is each reason's fixed plain sentence from the card dictionary.
 */

import { RISK_V3_READING } from './result/risk-v3.js'
import { cardDictionariesOf, type LoadedAddressCard } from './address-card.js'
import { TWIN_RAISE_RULE } from './body-risk.js'
import { MALICIOUS_LABEL_RULE } from './malicious-labels.js'
import type { CardWords } from './risk-word.js'
import {
  ADDRESS_INPUT,
  SURROUNDINGS_NODE_LIMIT,
  hubOf,
  addressNodeQuery,
  addressPartnerQuery,
  addressRiskFromMembers,
  type AddressKind,
  type AddressRisk,
  type AmlAddressRiskResult,
  type ExchangeEnd,
  type Exposure,
  type ModelScore,
  type SurroundingsLink,
  type SurroundingsNode,
} from './address-risk.js'
import {
  DexRegistryError,
  dexManagerOf,
  dexOfAddress,
  normalizeDexNetwork,
  type DexEntry,
  type LoadedRegistry,
} from './dex-registry.js'
import type { ExchangeEntry, LoadedExchangeRegistry } from './exchange-registry.js'
import {
  POOLS_DETAILED,
  POOL_NODE_COLUMNS,
  POOLS_READ_LIMIT,
  PROVIDERS_READ_LIMIT,
  deploymentQuery,
  gasWalletsQuery,
  partyOf,
  poolAssetsQuery,
  poolFactsOf,
  poolListingsFromGroups,
  poolListingsOf,
  poolPartiesOf,
  poolPartiesQuery,
  timeText,
  tokenPoolsQuery,
  tokenProvidersQuery,
  type Party,
  type PoolFacts,
  type PoolListing,
} from './pool-risk.js'
import { riskWordRank, splitCardEntry, type RiskWord, type SetBy } from './risk-word.js'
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
import {
  LIQUIDITY_PULL_POOLS,
  blockTimeQuery,
  contractPowersOf,
  contractPowersQuery,
  firstAddersOf,
  firstAddersQuery,
  firstTradeQuery,
  holderShareOf,
  holdersQuery,
  liquidityPullOf,
  removalQuery,
  type ContractPowers,
  type HolderShare,
  type LiquidityPull,
} from './token-buy-check.js'
import { answered, failedWith, respond, type ToolOutcome, type ToolReply } from './result/decide.js'

export const AML_TOKEN_RISK_TOOL = 'aml_evm_token_risk' as const
export const AML_TOKEN_RISK_SCHEMA = 'chain-insights.aml-token-risk.v1' as const
export const AML_TOKEN_RISK_TITLE = 'Token risk'

export const TOKEN_RISK_READING_RULE =
  'The tool states facts and measures; you write the judgement: say which reasons and whose word you rely on, ' +
  'say when a word comes from the model alone (set_by model) that it is a prediction, never call a token or a pool safe, ' +
  'and name a part listed in not_read as not read, never as none found.'

/** How a host reads a peak in a token answer. */
export const TOKEN_RISK_PEAK_RULE =
  'A risk block (risk.own, the founder risk, a pool risk) that carries peak_day holds the highest risk the model ever saw for that address, set on that day: ' +
  'report that peak as the word, with its day, and current (the newest window) as context beside it, as its reading says ' +
  '("highest risk ever seen: HIGH (0.92), on 2024-05-14; current: LOW (0.08) as of 2026-12-08"); a block with no peak_day names no day.'

export const AML_TOKEN_RISK_DESCRIPTION =
  `${RISK_V3_READING} Read body.word for the verdict and body.risk for the contract’s own assessment. Read body.parties for each other wallet’s risk, exposure and counterparties. The following field names describe version 2 (default). ` +
  'Answers what is known about one token contract or one pool: the token and how it was deployed, its founder (the wallet that sent the deployment, with its own risk answer and money partners), ' +
  'the factory or launchpad that deployed it (such as Virtuals; factory.name comes from the exchange registry, or from the token launchpad identity, and named_by says which), the first accounts that paid the founder (gas wallets), and its pools with their liquidity, their 5 biggest adders and removers. ' +
  'A wallet is no token: ask aml_address_risk about a wallet. A ticker is no address: call meta_evm_token_lookup first. ' +
  'risk.word is the highest of the token own word, its founder word and each detailed pool own word, and raised_by says whose (raised_by_address names it); risk.own is the token own risk block. ' +
  'A factory or launchpad, a first funder and a liquidity provider never raise the word: each carries its own beside it. ' +
  'Every word is the higher of what labels prove and what the risk model predicts; unscored is not low and not safe. ' +
  `${TOKEN_RISK_PEAK_RULE} ` +
  `${MALICIOUS_LABEL_RULE} ` +
  `${TWIN_RAISE_RULE} ` +
  'A pool row is one address: the pools inside one pool manager (such as Uniswap v4) are answered as one row for the manager (is_manager true), with its providers and this token side, not pool by pool; a manager row carries no word and never raises it, and a manager asked about itself lists no adders, removers or tokens (pool_tokens is empty): its parties and its tokens are answered per token, so ask the token. ' +
  'pools_found counts every pool address of the token (up to 500); only the 10 biggest are detailed (detail true), pools_truncated says when more exist; providers and token_side count every provider of a pool; parties_truncated says the 5 biggest adders and removers of a pool may miss a party. ' +
  'A token answer also carries three facts for a buyer, each named in not_read when its read fails, none of which changes risk.word or set_by: ' +
  'contract is what the code lets its owner do (capabilities: such as the owner can mint new tokens, block an address, pause transfers, set a fee, replace the code; observed: what the chain shows it did; classified false: not classified yet, never safe); ' +
  'liquidity_pull is, per pool, the first liquidity adder and the share of what it added that it took back out after the pool first traded (removed_share, with removed_after_first_trade_utc the time of its last removal; 0 when every removal came before the first trade, null when the first trade is not known); ' +
  'holders is the 10 top holders with their balances in base units, and top10_share only when the total supply is known; a token the holder table has not reached yet has no holders part and is named in not_read with code not_filled: say its holders are not known yet, never that it has none. ' +
  'Say each in plain words as a fact: an owner who can mint, liquidity pulled, a few top holders; never call it a scam or a rug pull. ' +
  'A part listed in not_read was not read: it is never "none found". ' +
  `${TOKEN_RISK_READING_RULE} ` +
  'USD figures are tokens worth at day prices; null is unpriced, never 0. Write every address in full, all 42 characters. ' +
  'A hub (the zero address or the dead address, whatever its link count, or an address with more than 50,000 money links, such as a pool manager) has its counterparties not ranked: exposure.hub is true and not_read names counterparties; ask about one counterparty, or one token, instead. ' +
  'Pass surroundings: true for the nodes and links behind the answer, to draw.'

export const AML_TOKEN_RISK_ANNOTATIONS = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: false,
} as const
export const AML_TOKEN_RISK_ARGS = ['network', 'address', 'surroundings', 'result_version'] as const

/** The most batches one answer sends, and the most reads in one batch. */
export const BATCH_LIMIT = 6
export const BATCH_MEMBER_LIMIT = 20

/** A token's node read adds its facts and, for a pool, its sums. */
const SUBJECT_COLUMNS = [
  'a.token_standard AS token_standard',
  'a.contract_creation_timestamp AS contract_creation_timestamp',
  ...POOL_NODE_COLUMNS,
]

export type AskedAs = 'token' | 'pool' | 'address'
export type RaisedBy = 'token' | 'founder' | 'pool'

/** The Head read of the block the holder table is filled through; null on a server that does not serve it. */
const HOLDERS_HEAD_QUERY = 'USE chain MATCH (h:Head) RETURN h.holders_through_block AS holders_through_block'

/** The holders part when the Holder read answered no row: the holder table has not reached the token. */
export function holdersNotFilled(filledThrough: number | null) {
  const where =
    filledThrough === null
      ? 'it is still being filled from the first block'
      : `it is filled from the first block through block ${filledThrough} so far`
  return {
    part: 'holders',
    code: 'not_filled',
    reason: `the holder table holds no balance of this token yet: ${where}, so its holders are not known`,
  } as const
}

export interface TokenRisk {
  word: RiskWord
  /** Who set the word of the party that raised it: rules, model, both; none when unscored. */
  set_by: SetBy
  /** The subject's own model score, or null. */
  score: number | null
  raised_by: RaisedBy | null
  raised_by_address: string | null
  /** The subject's own risk block. */
  own: AddressRisk
}

export interface TokenNotRead {
  part: string
  code: string
  reason: string
  /** A part of one pool: the pool address. */
  pool?: string
}

export type FounderParty = Party & { exposure: Exposure | null; exchange_ends: ExchangeEnd[] }
export type FactoryParty = Party & {
  name: string | null
  /** How the name was found: the exchange registry row of the factory, the token's launchpad identity, or null when unnamed. */
  named_by: 'registry' | 'launchpad' | null
}

/**
 * The exchange registry key of a token's launchpad identity: the first part
 * of a `launchpad` card value (`virtuals:CIA:graduated` gives `virtuals`),
 * from its identity or any entry of its identities. Null when it has none.
 */
export function launchpadKeyOf(row: Record<string, unknown> | undefined): string | null {
  const values: string[] = []
  if (textOrNull(row?.identity) === 'launchpad') {
    const name = textOrNull(row?.identity_name)
    if (name) values.push(name)
  }
  for (const entry of strings(row?.identities)) {
    const { word, value } = splitCardEntry(entry)
    if (word === 'launchpad' && value) values.push(value)
  }
  for (const value of values) {
    const key = value.split(':')[0]?.trim().toLowerCase()
    if (key) return key
  }
  return null
}

/**
 * The name of a token's factory: its exchange registry row by address; else,
 * a token factory with no row of its own (it creates tokens, not pools), the
 * registry's name for the token's launchpad identity; else none.
 */
export function factoryNameOf(
  factory: string,
  tokenRow: Record<string, unknown> | undefined,
  dexRows: readonly DexEntry[]
): Pick<FactoryParty, 'name' | 'named_by'> {
  const row = dexOfAddress(factory, dexRows)
  if (row) return { name: row.display, named_by: 'registry' }
  const key = launchpadKeyOf(tokenRow)
  const launchpad = key ? dexRows.find((entry) => entry.dex === key) : undefined
  if (launchpad) return { name: launchpad.display, named_by: 'launchpad' }
  return { name: null, named_by: null }
}

export interface TokenSurroundingsNode extends Omit<SurroundingsNode, 'role'> {
  role:
    | 'subject'
    | 'founder'
    | 'factory'
    | 'deployer'
    | 'gas_wallet'
    | 'pool'
    | 'adder'
    | 'remover'
    | 'partner'
    | 'exchange_end'
}

export interface TokenSurroundingsLink extends Omit<SurroundingsLink, 'link'> {
  link: 'FLOWED_TO' | 'DEPLOYED_CONTRACT' | 'ADDED_LIQUIDITY' | 'REMOVED_LIQUIDITY'
}

export interface AmlTokenRiskResult {
  schema: typeof AML_TOKEN_RISK_SCHEMA
  tool: typeof AML_TOKEN_RISK_TOOL
  network: string
  address: string
  asked_as: AskedAs
  found: boolean
  token: {
    address: string
    standard: string | null
    created_utc: string | null
    identity: { word: string; name: string | null } | null
  } | null
  risk: TokenRisk
  model: ModelScore
  founder: FounderParty | null
  factory: FactoryParty | null
  deployment: { tx_id: string | null; created_utc: string | null; kind: string | null } | null
  gas_wallets: Party[]
  pools: PoolFacts[]
  /** Every pool address read; null when the providers read did not answer. */
  pools_found: number | null
  pools_truncated: boolean
  /** True when a providers rows read came back full: a pool's adders or removers may miss a party. */
  parties_truncated: boolean
  /** A pool answer: the tokens of the pool. */
  pool_tokens: Party[]
  /** A pool answer: the wallet that deployed the pool. */
  deployer: Party | null
  exposure: Exposure | null
  exchange_ends: ExchangeEnd[]
  /** A token: what its code lets its owner do. A fact: it never changes the word. Absent when not read. */
  contract?: ContractPowers
  /** A token: per pool, the first liquidity adder and the share it took back out after the first trade. A fact. Absent when not read. */
  liquidity_pull?: LiquidityPull[]
  /** A token: its biggest holders. A fact. Absent when not read. */
  holders?: HolderShare
  not_read: TokenNotRead[]
  surroundings?: {
    nodes: TokenSurroundingsNode[]
    links: TokenSurroundingsLink[]
    truncated: boolean
  }
}

export interface TokenRiskDependencies {
  riskView?: import('./risk-view.js').RiskViewCall
  loadAddressCard: () => Promise<LoadedAddressCard | null>
  /** The next words' dictionary (registry/address-card-next.json). Without it a card on the next words reads its words as unknown. */
  loadAddressCardNext?: () => Promise<LoadedAddressCard | null>
  /** The severity words' dictionary (registry/address-card-v5.json), the same way. Without it a card of version 5 is read by the next words. */
  loadAddressCardV5?: () => Promise<LoadedAddressCard | null>
  loadExchangeRegistry: (network: string) => Promise<LoadedExchangeRegistry>
  /** The exchange registry: it names a factory. */
  loadDexRegistry: (network: string) => Promise<LoadedRegistry>
  graphQueryBatch: (args: {
    network: string
    queries: Array<{ id: string; query: string }>
  }) => Promise<GraphAnswer>
  unavailable?: () => Promise<string | undefined> | string | undefined
  describeFailure: (err: unknown) => string
}

/** What the node labels make of the subject: a launchpad pair carries Token and Pool, and Pool wins. */
export function askedAsOf(nodeLabels: readonly string[]): AskedAs {
  if (nodeLabels.includes('Pool')) return 'pool'
  if (nodeLabels.includes('Token')) return 'token'
  return 'address'
}

/** The deployment of a contract: its founder (tx_origin, else the deployer) and its factory. */
export interface Deployment {
  deployer: string | null
  /** The factory the deployment names, whoever sent it. */
  factory_address: string | null
  founder: string | null
  factory: string | null
  tx_id: string | null
  kind: string | null
  created_utc: string | null
}

export function deploymentOf(row: Record<string, unknown> | undefined): Deployment | null {
  if (!row) return null
  const deployer = addressOrNull(row.deployer)
  const founder = addressOrNull(row.tx_origin) ?? deployer
  const kind = textOrNull(row.kind)
  const factoryAddress = addressOrNull(row.factory_address)
  const factory =
    kind?.toLowerCase() === 'factory' && factoryAddress !== null && factoryAddress !== founder
      ? factoryAddress
      : null
  return {
    deployer,
    factory_address: factoryAddress,
    founder,
    factory,
    tx_id: textOrNull(row.tx_id),
    kind,
    created_utc: timeText(row.block_timestamp),
  }
}

/** The word of an answer: the highest of the candidates, the first on a tie; unscored when none speaks. */
export type Candidate = { by: RaisedBy; address: string; risk: AddressRisk }

export function raisedWordOf(own: AddressRisk, candidates: Candidate[]): TokenRisk {
  let best: Candidate | null = null
  for (const candidate of candidates) {
    if (candidate.risk.word === 'unscored') continue
    if (!best || riskWordRank(candidate.risk.word) > riskWordRank(best.risk.word)) best = candidate
  }
  return {
    word: best?.risk.word ?? 'unscored',
    set_by: best?.risk.set_by ?? 'none',
    score: own.score,
    raised_by: best?.by ?? null,
    raised_by_address: best?.address ?? null,
    own,
  }
}

type Batch = Array<{ id: string; query: string }>

/** Sends one batch; a call that throws or holds no reads answers every read as not read, with why. */
async function sendBatch(
  deps: TokenRiskDependencies,
  network: string,
  queries: Batch
): Promise<Map<string, Member>> {
  let answer: GraphAnswer
  try {
    answer = await deps.graphQueryBatch({ network, queries })
  } catch (err) {
    return failedMembers(queries, deps.describeFailure(err))
  }
  const members = membersOf(answer)
  if (members.size > 0) return members
  const text = answer.isError === true ? refusalOf(answer).text : 'the batch answer held no reads'
  return failedMembers(queries, text)
}

function failedMembers(queries: Batch, error: string): Map<string, Member> {
  return new Map(queries.map(({ id }) => [id, { id, ok: false, error }]))
}

const poolId = (index: number, part: 'node' | 'deployment') => `pool${index}_${part}`

/** The answer's not-read entry of one member, or null when it answered. */
function notReadOf(
  part: string,
  id: string,
  members: Map<string, Member>,
  pool?: string
): TokenNotRead | null {
  const member = members.get(id)
  if (memberAnswered(member)) return null
  return { part, ...memberRefusal(id, member), ...(pool ? { pool } : {}) }
}

/** The founder party from its full address answer. */
function founderOf(address: string, answer: AmlAddressRiskResult): FounderParty {
  return {
    role: 'founder',
    address,
    risk: answer.risk,
    kind: answer.kind,
    identity: answer.identity,
    ...(answer.body ? { body: answer.body } : {}),
    exposure: answer.exposure,
    exchange_ends: answer.exchange_ends,
  }
}

/** aml_evm_token_risk, {network, address, surroundings?}. Every argument is checked before a read is sent. */
async function readAmlTokenRisk(
  args: unknown,
  deps: TokenRiskDependencies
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
  const raw = typeof record.address === 'string' ? record.address.trim() : ''
  if (!ADDRESS_INPUT.test(raw)) {
    return failedWith(
      'invalid_address: address is required: the token contract or the pool, 0x plus 40 hex characters. ' +
        'A ticker or a name is not an address: call meta_evm_token_lookup first.'
    )
  }
  if (record.surroundings !== undefined && typeof record.surroundings !== 'boolean') {
    return failedWith('invalid_surroundings: surroundings is true or false.')
  }
  const address = raw.toLowerCase()
  const drawing = record.surroundings === true

  const unavailable = await deps.unavailable?.()
  if (unavailable) {
    return failedWith(
      `No token risk read was sent: ${unavailable} There is no answer yet, which is not "no risk": try again later.`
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
      `No token risk read was sent: the address card dictionary did not load (${(err as Error).message}). ` +
        'There is no answer yet, which is not "no risk".'
    )
  }
  let exchangeRows: ExchangeEntry[] = []
  try {
    exchangeRows = (await deps.loadExchangeRegistry(network)).document.rows
  } catch {
    // The lookup only names an exchange wallet; the graph reads still answer.
  }
  let dexRows: DexEntry[] = []
  try {
    dexRows = (await deps.loadDexRegistry(network)).document.rows
  } catch {
    // The registry only names a factory.
  }

  // Call 1: the subject node alone (about 50 ms): found or not, what it is, and whether it is a hub.
  let answer: GraphAnswer
  try {
    answer = await deps.graphQueryBatch({
      network,
      queries: [{ id: 'node', query: addressNodeQuery(address, SUBJECT_COLUMNS) }],
    })
  } catch (err) {
    return failedWith(
      `The token risk read failed: ${deps.describeFailure(err)} This is not "no risk": send the same call again once.`
    )
  }
  const members1 = membersOf(answer)
  if (members1.size === 0) {
    const text = answer.isError === true ? refusalOf(answer).text : 'the batch answer held no reads'
    return failedWith(`The token risk read failed: ${text} This is not "no risk".`)
  }
  const nodeMember = members1.get('node')
  if (!memberAnswered(nodeMember)) {
    return failedWith(
      `The token risk read failed: ${memberRefusal('node', nodeMember).reason} This is not "no risk": send the same call again once.`
    )
  }
  const nodeRow = memberRows(nodeMember)[0]
  const isManager = dexManagerOf(address, dexRows) !== null
  // A pool manager of the exchange registry is asked as a pool: the graph labels no manager :Pool.
  const askedAs: AskedAs = !nodeRow
    ? 'address'
    : isManager
      ? 'pool'
      : askedAsOf(strings(nodeRow.node_labels))

  // Call 2, for a token or a pool: its money partners (never for a hub), its deployment and its pool parts.
  if (askedAs !== 'address') {
    const hub = hubOf(address, nodeRow) !== null
    const rest: Batch = [
      ...(hub
        ? []
        : [
            { id: 'in', query: addressPartnerQuery(address, 'in') },
            { id: 'out', query: addressPartnerQuery(address, 'out') },
          ]),
      { id: 'deployment', query: deploymentQuery(address) },
      // A pool manager's parties and tokens span its whole book, and the reads time out (24 s on the
      // Uniswap v4 manager): they are answered per token.
      ...(isManager
        ? []
        : [
            { id: 'adders', query: poolPartiesQuery(address, 'adders') },
            { id: 'removers', query: poolPartiesQuery(address, 'removers') },
            { id: 'assets', query: poolAssetsQuery(address) },
          ]),
    ]
    for (const [id, member] of await sendBatch(deps, network, rest)) members1.set(id, member)
  }
  const subjectBuilt = addressRiskFromMembers(
    network,
    address,
    members1,
    dictionary,
    exchangeRows,
    '',
    {
      surroundings: drawing,
      hubGuard: true,
    }
  )
  if ('failure' in subjectBuilt) {
    return failedWith(
      `The token risk read failed: ${subjectBuilt.failure} This is not "no risk": send the same call again once.`
    )
  }
  const subject = subjectBuilt.result
  const notRead: TokenNotRead[] = subject.not_read.map((entry) => ({ ...entry }))

  const base: AmlTokenRiskResult = {
    schema: AML_TOKEN_RISK_SCHEMA,
    tool: AML_TOKEN_RISK_TOOL,
    network,
    address,
    asked_as: askedAs,
    found: subject.found,
    token: null,
    // A wallet or an address not found: its own word, raised by nobody else.
    risk: {
      ...raisedWordOf(subject.risk, []),
      word: subject.risk.word,
      set_by: subject.risk.set_by,
    },
    model: subject.model,
    founder: null,
    factory: null,
    deployment: null,
    gas_wallets: [],
    pools: [],
    pools_found: null,
    pools_truncated: false,
    parties_truncated: false,
    pool_tokens: [],
    deployer: null,
    exposure: null,
    exchange_ends: [],
    not_read: [],
  }
  if (askedAs === 'address') {
    // A wallet belongs to aml_address_risk: its own word, and nothing else read here.
    return answered(base)
  }

  const deployment = deploymentOf(memberRows(members1.get('deployment'))[0])
  const deploymentMissing = notReadOf('deployment', 'deployment', members1)
  if (deploymentMissing) notRead.push(deploymentMissing)

  const result: AmlTokenRiskResult = {
    ...base,
    exposure: subject.exposure,
    exchange_ends: subject.exchange_ends,
    deployment: deployment
      ? { tx_id: deployment.tx_id, created_utc: deployment.created_utc, kind: deployment.kind }
      : null,
  }
  const graph = new SurroundingsBuilder(drawing ? subject : null)

  if (askedAs === 'pool') {
    await answerPool({
      deps,
      network,
      address,
      members1,
      dictionary,
      dexRows,
      deployment,
      notRead,
      result,
      graph,
      subject,
    })
  } else {
    await answerToken({
      deps,
      network,
      address,
      dictionary,
      exchangeRows,
      dexRows,
      deployment,
      notRead,
      result,
      graph,
      subject,
      nodeRow: nodeRow!,
    })
  }
  result.not_read = notRead
  if (drawing) result.surroundings = graph.build()
  return answered(result)
}

interface Step {
  deps: TokenRiskDependencies
  network: string
  address: string
  dictionary: CardWords
  dexRows: DexEntry[]
  deployment: Deployment | null
  notRead: TokenNotRead[]
  result: AmlTokenRiskResult
  graph: SurroundingsBuilder
  subject: AmlAddressRiskResult
}

/** The exchange of a pool address: the manager's exchange, else its deployer's or factory's, else null. */
function exchangeOf(
  pool: string,
  deployment: Deployment | null,
  dexRows: readonly DexEntry[]
): string | null {
  const by = [pool, deployment?.deployer ?? null, deployment?.factory_address ?? null]
  const manager = dexManagerOf(pool, dexRows)
  if (manager) return manager.display
  for (const address of by) {
    if (address === null) continue
    const row = dexOfAddress(address, dexRows)
    if (row) return row.display
  }
  return null
}

/** A pool: its own word, its sums and parties from batch 1, its tokens and deployer from batch 2. */
async function answerPool(step: Step & { members1: Map<string, Member> }): Promise<void> {
  const {
    deps,
    network,
    address,
    members1,
    dictionary,
    dexRows,
    deployment,
    notRead,
    result,
    graph,
    subject,
  } = step
  const isManager = dexManagerOf(address, dexRows) !== null
  // A manager's parties are not read here (ask the token): none listed, and nothing named as not read.
  const adders = isManager
    ? []
    : poolPartiesOf('adder', memberRows(members1.get('adders')), dictionary)
  const removers = isManager
    ? []
    : poolPartiesOf('remover', memberRows(members1.get('removers')), dictionary)
  const parts: Array<readonly [string, string]> = [
    ...(isManager
      ? []
      : ([
          ['adders', 'adders'],
          ['removers', 'removers'],
          ['tokens', 'assets'],
        ] as const)),
  ]
  for (const [part, id] of parts) {
    const missing = notReadOf(part, id, members1)
    if (missing) notRead.push(missing)
  }
  const nodeRow = memberRows(members1.get('node'))[0] ?? null
  const facts = poolFactsOf({
    pool: address,
    exchange: exchangeOf(address, deployment, dexRows),
    isManager,
    detail: true,
    providers: numberOrNull(nodeRow?.provider_count),
    tokenSide: null,
    node: nodeRow,
    adders,
    removers,
    dictionary,
  })
  result.pools = [facts]
  result.pools_found = 1
  // A pool answers with its own word; a pool manager's word raises nothing.
  result.risk = isManager
    ? { ...raisedWordOf(subject.risk, []), word: subject.risk.word, set_by: subject.risk.set_by }
    : raisedWordOf(subject.risk, [{ by: 'pool', address, risk: subject.risk }])

  const tokens = strings(memberRows(members1.get('assets'))[0]?.assets)
    .map((asset) => addressOrNull(asset))
    .filter((asset): asset is string => asset !== null && asset !== address)
    .slice(0, 2)
  const deployerAddress = deployment?.founder ?? null
  const second: Batch = [
    ...tokens.map((token, index) => ({ id: `token${index}_node`, query: addressNodeQuery(token) })),
    ...(deployerAddress ? [{ id: 'deployer_node', query: addressNodeQuery(deployerAddress) }] : []),
  ]
  if (second.length > 0) {
    const members2 = await sendBatch(deps, network, second)
    tokens.forEach((token, index) => {
      const id = `token${index}_node`
      const missing = notReadOf('token', id, members2)
      if (missing) notRead.push(missing)
      else
        result.pool_tokens.push(
          partyOf('token', token, memberRows(members2.get(id))[0], dictionary)
        )
    })
    if (deployerAddress) {
      const missing = notReadOf('deployer', 'deployer_node', members2)
      if (missing) notRead.push(missing)
      else
        result.deployer = partyOf(
          'deployer',
          deployerAddress,
          memberRows(members2.get('deployer_node'))[0],
          dictionary
        )
    }
  }
  if (result.deployer && deployment?.deployer)
    graph.deployed(deployment.deployer, address, deployment.created_utc)
  if (result.deployer) graph.party(result.deployer, 'deployer')
  graph.pool(facts)
}

/** A token: its pools, founder, factory and gas wallets in batch 2; the biggest pools in batches 3 and 4. */
async function answerToken(
  step: Step & {
    exchangeRows: ExchangeEntry[]
    nodeRow: Record<string, unknown>
  }
): Promise<void> {
  const {
    deps,
    network,
    address,
    dictionary,
    exchangeRows,
    dexRows,
    deployment,
    notRead,
    result,
    graph,
    subject,
    nodeRow,
  } = step
  result.token = {
    address,
    standard: textOrNull(nodeRow.token_standard),
    created_utc: timeText(nodeRow.contract_creation_timestamp) ?? deployment?.created_utc ?? null,
    identity: subject.identity,
  }
  const founder = deployment?.founder ?? null
  const factory = deployment?.factory ?? null
  // The four whole-chain reads go first, each answering or refused on its own:
  // the grouped pools of each side (the exact count), then the providers rows (the parties).
  const second: Batch = [
    { id: 'pools_added', query: tokenPoolsQuery(address, 'added') },
    { id: 'pools_removed', query: tokenPoolsQuery(address, 'removed') },
    { id: 'providers_added', query: tokenProvidersQuery(address, 'added') },
    { id: 'providers_removed', query: tokenProvidersQuery(address, 'removed') },
    ...(founder
      ? [
          { id: 'founder_node', query: addressNodeQuery(founder) },
          { id: 'founder_in', query: addressPartnerQuery(founder, 'in') },
          { id: 'founder_out', query: addressPartnerQuery(founder, 'out') },
          { id: 'gas_wallets', query: gasWalletsQuery(founder) },
        ]
      : []),
    ...(factory ? [{ id: 'factory_node', query: addressNodeQuery(factory) }] : []),
    // The buy check: facts a host may cite, none of which changes the word.
    { id: 'contract', query: contractPowersQuery(address) },
    { id: 'holders', query: holdersQuery(address) },
    { id: 'holders_head', query: HOLDERS_HEAD_QUERY },
    { id: 'first_adders', query: firstAddersQuery(address) },
  ]
  const members2 = await sendBatch(deps, network, second)

  // The founder: the full address answer, with its money partners.
  if (founder) {
    const built = addressRiskFromMembers(
      network,
      founder,
      members2,
      dictionary,
      exchangeRows,
      'founder_'
    )
    if ('failure' in built) {
      notRead.push({
        part: 'founder',
        ...memberRefusal('founder_node', members2.get('founder_node')),
      })
    } else {
      result.founder = founderOf(founder, built.result)
      for (const entry of built.result.not_read) {
        notRead.push({
          ...entry,
          part: entry.part === 'senders' ? 'founder_senders' : 'founder_receivers',
        })
      }
    }
    const gasMissing = notReadOf('gas_wallets', 'gas_wallets', members2)
    if (gasMissing) notRead.push(gasMissing)
    for (const row of memberRows(members2.get('gas_wallets'))) {
      const wallet = addressOrNull(row.address)
      if (!wallet) continue
      result.gas_wallets.push(
        partyOf('gas_wallet', wallet, row, dictionary, {
          tokens_worth_usd: numberOrNull(row.tokens_worth_usd),
          first_seen_utc: utcOrNull(row.first_seen_timestamp),
        })
      )
    }
  }
  if (factory) {
    const missing = notReadOf('factory', 'factory_node', members2)
    if (missing) notRead.push(missing)
    else
      result.factory = {
        ...partyOf('factory', factory, memberRows(members2.get('factory_node'))[0], dictionary),
        ...factoryNameOf(factory, nodeRow, dexRows),
      }
  }

  // The buy check's contract and holders.
  const contractMissing = notReadOf('contract', 'contract', members2)
  if (contractMissing) notRead.push(contractMissing)
  else result.contract = contractPowersOf(memberRows(members2.get('contract')))
  const holdersMissing = notReadOf('holders', 'holders', members2)
  if (holdersMissing) notRead.push(holdersMissing)
  else {
    // No read serves a token's total supply yet: the top-10 share is left out.
    const holders = holderShareOf(memberRows(members2.get('holders')), null)
    // The whole table's fill height, when the server serves it: every listed balance holds
    // every transfer through it. A server without it leaves the rows' own lowest height.
    const filledThrough = notReadOf('holders', 'holders_head', members2)
      ? null
      : numberOrNull(memberRows(members2.get('holders_head'))[0]?.holders_through_block)
    // A token with no balance row is one the holder table has not reached yet: an empty
    // list would read as "no holders", so the part is named as not read instead.
    if (holders.top.length === 0) notRead.push(holdersNotFilled(filledThrough))
    else result.holders = filledThrough === null ? holders : { ...holders, through_block: filledThrough }
  }

  // The pools: every pool address of the grouped reads, the biggest detailed;
  // the parties of each pool from the providers rows.
  const partiesNotRead = (id: string) => notReadOf('pool_parties', id, members2)
  const rowsOf = (id: string) => (partiesNotRead(id) ? null : memberRows(members2.get(id)))
  const addedRows = rowsOf('providers_added')
  const removedRows = rowsOf('providers_removed')
  for (const id of ['providers_added', 'providers_removed']) {
    const missing = partiesNotRead(id)
    if (missing) notRead.push(missing)
  }
  for (const rows of [addedRows, removedRows]) {
    if (rows && rows.length >= PROVIDERS_READ_LIMIT && !result.parties_truncated) {
      result.parties_truncated = true
      notRead.push({
        part: 'pool_parties',
        code: 'truncated',
        reason: `a providers read came back full at ${PROVIDERS_READ_LIMIT} rows: the 5 biggest adders or removers of a pool may miss a party`,
      })
    }
  }
  const groupsMissing = notReadOf('pools', 'pools_added', members2)
  let listings: PoolListing[] = []
  if (!groupsMissing) {
    const removedMissing = notReadOf('pool_removals', 'pools_removed', members2)
    if (removedMissing) notRead.push(removedMissing)
    const groups = memberRows(members2.get('pools_added'))
    const removedGroups = removedMissing ? null : memberRows(members2.get('pools_removed'))
    listings = poolListingsFromGroups(groups, removedGroups, addedRows, removedRows)
    result.pools_found = listings.length
    if (groups.length >= POOLS_READ_LIMIT) {
      notRead.push({
        part: 'pools',
        code: 'truncated',
        reason: `the pools read came back full at ${POOLS_READ_LIMIT} pools: more pools exist`,
      })
    }
    if (removedGroups && removedGroups.length >= POOLS_READ_LIMIT) {
      notRead.push({
        part: 'pool_removals',
        code: 'truncated',
        reason: `the removals read came back full at ${POOLS_READ_LIMIT} pools: a pool not listed has its removed sum unknown`,
      })
    }
    result.pools_truncated = groups.length >= POOLS_READ_LIMIT || listings.length > POOLS_DETAILED
  } else {
    // The grouped read did not answer: the pools come from the providers rows, as far as they reach.
    notRead.push(groupsMissing)
    if (addedRows) {
      listings = poolListingsOf(addedRows, removedRows)
      result.pools_found = listings.length
      result.pools_truncated = listings.length > POOLS_DETAILED || result.parties_truncated
    }
  }
  const managerOf = (pool: string) => dexManagerOf(pool, dexRows)
  const detailed = listings.slice(0, POOLS_DETAILED)
  const poolQueries: Batch = []
  detailed.forEach((listing, index) => {
    if (managerOf(listing.pool)) return
    poolQueries.push({
      id: poolId(index, 'node'),
      query: addressNodeQuery(listing.pool, POOL_NODE_COLUMNS),
    })
    poolQueries.push({ id: poolId(index, 'deployment'), query: deploymentQuery(listing.pool) })
  })
  // The liquidity pull of the biggest pools with their own address, sent after the pool reads.
  const addersMissing = notReadOf('liquidity_pull', 'first_adders', members2)
  if (addersMissing) notRead.push(addersMissing)
  const firstAdders = addersMissing ? null : firstAddersOf(memberRows(members2.get('first_adders')))
  const pullPools = firstAdders
    ? listings
        .slice(0, POOLS_DETAILED)
        .filter((listing) => !managerOf(listing.pool) && firstAdders.has(listing.pool))
        .slice(0, LIQUIDITY_PULL_POOLS)
        .map((listing) => ({ pool: listing.pool, adder: firstAdders.get(listing.pool)! }))
    : []
  const pullQueries: Batch = pullPools.flatMap(({ pool, adder }, index) => [
    { id: `pull${index}_removal`, query: removalQuery(address, pool, adder.address) },
    { id: `pull${index}_trade`, query: firstTradeQuery(pool) },
  ])
  // One batch at a time: the hosted free tier lets a caller hold one request open, and a
  // second request sent beside it is asked to pay while the first holds the day's units.
  const poolMembers =
    poolQueries.length > 0 ? await sendBatch(deps, network, poolQueries) : new Map<string, Member>()
  const pullMembers =
    pullQueries.length > 0 ? await sendBatch(deps, network, pullQueries) : new Map<string, Member>()
  if (firstAdders) {
    result.liquidity_pull = await liquidityPullsOf({
      deps,
      network,
      address,
      pullPools,
      pullMembers,
      notRead,
    })
  }
  const candidates: Candidate[] = [
    { by: 'token', address, risk: subject.risk },
    ...(result.founder
      ? [{ by: 'founder' as const, address: result.founder.address, risk: result.founder.risk }]
      : []),
  ]
  listings.forEach((listing, index) => {
    const manager = managerOf(listing.pool)
    const detail = index < POOLS_DETAILED
    let node: Record<string, unknown> | null = null
    let poolDeployment: Deployment | null = null
    if (detail && !manager) {
      const missing = notReadOf('pool', poolId(index, 'node'), poolMembers, listing.pool)
      if (missing) notRead.push(missing)
      node = memberRows(poolMembers.get(poolId(index, 'node')))[0] ?? null
      poolDeployment = deploymentOf(memberRows(poolMembers.get(poolId(index, 'deployment')))[0])
    }
    const facts = poolFactsOf({
      pool: listing.pool,
      exchange: manager ? manager.display : exchangeOf(listing.pool, poolDeployment, dexRows),
      isManager: manager !== null,
      detail,
      providers: listing.providers,
      tokenSide: { added_usd: listing.added_usd, removed_usd: listing.removed_usd },
      node,
      adders: detail ? poolPartiesOf('adder', listing.adder_rows, dictionary) : [],
      removers: detail ? poolPartiesOf('remover', listing.remover_rows, dictionary) : [],
      dictionary,
    })
    result.pools.push(facts)
    if (facts.risk) candidates.push({ by: 'pool', address: facts.pool, risk: facts.risk })
  })
  result.risk = raisedWordOf(subject.risk, candidates)

  if (result.founder) graph.party(result.founder, 'founder')
  if (result.factory) graph.party(result.factory, 'factory')
  if (deployment?.deployer) graph.deployed(deployment.deployer, address, deployment.created_utc)
  for (const wallet of result.gas_wallets) {
    graph.party(wallet, 'gas_wallet')
    if (result.founder) {
      graph.link({
        from_address: wallet.address,
        to_address: result.founder.address,
        link: 'FLOWED_TO',
        tokens_worth_usd: wallet.tokens_worth_usd ?? null,
        first_seen_utc: wallet.first_seen_utc ?? null,
        last_seen_utc: null,
      })
    }
  }
  for (const facts of result.pools.filter((pool) => pool.detail)) graph.pool(facts)
}

/**
 * The liquidity pull rows: the removal and the first trade of each pool from
 * pullMembers, then the time of each removal after the first trade in one
 * more batch. A read that did not answer is named in notRead with its pool.
 */
async function liquidityPullsOf(input: {
  deps: TokenRiskDependencies
  network: string
  address: string
  pullPools: Array<{ pool: string; adder: { address: string; added_raw: string | null } }>
  pullMembers: Map<string, Member>
  notRead: TokenNotRead[]
}): Promise<LiquidityPull[]> {
  const { deps, network, pullPools, pullMembers, notRead } = input
  const read = pullPools.map(({ pool, adder }, index) => {
    const removalId = `pull${index}_removal`
    const tradeId = `pull${index}_trade`
    const removalMissing = notReadOf('liquidity_pull', removalId, pullMembers, pool)
    const tradeMissing = notReadOf('liquidity_pull', tradeId, pullMembers, pool)
    for (const missing of [removalMissing, tradeMissing]) if (missing) notRead.push(missing)
    const removal = removalMissing ? undefined : memberRows(pullMembers.get(removalId))[0]
    const firstTradeHeight = tradeMissing
      ? null
      : numberOrNull(memberRows(pullMembers.get(tradeId))[0]?.first_trade_height)
    // A removal whose read failed is not known: its share stays null.
    return { pool, adder, removal, firstTradeHeight: removalMissing ? null : firstTradeHeight }
  })
  const pulls = read.map((row) => liquidityPullOf({ ...row, removalUtc: null }))
  const timed = pulls
    .map((pull, index) => ({ pull, index }))
    .filter(({ pull }) => pull.removed_share !== null && pull.removed_share > 0 && pull.last_removal_height !== null)
  if (timed.length === 0) return pulls
  const times = await sendBatch(
    deps,
    network,
    timed.map(({ pull, index }) => ({ id: `pull${index}_time`, query: blockTimeQuery(pull.last_removal_height!) }))
  )
  for (const { index } of timed) {
    const id = `pull${index}_time`
    const missing = notReadOf('liquidity_pull', id, times, pulls[index]!.pool)
    if (missing) {
      notRead.push(missing)
      continue
    }
    pulls[index] = liquidityPullOf({
      ...read[index]!,
      removalUtc: timeText(memberRows(times.get(id))[0]?.block_timestamp),
    })
  }
  return pulls
}

const ROLE_ORDER: Array<TokenSurroundingsNode['role']> = [
  'subject',
  'founder',
  'factory',
  'deployer',
  'gas_wallet',
  'pool',
  'adder',
  'remover',
  'exchange_end',
  'partner',
]

/**
 * The nodes and links behind a token or pool answer, from the reads already
 * made. At most 60 nodes: partners are dropped first, then removers, then
 * adders. A link joins two listed nodes only.
 */
class SurroundingsBuilder {
  private readonly nodes = new Map<string, TokenSurroundingsNode>()
  private readonly links: TokenSurroundingsLink[] = []
  private readonly truncatedBefore: boolean

  constructor(subject: AmlAddressRiskResult | null) {
    this.truncatedBefore = subject?.surroundings?.truncated ?? false
    for (const node of subject?.surroundings?.nodes ?? []) this.nodes.set(node.address, { ...node })
    for (const link of subject?.surroundings?.links ?? []) this.links.push({ ...link })
  }

  private add(node: TokenSurroundingsNode): void {
    // One node per address, under its first role in ROLE_ORDER.
    const known = this.nodes.get(node.address)
    if (!known || ROLE_ORDER.indexOf(node.role) < ROLE_ORDER.indexOf(known.role)) {
      this.nodes.set(node.address, node)
    }
  }

  party(party: Party, role: TokenSurroundingsNode['role']): void {
    this.add({
      address: party.address,
      role,
      kind: party.kind,
      name: (party as Partial<FactoryParty>).name ?? party.identity?.name ?? null,
      risk_word: party.risk.word,
      model_level: party.risk.model_word,
    })
  }

  link(link: TokenSurroundingsLink): void {
    this.links.push(link)
  }

  deployed(deployer: string, contract: string, createdUtc: string | null): void {
    this.links.push({
      from_address: deployer,
      to_address: contract,
      link: 'DEPLOYED_CONTRACT',
      tokens_worth_usd: null,
      first_seen_utc: createdUtc,
      last_seen_utc: null,
    })
  }

  pool(facts: PoolFacts): void {
    const kind: AddressKind = facts.is_manager ? 'contract' : 'pool'
    this.add({
      address: facts.pool,
      role: 'pool',
      kind,
      name: facts.exchange,
      risk_word: facts.risk?.word ?? 'unscored',
      model_level: facts.risk?.model_word ?? 'not_scored',
    })
    for (const adder of facts.adders) {
      this.party(adder, 'adder')
      this.links.push({
        from_address: adder.address,
        to_address: facts.pool,
        link: 'ADDED_LIQUIDITY',
        tokens_worth_usd: adder.tokens_worth_usd ?? null,
        first_seen_utc: null,
        last_seen_utc: null,
      })
    }
    for (const remover of facts.removers) {
      this.party(remover, 'remover')
      this.links.push({
        from_address: facts.pool,
        to_address: remover.address,
        link: 'REMOVED_LIQUIDITY',
        tokens_worth_usd: remover.tokens_worth_usd ?? null,
        first_seen_utc: null,
        last_seen_utc: null,
      })
    }
  }

  build(): NonNullable<AmlTokenRiskResult['surroundings']> {
    const all = [...this.nodes.values()]
    const rank = (node: TokenSurroundingsNode) => ROLE_ORDER.indexOf(node.role)
    const kept = [...all]
      .map((node, at) => ({ node, at }))
      .sort((a, b) => rank(a.node) - rank(b.node) || a.at - b.at)
      .slice(0, SURROUNDINGS_NODE_LIMIT)
      .sort((a, b) => a.at - b.at)
      .map(({ node }) => node)
    const listed = new Set(kept.map((node) => node.address))
    const seen = new Set<string>()
    const links = this.links.filter((link) => {
      if (!listed.has(link.from_address) || !listed.has(link.to_address)) return false
      const key = `${link.link}|${link.from_address}|${link.to_address}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    return { nodes: kept, links, truncated: this.truncatedBefore || kept.length < all.length }
  }
}

/** aml_evm_token_risk: version 2 by default, version 3 on request. */
export async function handleAmlTokenRisk(args: unknown, deps: TokenRiskDependencies): Promise<ToolReply> {
  const { handleRiskVersion } = await import('./versioned-risk.js')
  return handleRiskVersion('aml_evm_token_risk', args, deps.riskView, async () =>
    respond('aml_evm_token_risk', args, await readAmlTokenRisk(args, deps))
  )
}
