# Chain Insights Graph Query Compatibility Matrix

Chain Insights Graph accepts ISO GQL through `graph_query` and
`graph_query_batch`. A query is routed by its leading `USE <graph>` clause to
one of three backends, each with its own accepted surface:

| Graph      | Backend                     | Query surface                                                           |
| ---------- | --------------------------- | ----------------------------------------------------------------------- |
| `topology` | DozerDB, directly over Bolt | **ISO GQL**, bounded (see topology bounds)                              |
| `facts`    | StarRocks warehouse         | Corpus-scoped GQL subset, compiled to SQL                               |
| `chain`    | The chain node              | One keyed lookup: `Transaction`, `Block`, `Address` or `Head`, by a key |

The same thing has the same name on all three: `address`, `tx_id`,
`block_height` and `block_hash`, with time in epoch milliseconds and `network`
from the query. The `chain-insights-cypher` skill holds the table, and
`meta_schema` reads the fields of each from the live graph.

## Subnet event reads

On `bittensor`, check the advertised subnet reads. Use the registration
returned by `trade_bittensor_subnet_activity`. This example reads one day:

```cypher
USE facts MATCH (s:Subnet {address: "subnet:90@8618670"})
WHERE s.block_timestamp >= 1797073200000 AND s.block_timestamp < 1797159600000
RETURN s.summary AS summary LIMIT 1
```

For details use `s.trades AS trades` or `s.sandwiches AS sandwiches`
with a limit up to 200. For net activity use `s.wallets AS wallets`
with a limit up to 25. Each read covers at most seven days.

## Choosing a graph

Two consequences drive everything below:

1. **`topology` is ISO GQL.** It is one disk-backed graph that
   serves ALL topology — both recent and full historical activity — in one place;
   there is no separate "live" vs "archive" split and it never compiles to SQL.
   Quantified paths and the `SHORTEST 1` and `ANY SHORTEST` selectors are
   first-class — subject to bounds enforced before execution.
2. **`facts` is a compiled Cypher _subset_.** A corpus-scoped translator
   (`internal/cyphersql`) compiles a defined shape of `MATCH` / `WHERE` /
   projection / aggregate / `ORDER BY` / `LIMIT` to StarRocks SQL. Shapes outside
   that grammar are rejected with a typed contract error _before_ any SQL runs —
   they do not reach the warehouse.

> **History.** The former shard/federation path and Memgraph stores were
> removed in the 2026-09 Robinhood Dozer cutover. Docs and skills that teach
> those path operators or client merge are historical.

## The `network` argument and the `network` property

Read this before writing any query that matches `:Address` without an exact
address.

Use `cia mcp networks --json` to check which layers and properties the current
endpoint serves. For Robinhood Chain, `network=robinhood` selects the EVM graph.
Ethereum uses `network=ethereum` and may have only a verified receipt window.
Both Bittensor ledgers share the `network=bittensor` graph endpoint. In the
payment tools select `bittensor` for native accounts or `bittensor_evm` for
hexadecimal addresses. Keep those ledgers separate when comparing amounts.

`network` is also a property of every node and every relationship on
`USE topology`, `USE facts` and `USE chain`. Its value is the query's `network`
argument. It is computed and never stored, with one exception: on a `:Chain`
node (the far side of a bridge) it names the remote chain, and it is stored and
read as it is.

> **A filter on `network` never narrows a scan.** `WHERE a.network = "robinhood"`
> keeps every row, and a filter on another value gives no rows. Narrow a query
> with an address anchor.

```cypher
-- A probe: one node, no WHERE, a LIMIT of 100 or less
USE topology MATCH (a:Address) RETURN a.address AS address, a.network AS network LIMIT 20

-- A mark is an anchor: a WHERE on the node's own properties is allowed
USE topology MATCH (a:Mixer) WHERE "Mixer" IN a.labels RETURN a.address AS address, a.labels AS labels LIMIT 5

-- Anchored: an address in the pattern
USE topology MATCH (a:Address {address: "0x…"})-[f:FLOWED_TO]->(b:Address)
WHERE NOT a:Pool
RETURN b.address AS address LIMIT 100
```

### `USE facts` serves it too

Facts rows and the facts `Address` endpoint carry `network` as well. The server
computes it from the query's `network` argument. No view holds a column for it:

