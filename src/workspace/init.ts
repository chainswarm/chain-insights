import { access, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DEFAULT_GRAPH_MCP_ENDPOINT } from '../config/mcp-endpoint.js'

export interface InitWorkspaceOptions {
  targetDir: string
  force?: boolean
}

export interface InitWorkspaceResult {
  workspaceRoot: string
  filesWritten: string[]
}

const WORKSPACE_DIRS = [
  '.chain-insights',
  '.chain-insights/schema',
  '.chain-insights/runtime',
  '.chain-insights/runtime/logs',
  '.chain-insights/runtime-skill',
  'artifacts',
  'entities',
  'imports',
  'reports',
  'reports/graphs',
  'reports/tables',
  'sessions',
  'templates',
  'published',
]

const DEFAULT_DOMAIN_HINTS = ['aml']

function todayIso(): string {
  return new Date().toISOString().slice(0, 10)
}

function workspaceJson(workspaceRoot: string): string {
  return (
    JSON.stringify(
      {
        schema: 'chain-insights.workspace.v1',
        name: 'Chain Insights Workspace',
        workspace_root: workspaceRoot,
        default_network: 'robinhood',
        graph_mcp_endpoint: DEFAULT_GRAPH_MCP_ENDPOINT,
        artifacts_dir: 'artifacts',
        imports_dir: 'imports',
        reports_dir: 'reports',
        templates_dir: 'templates',
        domain_hints: DEFAULT_DOMAIN_HINTS,
        created_at: todayIso(),
      },
      null,
      2
    ) + '\n'
  )
}

const README = `# Chain Insights Workspace

This is a generic Chain Insights workspace.
Use any editor or agent tooling you want to review reports, artifacts, entity
notes, graphs, and published bundles alongside the Chain Insights runtime
metadata.

## Start

\`\`\`bash
cia workflows
cia mcp tools --refresh
cia wallet approval
\`\`\`

## Layout

\`\`\`text
.chain-insights/   Workspace metadata
artifacts/         Tool-generated artifacts and durable workspace records
entities/          Entity notes and indexes
imports/           External reports, CSVs, screenshots, raw notes
reports/           Final or interim analyst reports
reports/graphs/    Graph JSON for visualization
reports/tables/    Compact tabular extracts
sessions/          Optional session notes
templates/         Reusable workspace templates
published/         Published bundles and handoff-ready exports
.chain-insights/schema/         Runtime graph schema captures
.chain-insights/runtime/        Workspace-local runtime process state and debug logs
.chain-insights/runtime-skill/  Workspace-specific agent schema notes
\`\`\`
`

const AGENTS = `# Agent Instructions

You are operating inside a Chain Insights workspace.

- Read README.md first.
- If this directory is not initialized, run \`cia init .\` before persistence-producing commands.
- Do not rerun init in an existing workspace unless replacing scaffolding with \`--force\`.
- Read .chain-insights/runtime-skill/SKILL.md before graph queries.
- Preserve full blockchain addresses exactly.
- Do not guess the network for graph queries.
- Capture or refresh graph schema before the first graph workflow.
- \`domain_hints\` in \`.chain-insights/workspace.json\` are optional advisory workflow
  preferences (for example \`["aml"]\`) and should guide, not constrain,
  tool selection.
- Save compact artifacts with original graph field names.
- Put canonical graph JSON in reports/graphs/ and analyst tables in reports/tables/.
- Markdown reports should summarize and point to graph/table outputs; do not paste large raw JSON blobs into reports.
- Workspace output must stay in this initialized workspace.
- Never write artifacts, reports, graph JSON, HTML, schema captures, or logs to ~/.chain-insights.
- Keep theories lightweight until evidence supports them.
`

const CLAUDE = AGENTS

const CASE_BRIEF = `# Workspace Brief

## Summary

Status:
Network:
Current Assessment:

## Known Addresses

## Claims To Validate

## Evidence

## Next Steps
`

