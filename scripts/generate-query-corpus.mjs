#!/usr/bin/env node
// Generates tests/fixtures/graph-query-corpus.json: every graph query the
// risk tools (aml_address_risk, aml_evm_token_risk, aml_transaction_risk,
// trade_evm_volume_origin) can emit, and every
// documented recipe, in PRODUCTION SHAPE — each with the exact `USE <scope>`
// prefix it is sent with. The
// the upstream pipeline's internal corpus test runs
// ValidateReadOnlyGraphQuery over every entry; the USE prefix matters
// because the validator's StarRocks cost-shape gates key on `USE facts`.
//
// It also generates tests/fixtures/topology-shape-cases.json, the topology
// rule table: the queries the graph server must admit (every USE topology
// query of this corpus, of the documented recipes and of the fenced examples
// of the skill) and the queries it must refuse, each with the code and
// the rule word it must carry. tests/topology-shape-cases.test.ts keeps it
// equal to a fresh run and keeps the skills inside the admit list.
//
// It also generates tests/fixtures/layer-routing.json: every query this package
// teaches, with the layer it goes to and the anchor that layer asks for. The
// queries are the documented recipes, the fenced queries of the skill and
// the queries of the graph hints the MCP proxy serves. tests/layer-routing.test.ts
// keeps it equal to a fresh run and holds every entry to the rule of its layer.
//
// Deterministic by construction: fixed parameter grid, sorted output.
// Runs under tsx (imports the TypeScript sources directly — dist/ is a
// hashed bundle without stable per-module paths). Regenerate with
// `npm run corpus:generate`; tests/query-corpus.test.ts fails CI when
// builders drift from the committed corpus.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)))
const { addressNodeQuery, addressPartnerQuery } = await import(
  join(repoRoot, 'src/mcp/address-risk.ts')
)
const {
  POOL_NODE_COLUMNS,
  deploymentQuery,
  gasWalletsQuery,
  poolAssetsQuery,
  poolPartiesQuery,
  tokenPoolsQuery,
  tokenProvidersQuery,
} = await import(join(repoRoot, 'src/mcp/pool-risk.ts'))

// The reads of the risk tools aml_address_risk and aml_evm_token_risk, on one
// fixed address. Each builder refuses anything but a lowercase 0x address, so
// the grid holds one address and no escaping case.
const ADDR = '0x00000000000000000000000000000000c0a95e01'

const entries = []
// Every builder writes its own USE prefix: the scope is the graph the text names.
const scopeOfQuery = (query) => /^USE\s+(\w+)/.exec(query)?.[1]
const add = (builder, params, query) => {
  entries.push({ builder, params, scope: scopeOfQuery(query), query })
}

add('addressNodeQuery', { address: ADDR }, addressNodeQuery(ADDR))
add('addressNodeQuery', { address: ADDR, columns: 'pool' }, addressNodeQuery(ADDR, POOL_NODE_COLUMNS))
for (const direction of ['in', 'out']) {
  add('addressPartnerQuery', { address: ADDR, direction }, addressPartnerQuery(ADDR, direction))
}
add('deploymentQuery', { address: ADDR }, deploymentQuery(ADDR))
add('gasWalletsQuery', { address: ADDR }, gasWalletsQuery(ADDR))
add('poolAssetsQuery', { address: ADDR }, poolAssetsQuery(ADDR))
for (const side of ['adders', 'removers']) {
  add('poolPartiesQuery', { address: ADDR, side }, poolPartiesQuery(ADDR, side))
}
for (const side of ['added', 'removed']) {
  add('tokenPoolsQuery', { address: ADDR, side }, tokenPoolsQuery(ADDR, side))
  add('tokenProvidersQuery', { address: ADDR, side }, tokenProvidersQuery(ADDR, side))
}