```text
USE facts MATCH (a:Address {address:"0x…"})-[t:TRANSFER]->(b:Address {address:"0x…"})
          WHERE t.block_date = "2026-07-11"
          RETURN a.network AS from_network, t.network AS row_network
→ from_network = robinhood, row_network = robinhood
```

A filter on `network` is no anchor: a facts read still names an address pair
with one day, or one `tx_id`. `Address` on facts is served only as a `TRANSFER`
relationship endpoint, so a single-node `MATCH (a:Address)` is refused there as
well. Facts serves no kind label: a read that names `:Account`, or `:Contract`
at an end of a relationship, is refused, so read the kind on `USE topology`, or
on `USE chain` with `is_contract` and `nonce`. One `Contract` node by its
address is its own facts read: see
[One contract by its address](graph-tools.md#one-contract-by-its-address).

## `topology` — ISO GQL

The admitted GQL read surface runs on a read-only session, within the
admission + bounds gate below. This includes clause- and pattern-level `WHERE`,
`WITH` pipelines, `CASE`, `collect()`, temporal functions, `UNWIND`, map
projections, `UNION`, and the full traversal surface. The topology graph serves
`Address` nodes (with the role labels and flags),
`FLOWED_TO` lifetime money-flow edges, `OPERATED_BY` operator-mediated topology
edges (the next section), the `LINKED` ownership overlay, the links from
approvals, contract creations and smart accounts (`APPROVED`,
`DEPLOYED_CONTRACT`, `SPONSORED`, `BUNDLED`, `SIGNED_FOR` and
`SIGNED_AUTHORIZATION`), the ten ML pattern link types, and the swap, liquidity
and bridge totals (`SWAPPED`, `ADDED_LIQUIDITY` and `REMOVED_LIQUIDITY` around
`:Pool` nodes, `BRIDGED` to `:Chain` nodes). Three layers set `:Pool` (`dex_pools`,
`dex_swaps` and `dex_liquidity`), so a pool with liquidity and no swap carries
it, and so does a pool with neither. A trace through a pool follows the
pool trace rule in the `chain-insights-cypher` skill.

### `OPERATED_BY` — operator-mediated topology (topology only)

`OPERATED_BY` is a directed topology relationship between two `Address` nodes:

```text
(:Address)-[:OPERATED_BY]->(:Address)
    owner                         operator
```

The source is the transfer owner (`from_address`). The destination is the
transaction sender that moved the owner's tokens (ERC-20/721), or the event
operator (ERC-1155); not the approved spender (`operator_address`). It is the
one link that points at the actor instead of away from it. It meets an
`APPROVED` spender only when that spender sent the transaction itself. One
edge aggregates one owner/operator pair.

Rules that follow from the grain:

- Direct transfers with an empty `operator_address` create no edge.
- A transfer whose owner is also its operator creates no edge.
- ERC-20, ERC-721, and ERC-1155 transfers share the one relationship type.
- `to_address` never participates in edge identity.
- The relation is topology only. It is not available through `USE facts`.
- It is a topology fact, not a risk verdict — see the caveat below.

Edge aggregate properties (as the live backend provides them):

| Property                                         | Meaning                                                                                                                                              |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tx_count`                                       | Operator-mediated transfers in the aggregate.                                                                                                        |
| `amount_usd_sum`                                 | Sum of priced transfer value in USD.                                                                                                                 |
| `first_seen_timestamp` / `last_seen_timestamp`   | First and last transfer time (Unix milliseconds).                                                                                                    |
| `token_standard`                                 | `ERC20`, `ERC721`, or `ERC1155` when the pair's transfers share one unambiguous standard. Absent when mixed. Optional — do not assume it is present. |
| `owner_address` / `operator_address` / `pair_id` | Endpoint identity copied onto the edge.                                                                                                              |
| `valuation_tracked_count`                        | Transfers on the pair that are checked for a USD value. It can be lower than `tx_count`.                                                             |
| `valued_count`                                   | Of those, transfers that got a USD value.                                                                                                            |
| `missing_valuation_price_count`                  | Of those, transfers with no price for their day.                                                                                                     |
| `unknown_quantity_count`                         | Of those, transfers whose token decimals are unknown, so the amount is unknown.                                                                      |
| `unrepresentable_quantity_count`                 | Of those, transfers whose amount does not fit the warehouse number format.                                                                           |
| `usd_range_count`                                | Of those, transfers whose USD value is 10^20 or more. No USD value is stored.                                                                        |
| `valuation_complete`                             | `true` when `valued_count` equals `valuation_tracked_count`.                                                                                         |
| `valuation_coverage_ratio`                       | `valued_count` divided by `valuation_tracked_count`. 0 when none is tracked.                                                                         |

`amount_usd_sum` counts a transfer with no USD value as 0, so it is a floor
unless `valuation_complete` is true. The valuation counters do not add up to
`valuation_tracked_count`: a transfer that fails a basic check is tracked, is
not valued, and sits in none of the four reason counters.

The canonical probe is point-anchored and sub-second on the hosted endpoint:
given one operator address, its top owners. Scope comes from the tool's
`network=robinhood` argument (it selects the graph — see
[the `network` argument](#the-network-argument-and-the-network-property)), so no
in-query network predicate is needed:

```cypher
USE topology
MATCH (owner:Address)-[operation:OPERATED_BY]->(operator:Address {address: "0x…"})
RETURN owner.address AS owner_address,
       operation.tx_count AS tx_count,
       operation.amount_usd_sum AS amount_usd_sum,
       coalesce(operation.token_standard, "mixed") AS token_standard,
       operation.last_seen_timestamp AS last_seen_timestamp
ORDER BY operation.tx_count DESC
LIMIT 10
```

The reverse direction — who moved an owner's tokens — swaps the anchor onto
the owner node. A high owner count or transfer count on the probe result is an
investigation lead, not a drainer accusation. Legitimate callers (relayers,
keeper bots, sweepers) produce the same shape. `OPERATED_BY` carries no scam,
victim, or risk label. Confirm with money-flow and label context before
acting.

The whole-graph high-fan-in sweep — every operator grouped by distinct owner
count — is a valid shape but a heavy one: at millions of edges it can exceed
the per-query limit (60 seconds by default), and a sweep that times out can
still return a large metered result. A `network` filter does not narrow it. Bound
it by a recent `last_seen_timestamp` window — recompute the cutoff rather than
copying a literal, for example now minus 7 days in Unix milliseconds — and
prefer the point-anchored probe on metered endpoints:

```cypher
USE topology
MATCH (owner:Address)-[operation:OPERATED_BY]->(operator:Address)
WHERE operation.last_seen_timestamp >= 1787631843154  -- now minus 7 days, ms
WITH operator,
     count(DISTINCT owner) AS owner_count,
     sum(operation.tx_count) AS transfer_count
WHERE owner_count >= 1000
RETURN operator.address AS operator_address, owner_count, transfer_count
ORDER BY owner_count DESC
LIMIT 25
```

### `APPROVED` — token approvals (topology only)

`(:Address)-[:APPROVED]->(:Address)` joins a token owner to a spender. One link
per pair, from `Approval` and `ApprovalForAll` events. An ERC-2612 permit lands
here, and only here. Permit2 allowances are not in the source.

| Property                       | Meaning                                                         |
| ------------------------------ | --------------------------------------------------------------- |
| `granted_tokens`               | Tokens approved for the spender. Gains a grant, loses a revoke. |
| `infinite_tokens`              | Tokens whose allowance is unlimited now.                        |
| `has_infinite_grant`           | Ever granted unlimited. Stays true after a revoke.              |
| `first_height` / `last_height` | First and last block height of the events.                      |
| `source_event`                 | `approval`.                                                     |

An approval is a fact, not proof of malicious intent.

### `DEPLOYED_CONTRACT` — contract creations (topology only)

`(:Address)-[:DEPLOYED_CONTRACT]->(:Address)` joins a deployer to the contract
it created, one link per creation. `kind` says how it was created.
`confidence_score` is the indexer's confidence in that reading, and it is 1 on
every creation today. `call_type` and `amount` are set only when the creation
was funded: the funding call (`CREATE` or `CREATE2`) and the native amount
sent, as decimal text. `source_event` is `contract_creation`.

### `SPONSORED`, `BUNDLED`, `SIGNED_FOR` — smart accounts (topology only)

- `SPONSORED`: a paymaster to the smart account whose user operations it paid
  for. `operations`, `failed_operations`, `entrypoints`, `first_height`,
  `last_height`, `source_event` `user_operation`.
- `BUNDLED`: a bundler to the smart account whose user operations it
  submitted. The same properties as `SPONSORED`.
- `SIGNED_FOR`: a signing key to the smart account it signs for.
  `operations` (user operations the key signed for the account),
  `failed_operations` (of those, the ones that failed), `first_height`,
  `last_height`, `source_event` `account_signer`.

### `SIGNED_AUTHORIZATION` — the EIP-7702 link (topology only)

A plain wallet, the authority, signs a `SET_CODE` authorization and acts as a
smart account from then on. `(:Address)-[:SIGNED_AUTHORIZATION]->(:EvmAuthorizationRequest)`
joins the wallet to the request, one node per `request_id`. The link carries
`source_event` `authorization`, `first_height` and `last_height`. A permit
lands on `APPROVED`, never here.

### ML pattern links (topology only)

Each ML pattern is its own relationship type, between the addresses the
pattern joins: `CYCLE_PARTICIPANT`, `LAYERING_HOP`, `SMURFING_CLUSTER`,
`SYBIL_CLUSTER`, `MOTIF_PARTICIPANT`, `RISK_PROXIMITY`, `BURST_ACTIVITY`,
`DORMANT_REACTIVATION`, `THRESHOLD_EVASION` and `FLASH_LOAN_ENVELOPE`. Every
one carries `kind`, `source_event` `ml_pattern` and the run id in `run_id`. A
newer run replaces them. None is money flow.

### `SWEPT` — exchange deposit sweeps (topology only)

`(:Address)-[:SWEPT]->(:Address)` runs from an exchange deposit to the hot
wallet it swept into, in the layer `cex_sweeps` of the family annotations. It
is drawn only from an address the deposit rule judged a deposit; a payment
straight into a hot wallet stays `FLOWED_TO`. It carries `sweep_count`,
`amount_raw_sum`, `amount_usd_sum`, `paths` (the sweep paths seen: `plain`,
`gas_topped`, `approval_pull`, `forwarder_flush`, `forwarder_batch`) and the
first and last sweep. A withdrawn deposit loses its links. No brand sits on the
link: the exchange is named by the `labels` of its two ends. Read it anchored
on the deposit, never on a hot wallet. A trail that reaches it ends there.

### Swap attribution

Swap attribution is read from `SWAPPED`, the aggregate (`strength`, pools,
families), or from the facts `SWAP` row, one route. `FLOWED_TO` carries value
only. That is the graph of before.

Money is read on three levels: level 2 (`FLOWED_TO`, `ROUTED_TO`) traces money, one link per pair of addresses in USD, level 1 (`TRANSFERRED`, `SWAPPED`, `ADDED_LIQUIDITY`, `REMOVED_LIQUIDITY`) holds the assets and the pools, and a single transaction is a `USE facts` row.

On a lane whose `money` family lists `ROUTED_TO`, a route is `ROUTED_TO`: one
link per payer and receiver, a self link when they are one address, with
`tx_count`, `swap_count`, `amount_usd_sum` (given), `bought_usd_sum` (got),
`unpriced_count`, `first_seen_timestamp` and `last_seen_timestamp`, and no
asset and no pool. `SWAPPED` runs from the trader to one pool, one link per
asset pair, with the pool's own `sold_amount_raw`, `bought_amount_raw`,
`sold_usd` and `bought_usd`, and no `pools`, `families` or `strength`. A trace
walks `FLOWED_TO|ROUTED_TO`.

### `LINKED` and `BRIDGED` properties

`LINKED` carries `basis`, `confidence`, `source_event` `account_owner`,
`declared_owner`, `owner_state` (`added` on every link served: a removed owner
has no link) and `last_height`, the block height of the newest owner action.
`BRIDGED` has one link per address, endpoint, direction, event kind and asset,
with `kind`, `asset` (a contract, `NATIVE` or `UNKNOWN`), `events` and
`amount_raw_sum`, so one sum has one unit.
`ADDED_LIQUIDITY` and `REMOVED_LIQUIDITY` have one link per party, pool and
asset, with `asset` and `amount_raw_sum` (and `fees_raw_sum` on a removal).

### Traversal (the expanded surface)

| Form              | Syntax                                                                                                                                                                                    | Supported          |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| Quantified path   | `MATCH p = (a:Address WHERE NOT a:Pool AND NOT a:Protocol AND NOT a:System AND NOT a.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"]) (()-[:FLOWED_TO\|SWAPPED]-(via:Address) WHERE NOT via:Pool AND NOT via:Protocol AND NOT via:System AND NOT via.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"] AND NOT via:Exchange){0,4} ()-[:FLOWED_TO\|SWAPPED]-(b:Address)`                                              | ✅ upper bound ≤ 5 |
| One shortest path | `MATCH p = SHORTEST 1 (a:Address {address: $from} WHERE NOT a:Pool AND NOT a:Protocol AND NOT a:System AND NOT a.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"]) (()-[:FLOWED_TO\|SWAPPED]-(via:Address) WHERE NOT via:Pool AND NOT via:Protocol AND NOT via:System AND NOT via.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"] AND NOT via:Exchange){0,4} ()-[:FLOWED_TO\|SWAPPED]-(b:Address {address: $to})`   | ✅ upper bound ≤ 5 |
| Any shortest path | `MATCH p = ANY SHORTEST (a:Address {address: $from} WHERE NOT a:Pool AND NOT a:Protocol AND NOT a:System AND NOT a.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"]) (()-[:FLOWED_TO\|SWAPPED]-(via:Address) WHERE NOT via:Pool AND NOT via:Protocol AND NOT via:System AND NOT via.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"] AND NOT via:Exchange){0,4} ()-[:FLOWED_TO\|SWAPPED]-(b:Address {address: $to})` | ✅ upper bound ≤ 5 |
| Open target       | `MATCH SHORTEST 1 (a:Address {address: $addr} WHERE NOT a:Pool AND NOT a:Protocol AND NOT a:System AND NOT a.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"]) (()-[:FLOWED_TO\|SWAPPED]-(via:Address) WHERE NOT via:Pool AND NOT via:Protocol AND NOT via:System AND NOT via.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"] AND NOT via:Exchange){0,4} ()-[:FLOWED_TO\|SWAPPED]-(b:Address)`                      | ✅ upper bound ≤ 5 |

Every form above carries the pool guard and walks `SWAPPED` beside
`FLOWED_TO` (`ROUTED_TO` on a lane with the levels). `WHERE NOT a:Pool` keeps the walk from starting at a `:Pool`, the
inner `WHERE NOT via:Pool` keeps each address in the middle of the walk off
one, and `SWAPPED` crosses a swap from payer to recipient, per the
[pool trace rule](../skills/chain-insights-cypher/SKILL.md#pool-trace-rule).
Only the target end may be a pool. The same start and middle also carry the
system guard: `NOT x:Protocol` keeps the walk off shared infrastructure such
as a PoolManager, a router or a bridge, and `NOT x:System` off the mint and
burn addresses (the zero and the dead address), which link millions of
unrelated wallets. Until the graph writes the `System` kind, `NOT x.address
IN [...]` names the two addresses as well. Up to 4 guarded hops plus the last hop is
1 to 5 hops. Keep the guards inside the path pattern: a `WHERE` after a
`SHORTEST` pattern runs after the shortest route is chosen, so it drops a
route that crosses a pool instead of finding the route that avoids it. Use
the route and open-target shapes as written, changing only the addresses.

### Topology admission + bounds gate

Admission mirrors the production graph MCP exactly (read-only, byte size ≤ 32768,
single statement, must start with a read clause). On top of that, traversal is
bounded so an admitted query cannot become an unbounded graph walk:

| Bound                             | Limit     | Rejected example                                                                         |
| --------------------------------- | --------- | ---------------------------------------------------------------------------------------- |
| Traversal depth (upper hop bound) | ≤ 5       | `-[:FLOWED_TO]-{1,9}(b)` → _traversal depth 9 exceeds the maximum of 5_                   |
| Unbounded traversal               | forbidden | `(a)-[:FLOWED_TO]-(b)` with no quantifier bound → fail closed                             |
| Non-GQL path operators/functions  | forbidden | Legacy path functions and starred path algorithms return a dialect error                 |
| `UNWIND` literal list length      | ≤ 1000    | `UNWIND [ …1001 items… ] AS x` → _UNWIND list of 1001 items exceeds the maximum of 1000_ |

Always add an explicit upper hop bound and a `LIMIT`. A topology read that
filters on a link property also needs an address in its pattern: see
[Topology limits and errors](graph-tools.md#topology-limits-and-errors).
Writes/DDL (`CREATE`, `MERGE`, `SET`, `DELETE`, `DROP`, `CALL`, …) are always
rejected — the surface is read-only.

## `facts` — compiled Cypher subset

The translator compiles a defined grammar to StarRocks SQL. All literals are
bound as parameters (no SQL injection surface). Anything outside the grammar is
rejected with a typed contract error before execution.

### A facts read names an address pair with one day

`USE facts` looks up rows you already know. The rule is stated once, in the
[`chain-insights-cypher` skill](../skills/chain-insights-cypher/SKILL.md#facts-an-address-pair-with-one-day),
and the server admits exactly that shape:

| Construct                                      | Notes                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MATCH` on a mapped node / single relationship | `(from:Address {address:"…"})-[t:TRANSFER]->(to:Address {address:"…"})`. `SWAP`, `LIQUIDITY_ADD`, `LIQUIDITY_REMOVE` and `BRIDGE_CROSSING` are single-event rows on the same pattern. Never serves `FLOWED_TO`, `OPERATED_BY`, `LINKED`, `SWAPPED`, `ADDED_LIQUIDITY`, `REMOVED_LIQUIDITY` or `BRIDGED`. |
| The pair                                       | Both addresses, from then to, each as `{address: "…"}`. One address alone is refused (`facts_no_anchor`). `IN` is refused: one read per pair, several in one `graph_query_batch`.                                                                                                                  |
| The day                                        | `t.block_date = "YYYY-MM-DD"`. A day alone, a window of days, a block range and a bare `LIMIT` are not enough. For more days, send one read per day.                                                                                                                                                |
| A time window inside the day                   | `t.block_timestamp >= 1783738500000 AND t.block_timestamp < 1783738560000` beside the day equality narrows the day to a window. `block_timestamp` is epoch milliseconds. On its own it bounds nothing.                                                                                              |
| `tx_id` equality                               | `t.tx_id = "…"` reads the rows of one transaction. `IN` is refused: one equality per transaction, several in one `graph_query_batch`. The chain's own record of a transaction (status, block, day) is a `USE chain` read.                                                                             |
| `kind` filter                                  | `t.kind = "internal"` beside the pair and the day narrows the read. It never replaces them.                                                                                                                                                                                                         |
| Property projections with aliases              | `RETURN a.address AS address, t.amount_usd AS amount_usd`                                                                                                                                                                                                                                              |
| Aggregates                                     | `count()` and `sum()` only, over the whole page. No grouping key, no `min()`, `max()` or `avg()` (`unsupported facts query shape`).                                                                                                                                                                 |
| `LIMIT`                                        | Optional. A reply holds at most 200 rows. No `ORDER BY`: rows come in the server's own order, sort the page yourself.                                                                                                                                                                              |

