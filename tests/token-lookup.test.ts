import { describe, expect, it } from 'vitest'

import { ANSWER_HINT } from '../src/mcp/answer-hint.js'
import { metaTokenLookupArgs } from '../src/mcp/call-args.js'
import { KNOWN_PUBLIC_TOOL_DESCRIPTIONS, LOCAL_TOOL_NAMES } from '../src/mcp/proxy.js'
import {
  ADDRESS_INPUT_HINT,
  META_TOKEN_LOOKUP_TOOL,
  CANDIDATES_MAX,
  CREATORS_MAX,
  assetQuery,
  creatorsQuery,
  handleMetaTokenLookup,
  type GraphAnswer,
  type MetaTokenLookupResult,
  type TokenToolDependencies,
} from '../src/mcp/token-lookup.js'
import { PUBLIC_MCP_TOOL_ALLOWED_ARGS } from '../src/mcp/tool-visibility.js'
import { errorLine, errorWords, readV2, tokenLookupView } from './helpers/v2-reply.js'

// meta_evm_token_lookup against a fake graph transport at the proxy boundary: the
// graph_query calls the tool sends are recorded, and the
// replies are the envelopes the graph endpoint sends. No graph is reached.
//
// The first TCITY row and its creator are the golden row of the change's spec
// (lane B, 2026-11-04). The two later contracts are stand-ins for the clones.

const TCITY = '0x9cb6a9859faa69c7374166b1383c7b4ddea71111'
const TCITY_CREATOR = '0x2c35cc18d4cdd3e9d052c2e537949321ba56b5f9'
const TCITY_FACTORY = '0x4a0e65a3eccec6dbe60ae065f2e7bb85fae35eea'
const CLONE_A = '0x00000000000000000000000000000000000c1001'
const CLONE_B = '0x00000000000000000000000000000000000c1002'
const CLONE_CREATOR = '0x00000000000000000000000000000000000dead1'

const TCITY_SYMBOL_READ =
  'USE facts MATCH (t:Asset {symbol: "TCITY"}) RETURN t.asset_contract AS contract, t.asset_symbol AS symbol, t.name AS name, t.token_standard AS token_standard, t.decimals AS decimals, t.verified AS verified, t.verification_source AS verification_source, t.first_seen_timestamp AS first_seen_timestamp, t.match_count AS match_count LIMIT 15'

// The description as design.md lists it to hosts, character for character.
const DESIGN_DESCRIPTION =
  'Call this first when a question names a token by its ticker or name and gives no contract (TCITY, USDG, SPCX). It returns the contracts on the network that carry that symbol, verified first, then oldest first: 15 of them from offset, with match_count, the count of all of them, and the creator of the first 10. When next_offset is set, more match: call again with offset set to it to read on. Tickers collide: never treat the first row as the token. When several match, name them and ask, or pick by the evidence the user gave. Zero candidates means no contract carries the symbol: say so, and do not search the web.'

type Row = Record<string, unknown>

function assetRow(contract: string, firstSeen: number, verified = false, matchCount?: number): Row {
  return {
    ...(matchCount === undefined ? {} : { match_count: matchCount }),
    contract,
    symbol: 'TCITY',
    name: 'Tcity',
    token_standard: 'ERC20',
    decimals: 18,
    verified,
    verification_source: verified ? 'rhj_assets' : null,
    first_seen_timestamp: firstSeen,
  }
}

const TCITY_ROWS: Row[] = [
  assetRow(TCITY, 1_791_590_400_000, true, 3),
  assetRow(CLONE_A, 1_792_195_200_000, false, 3),
  assetRow(CLONE_B, 1_792_281_600_000, false, 3),
]

function queryAnswer(rows: Row[]): GraphAnswer {
  const structuredContent = {
    schema: 'chain-insights.result.v1',
    tool: 'graph_query',
    facts: { query: { results: rows, count: rows.length } },
    hint: null,
  }
  return {
    content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
    structuredContent,
    isError: false,
  }
}

function refusal(text: string, detail?: { code: string; class: string }): GraphAnswer {
  return {
    content: [{ type: 'text', text }],
    ...(detail
      ? {
          structuredContent: {
            schema: 'chain-insights.result.v1',
            tool: 'graph_query',
            hint: null,
            error_detail: { ...detail, rule: 'anchor', fix: '', example: '' },
          },
        }
      : {}),
    isError: true,
  }
}