// The reads of trade_evm_volume_origin, on the same fixed address.
const {
  biggestPoolsQuery,
  firstPayerQuery,
  liquidityTotalQuery,
  poolTokenPartiesQuery,
  tokenLookupQuery,
  walletNodesQuery,
} = await import(join(repoRoot, 'src/mcp/volume-origin.ts'))
for (const lookup of ['TokenWindow', 'TokenDay', 'TokenWallet', 'TokenNetBuyer', 'TokenNetSeller']) {
  add('tokenLookupQuery', { address: ADDR, lookup }, tokenLookupQuery(lookup, ADDR))
}
for (const lookup of ['TokenWindow', 'TokenDay', 'TokenWallet', 'TokenNetBuyer', 'TokenNetSeller']) {
  add('tokenLookupQuery', { address: ADDR, lookup, as_of: '2026-11-29' }, tokenLookupQuery(lookup, ADDR, '2026-11-29'))
}
add('tokenLookupQuery', { address: ADDR, lookup: 'TokenWindow', columns: 'swaps' }, tokenLookupQuery('TokenWindow', ADDR, null, ['swaps']))
add('walletNodesQuery', { addresses: 1 }, walletNodesQuery([ADDR]))
for (const side of ['added', 'removed']) {
  add('liquidityTotalQuery', { address: ADDR, side }, liquidityTotalQuery(ADDR, side))
}
add('biggestPoolsQuery', { address: ADDR }, biggestPoolsQuery(ADDR))
add('firstPayerQuery', { address: ADDR }, firstPayerQuery(ADDR))
for (const side of ['adders', 'removers']) {
  add('poolTokenPartiesQuery', { address: ADDR, side }, poolTokenPartiesQuery(ADDR, ADDR, side))
}

// The reads of aml_transaction_risk on one fixed hash: the chain row, the facts
// rows by hash, me's TRANSFER rows by hash and me (the same fixed address), and
// the screen of the parties as one list read. Its full checks are the address
// reads above. The hash is the public transaction of the documented tx_id
// recipe, listed in .github/secret-scan-allowlist.txt.
const { screenQueries, transactionReadQueries } = await import(
  join(repoRoot, 'src/mcp/transaction-risk.ts')
)
const TX = '0x350065e1a55d7272de562706fdea5f48ae83cf10e468e56b2209f8cfbaaf1901'
for (const { id, query } of transactionReadQueries(TX, ADDR)) {
  add('transactionReadQueries', { tx_hash: TX, read: id }, query)
}
add('screenQueries', { addresses: 1 }, screenQueries([ADDR])[0].query)

// Documented-recipe demand curve (corpus v2, MemGQL retirement wave): the
// full set of query shapes the docs + skills advertise, harvested and
// runtime-verified. These extend the translator's required grammar beyond
// what the builders emit today (native topology traversal, neuron/asset
// facts lookups). Real fixture values so facts recipes also drive the
// T0b baselines and translator conformance. See tests/fixtures/documented-recipes.json.
const documentedRecipes = JSON.parse(
  readFileSync(join(repoRoot, 'tests/fixtures/documented-recipes.json'), 'utf8')
)
for (const recipe of documentedRecipes.recipes) {
  // This corpus is the production ADMISSION contract: the upstream pipeline's
  // internal corpus test asserts ValidateReadOnlyGraphQuery admits every entry, so a
  // query production deliberately refuses must not appear here. Recipes tagged
  // `admits: false` (a facts read with no address pair and no transaction hash,
  // or with one address, refused by the facts read contract) document a surface
  // boundary, just outside this admission corpus. Each names the code it must
  // get in `expects_code`.
  if (recipe.admits === false) {
    continue
  }
  // A chain lookup is no builder query and no topology or facts read, and it
  // keeps its own scope (`chain`). It stays in the corpus all the same: the
  // server runs every entry through the gate of its layer, so a chain recipe
  // that names an old key, or a key the Address lookup lacks, fails there. The
  // chain recipes are also listed in tests/fixtures/layer-routing.json.
  entries.push({
    builder: 'documented-recipe',
    params: { id: recipe.id, features: recipe.features },
    scope: recipe.layer,
    query: recipe.query,
  })
}

entries.sort(
  (a, b) =>
    a.builder.localeCompare(b.builder) ||
    a.scope.localeCompare(b.scope) ||
    JSON.stringify(a.params).localeCompare(JSON.stringify(b.params)) ||
    a.query.localeCompare(b.query)
)

const corpus = {
  generated_by: 'scripts/generate-query-corpus.mjs',
  entry_count: entries.length,
  entries,
}
const outPath =
  process.env['CORPUS_OUT'] ?? join(repoRoot, 'tests/fixtures/graph-query-corpus.json')
writeFileSync(outPath, JSON.stringify(corpus, null, 1) + '\n')
console.log(`wrote ${outPath} (${entries.length} entries)`)