A refusal names the shape it wants. Read its `fix` and rewrite the query from
its `example` once.

### One contract by its address

`USE facts MATCH (c:Contract {address: "0x…"}) RETURN c.capabilities AS capabilities`
reads what one contract is and what its code lets its owner do. It has one node
and no relationship, and the address is its only key. The properties, the words
of each list and how to read the answer are in
[One contract by its address](graph-tools.md#one-contract-by-its-address).

### `TRANSFER` rows and `kind`

Every `TRANSFER` row has a `kind`: `token`, `native` or `internal`. An `internal`
row is ETH a contract sends while it runs a call, such as the ETH leg of a wrap.
The `FLOWED_TO` link counts all three, so the rows of a pair are the transfers its
link counts, up to the height the link was built to. `kind` is a column and a
filter. Add `t.kind = "internal"` to the pair and the day to read only the
internal rows. A `kind` filter narrows the read of a pair and one day. It never
replaces them.

### `SWAP` reads and the swap route

A `USE facts` `SWAP` row carries no route: it has no `pools` and no `families`
column. A read that names one of them, to return it, to filter on it or to order
by it, is refused. The route of a swap stays a topology question.

- For the pools of the swaps of an address, read `SWAPPED.pools` and
  `SWAPPED.families` on `USE topology`, anchored on the payer or the recipient.
  `SWAPPED` has one link per payer, recipient, sold asset and bought asset, so
  its `pools` cover every route on the link, not one route.
  On a lane with the levels, `SWAPPED` has no `pools`: the pools are the pool
  ends of the address's `SWAPPED` links.
- Read `SWAP` rows by `tx_id`, or by the payer, the recipient and one day.
  `route_id` stays on the row. It ties every leg of one route together and names
  no pool.

### Not in the facts grammar (contract error)

These compile-reject (`ErrUnsupportedShape` / related) — they never reach
StarRocks. Use the topology graph, or restructure:

| Construct                                                                       | Instead                                                                                                                 |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `FLOWED_TO` / `OPERATED_BY` topology edges                                       | The topology graph — facts never serves either                                                                          |
| A hop: two relationships in one pattern                                         | The topology graph — a facts read has one relationship                                                                  |
| `ORDER BY`                                                                      | Sort the page yourself                                                                                                  |
| One address with no counterparty, a day range, a block range, a bare `LIMIT`    | Name the pair and one day; pick the pairs on the topology graph first                                                   |
| `SWAPPED`, `ADDED_LIQUIDITY`, `REMOVED_LIQUIDITY`, `BRIDGED`, the `:Pool` label | The topology graph. Facts serves the single events as `SWAP`, `LIQUIDITY_ADD`, `LIQUIDITY_REMOVE` and `BRIDGE_CROSSING` |
| Quantified paths and shortest selectors                                         | The topology graph, or a single fixed-hop `LINKED` pattern                                                              |
| `WITH` pipelines                                                                | The topology graph                                                                                                      |
| `CASE … END`                                                                    | The topology graph, or post-process client-side                                                                         |
| Grouped aggregates (`GROUP BY`-shaped)                                          | The topology graph, or per-key `graph_query_batch`                                                                      |
| `collect()` and other warehouse-dialect-gap aggregates                          | The topology graph                                                                                                      |
| Self-joins / node-to-node comparison `WHERE a <> b`                             | Compare key properties: `a.address <> b.address`                                                                        |
| Untyped relationship `-[r]->`                                                   | Name the relationship type                                                                                              |
| Metadata functions `keys(n)`, `labels(n)`, `type(r)`                            | Project known properties explicitly                                                                                     |
| `:Account`, and `:Contract` at an end of a relationship                         | `USE topology` for the label, or `USE chain` for `is_contract` and `nonce`. Facts serves no kind on a relationship      |

There is no longer a local pinned conformance suite; verify supported and
rejected shapes against a live Chain Insights Graph endpoint.

## Role labels and flags (topology graph)

The graph labels an address with role words: `Exchange`, `Malicious`,
`Victim` and `IssuerFrozen`. Each role is also a node label, so it is
queryable on `topology`.

| Form                                                | Result                           |
| --------------------------------------------------- | -------------------------------- |
| `MATCH (n:Exchange)` — bare role label              | ✅                               |
| `MATCH (n:Address:Exchange)` — colon-stacked labels | ✅ (native Cypher)               |
| `RETURN labels(n)`                                  | project known properties instead |

The four role flags are `is_exchange`, `is_malicious`, `is_victim` and
`is_issuer_frozen`. `:IssuerFrozen` means an issuer froze
this wallet; the token in `labels` says which. Each is absent unless true: an address carries the flag only
while it has a live label of that role. A flag is never `false`, so test it
with `IS NOT NULL` or `IS NULL`, not `= false`. A withdrawn label removes its
node label and its flag. Only `is_exchange` ends a walk.

An `:Exchange` address also carries `exchange_role`, which wallet of its exchange it
is: `deposit`, `hot_wallet`, `cold_wallet` or `withdrawal`. It is absent when
no live exchange label names a role.

Any `:Address` may also carry the exchange model's guess, from the graph sync
layer `inferred`: `inferred_exchange_role` (`deposit` or `hot_wallet`),
`inferred_sources` (a list; the exchange model's entry is
`ml:exchange-roles:<model version>:<basis>`, with basis `rule`, `rule-p` or
`p-hub`) and `inferred_exchange_role_updated_timestamp`. A guess is never a
node label, never in `labels` and never a `SWEPT` link. `exchange_role` wins over
it; an address with only the guess is said to be inferred by that model.

A busy account may also carry `behaviour_kind`, how it behaves by a rule over
one week of its own on-chain counts (`SWAP_BOT_FARM_WALLET`, `DEX_TRADER_BOT`,
`VOLUME_RING_HUB`, `WALLET_FARM_CONTROLLER`, `FIXED_AMOUNT_DISTRIBUTOR`,
`MIXER_LOOP_HUB` or `PAYOUT_DESK`), and `behaviour_group`,
`<behaviour_kind>:<first payer address>` for 3 or more accounts of one kind
with the same first payer. Neither is a node label, a word in `labels`, a flag
or a claim, and neither is indexed: read them anchored on an address. A
behaviour kind describes automation or volume, it is not a risk signal by
itself. The values are in
[Graph tools](graph-tools.md#behaviour-kinds-and-operator-groups).

The labels layer writes why a judgement mark is there in sorted lists beside
it: `malicious_claims` on `:Malicious`, `victim_claims` on `:Victim`, and
`suspect_labels` for a warning or a record that accuses nobody: an address
that took money out of a mixer pool, or a token that copies a listed token's
name (`FAKE_TOKEN` there is a copied name, never a scam). Every judged address
also carries `categories` (`malicious`, `suspect`, `victim`) and
`case_judgements`, one `category|type|role|case` entry per case: the type
`sanctioned` is a sanctions listing, the role `mule` is an address on the
trail of the accused's money. A card of `card_version` below 4 carried the
older marks `:Scam`, `:Poisoned`, `:Sanctioned`, `:Targeted` and
`:OnMoneyTrail` with `risk_claims`, `protection_claims` and `traced_claims`;
the graph served today holds none of them.
The values and their meaning are in
[Graph tools](graph-tools.md#judgement-marks-and-their-claims).

| Form                                                          | Result                                   |
| ------------------------------------------------------------- | ---------------------------------------- |
| `MATCH (a:Malicious) WHERE "FAKE_TOKEN" IN a.malicious_claims RETURN a.address, a.malicious_claims LIMIT 25` | ✅ the mark is the anchor |
| `MATCH (a:Malicious) WHERE any(j IN a.case_judgements WHERE j STARTS WITH "malicious\|sanctioned\|") RETURN a.address, a.malicious_claims LIMIT 25` | ✅ the mark is the anchor |
| `MATCH (a:Token) WHERE "FAKE_TOKEN" IN a.suspect_labels RETURN a.address, a.suspect_labels LIMIT 25` | ✅ the mark is the anchor |
| `MATCH (a:Address {address: "0x1111111111111111111111111111111111111111"}) RETURN a.case_judgements, a.victim_claims LIMIT 1` | ✅ anchored on one address                |
| `MATCH (a:Address) WHERE "FAKE_TOKEN" IN a.malicious_claims`    | refused: no mark and no address          |
| `MATCH (a:Address {address: "0x1111111111111111111111111111111111111111"}) RETURN a.behaviour_kind, a.behaviour_group LIMIT 1` | ✅ anchored on one address |
| `MATCH (a:Address) WHERE a.behaviour_kind = "DEX_TRADER_BOT"` | refused: no mark and no address          |

Caveats: facts carries only its mapped labels, so role-label patterns are
topology-only. The property-flag form (`is_exchange`) remains the canonical
filter.

## Kind labels (topology graph)

A kind is a second label on an `Address`, set from a chain fact: `:Account` for
a key holder and `:Contract` for a contract (`:Contract:SmartAccount` for a
contract wallet). `is_contract` stays beside `:Contract`. An address that only
received has no kind, and no address carries both kinds. A role label stays
beside the kind. Facts serves no kind on a relationship, and a kind is never a `USE chain` lookup
label: `USE chain MATCH (a:Address {address: "0x…"}) RETURN a.is_contract, a.nonce`
reads it at one block.

## Practical guidance

- **Prefer inline property maps for equality lookups**:
  `MATCH (a:Address {address:"X"})` over
  `MATCH (a:Address) WHERE a.address = "X"`.
- **Bound every traversal and add `LIMIT`.** The topology gate rejects
  unbounded and over-depth traversal outright; facts rejects predicate-less
  scans.
- **Shortest paths rank by hop count.** Weighted money paths are not part of
  the product. Use `SHORTEST 1` with a quantified bound instead of enumerating
  hops client-side.
- **Facts stays one pair, one day.** Write one explicit pattern per pair and
  per day and batch them with `graph_query_batch`.
- When a query is rejected, read the returned contract error — it names the exact
  violated bound or unsupported shape.

## Related documentation

- `docs/graph-tools.md` — tool tiers, timeouts, and capability transparency
- Skill `chain-insights-cypher` — ISO GQL dialect, layer rules, graph searches and how to find the fields
- Skill `chain-insights-virtuals` — Virtuals Protocol agent investigations: creators, rugs and cartels