type Creators = Record<string, { factory: string; creator: string }>

interface FakeGraph {
  /** The reply of each facts read, in order; the last one repeats. */
  queries?: Array<GraphAnswer | Error>
  /** The deployments the graph holds, by contract. */
  creators?: Creators
  /** The reply of the creator read, in place of the one built from creators. */
  creatorRead?: GraphAnswer | Error
  unavailable?: string
}

function harness(fake: FakeGraph = {}) {
  const factsCalls: Array<{ network: string; query: string }> = []
  const creatorCalls: Array<{ network: string; query: string }> = []
  const batchCalls: unknown[] = []
  const replies = fake.queries ?? [queryAnswer(TCITY_ROWS)]
  const deps: TokenToolDependencies = {
    graphQuery: async (args) => {
      if (args.query.startsWith('USE topology ')) {
        creatorCalls.push(args)
        if (fake.creatorRead instanceof Error) throw fake.creatorRead
        if (fake.creatorRead) return fake.creatorRead
        const asked = [...args.query.matchAll(/"(0x[0-9a-f]{40})"/g)].map((match) => match[1]!)
        return queryAnswer(
          asked
            .filter((contract) => fake.creators?.[contract])
            .map((contract) => ({ contract, ...fake.creators![contract]! }))
        )
      }
      factsCalls.push(args)
      const reply = replies[Math.min(factsCalls.length - 1, replies.length - 1)]!
      if (reply instanceof Error) throw reply
      return reply
    },
    graphQueryBatch: async (args) => {
      batchCalls.push(args)
      throw new Error('the lookup sends no batch')
    },
    unavailable: () => fake.unavailable,
    describeFailure: (err) => `MCP call failed: ${(err as Error).message}`,
  }
  const lookup = async (args: Record<string, unknown>) => {
    const result = await handleMetaTokenLookup(args, deps)
    return { result, structured: tokenLookupView<MetaTokenLookupResult>(result) }
  }
  return { factsCalls, creatorCalls, batchCalls, lookup }
}

/** One lookup on a fresh fake graph: the recorded calls and the result together. */
async function run(fake: FakeGraph, args: Record<string, unknown>) {
  const h = harness(fake)
  return { ...h, ...(await h.lookup(args)) }
}

const TCITY_CREATORS: Creators = {
  [TCITY]: { factory: TCITY_FACTORY, creator: TCITY_CREATOR },
  [CLONE_A]: { factory: CLONE_CREATOR, creator: CLONE_CREATOR },
  [CLONE_B]: { factory: CLONE_CREATOR, creator: CLONE_CREATOR },
}

const contractAt = (index: number): string => `0x${(index + 1).toString(16).padStart(40, '0')}`

/** One page of a ticker that `total` contracts carry: the first one verified, each later one newer. */
function pageOf(total: number, offset: number): Row[] {
  return Array.from({ length: Math.max(0, Math.min(CANDIDATES_MAX, total - offset)) }, (_, i) =>
    assetRow(contractAt(offset + i), 1_791_590_400_000 + offset + i, offset + i === 0, total)
  )
}