// ---------------------------------------------------------------------------
// The topology rule table: tests/fixtures/topology-shape-cases.json.
//
// Each case holds id, expect (admit or refuse), rule, code, query and source, and
// anchor_mode (search or required) when it holds in that anchor mode alone.
// An admit case is a query the graph server must admit. A refuse case is a
// query it must refuse with exactly its code and rule word. The graph server
// runs every case through its gate in both directions.
// ---------------------------------------------------------------------------
const RULES_VERSION = '1'

// Every Markdown file of every shipped skill: the core skill, then each
// protocol skill, SKILL.md first. A protocol skill keeps its queries in a
// reference page beside SKILL.md or in its references/ folder, and those
// queries are admit cases too.
const { publicSkillNames } = await import(join(repoRoot, 'src/skill-refresh.ts'))
const SKILLS = publicSkillNames(join(repoRoot, 'skills')).flatMap((name) => [
  `skills/${name}/SKILL.md`,
  ...readdirSync(join(repoRoot, 'skills', name))
    .filter((file) => file.endsWith('.md') && file !== 'SKILL.md')
    .sort()
    .map((file) => `skills/${name}/${file}`),
  ...(existsSync(join(repoRoot, 'skills', name, 'references'))
    ? readdirSync(join(repoRoot, 'skills', name, 'references'))
        .filter((file) => file.endsWith('.md'))
        .sort()
        .map((file) => `skills/${name}/references/${file}`)
    : []),
])
// The id of a skill example: skill-<skill>-<n> for SKILL.md, and
// skill-<skill>-<page>-<n> for a page beside it.
const skillCaseId = (skill, i) => {
  const [, dir, ...rest] = skill.split('/')
  const file = rest.at(-1)
  const name = dir.replace(/^chain-insights-/, '')
  const page = file === 'SKILL.md' ? '' : `${file.replace(/\.md$/, '')}-`
  return `skill-${name}-${page}${i + 1}`
}
// A $name placeholder of a skill example reads as one fixed literal.
const SKILL_PLACEHOLDER = '"corpus-address-a"'

const squash = (text) => text.replace(/\s+/g, ' ').trim()

// Every fenced block of a skill that starts with USE topology, as one line.
function fencedTopologyQueries(markdown) {
  return [...markdown.matchAll(/^```[\w-]*\n([\s\S]*?)^```/gm)]
    .map((block) => squash(block[1]))
    .filter((body) => body.startsWith('USE topology'))
    .map((body) => body.replace(/\$\w+/g, SKILL_PLACEHOLDER))
}

// The graph hints the MCP proxy serves, as the running server joins them. The
// routing hints are built from src/mcp/layer-routing.ts, the Contract read
// hint from src/mcp/contract-read.ts and the behaviour hint from
// src/mcp/behaviour-kinds.ts, so the literal is read with all three in scope.
const { routingHintLines } = await import(join(repoRoot, 'src/mcp/layer-routing.ts'))
const { CONTRACT_READ_HINT } = await import(join(repoRoot, 'src/mcp/contract-read.ts'))
const { BEHAVIOUR_HINT } = await import(join(repoRoot, 'src/mcp/behaviour-kinds.ts'))
const { proseQueries } = await import(join(repoRoot, 'tests/support/pool-walk-guard.ts'))
const { isContractRead } = await import(join(repoRoot, 'tests/support/facts-contract.ts'))
function servedGraphHints() {
  const source = readFileSync(join(repoRoot, 'src/mcp/proxy.ts'), 'utf8')
  const start = source.indexOf('const GRAPH_SCHEMA_HINTS = [')
  const end = source.indexOf("].join('\\n')", start)
  if (start < 0 || end < start) throw new Error('GRAPH_SCHEMA_HINTS is not in src/mcp/proxy.ts')
  const literal = source.slice(source.indexOf('[', start), end + 1)
  return new Function('routingHintLines', 'CONTRACT_READ_HINT', 'BEHAVIOUR_HINT', `return ${literal}`)(
    routingHintLines,
    CONTRACT_READ_HINT,
    BEHAVIOUR_HINT
  ).join('\n')
}
// A relationship that only the facts layer serves. A hint query has no USE
// prefix, and the relationship tells its layer. So does the Contract read, which
// has one node and no relationship.
const FACTS_RELATIONSHIP =
  /\[[^\]]*:\s*`?(?:TRANSFER|SWAP|LIQUIDITY_ADD|LIQUIDITY_REMOVE|BRIDGE_CROSSING)`?(?![\w])/
