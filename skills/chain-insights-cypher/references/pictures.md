## Name the columns for a picture

Claude Desktop and the Codex app draw a `graph_query` answer from its column
names. Choose the picture by the question, then alias the `RETURN` columns.

| The question                                         | Picture     | The columns                                                     |
| ---------------------------------------------------- | ----------- | --------------------------------------------------------------- |
| Who sent to whom, money flows, routes, counterparties | Graph       | `from_address` and `to_address` in every row                     |
| How something changed over time                      | Time series | a `day`, `date`, `hour`, `week`, `month` or `*_timestamp` column, number columns, no address in any value, 3 or more times |
| A list, a lookup, the details of one thing           | Table       | anything else                                                   |

A graph holds up to 5,000 addresses, and the investigator can load more by
double-clicking an address. It also reads these optional columns:
`amount_usd_sum`, `tx_count`, `first_seen_timestamp`, `last_seen_timestamp`,
`link_kind`, `from_labels`, `to_labels`, `from_is_exchange` and
`to_is_exchange`. A recipe that draws a graph returns all of them: a column
the query leaves out shows as "Unavailable" in the drawn link. A graph is the newest-links read of
one address, receivers or senders, in Graph searches. Claude Code draws
nothing and shows the rows as text.

### Time series

`USE facts` reads one pair on one day, and does not group. Three shapes are
served: two for a pair, on `USE facts`, and one for the balance of one
address, on `USE chain`.

Within one day, the transfers of a known pair, one point per transfer:

```gql
USE facts
MATCH (a:Address {address: "0xcaf681a66d020601342297493863e78c959e5cb2"})-[t:TRANSFER]->(b:Address {address: "0x97bf35f2603357d0be4dcd081ceccdbc9f9c2cc5"})
WHERE t.block_date = "2026-10-07"
RETURN t.block_timestamp AS block_timestamp, t.amount_usd AS amount_usd
LIMIT 200
```

Across days, send `graph_query_batch` with one query per day, 3 to 20 days.
Each query's `id` is its day, `"YYYY-MM-DD"`, and returns one total row. The
view joins the days into one series; a refused day is a gap.

```json
{"network": "robinhood", "queries": [
  {"id": "2026-10-05", "query": "USE facts MATCH (a:Address {address: \"<from>\"})-[t:TRANSFER]->(b:Address {address: \"<to>\"}) WHERE t.block_date = \"2026-10-05\" RETURN count(t) AS tx_count, sum(t.amount_usd) AS amount_usd_sum"},
  {"id": "2026-10-06", "query": "… the same, t.block_date = \"2026-10-06\" …"},
  {"id": "2026-10-07", "query": "… the same, t.block_date = \"2026-10-07\" …"}
]}
```

Never group by day (`RETURN t.block_date AS day, count(t)`) and never name
several days in one read (`block_date IN [...]`): both are refused. A literal
column such as `RETURN "2026-10-07" AS day` does not parse.

A row that names its ends `src`, `dst` or `address` draws no graph. Alias them `from_address` and `to_address`.

#### Balance over time of one address

"Show the balance of 0x… over time", "its balance changes": this is a
`USE chain` read. Never use topology or facts for it, and never send
`graph_query` once per day. One batch draws one chart.

What the chain gives:

- `a.balance` is the native coin, ETH, in wei: the smallest unit. One ETH is
  10^18 wei. The value is decimal text.
- No layer serves a token balance. When the user asks about tokens, say so.
- A batch holds at most `chain_admission.batch_max` chain reads. More are
  refused with `chain_batch_too_large`. So one chart holds at least 3
  points and at most `chain_admission.batch_max`.
- A second batch draws a second chart, not more points. Send one batch.

Pick the days, the newest last, as many as `chain_admission.batch_max`:

- The user names a window: spread the days across it, its last day last.
- No window: one day a week back from today, today last.

The steps:

1. Read the head. Call its height `H` and its time `T`.

```cypher
USE chain MATCH (h:Head) RETURN h.block_height, h.block_timestamp
```

2. Read one block near the oldest day. A block is about a tenth of a
   second, so guess `H - days back x 864000`. Call its height `h0` and its
   time `T0`. The block time drifts by hours over a month, so never skip
   this read.

```cypher
USE chain MATCH (b:Block {block_height: 61184414}) RETURN b.block_height, b.block_timestamp
```

3. Work out the blocks per day: `B = (H - h0) x 86400000 / (T - T0)`.
4. For each day, take the last millisecond of that UTC day: midnight plus
   86,399,999. Call it `E`. Its block is `H - (T - E) x B / 86400000`,
   rounded to a whole block.
5. For today, and for any block less than
   `chain_admission.at_block_min_depth` blocks below `H`, leave `at_block`
   out. That point reads the newest block.
6. Send one `graph_query_batch`. Each query's `id` is its day,
   `"YYYY-MM-DD"`. Each query returns `a.balance` and nothing else. An
   address or a `day` column in the row breaks the chart into tabs.

A worked batch, for one address over four weeks. Today is the last day,
so it has no `at_block`.

| `id`         | `query` |
| ------------ | ------- |
| `2026-09-13` | `USE chain MATCH (a:Address {address: "0x31a817802ee183eb8b13167ffe24bd28dcc6f30c", at_block: 62367679}) RETURN a.balance` |
| `2026-09-20` | `USE chain MATCH (a:Address {address: "0x31a817802ee183eb8b13167ffe24bd28dcc6f30c", at_block: 68335414}) RETURN a.balance` |
| `2026-09-27` | `USE chain MATCH (a:Address {address: "0x31a817802ee183eb8b13167ffe24bd28dcc6f30c", at_block: 74303150}) RETURN a.balance` |
| `2026-10-04` | `USE chain MATCH (a:Address {address: "0x31a817802ee183eb8b13167ffe24bd28dcc6f30c", at_block: 80270885}) RETURN a.balance` |
| `2026-10-11` | `USE chain MATCH (a:Address {address: "0x31a817802ee183eb8b13167ffe24bd28dcc6f30c"}) RETURN a.balance` |

Each row is one member of `queries`:

```json
{"network": "robinhood", "queries": [
  {"id": "2026-09-13", "query": "<the query of 2026-09-13>"},
  {"id": "2026-09-20", "query": "<the query of 2026-09-20>"},
  {"id": "2026-09-27", "query": "<the query of 2026-09-27>"},
  {"id": "2026-10-04", "query": "<the query of 2026-10-04>"},
  {"id": "2026-10-11", "query": "<the query of 2026-10-11>"}
]}
```

Each day answers one row, such as `{"balance": "9674936629657651",
"balance_eth": "0.009674936629657651"}`: the wei and its ETH twin. The view
joins the days into one series.

Answer in ETH from the `balance_eth` twin: `9674936629657651` wei is about
0.00967 ETH. Never divide the wei by head and never print it. Say each point is the ETH held at the end of that UTC day, and
today's point is now. A flat line at zero is an answer: the address held no
ETH on those days. Say that only ETH is shown.