describe('meta_evm_token_lookup for TCITY', () => {
  it('sends one facts Asset read by symbol, then one creator read', async () => {
    const { factsCalls, creatorCalls, batchCalls, lookup } = harness({ creators: TCITY_CREATORS })
    await lookup({ network: 'robinhood', symbol: 'TCITY' })
    expect(factsCalls).toEqual([{ network: 'robinhood', query: TCITY_SYMBOL_READ }])
    expect(assetQuery('symbol', 'TCITY', 'counted', { offset: 0, limit: CANDIDATES_MAX })).toBe(
      TCITY_SYMBOL_READ
    )
    expect(creatorCalls).toEqual([
      {
        network: 'robinhood',
        query:
          'USE topology MATCH (f:Address)-[d:DEPLOYED_CONTRACT]->(t:Address) ' +
          `WHERE t.address IN ["${TCITY}", "${CLONE_A}", "${CLONE_B}"] ` +
          'RETURN t.address AS contract, f.address AS factory, d.tx_origin AS creator LIMIT 3',
      },
    ])
    expect(creatorsQuery([TCITY, CLONE_A, CLONE_B])).toBe(creatorCalls[0]!.query)
    expect(batchCalls).toHaveLength(0)
  })

  it('returns three candidates in the server order, the golden contract first with its creator', async () => {
    const { result, structured } = await harness({ creators: TCITY_CREATORS }).lookup({
      network: 'robinhood',
      symbol: 'TCITY',
    })
    expect(result.isError).toBe(false)
    expect(readV2(result).reply).toMatchObject({ tool: 'meta_evm_token_lookup', family: 'meta' })
    expect(structured.network).toBe('robinhood')
    expect(structured.query).toBe('TCITY')
    expect(structured.matched_on).toBe('symbol')
    expect(structured.match_count).toBe(3)
    expect(structured.offset).toBe(0)
    expect(structured.next_offset).toBeNull()
    expect(structured.creators_read).toBe(3)
    expect(structured.truncated).toBe(false)
    expect(structured.candidates.map((c) => c.contract)).toEqual([TCITY, CLONE_A, CLONE_B])
    expect(structured.candidates[0]).toEqual({
      contract: TCITY,
      symbol: 'TCITY',
      name: 'Tcity',
      token_standard: 'ERC20',
      decimals: 18,
      verified: true,
      verification_source: 'rhj_assets',
      first_seen_timestamp: 1_791_590_400_000,
      first_seen_timestamp_utc: '2026-10-10 00:00:00 UTC',
      creator: TCITY_CREATOR,
      factory: TCITY_FACTORY,
    })
    expect(structured.first_seen_after_verified).toEqual({
      verified_contract: TCITY,
      count: 2,
      at_least: false,
    })
    expect(structured.hint.startsWith(ANSWER_HINT)).toBe(true)
    expect(structured.hint).toContain('3 contracts on robinhood carry "TCITY"')
    expect(structured.hint).toContain('Tickers collide: never treat the first row as the token.')
    expect(structured.hint).toContain('2 of them were first seen after the verified contract')
    expect(structured.hint).not.toContain('creators were not read')
    expect(structured.hint).not.toContain('Call meta_evm_token_lookup again')
    // The text the host reads is the structured answer, every address in full.
    expect(JSON.parse(result.content[0]!.text)).toEqual(result.structuredContent)
    expect(result.content[0]!.text).not.toMatch(/0x[0-9a-f]*(…|\.\.\.)/)
  })

  it('reads by name when no contract carries the symbol', async () => {
    const { factsCalls, structured } = await run(
      {
        queries: [queryAnswer([]), queryAnswer([assetRow(TCITY, 1_791_590_400_000, true, 1)])],
        creators: TCITY_CREATORS,
      },
      { network: 'robinhood', symbol: 'Tcity' }
    )
    const page = { offset: 0, limit: CANDIDATES_MAX }
    expect(factsCalls.map((call) => call.query)).toEqual([
      assetQuery('symbol', 'Tcity', 'counted', page),
      assetQuery('name', 'Tcity', 'counted', page),
    ])
    expect(factsCalls[1]!.query).toContain('MATCH (t:Asset {name: "Tcity"})')
    expect(structured.matched_on).toBe('name')
    expect(structured.candidates).toHaveLength(1)
    expect(structured.hint).toContain(
      'No contract carries "Tcity" as its symbol; these carry it as their name.'
    )
  })

  it('for a ticker 103 contracts carry: one read of 15, the creators of the first 10, and where to read on', async () => {
    const { factsCalls, creatorCalls, structured } = await run(
      { queries: [queryAnswer(pageOf(103, 0))] },
      { network: 'robinhood', symbol: 'CIA' }
    )
    // Two reads in all, about 25 rows: the page and the creators.
    expect(factsCalls).toHaveLength(1)
    expect(creatorCalls).toHaveLength(1)
    expect(creatorCalls[0]!.query).toBe(
      creatorsQuery(Array.from({ length: CREATORS_MAX }, (_, i) => contractAt(i)))
    )
    expect(structured.candidates).toHaveLength(15)
    expect(structured.match_count).toBe(103)
    expect(structured.truncated).toBe(true)
    expect(structured.offset).toBe(0)
    expect(structured.next_offset).toBe(15)
    expect(structured.creators_read).toBe(10)
    expect(structured.hint).toContain('103 contracts on robinhood carry "CIA".')
    expect(structured.hint).toContain('candidates lists 15 of them, from number 1')
    expect(structured.hint).toContain('The list is a part: the count is 103, never the number of rows.')
    expect(structured.hint).toContain('Call meta_evm_token_lookup again with offset 15 to read the next ones')
    expect(structured.hint).toContain(
      'creator and factory are read for the first 10 candidates only.'
    )
    expect(structured.hint).toContain('call again with offset 10 to read them')
    // The later copies stand on the later pages: the count on this page is a floor.
    expect(structured.first_seen_after_verified).toEqual({
      verified_contract: contractAt(0),
      count: 14,
      at_least: true,
    })
    expect(structured.hint).toContain('At least 14 of them were first seen after the verified contract')
    expect(structured.hint).toContain('Never answer that none, or no contract, was created after it')
  })

  it('reads on from an offset, to the last match', async () => {
    const middle = await run(
      { queries: [queryAnswer(pageOf(103, 15))] },
      { network: 'robinhood', symbol: 'CIA', offset: 15 }
    )
    expect(middle.factsCalls[0]!.query).toMatch(/t\.match_count AS match_count SKIP 15 LIMIT 15$/)
    expect(middle.structured.candidates[0]!.contract).toBe(contractAt(15))
    expect(middle.structured.offset).toBe(15)
    expect(middle.structured.next_offset).toBe(30)
    expect(middle.structured.first_seen_after_verified).toBeNull()
    expect(middle.structured.hint).toContain('candidates lists 15 of them, from number 16')

    const last = await run(
      { queries: [queryAnswer(pageOf(103, 90))] },
      { network: 'robinhood', symbol: 'CIA', offset: '90' }
    )
    expect(last.structured.candidates).toHaveLength(13)
    expect(last.structured.match_count).toBe(103)
    expect(last.structured.truncated).toBe(false)
    expect(last.structured.next_offset).toBeNull()

    const past = await run(
      { queries: [queryAnswer([])] },
      { network: 'robinhood', symbol: 'CIA', offset: 200 }
    )
    expect(past.structured.candidates).toEqual([])
    expect(past.structured.match_count).toBeNull()
    expect(past.creatorCalls).toHaveLength(0)
    expect(past.structured.hint).toContain('stands at offset 200: the list ends before it')
    expect(past.structured.hint).not.toContain('No contract on robinhood carries the symbol')
  })

  it('on a server that does not count: the read with no count, 15 of 26 rows, a list called a part', async () => {
    const rows = Array.from({ length: 26 }, (_, i) => assetRow(contractAt(i), 1_791_590_400_000 + i))
    const notCounted = refusal('facts_property_not_served: match_count is not a property of Asset', {
      code: 'facts_property_not_served',
      class: 'refused',
    })
    const { factsCalls, structured } = await run(
      { queries: [notCounted, queryAnswer(rows)] },
      { network: 'robinhood', symbol: 'TCITY' }
    )
    expect(factsCalls.map((call) => call.query)).toEqual([
      TCITY_SYMBOL_READ,
      assetQuery('symbol', 'TCITY', 'plain'),
    ])
    expect(structured.candidates).toHaveLength(15)
    expect(structured.truncated).toBe(true)
    expect(structured.match_count).toBeNull()
    expect(structured.next_offset).toBeNull()
    expect(structured.hint).toContain('More than 15 contracts on robinhood carry "TCITY"')
    expect(structured.hint).toContain('never say that none exist beyond it')

    const few = await run(
      { queries: [notCounted, queryAnswer(rows.slice(0, 20))] },
      { network: 'robinhood', symbol: 'TCITY' }
    )
    expect(few.structured.match_count).toBe(20)
    expect(few.structured.truncated).toBe(true)
    expect(few.structured.hint).toContain('20 contracts on robinhood carry "TCITY". candidates lists 15 of them')
  })

  it('answers a contract address with no graph call', async () => {
    const { factsCalls, creatorCalls, result, structured } = await run(
      {},
      { network: 'robinhood', symbol: TCITY.toUpperCase().replace('0X', '0x') }
    )
    expect(factsCalls).toHaveLength(0)
    expect(creatorCalls).toHaveLength(0)
    expect(result.isError).toBe(false)
    expect(structured.candidates).toEqual([])
    expect(structured.matched_on).toBeNull()
    expect(structured.hint).toContain(ADDRESS_INPUT_HINT)
    expect(structured.hint).toContain(TCITY)
  })

  it('says zero candidates is an answer and sends no creator read', async () => {
    const { creatorCalls, factsCalls, structured } = await run(
      { queries: [queryAnswer([])] },
      { network: 'robinhood', symbol: 'NOPE' }
    )
    expect(factsCalls).toHaveLength(2)
    expect(creatorCalls).toHaveLength(0)
    expect(structured.candidates).toEqual([])
    expect(structured.match_count).toBe(0)
    expect(structured.matched_on).toBeNull()
    expect(structured.hint).toContain(
      'No contract on robinhood carries the symbol or the name "NOPE".'
    )
    expect(structured.hint).toContain('Do not search the web')
  })
})