const IMPORTS_README = `# External Investigation Inputs

Put user-provided or third-party material here before turning it into durable
workspace outputs.

Examples:

- Exchange support exports
- CSV extracts
- Screenshots
- Raw notes
- Partner reports

Files in this directory are inputs, not verified evidence. When an import
supports a claim, summarize it into a workspace report or artifact note and
reference the original file path.
`

const TEMPLATES_README = `# Reusable Workspace Templates

Store local report, prompt, artifact, and note templates here.

Templates are optional workspace helpers. They are not evidence and should not
be treated as durable workspace state until copied into an artifact, report,
entity note, or session note.
`

const RUNTIME_SKILL = `---
name: chain-insights-runtime-schema
description: Workspace-local Chain Insights runtime schema notes. Refresh this after connecting to a graph MCP endpoint.
---

# Runtime Graph Schema

Before the first investigation query, capture the live graph schema into:

\`\`\`text
.chain-insights/schema/<network>.graph-schema.json
\`\`\`

Use \`graph_query_batch\` for schema capture. Prefix topology reads with
\`USE topology\` (address/FLOWED_TO/OPERATED_BY/LINKED graph, unified recent+historical)
and fact reads with \`USE facts\`, for example:

\`\`\`bash
cia mcp call graph_query_batch network=<network> 'queries=[{"id":"node_labels","query":"USE topology MATCH (n:Address) RETURN \\"Address\\" AS node_label, count(n) AS sample_count LIMIT 1"},{"id":"flow_sample","query":"USE topology MATCH (:Address)-[f:FLOWED_TO]->(:Address) RETURN f.amount_usd_sum AS amount_usd_sum, f.tx_count AS tx_count LIMIT 20"},{"id":"linked_sample","query":"USE topology MATCH (a:Address)-[l:LINKED]-(b:Address) RETURN a.address AS address, b.address AS linked_address, l.basis AS basis, l.confidence AS confidence LIMIT 20"},{"id":"operated_by_sample","query":"USE topology MATCH (owner:Address)-[operation:OPERATED_BY]->(operator:Address {address: \\"0x...\\"}) RETURN owner.address AS owner_address, operation.tx_count AS tx_count, operation.amount_usd_sum AS amount_usd_sum LIMIT 20"}]'
\`\`\`

Then update this file with observed labels, relationship types, and allowed
property names for the active network.

The address-grain graph schema:

- Pass \`network=robinhood\` for Robinhood Chain, \`network=bittensor\` for Bittensor
  or \`network=ethereum\` for Ethereum mainnet. CIA does not pick a default network.
  Call \`meta_network_capabilities\` with no arguments to check tools, layers and coverage.
  Require \`state=ready\` for Ethereum. A 0x address alone cannot identify a chain.
  Keep the chosen network for follow-ups. A refused read cannot prove zero activity.
  Address format follows that network. Every topology node is
  \`(:Address {address})\`, keyed by the raw chain-native
  \`address\`. There is no separate identity key and no member-address
  satellite: the address IS the graph node. \`network\` is the query's
  network on every node and relationship, never stored, except on
  \`:Chain\`. A kind is a second label (\`:Account\` or \`:Contract\`).
- \`(:Address)-[:LINKED]-(:Address)\` is an **undirected** ownership-overlay
  edge (\`basis\` \`derived\`/\`associated\`, plus \`confidence\`,
  \`source_event\`, \`declared_owner\`, \`owner_state\`) asserting the two
  addresses are controlled by the same actor. \`LINKED\` is the ownership edge within the
  advertised network — a same-network query traces
  (\`LINKED\` or \`FLOWED_TO\`) with no network switch. Walk
  one visible \`LINKED\` hop to surface actor-level exposure; never treat
  linked addresses
  as a single collapsed node. \`LINKED\` is served on the topology graph
  only.
- Other Address properties: \`labels\` (array of role words, never a
  claim code) and the role flags \`is_exchange\`, \`is_malicious\`,
  \`is_victim\` and \`is_issuer_frozen\`. Each flag
  is present only when true and absent otherwise, never \`false\`: \`:Exchange\` and
  \`is_exchange\` follow the \`exchange\` label, \`:Malicious\` and
  \`is_malicious\` a malicious case, \`:Victim\` and \`is_victim\` a victim
  case, \`:IssuerFrozen\` and \`is_issuer_frozen\` the
  \`issuer_frozen\` label: an issuer froze this wallet; the token in
  \`labels\` says which. Per-label risk lives on the address node as three
  parallel lists, \`label_risk_labels\`, \`label_risk_levels\` and
  \`label_risk_updated_timestamps\`: entry i of each list is one current
  label row.
- Why a judgement mark is there sits in a sorted claims list on the node,
  written by the labels layer: \`malicious_claims\` beside \`:Malicious\`,
  \`victim_claims\` beside \`:Victim\`, and \`suspect_labels\`, with no
  mark, for a warning or a record that accuses nobody: the address took
  money out of a mixer pool, or it is a token that copies a listed token's
  name. Every judged address also carries \`categories\` (malicious,
  suspect, victim) and \`case_judgements\`, one \`category|type|role|case\`
  entry per case. A sanctions listing is a malicious case whose entry starts
  \`malicious|sanctioned|\`, and its \`malicious_claims\` holds the name of
  the listed entity. A mule (role \`mule\`) received the accused's money
  along the walk and carries no claim, only its case. \`FAKE_TOKEN\` on
  \`:Malicious\` is a fake token with a proven act (sent to holders of the
  real token, or used as poisoning bait); \`FAKE_TOKEN\` in
  \`suspect_labels\` is a copied name that accuses nobody, never called a
  scam. A fake-token list asks both and keeps them apart. The values
  (\`FAKE_TOKEN\`, \`ADDRESS_POISONING\`, \`APPROVAL_DRAINER\`,
  \`VICTIM\` and the rest) and their meaning are in the
  \`chain-insights-cypher\` skill, section Judgement marks. Ask by mark
  (\`MATCH (a:Malicious) WHERE "FAKE_TOKEN" IN a.malicious_claims\` for
  fake tokens) or anchor on the address: the mark is the anchor, and a
  \`WHERE\` with no mark and no address is refused. Say what a claim means in plain words, such as "a fake-token
  scam" or "it lost money to a scam", never the list name or the code.
- An older card (\`card_version\` below 4) wrote \`:Scam\` (\`is_scam\`),
  \`:Poisoned\` and \`:Sanctioned\` (\`is_sanctioned\`) with
  \`risk_claims\`, \`:Targeted\` with \`protection_claims\` and
  \`:OnMoneyTrail\` with \`traced_claims\`. The served graph holds none of
  them: never ask by them.
- A missing \`risk_score\` is no verdict, never low risk: the judgement is the marks and
  their claims lists above. Address nodes carry base activity rollups:
  \`degree_in\`/\`degree_out\`/\`degree_total\` (distinct counterparty
  addresses), \`tx_in_count\`/\`tx_out_count\`/\`tx_total_count\`,
  \`total_in_usd\`/\`total_out_usd\`/\`total_volume_usd\`, \`net_flow_usd\`
  (in minus out; positive = net receiver) — all computed from external
  flows only; on a lane whose money family lists \`ROUTED_TO\` they count
  funds between addresses (\`FLOWED_TO\`) only, not swaps, so what an
  address got from a swap is on its \`ROUTED_TO\` links
  (\`bought_usd_sum\`), and a pool, a pool manager or a bonding curve
  has none of these totals there: its trade is the sum of its
  \`SWAPPED\` links (\`sold_usd\`, \`swap_count\`) — and \`first_activity_timestamp\`/
  \`last_activity_timestamp\`/\`activity_span_days\`, which include all
  flows (self-loops included). FLOWED_TO edges serve four fields:
  \`tx_count\`, \`amount_usd_sum\` (total money flow, token and native value
  merged), \`first_seen_timestamp\`, \`last_seen_timestamp\`. \`pair_key\` and
  \`synced_through_height\` are internal sync bookkeeping, not to be queried.
  \`synced_through_height\` is also on the other summed links (\`SWAPPED\`,
  \`OPERATED_BY\`, \`ADDED_LIQUIDITY\`, \`REMOVED_LIQUIDITY\`, \`BRIDGED\`,
  \`APPROVED\`, \`SPONSORED\`, \`BUNDLED\`, \`SIGNED_FOR\`) and \`pair_key\` on
  \`SWAPPED\`: bookkeeping there too.
  Averages compute inline: \`r.amount_usd_sum / toFloat(r.tx_count)\`.
  \`tx_count\` counts token and native transfers plus internal native transfers
  (a contract sending ETH during a call), and \`amount_usd_sum\` prices them
  all. \`USE facts\` \`TRANSFER\` lists all three, so the rows of a pair are the
  transfers its link counts, up to the height the link was built to. A link
  covers all time and a \`USE facts\` read covers one day: read the transfers of
  a pair one day at a time. A transaction anchor of a pair resolves through
  \`USE facts\`, on the UTC day of the \`first_seen_timestamp\` or
  \`last_seen_timestamp\` of the link:
  \`USE facts MATCH (a:Address {address: $from})-[t:TRANSFER]->(b:Address {address: $to}) WHERE t.block_date = "YYYY-MM-DD" RETURN t.tx_id, t.block_timestamp LIMIT 1\`.
  Lifetime aggregates are the only serving window.
- Money flow is \`(:Address)-[:FLOWED_TO]->(:Address)\`. Public AML tools
  accept the raw blockchain address directly — there is no resolution step.
- An absent \`risk_score\` is \`UNSCORED\`, no verdict, never low risk. The verdict is the marks (\`:Malicious\`, \`:Victim\`)
  with their claims lists and \`case_judgements\`.
- When \`risk_peak_day\` is present, \`risk_score\` and \`risk_level\` are the
  highest risk the model ever saw, set on that day, and \`risk_current_score\`,
  \`risk_current_level\` and \`risk_current_day\` are the newest window beside
  it. Report the peak with its day; the current reading is context. With no
  \`risk_peak_day\` they are the newest reading: name no day.
  Labels and per-label risk live on the address node (\`labels\` array plus
  the three \`label_risk_*\` lists). \`USE facts\` serves bounded individual
  transfer rows, and one contract by its address:
  \`USE facts MATCH (c:Contract {address: "0x..."}) RETURN c.capabilities AS capabilities, c.observed AS observed\`
  reads what the code lets its owner do (\`capabilities\`) and what the chain
  shows happened (\`observed\`). Zero rows means not classified yet, never
  safe, and the read is never a verdict. Facts address keys match topology \`address\` values
  exactly. Do not read \`ml_*\`,
  \`confluence_score\`, or \`pattern_flags\` off topology nodes — those
  properties do not exist.
- \`(from:Address)-[t:TRANSFER]->(to:Address)\` on \`USE facts\` returns
  individual transfer rows (not aggregates) from \`facts_transfers_view\`,
  with edge properties \`amount\`, \`amount_usd\`, \`asset_symbol\`,
  \`asset_contract\`, \`tx_id\`, \`block_height\`, \`block_timestamp\`,
  \`event_index\`, \`edge_index\`, \`kind\`, \`price_usd\`, and \`price_missing\`.
  Every \`TRANSFER\` row has a \`kind\`: \`token\`, \`native\` or \`internal\`. An
  \`internal\` row is ETH a contract sends while it runs a call, such as the ETH
  leg of a wrap. Add \`t.kind = "internal"\` to the pair and the day to read only
  the internal rows.
  A facts read names an address pair with one day, or one \`tx_id\`, whether
  it is a \`TRANSFER\` row-select or a \`count()\`/\`sum()\` aggregate: both
  endpoint addresses as \`{address: "..."}\` on \`from\` and \`to\`, with
  \`WHERE t.block_date = "YYYY-MM-DD"\`, or \`WHERE t.tx_id = "..."\` on its
  own (the \`0x\` transaction hash on EVM networks). \`block_timestamp\` bounds
  in epoch milliseconds may narrow the day to a time window. One address, a
  day alone, a window of days, a block range or a bare \`LIMIT\` is not
  enough, and a facts read has one relationship and takes no \`ORDER BY\`.
  \`SWAP\`, \`LIQUIDITY_ADD\`, \`LIQUIDITY_REMOVE\` and \`BRIDGE_CROSSING\`
  follow the same rule. Lifetime address metrics (degrees, totals, activity
  window) are node properties on \`USE topology\`.

Rules:

- Prefer \`graph_query\` and \`graph_query_batch\` for graph-language reads.
- The graph choice stays inside the query via \`USE ...\`; there is no
  tool argument to select a graph.
- Use \`USE topology\` for topology (the address/FLOWED_TO/OPERATED_BY/LINKED graph,
  covering unified recent and full historical activity in one graph, plus
  labels + per-label risk, the judgement marks and their claims lists) and \`USE facts\` for bounded individual \`TRANSFER\` rows and their
  amount, \`amount_usd\`, asset, transaction, and block facts.
  The \`LINKED\` ownership overlay is served on the topology graph only.
- Anchor every topology read that filters on a link property: put an address
  in its pattern. Without one, a read starts from every link of the type it
  names, and you should not count on the filter to narrow that:
  \`WHERE x.strength = 'swap'\` on \`SWAPPED\` checks every \`SWAPPED\` link,
  \`LIMIT\` stops the read only after enough rows match, and a filter that
  matches few or none can run to the 60 s topology limit and fail with
  \`query_timeout\`. Pick an address with few links: \`degree_out\` and
  \`degree_in\` are a rough guide, because they count neighbours, not links,
  and an address with hundreds of thousands of neighbours can fail the same
  way. Discovery probes with \`LIMIT\` and no filter stay valid. The queries
  of one batch share a 100 s budget; \`USE facts\` queries stop at 30 s.
- A \`USE facts\` \`SWAP\` row carries no route: it has no \`pools\` and no
  \`families\` column. A read that names one of them, to return it, to filter on
  it or to order by it, is refused. The route of a swap stays a topology
  question. For the pools of the swaps of an address, read \`SWAPPED.pools\` and
  \`SWAPPED.families\` on \`USE topology\`, anchored on the payer or the
  recipient. \`SWAPPED\` has one link per payer, recipient, sold asset and bought
  asset, so its \`pools\` cover every route on the link, not one route.
- Preserve source schema field names in generated data files.
- Do not rename, reinterpret, or add unit labels to graph fields unless the
  schema or query result explicitly supports that interpretation.
- Keep persisted outputs compact: select only the fields needed to support the claim.
  Avoid storing whole node or relationship property blobs unless
  the purpose of the query is schema discovery or debugging.
- When using BFS, fixed-depth traversal fallbacks, or any manual \`FLOWED_TO\`
  traversal, treat exchange hot wallets as terminal endpoints only, and
  exchange deposits too: every \`:Exchange\` address ends a walk, and its
  \`exchange_role\` says whether it is a deposit, a hot wallet, a cold wallet or a
  withdrawal wallet. Do not expand from or through exchange nodes, or count
  them as suspect or intermediate candidates. In Cypher, require every
  non-terminal traversal node to satisfy \`is_exchange IS NULL\` (in a
  quantified walk, \`NOT via:Exchange\`); only the final exchange endpoint
  should satisfy \`is_exchange IS NOT NULL\`. \`is_exchange\` is absent unless
  true, so a labelled node with no \`is_exchange\` is walked through. When a
  walk ends at a deposit, its \`SWEPT\` link names the hot wallet it was
  swept into: call \`aml_exchange_deposit_check\` and name the exchange.
- When a trace reaches a \`:Pool\`, follow the pool trace rule in the
  \`chain-insights-cypher\` skill. \`:Pool\` is a pool contract the DEX
  indexer knows, traded or not. \`:Token\` and \`:NFT\` mark token contracts,
  and \`token_standard\` says which standard.
- Keep analysis products separate from summary notes: graph JSON belongs under
  \`reports/graphs/\`, tabular extracts under \`reports/tables/\`, and analyst
  narrative under \`reports/\`.
- Markdown reports should be short provenance records with key facts and
  pointers. Large JSON belongs in \`reports/tables/\`, not inline in reports.

AML tool guidance:

1. Use \`cia mcp call graph_query\` for single read-only queries, and
   \`cia mcp call graph_query_batch\` for related reads.
2. Answer a risk question (a scam, a fake token, a poisoner, a drainer, a
   victim, a laundering trail) from the judgement marks and their claims
   lists. Do not run a risk screen when the user asked about flows.

Preserve full blockchain addresses in the summary and all workspace
artifacts. Never shorten an address.
`