const hintQueries = () =>
  proseQueries(servedGraphHints())
    .map((query) => squash(query))
    .map((query) =>
      /^USE\s/.test(query)
        ? query
        : `USE ${FACTS_RELATIONSHIP.test(query) || isContractRead(query) ? 'facts' : 'topology'} ${query}`
    )

// The anchor mode a case holds in. A graph server runs in one of two: `required`, where
// every pattern needs an address, and `search`, where a bounded search may start without
// one. A case with no anchor_mode holds in both.
// - A refusal of the anchor rules holds in `required` alone.
// - A shipped query with no address holds in `search` alone, unless it is a plain sample:
//   no condition, no sort, no aggregate and at most 100 rows. The bare count of all
//   addresses is one too, because the graph keeps that number.
const ANCHOR_CODES = ['anchor_missing', 'aggregate_unanchored']
const PLAIN_SAMPLE_ROWS = 100
const SEARCH_WORK = /\b(?:WHERE|ORDER BY|DISTINCT)\b|\b(?:count|sum|min|max|avg|collect)\s*\(|\[[^\]]*\{/i
const BARE_COUNT = /^USE topology MATCH \((\w+):Address\) RETURN count\(\1\) AS \w+ LIMIT 1$/
const searchesWithoutAnchor = (query) =>
  !BARE_COUNT.test(query) &&
  anchorOf('topology', query) === 'probe' &&
  (SEARCH_WORK.test(query) ||
    Number(/\bLIMIT (\d+)$/.exec(query)?.[1] ?? Infinity) > PLAIN_SAMPLE_ROWS)

const admitCase = (id, query, source) => ({
  id,
  expect: 'admit',
  rule: null,
  code: null,
  query,
  source,
  ...(searchesWithoutAnchor(query) ? { anchor_mode: 'search' } : {}),
})
const refuseCase = (id, code, rule, query, source = 'refuse-table') => ({
  id,
  expect: 'refuse',
  rule,
  code,
  query,
  source,
  ...(ANCHOR_CODES.includes(code) ? { anchor_mode: 'required' } : {}),
})

// Admit: every USE topology entry of the corpus (the builders and the
// documented recipes), then every fenced example of the skill.
const admitCases = []
const builderCount = new Map()
for (const entry of entries) {
  if (entry.scope !== 'topology') continue
  if (entry.builder === 'documented-recipe') {
    admitCases.push(
      admitCase(entry.params.id.replaceAll('_', '-'), entry.query, `recipe:${entry.params.id}`)
    )
    continue
  }
  const n = (builderCount.get(entry.builder) ?? 0) + 1
  builderCount.set(entry.builder, n)
  admitCases.push(
    admitCase(`builder-${entry.builder}-${n}`, entry.query, `builder:${entry.builder}`)
  )
}
for (const recipe of documentedRecipes.recipes) {
  if (recipe.layer === 'topology' && recipe.admits === false) {
    throw new Error(
      `${recipe.id}: a topology query that must be refused is a case of the refuse table`
    )
  }
}
for (const skill of SKILLS) {
  fencedTopologyQueries(readFileSync(join(repoRoot, skill), 'utf8')).forEach((query, i) => {
    admitCases.push(admitCase(skillCaseId(skill, i), query, skill))
  })
}

// Then every topology query of the served hints, with the placeholders read as
// one fixed literal, the way the skill examples are. A query that is already an
// admit case is listed once.
const admittedQueries = new Set(admitCases.map((c) => c.query))
hintQueries()
  .filter((query) => query.startsWith('USE topology '))
  .map((query) => query.replace(/\$\w+/g, SKILL_PLACEHOLDER))
  .forEach((query, i) => {
    if (admittedQueries.has(query)) return
    admittedQueries.add(query)
    admitCases.push(admitCase(`hint-${i + 1}`, query, 'src/mcp/proxy.ts graph hints'))
  })

// Then every topology read meta_evm_dex_lookup builds for a trail, on both graph
// shapes a lane can serve (src/mcp/dex-recipes.ts): `route`, the graph of
// before, where SWAPPED holds the route, and `levels`, where money is read on
// three levels: ROUTED_TO is the route (level 2) and SWAPPED runs from a trader
// to one pool (level 1). The rows are fixed here, not read from the registry,
// so a registry row change does not move the table.
const { recipeFor } = await import(join(repoRoot, 'src/mcp/dex-recipes.ts'))
const dexRow = (trail, factory, router, pool) => ({
  dex: `corpus-${trail}`,
  display: `corpus ${trail}`,
  aliases: [],
  trail_type: trail,
  factories: [factory],
  routers: router ? [router] : [],
  roles: { [factory]: trail === 'vault' ? 'manager' : 'factory', ...(router ? { [router]: 'router' } : {}) },
  example_pool: pool,
})
const DEX_ROWS = [
  dexRow('plain', '0x00000000000000000000000000000000000000f1', null, '0x00000000000000000000000000000000000000a1'),
  dexRow('gauge', '0x00000000000000000000000000000000000000f2', '0x00000000000000000000000000000000000000b2', '0x00000000000000000000000000000000000000a2'),
  dexRow('vault', '0x00000000000000000000000000000000000000f3', null, null),
  dexRow('launchpad', '0x00000000000000000000000000000000000000f4', null, null),
]
for (const shape of ['route', 'levels']) {
  for (const row of DEX_ROWS) {
    recipeFor(row, row.example_pool, shape)
      .map((step) => step.query)
      .filter((query) => query.startsWith('USE topology '))
      .forEach((query, i) => {
        if (admittedQueries.has(query)) return
        admittedQueries.add(query)
        admitCases.push(
          admitCase(`dex-${row.trail_type}-${shape}-${i + 1}`, query, `src/mcp/dex-recipes.ts ${shape}`)
        )
      })
  }
}

// Refuse: a fixed table, at least one query for each code the shape rules can
// give. The code and the rule word are the ones of the topology safety spec.
const A1 = '0x1111111111111111111111111111111111111111'
const A2 = '0x2222222222222222222222222222222222222222'
const USE = 'USE topology '
const pin = (name, address = A1) => `(${name}:Address {address: "${address}"})`
// The guarded walk of the documented route recipes: 0 to 4 guarded hops.
const WALK = '(()-[:FLOWED_TO|SWAPPED]-(via:Address) WHERE NOT via:Pool){0,4}'
const route = (selector) =>
  `${USE}MATCH p = ${selector} (a:Address {address: "${A1}"} WHERE NOT a:Pool) ${WALK} ` +
  `()-[:FLOWED_TO|SWAPPED]-(b:Address {address: "${A2}"}) RETURN p LIMIT 5`
const literals = (n) =>
  Array.from({ length: n }, (_, i) => `"0x${(i + 1).toString(16).padStart(40, '0')}"`)

// A text of exactly 8,193 bytes: the padding sits inside the query, so no trim
// can shorten it.
const oversizeHead = `${USE}MATCH ${pin('a')} RETURN `
const oversizeTail = 'a.address AS address LIMIT 1'
const oversize =
  oversizeHead + ' '.repeat(8193 - oversizeHead.length - oversizeTail.length) + oversizeTail
if (Buffer.byteLength(oversize) !== 8193) throw new Error('the oversize case must be 8193 bytes')

// The four recipes that task 2.2 removed. Their old texts are refused, and
// this table is their only place.
const REMOVED_RECIPES = [
  {
    id: 'recipe_topology_06',
    code: 'aggregate_unanchored',
    rule: 'aggregate',
    query:
      'USE topology MATCH (src:Address)-[flow:FLOWED_TO]->(dst:Address) RETURN src.address AS from_address, dst.address AS to_address, flow.amount_usd_sum AS amount_usd_sum, flow.tx_count AS tx_count, flow.last_seen_timestamp AS last_seen_timestamp ORDER BY flow.amount_usd_sum DESC LIMIT 25',
  },
  {
    id: 'recipe_topology_07',
    code: 'aggregate_unanchored',
    rule: 'aggregate',
    query:
      'USE topology MATCH (src:Address)-[flow:FLOWED_TO]->(dst:Address) WITH src, count(dst) AS out_degree, sum(flow.amount_usd_sum) AS total_usd RETURN src.address AS address, out_degree, total_usd ORDER BY out_degree DESC LIMIT 25',
  },
  {
    id: 'recipe_topology_09',
    code: 'anchor_missing',
    rule: 'anchor',
    query:
      'USE topology MATCH (m:Address) WHERE m.address STARTS WITH "5Ggf" RETURN m.address AS address, m.network AS member_network LIMIT 10',
  },
  {
    id: 'recipe_topology_18',
    code: 'route_search_refused',
    rule: 'route',
    query:
      'USE topology MATCH p = ALL SHORTEST (a:Address {address: "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY"} WHERE NOT a:Pool) (()-[:FLOWED_TO|SWAPPED]-(via:Address) WHERE NOT via:Pool){0,4} ()-[:FLOWED_TO|SWAPPED]-(b:Address {address: "5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty"}) RETURN p LIMIT 3',
  },
]

const refuseCases = [
  ...REMOVED_RECIPES.map((r) =>
    refuseCase(
      `removed-${r.id.replaceAll('_', '-')}`,
      r.code,
      r.rule,
      r.query,
      `removed-recipe:${r.id}`
    )
  ),
  // anchor_missing: a connected pattern holds no anchor.
  refuseCase(
    'swapped-filter-no-anchor',
    'anchor_missing',
    'anchor',
    `${USE}MATCH (a:Address)-[x:SWAPPED]->(b:Address) WHERE x.strength = 'swap' RETURN a.address LIMIT 5`
  ),
  refuseCase(
    'link-sample-with-where',
    'anchor_missing',
    'anchor',
    `${USE}MATCH (src:Address)-[flow:FLOWED_TO]->(dst:Address) WHERE flow.amount_usd_sum > 1000 RETURN src.address AS from_address, dst.address AS to_address LIMIT 10`
  ),
  refuseCase(
    'probe-over-100-rows',
    'anchor_missing',
    'anchor',
    `${USE}MATCH (a:Address) RETURN a.address AS address LIMIT 101`
  ),
  refuseCase(
    'decoy-address-in-return',
    'anchor_missing',
    'anchor',
    `${USE}MATCH (a:Address)-[x:SWAPPED]->(b:Address) WHERE x.strength = 'swap' RETURN "${A1}" AS marker, a.address LIMIT 5`
  ),
  refuseCase(
    'equality-inside-or',
    'anchor_missing',
    'anchor',
    `${USE}MATCH (a:Address)-[x:SWAPPED]->(b:Address) WHERE a.address = "${A1}" OR x.strength = 'swap' RETURN a.address LIMIT 5`
  ),
  refuseCase(
    'list-of-26-literals',
    'anchor_missing',
    'anchor',
    `${USE}MATCH (a:Address)-[:FLOWED_TO]->(b:Address) WHERE a.address IN [${literals(26).join(', ')}] RETURN b.address LIMIT 10`
  ),
  refuseCase(
    'parameter-is-no-anchor',
    'anchor_missing',
    'anchor',
    `${USE}MATCH (a:Address {address: $addr})-[:FLOWED_TO]->(b:Address) RETURN b.address LIMIT 10`
  ),
  refuseCase(
    'label-search',
    'anchor_missing',
    'anchor',
    `${USE}MATCH (a:Address) WHERE "exchange" IN a.labels RETURN a.address LIMIT 10`
  ),
  // aggregate_unanchored: no anchor, and a sort, an aggregate, DISTINCT or collect.
  refuseCase(
    'distinct-over-every-link',
    'aggregate_unanchored',
    'aggregate',
    `${USE}MATCH (a:Address)-[:FLOWED_TO]->(b:Address) RETURN DISTINCT b.address AS address LIMIT 25`
  ),
  // cartesian_product: patterns that share no variable, one without an anchor.
  refuseCase(
    'anchored-pattern-beside-an-open-one',
    'cartesian_product',
    'connected',
    `${USE}MATCH ${pin('a')}, (b:Address) RETURN a.address, b.address LIMIT 5`
  ),
  // hop_budget: unbounded or over-long paths.
  refuseCase(
    'quantifier-over-the-cap',
    'hop_budget',
    'hops',
    `${USE}MATCH ${pin('a')}-[:FLOWED_TO]-{1,9}(b:Address) RETURN b.address LIMIT 10`
  ),
  refuseCase(
    'unbounded-postfix-quantifier',
    'hop_budget',
    'hops',
    `${USE}MATCH ${pin('a')}-[:FLOWED_TO]-+(b:Address) RETURN b.address LIMIT 10`
  ),
  refuseCase(
    'bare-undirected-quantifier',
    'hop_budget',
    'hops',
    `${USE}MATCH ${pin('a')}--+(b:Address) RETURN b.address LIMIT 10`
  ),
  refuseCase(
    'three-chained-quantifiers',
    'hop_budget',
    'hops',
    `${USE}MATCH ${pin('a')}-[:FLOWED_TO]-{1,5}(b:Address)-[:FLOWED_TO]-{1,5}(c:Address)-[:FLOWED_TO]-{1,5}(d:Address) RETURN d.address LIMIT 10`
  ),
  refuseCase(
    'seven-fixed-hops',
    'hop_budget',
    'hops',
    `${USE}MATCH ${pin('a')}` +
      Array.from({ length: 7 }, (_, i) => `-[:FLOWED_TO]->(n${i + 1}:Address)`).join('') +
      ' RETURN n7.address LIMIT 10'
  ),
  // limit_missing: no literal LIMIT, or one above 5,000.
  refuseCase(
    'no-limit',
    'limit_missing',
    'limit',
    `${USE}MATCH ${pin('a')}-[:FLOWED_TO]->(b:Address) RETURN b.address`
  ),
  refuseCase(
    'limit-over-5000',
    'limit_missing',
    'limit',
    `${USE}MATCH ${pin('a')}-[:FLOWED_TO]->(b:Address) RETURN b.address LIMIT 5001`
  ),
  // query_too_large: the text, or the nesting of its brackets.
  refuseCase('text-over-8-kib', 'query_too_large', 'size', oversize),
  refuseCase(
    'nesting-over-64',
    'query_too_large',
    'nesting',
    `${USE}MATCH ${pin('a')} RETURN ${'['.repeat(65)}1${']'.repeat(65)} AS deep LIMIT 1`
  ),
  // route_search_refused: more than one path, or a repeated part over 4.
  refuseCase('shortest-2', 'route_search_refused', 'route', route('SHORTEST 2')),
  refuseCase('shortest-3-groups', 'route_search_refused', 'route', route('SHORTEST 3 GROUPS')),
  refuseCase(
    'repeated-part-over-4',
    'route_search_refused',
    'route',
    `${USE}MATCH p = SHORTEST 1 ${pin('a')}-[:FLOWED_TO]-{0,5}${pin('b', A2)} RETURN p LIMIT 5`
  ),
  // unsupported_expression_shape: work that no anchor bounds.
  refuseCase(
    'reduce-outside-unwind',
    'unsupported_expression_shape',
    'expression',
    `${USE}MATCH ${pin('a')} RETURN reduce(s = 0, x IN range(1, 100000) | s + x) AS total LIMIT 1`
  ),
  refuseCase(
    'unwind-product-over-1000',
    'unsupported_expression_shape',
    'expression',
    `${USE}UNWIND range(1, 1000) AS i UNWIND range(1, 1000) AS j MATCH ${pin('a')} RETURN a.address AS address, i, j LIMIT 10`
  ),
  refuseCase(
    'three-optional-match',
    'unsupported_expression_shape',
    'expression',
    `${USE}MATCH ${pin('a')} OPTIONAL MATCH (a)-[:FLOWED_TO]->(b:Address) OPTIONAL MATCH (a)<-[:FLOWED_TO]-(c:Address) OPTIONAL MATCH (a)-[:SWAPPED]->(d:Address) RETURN a.address AS address, b.address AS paid, c.address AS payer, d.address AS swapped LIMIT 10`
  ),
  refuseCase(
    'five-union-branches',
    'unsupported_expression_shape',
    'expression',
    USE +
      literals(5)
        .map(
          (address) => `MATCH (a:Address {address: ${address}}) RETURN a.address AS address LIMIT 1`
        )
        .join(' UNION ')
  ),
  // unsupported_topology_dialect: PROFILE runs the query it measures, and the
  // legacy shortest-path functions are not GQL.
  refuseCase(
    'profile',
    'unsupported_topology_dialect',
    'dialect',
    `${USE}PROFILE MATCH ${pin('a')} RETURN a.address LIMIT 1`
  ),
  refuseCase(
    'legacy-shortest-path-function',
    'unsupported_topology_dialect',
    'dialect',
    `${USE}MATCH p = shortestPath(${pin('a')}-[:FLOWED_TO*1..5]-${pin('b', A2)}) RETURN p LIMIT 1`
  ),
]

const topologyCases = { rules_version: RULES_VERSION, cases: [...admitCases, ...refuseCases] }
// A run that redirects the corpus (the regeneration tests do) puts the cases
// file beside it, so it never rewrites the committed cases.
const casesOutPath =
  process.env['TOPOLOGY_CASES_OUT'] ??
  join(
    process.env['CORPUS_OUT'] ? dirname(outPath) : join(repoRoot, 'tests/fixtures'),
    'topology-shape-cases.json'
  )
writeFileSync(casesOutPath, JSON.stringify(topologyCases, null, 1) + '\n')
console.log(`wrote ${casesOutPath} (${topologyCases.cases.length} cases)`)

// ---------------------------------------------------------------------------
// The routing table: tests/fixtures/layer-routing.json.
//
// One entry for each query this package teaches: a documented recipe, a fenced
// query of the skill, a query of the served graph hints. An entry
// holds its layer (topology, facts or chain), the anchor that layer asks for, the
// query with a USE prefix and where it came from. A refused recipe also holds
// the code it must get. tests/layer-routing.test.ts holds each entry to the rule
// of its layer.
// ---------------------------------------------------------------------------
const layerOf = (query) => /^USE\s+(\w+)/.exec(query)?.[1]

// What anchors the read on its layer. topology: an address, or none for a probe.
// facts: a pair with a day, a transaction hash, one contract by its address, or
// none for a read that has none of them. chain: the key of a lookup, or the head,
// which has none.
function anchorOf(layer, query) {
  if (layer === 'topology') {
    return /\{\s*address\s*:|\.address\s*=|\.address\s+IN\s*\[/.test(query) ? 'address' : 'probe'
  }
  if (layer === 'facts') {
    if (/\.tx_id\s*=/.test(query)) return 'transaction'
    if (isContractRead(query) && /\{\s*address\s*:\s*"/.test(query)) return 'contract'
    return /\.block_date\s*=/.test(query) && (query.match(/\{\s*address\s*:/g) ?? []).length >= 2
      ? 'pair_day'
      : 'none'
  }
  return /:Head\)/.test(query) ? 'head' : 'key'
}

const routing = []
// A $name placeholder of a topology query reads as one fixed literal, the way the
// admit cases read it. A facts read keeps its placeholders: its two ends are two
// addresses, and a hash and a day are not the address.
const addRoute = (id, shown, source, extra = {}) => {
  const layer = layerOf(shown)
  if (!['topology', 'facts', 'chain'].includes(layer)) {
    throw new Error(`${id} names no layer: ${shown}`)
  }
  const query = layer === 'topology' ? shown.replace(/\$\w+/g, SKILL_PLACEHOLDER) : shown
  routing.push({ id, layer, anchor: anchorOf(layer, query), ...extra, query, source })
}
for (const recipe of documentedRecipes.recipes) {
  addRoute(
    recipe.id,
    recipe.query,
    'tests/fixtures/documented-recipes.json',
    recipe.expects_code ? { expects_code: recipe.expects_code } : {}
  )
}
for (const skill of SKILLS) {
  const fenced = [
    ...readFileSync(join(repoRoot, skill), 'utf8').matchAll(/^```[\w-]*\n([\s\S]*?)^```/gm),
  ]
    .map((block) => squash(block[1]))
    .filter((body) => /^USE (?:topology|facts|chain)\b/.test(body))
  fenced.forEach((query, i) => addRoute(skillCaseId(skill, i), query, skill))
}
hintQueries().forEach((query, i) =>
  addRoute(`hint-${i + 1}`, query, 'src/mcp/proxy.ts graph hints')
)

const routingOutPath =
  process.env['LAYER_ROUTING_OUT'] ??
  join(
    process.env['CORPUS_OUT'] ? dirname(outPath) : join(repoRoot, 'tests/fixtures'),
    'layer-routing.json'
  )
writeFileSync(
  routingOutPath,
  JSON.stringify({ rules_version: RULES_VERSION, entries: routing }, null, 1) + '\n'
)
console.log(`wrote ${routingOutPath} (${routing.length} entries)`)