describe('meta_evm_token_lookup when a read fails', () => {
  it('keeps the candidates with empty creators when the creator read throws', async () => {
    const { result, structured } = await harness({
      creatorRead: new Error('socket hang up'),
    }).lookup({ network: 'robinhood', symbol: 'TCITY' })
    expect(result.isError).toBe(false)
    expect(structured.candidates.map((c) => [c.contract, c.creator, c.factory])).toEqual([
      [TCITY, null, null],
      [CLONE_A, null, null],
      [CLONE_B, null, null],
    ])
    expect(structured.hint).toContain(
      'The creators were not read for 3 of 3: MCP call failed: socket hang up.'
    )
  })

  it('keeps the candidates when the creator read is refused', async () => {
    const { structured } = await harness({
      creatorRead: refusal('topology_busy: the topology layer is busy', {
        code: 'topology_busy',
        class: 'capacity',
      }),
    }).lookup({ network: 'robinhood', symbol: 'TCITY' })
    expect(structured.candidates).toHaveLength(3)
    expect(structured.candidates.every((c) => c.creator === null)).toBe(true)
    expect(structured.hint).toContain('The creators were not read for 3 of 3: topology_busy')
  })

  it('leaves a creator empty with no note when the graph holds no deployment', async () => {
    const { structured } = await harness({
      creators: { [TCITY]: TCITY_CREATORS[TCITY]! },
    }).lookup({ network: 'robinhood', symbol: 'TCITY' })
    expect(structured.candidates.map((c) => c.creator)).toEqual([TCITY_CREATOR, null, null])
    expect(structured.hint).not.toContain('creators were not read')
  })

  it('tells the agent a server that does not serve the lookup gave no answer, and does not throw', async () => {
    for (const answer of [
      refusal('facts_no_anchor: a facts read names an address pair with one day', {
        code: 'facts_no_anchor',
        class: 'refused',
      }),
      refusal('unknown label Asset on USE facts'),
    ]) {
      const { creatorCalls, result, structured } = await run(
        { queries: [answer] },
        { network: 'robinhood', symbol: 'TCITY' }
      )
      expect(result.isError).toBe(false)
      expect(creatorCalls).toHaveLength(0)
      expect(structured.candidates).toEqual([])
      expect(structured.matched_on).toBeNull()
      expect(structured.hint).toContain('This lookup gave no answer')
      expect(structured.hint).toContain("ask the user for the token's contract")
      expect(structured.hint).toContain('Do not search the web')
    }
  })

  it('returns an error, never "no contract", when the facts read was stopped or the call threw', async () => {
    for (const [reply, error, cause] of [
      [
        refusal('facts_query_timeout: the read ran past 10 s', { code: 'facts_query_timeout', class: 'killed' }),
        { code: 'facts_query_timeout', class: 'killed' },
        /^the read ran past 10 s /,
      ],
      [new Error('402 payment required'), { code: 'payment_required', rule: 'payment', class: 'refused' }, /^402 payment required /],
    ] as const) {
      const { creatorCalls, result } = await run(
        { queries: [reply] },
        { network: 'robinhood', symbol: 'TCITY' }
      )
      expect(result.isError).toBe(true)
      expect(creatorCalls).toHaveLength(0)
      // The failed read's own cause, its code and class, and the words that it is no answer.
      expect(readV2(result).error).toMatchObject(error)
      expect(errorWords(result)).toMatch(cause)
      expect(errorWords(result)).toContain('This is not "no contract"')
    }
  })

  it('sends nothing when the graph is not connected', async () => {
    const { factsCalls, result } = await run(
      { unavailable: 'Chain Insights Graph is not connected at https://mcp.chain-insights.ai/.' },
      { network: 'robinhood', symbol: 'TCITY' }
    )
    expect(factsCalls).toHaveLength(0)
    expect(result.isError).toBe(true)
    expect(errorLine(result)).toMatch(/^graph_unreachable\(endpoint\): Chain Insights Graph is not connected/)
  })
})