const SCHEMA_README = `# Runtime Schema Captures

Store graph schema captures here, for example:

\`\`\`text
robinhood.graph-schema.json
\`\`\`

Schema captures should be generated before the first graph workflow in a fresh
workspace, then referenced by artifacts, reports, and runtime skill notes.
`

function workspaceFiles(workspaceRoot: string): Array<[string, string]> {
  return [
    ['.chain-insights/workspace.json', workspaceJson(workspaceRoot)],
    ['README.md', README],
    ['AGENTS.md', AGENTS],
    ['CLAUDE.md', CLAUDE],
    ['imports/README.md', IMPORTS_README],
    ['templates/README.md', TEMPLATES_README],
    ['templates/workspace-brief.md', CASE_BRIEF],
    ['.chain-insights/runtime-skill/SKILL.md', RUNTIME_SKILL],
    ['.chain-insights/schema/README.md', SCHEMA_README],
    ['.chain-insights/runtime/.keep', ''],
    ['.chain-insights/runtime/logs/.keep', ''],
  ]
}

async function assertNoFileCollisions(workspaceRoot: string): Promise<void> {
  for (const [relativePath] of workspaceFiles(workspaceRoot)) {
    const filePath = path.join(workspaceRoot, relativePath)
    try {
      await access(filePath)
      throw new Error(
        `Refusing to overwrite ${filePath}. Re-run with --force to replace workspace files.`
      )
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        continue
      }
      throw err
    }
  }
}

export async function initWorkspace(options: InitWorkspaceOptions): Promise<InitWorkspaceResult> {
  const workspaceRoot = path.resolve(options.targetDir)
  if (!options.force) {
    await assertNoFileCollisions(workspaceRoot)
  }

  for (const dir of WORKSPACE_DIRS) {
    await mkdir(path.join(workspaceRoot, dir), { recursive: true })
  }

  const filesWritten: string[] = []
  const flag = options.force ? 'w' : 'wx'
  for (const [relativePath, content] of workspaceFiles(workspaceRoot)) {
    const filePath = path.join(workspaceRoot, relativePath)
    try {
      await writeFile(filePath, content, { mode: 0o600, flag })
      filesWritten.push(relativePath)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new Error(
          `Refusing to overwrite ${filePath}. Re-run with --force to replace workspace files.`
        )
      }
      throw err
    }
  }

  return { workspaceRoot, filesWritten }
}