describe('meta_evm_token_lookup arguments', () => {
  it.each([
    [{ network: 'robinhood' }, /^invalid_argument\(symbol\): symbol is required/],
    [{ network: 'robinhood', symbol: '   ' }, /^invalid_argument\(symbol\): symbol is required/],
    [
      { network: 'robinhood', symbol: 'X'.repeat(65) },
      /^invalid_argument\(symbol\): symbol holds at most 64 characters/,
    ],
    [
      { network: 'robinhood', symbol: 'TC"}) RETURN 1 //' },
      /^invalid_argument\(symbol\): a symbol holds no double quote/,
    ],
    [
      { network: 'robinhood', symbol: 'TC\\ITY' },
      /^invalid_argument\(symbol\): a symbol holds no double quote/,
    ],
    [
      { network: 'robinhood', symbol: 'TC\nITY' },
      /^invalid_argument\(symbol\): a symbol holds no double quote/,
    ],
    [{ symbol: 'TCITY' }, /^invalid_network\(network\): network is required/],
    [{ network: 'robinhood', symbol: 'TCITY', offset: -1 }, /^invalid_argument\(offset\): offset is a whole number/],
    [{ network: 'robinhood', symbol: 'TCITY', offset: 1.5 }, /^invalid_argument\(offset\): offset is a whole number/],
    [{ network: 'robinhood', symbol: 'TCITY', offset: 'ten' }, /^invalid_argument\(offset\): offset is a whole number/],
  ])('refuses %j before any read', async (args, message) => {
    const { factsCalls, lookup } = harness()
    const { result } = await lookup(args)
    expect(result.isError).toBe(true)
    expect(errorLine(result)).toMatch(message)
    expect(factsCalls).toHaveLength(0)
  })

  it('takes a 64-character name and an apostrophe as written', async () => {
    const { factsCalls, lookup } = harness({ queries: [queryAnswer([])] })
    await lookup({ network: 'robinhood', symbol: "Trump's Coin" })
    expect(factsCalls[0]!.query).toContain(`{symbol: "Trump's Coin"}`)
    await lookup({ network: 'robinhood', symbol: 'Y'.repeat(64) })
    expect(factsCalls.at(-1)!.query).toContain(`"${'Y'.repeat(64)}"`)
  })

  it('carries the symbol and the offset from `cia mcp call`', () => {
    expect(metaTokenLookupArgs({ network: 'robinhood', symbol: 'TCITY' })).toEqual({
      network: 'robinhood',
      symbol: 'TCITY',
    })
    expect(metaTokenLookupArgs({ network: 'robinhood', symbol: 42, offset: 15 })).toEqual({
      network: 'robinhood',
      symbol: '42',
      offset: 15,
    })
    expect(PUBLIC_MCP_TOOL_ALLOWED_ARGS[META_TOKEN_LOOKUP_TOOL]).toEqual([
      'network',
      'symbol',
      'offset',
    ])
  })
})

describe('meta_evm_token_lookup is a door every host reads', () => {
  it('is a local tool of the proxy with the description design.md lists', () => {
    expect(LOCAL_TOOL_NAMES.has('meta_evm_token_lookup')).toBe(true)
    expect(KNOWN_PUBLIC_TOOL_DESCRIPTIONS['meta_evm_token_lookup']).toBe(DESIGN_DESCRIPTION)
  })

  it('the graph_query description sends a named token to the door', () => {
    expect(KNOWN_PUBLIC_TOOL_DESCRIPTIONS['graph_query']).toContain(
      'A question that names a token by its ticker or name and gives no contract starts with meta_evm_token_lookup'
    )
  })
})
