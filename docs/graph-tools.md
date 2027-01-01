# Chain Insights Graph Tools

This document covers the graph-facing tools and the result contracts that
agents should rely on during investigations.

The first release exposes graph analysis through the hosted MCP endpoint and
the `cia mcp` commands. Results are returned as text and structured facts.

## Chain Insights Graph Surface

The Chain Insights Graph surface is intentionally small:

| Tool                | Purpose                                                                 |
| ------------------- | ----------------------------------------------------------------------- |
| `graph_query`       | Run one read-only GQL/Cypher query through the universal graph endpoint |
| `graph_query_batch` | Run related read-only graph-language queries as one MCP call            |

The networks and layers a backend serves are read through
`meta_network_capabilities`; the backend's own capability tool is never
exposed by name.

`cia mcp tools` lists the remote GraphRAG surface only. Use `cia networks` for
the short network overview, `cia network <name>` for how far one network is
indexed, and `cia mcp networks` for the full network capability matrix with
each network's remote tools.

### Choose the network

Use `cia mcp networks --json` or call `meta_network_capabilities` with `{}`.
Read `payment_access` in the CLI output or `body.detail.payment_access` in
the tool response. `cia networks --json` keeps the original server list.
Each graph can serve more than one ledger. The Bittensor entry covers
both native accounts and Bittensor EVM addresses.

| Field | How to use it |
|---|---|
| `aml_money_trail` | `receipt_lookup` means the graph offers the reads to check a transaction. Compare the transaction time with the reported interval. Missing dates leave coverage unknown. |
| `aml_exposure` | `wallet_snapshot_required` means the wallet still needs a versioned path read. The separate `risk_layer` flag describes score data. Neither establishes a path count. |
| `bridge_lookup_peers` | Both graphs offer bridge lookups. Verify the protocol message, source payment and successful delivery before following value. An external receipt can confirm a delivery even when that destination has no graph. Stop the graph walk there. |

When labels are sparse, keep the wallet unclassified. The native estimate
can follow a deposit sweep to a labelled exchange. A missing label or a
clipped branch leaves the endpoint unknown. Report any gaps and keep the
gross transfers separate from estimated shares.

Call `meta_network_capabilities` with `{}`. For Ethereum mainnet, look for
`network: "ethereum"`, `status: "live"` and `state: "ready"`. Check the
requested layer, tool and block range. A transaction lookup proves only that
transaction. It cannot establish a full payment history.

Use `network=ethereum` for both `graph_query` and `graph_query_batch` on
Ethereum. Every query in one batch uses the same network. For Robinhood
Chain use `network=robinhood`. For Bittensor use `network=bittensor`.
If the server refuses a read, report the gap. Never retry on another network
or describe missing data as zero activity.

Use `cia mcp call` for custom read-only queries.

The proxy adds [local tools](mcp-proxy.md#local-tools) for common questions.
For a payment or a wallet, see
[Payments and exposure](#payments-and-exposure).

`aml_evm_deployer_screen` screens who is behind a token or a
wallet from two anchored topology reads: the launcher, its first funder and
what kind of wallet that is, their labels and the first inbound bridge
deposit. On a lane with the three link levels the first funder may have paid
through a swap (`ROUTED_TO`, `funded_via` `swap`); a swap the launcher made for
itself is never its funder. It returns facts only, never a score; see
[MCP proxy](mcp-proxy.md#local-tools). `meta_exchange_lookup` turns a
centralized exchange name into its proven hot wallets, and
`aml_exchange_deposit_check` says whether one address is an exchange deposit,
of which exchange, and into which hot wallet it was swept (`SWEPT`), with the
counts of its behaviour: who paid it, whom it paid, its DEX swaps and its
approvals. `aml_address_risk` screens one address: its risk word, the higher
of what its labels prove and what the risk model predicts, with every reason,
the model's score, and the partners and exchange wallets it exchanged money
with. On a graph fed from risk peaks the model's score is the highest risk
ever seen, with the day that set it and the newest reading beside it
(`risk.reading`: "highest risk ever seen: HIGH (0.92), on 2024-05-14;
current: LOW (0.08) as of 2026-12-08"). Each malicious label names its kind
of harm (`malicious_kind`) and reads at the level of that kind: a sandwich
trader reads `medium`, a dust sender `low`. A label reached along a money
trail carries `trail`, and is shown lower after each point the trace could
not see through. When the address's twin (the address of the same holder
on the other side of the network) reads higher, the word is raised to it:
the answer's `body` block gives the twin, and `risk.raised_by` is `twin`.
The body never lowers a word. With no card and no model score, a sanctioned, scam or poisoned mark
sets the word (`set_by: mark`). For an account that runs an EIP-7702
delegate it adds `delegation`: the delegate, since which block, what the
delegate lets anyone do, and that a signed delegation to the zero address
removes it; see [MCP proxy](mcp-proxy.md#local-tools). The answer names how
the account proves it owns its address (`auth_kind`, with `auth_scheme` and
`auth_all`), where the chain holds the fact: a classical key, a delegate, a
smart account, or a post-quantum key. A kind is a fact, never a risk, and it
never changes the word; `meta_network_capabilities` lists the kinds each
network serves in `auth_kinds`. `aml_evm_token_risk` screens
one token or pool on the same rule: its founder, factory, first funders and
pools, each party with its own word, and the token's word the highest of the
token, its founder and its pools. A token answer adds three facts that never
change the word: what the code lets the owner do, whether the first
liquidity adder pulled its liquidity after trading began, and the top
holders. `aml_transaction_risk` answers one mined transaction (know your
transaction): every party with its role and the word `aml_address_risk` gives
it, the side `me` picks (received: who paid; sent: who was paid), the
transaction word with the party that raised it, and the malicious,
sanctioned, mixer and pattern touches; a model score of a contract never
raises the word. Before a payment is sent, the check is `aml_address_risk`
on the recipient. `trade_evm_volume_origin` takes a ticker or a
contract and says who made the token's last 30 days of trading volume, by
wallet kind, with growth, net buying per day and wallet, and the tail of
every smaller wallet. `aml_top_counterparties` ranks the biggest receivers
or senders of one address over the last 1 to 30 days in one call, and says
which totals are exact and which are an upper bound. `aml_bridge_top_wallets`
ranks the wallets that received the most from a bridge, or sent the most out
through one, over the last 1 to 30 days, by bridge crossings; with no bridge
named it picks the busiest. On hosted
backends, `account_usage_status` can reflect remote quota telemetry. On
backends without a quota tool, Chain Insights returns a local unmetered
primitive-backend status instead.

## Payments and exposure

| Question | Tool | What to check |
| --- | --- | --- |
| What happened after this payment? | `aml_money_trail` | Select one transfer. Check each later transfer separately. |
| Does this address have an exposure path? | `aml_exposure` | Check whether the path search finished before interpreting an empty list. |

### Trace a payment

A transaction alone starts with the selected transfer. For A → B, the
trace follows what B sends next. The sender and recipient are the endpoints
of that transfer. The transaction signer can be a different address.

On Ethereum, Robinhood or Bittensor EVM, set `TX` to the full 0x transaction hash.
Check the same network on every page.

```bash
cia workflow aml-money-trail --network ethereum --tx "$TX" --json
cia workflow aml-money-trail --network robinhood --tx "$TX" --victim "$SENDER" --scammer "$RECIPIENT"
cia workflow aml-money-trail --network bittensor_evm --tx "$TX" --event-index "$EVENT" --edge-index "$EDGE"
```

| EVM payment | Event index | Edge index |
| --- | --- | --- |
| ERC-20 transfer | Transfer log index | 0 |
| Native transaction value | 0 | 1 |
| Native internal transfer | Call position in the trace | 2 |

Use the returned coordinates. A call position and a log index are separate
numbering systems. A reverted call, a token approval or a missing trace
cannot prove an internal transfer. Compare tokens by network and contract.
Two tokens can use the same ticker.

On Bittensor native, set `TX` to the transaction ID in `block-extrinsic` form, for example
`1234567-2` for extrinsic 2 in block 1234567. An extrinsic is an operation
submitted to the chain. It can contain several transfers.

```bash
cia workflow aml-money-trail --network bittensor --tx "$TX" --json
```

You can also start from a reported sender with `--victim` or recipient
with `--scammer`. Use a full address on the same ledger. Add `--day YYYY-MM-DD` to
limit the search to one UTC day. Each role describes the report only.
You can supply both with `--tx`. A mismatch stops the trace.
Read `body.detail.direction`, `sender`, `recipient`, `reported_victim` and
`reported_scammer`. Unreported roles are null.
The original `--tx-hash` spelling still works.

If several transfers match, use the event and edge indexes for the payment
you mean. Set `EVENT` and `EDGE` to that pair. An event records what happened.
An edge identifies the transfer within it. Keep the network, transaction,
event and edge together when citing a transfer. Never use a transfer count
or row number as an identifier.

```bash
cia workflow aml-money-trail --network bittensor --tx-hash "$TX" \
  --event-index "$EVENT" --edge-index "$EDGE" --json
```

If the reply offers a continuation, repeat the same command with
`--continuation "$TOKEN"` using the returned token. Keep the same selection.

### Local Money Trail cases

Each new search creates a private case. The first call can make several
requests. The client shares 30 requests per rolling minute with other Money
Trail processes under the same local home. It waits and retries a rate
limit once if the 45-second call deadline allows. It never pays a challenge.

Read `body.detail` in the JSON reply. Keep the original network, transaction,
addresses, day and indexes exactly as supplied.

| State | Next action |
| --- | --- |
| `continue` | Follow the next page arguments. Each page holds up to 32 forward transaction IDs, 32 directed links and 16 separate receipts. |
| `paused` | Read `pause_reason`. Wait for `retry_after_seconds` or the free allowance reset when applicable. Resume with `continuation`. |
| `paused` with `unknown_bill` | Stop. Check usage before deciding whether to start a separate search. |
| `choose` | Select the correct event and edge in a new search. |

A pause keeps every checked observation available. Read `checked_reads`,
`saved_transactions` and `saved_receipts`. A receipt names the transaction,
event and edge. A single transaction may contain more than one receipt.
When a batch partly fails, `incomplete_reason` can explain the rejected part.
When the server supplies a reset time, `resume_at` is its Unix time in
milliseconds and `retry_after_seconds` counts down from that time.
Older cases can show `not_recorded` when no pause reason was saved.
A reported amount on a later transfer never establishes how much of the
original payment moved again.

For a completed case, `first_page` reopens the first page. Saved pages
make zero graph requests. The cumulative `billed_units` stays unchanged.
`collected_at` records when the search began. Omit the token for a fresh
search, including when a token predates local cases.

For a paused or completed case, repeat the original selection with
`--view saved`. Set `FIRST_PAGE` to `body.detail.first_page`. To advance,
set `SAVED_PAGE` to `body.detail.saved_page` and repeat until it is null.
Resume from the first page if new evidence changes the saved pages.

```bash
cia workflow aml-money-trail --network bittensor --tx "$TX" \
  --continuation "$FIRST_PAGE" --view saved
cia workflow aml-money-trail --network bittensor --tx "$TX" \
  --continuation "$FIRST_PAGE" --view saved --saved-page "$SAVED_PAGE"
```

Read the forward path and related wallets separately.

```text
Selected payment -> recipient -> observed spending
                        |
                        +-- other sender -> recipient
                        |       |
                        |       +-- other sender -> exchange deposit
                        |
                        +-- exchange hot wallet -> recipient
```

`body.detail.related.links` gives the direction, first and last times and
receipt count for each address pair. A `flow` link comes from graph topology.
A `transfer` link summarizes checked receipts when the graph link is missing.
A `sweep` link comes from a deposit's recorded sweep. A graph transfer count
can span more assets and dates than the checked receipts.

Match each pair to `body.rows` and `related.extra_receipts` in the same
direction and within the observed time interval. Check all saved pages.
A link with zero receipts has no verified transfer amount. A payment outside
the interval remains a separate observation and the mismatch is flagged.
`from_exchange` marks the sender. `to_exchange` marks the receiver.
`from_service` and `to_service` mark other shared services such as a
validator. The search stops there to avoid including unrelated users.
Only a deposit role identifies a deposit address. A sweep requires a
separate `SWEPT` record. Never add its amount to the deposit.
A withdrawal is an inquiry lead. The exchange can check its records
for who authorized it. For a full report, group the receipts by branch
and show the complete address key beside any requested ASCII trail.

For an additional check of direct exchange contacts, run the original
selection with the same first page and `--view exchanges`. The command
can consume free units. Repeat it with the same arguments after a
resumable stop. A saved page never starts an exchange check.

```bash
cia workflow aml-money-trail --network bittensor --tx "$TX" \
  --continuation "$FIRST_PAGE" --view exchanges
```

The check prioritizes counterparties outside the forward path. It checks
up to 40 wallets in both directions, up to 60 peers per direction and
the first and last days of exchange links. It then checks links between
those counterparties and the original branch. For longer outgoing exchange
links with more than two transfers, it uses spare slots on the UTC day a
wallet received a forward payment and the following day. It prioritizes
dates near more arrivals. A checked day can include earlier payments.
Other dates can still be missing. The limit remains 80 distinct pair days.
It checks sweeps for up to 40 deposits. The search stops at a shared
service. `unchecked_wallets`, `omitted_wallets`, `missing_directions`,
`clipped_directions`, `receipt_days_missing`, `receipt_days_omitted`,
`incomplete_sweeps` and `conflicts` record gaps. A search can miss contacts.
A connection alone cannot establish control or involvement in a theft.

Use `--budget-units 100` to stop new reads once the case reaches 100 free
units. The last batch can exceed the threshold. See `over_budget_units`.
A daily reset leaves this threshold in place. Raise it explicitly on resume
to allow more work. When the local estimate falls below the cost of one
read, Money Trail checks the server once before the next batch. It pauses
if the server confirms too few free units. This check never raises your budget.

The case file contains sensitive payment history in plain text. The client
requires owner-only file permissions. To delete a case, close its search
and remove the matching `<case_id>.json` in the `money-trails` directory
of your Chain Insights home. There is no time limit.

Suppose a wallet receives 5 TAO and later sends 5 TAO. If its opening
balance or history is unknown, report only the two observed transfers.
The wallet could have paid from funds it already held. A matching amount
or a busy wallet cannot establish theft, custody, a service or a bridge.

One native Bittensor receipt can include EVM token logs. For the native
payment keep its block, extrinsic, event and edge. When the result includes
`evm_tx_hash`, use that hash on `bittensor_evm` to inspect the token events.
Their indexes can differ. Confirm a bridge delivery with its message and
destination receipt. Never add the source and destination as separate losses.

In a multi-day trace, first-in, first-out (FIFO) spends older receipts
first. A row marked `estimate` shows the share in the asset's smallest
units. Use `asset_contract` and `decimals` to interpret `share_raw`.
One TAO is 1,000,000,000 rao. The model cannot verify earlier balances,
stake or fees. Check the exchange name and receipt at each deposit and
sweep. Adding both amounts would double count funds. A withdrawal
candidate is a lead. It cannot identify an exchange customer.

A receipt-only endpoint can return the exact transfer before it has token
metadata or wallet history. When `raw_units` is true, `amount` is the integer
`raw_amount` and `decimals` is absent. Identify the token by `asset_contract`.
Leave later spending and the remaining balance open. If the endpoint has no
call trace, internal transfers remain unverified.

### Check exposure

Use a full 0x address on an EVM network. For native Bittensor use the
full 48-character account key and preserve its case.

```bash
cia workflow aml-exposure --network bittensor --address "$ADDRESS" --json
cia workflow aml-exposure --network ethereum --address "$EVM_ADDRESS" --json
```

Read the state before counting paths. A ready result uses the path facts
from the version 3 address assessment. If it has no qualifying paths, say
so for the coverage checked. An updating or incomplete result leaves the
answer open. Never report that as zero exposure. A direct counterparty is
a sender or receiver. List those separately from paths. Neither a path
nor a payment proves guilt or gives the address a new risk score.

See [MCP arguments and reply fields](mcp-proxy.md#payment-tools)
for the full result and gaps in coverage.

## Bittensor subnet activity

Ask which coldkeys sold, where stake moved and whether the same period
contains sandwich detections. Supply a subnet number such as `SN90` or
a current name such as `KubeTEE`. Check the registration height first.
Bittensor can reuse a subnet number.

```bash
cia workflow trade-subnet-activity --network bittensor --subnet SN90 --hours 24
```

The MCP tool `trade_bittensor_subnet_activity` accepts this input:

```json
{"network":"bittensor","subnet":"KubeTEE","hours":24}
```

Choose 1 to 168 whole hours. The default is 24. For repeatable comparisons
set `end_timestamp` to an exclusive end in epoch milliseconds. The CLI
option is `--end-timestamp`. The start is included.

### Reading the answer

- **Price** is TAO per alpha at execution. Open and close use the first and
  last trades in the window. High and low use the extremes. A large trade
  can execute at a different price from the pool quote.
- **Net buying** is TAO spent on alpha less TAO received. Gross volume adds
  both. Compare the summary with the wallets ranked by absolute net TAO.
  A wallet that trades both ways can have large volume and little net flow.
- **Rotation** needs a destination on the same operation. Use block,
  extrinsic and event position to check it. A later trade in another pool
  alone does not establish a rotation.
- **Sandwiches** identify ordered trades around another trader. A mirror
  starts with a sale. Keep the affected trade size separate from actor profit.
  A seller's size or an account's role alone cannot establish intent.

The wallet, trade and sandwich lists show up to 25 rows each. Check
`possibly_truncated` and `not_read`. Use the summary for totals. A missing
section leaves a question open. The owner is current. The topology block
positions describe link updates and cannot certify event completeness.

Use `meta_schema` for current Bittensor reads. On topology, `TRADED_ALPHA`,
`SWAPPED_STAKE_TO` and `SANDWICHED` accumulate history. Filtering on last
activity cannot give a day's totals. Use [bounded subnet reads](graph-query-compatibility.md#subnet-event-reads)
for a specific period.

## Bittensor wallet trades

Ask what one coldkey bought and sold. The MCP tool
`trade_bittensor_wallet_trades` lists its subnet trades, newest first: each
stake (a buy of a subnet's alpha with TAO) and each unstake (a sale of alpha
for TAO).

```json
{"network":"bittensor","coldkey":"5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY","subnet":90,"hours":24}
```

- `coldkey` is the full key of 48 characters, its case as written.
- `subnet` keeps the trades of one subnet, a number from 1 to 65535.
- `hours` is 1 to 168. The default is 24.
- `end_timestamp` is the exclusive end in epoch milliseconds. It defaults to
  now. The start is included.
- `limit` is 1 to 100 trades. The default is 50.

### Reading the answer

- Each trade gives the block, its time with a `_utc` twin, the subnet, the
  hotkey, the side, the TAO and the alpha. `extrinsic_index` and
  `event_index` place it inside its block.
- `price_tao_per_alpha` is the TAO of the trade per alpha. A trade with no
  alpha has no price.
- A trade with no hotkey is a limit order filled in a batch. Its TAO includes
  the order fee, so its price is what the coldkey paid or got, not the pool
  price.
- `operator` is the proxy that signed for the coldkey, written in full. It is
  null when the coldkey signed the trade itself.
- `registered_height` tells two registrations of one subnet number apart. A
  subnet registered again inside the window gives trades of both.
- `page.truncated` is true when the page holds as many trades as the limit,
  or the server cut it. Older trades of the window are then not on the page,
  and the oldest block on it may be incomplete.

### Reading every trade of a busy window

One block can hold many trades of one coldkey, so a cut page can end inside
a block. `next` then holds the exact read of the older trades:

1. Its `end_timestamp` is the oldest trade's `block_timestamp` plus 1. It
   repeats the oldest block of the page.
2. Its `hours` is the smallest whole number that still reaches the start of
   the window you asked, so it can reach a little further back.
3. Drop the trades you already hold: same `block_height`, `extrinsic_index`
   and `event_index`. Drop any trade before the start of the window you asked.
4. Stop when a page is not truncated, or when it holds a trade before the
   start of the window you asked. Rows come newest first, so the window is
   then complete. Else send its `next`.

A coldkey with more trades in one block than the limit is read one subnet at a
time, with `subnet`.

The answer states the trades with their numbers. It never calls the coldkey
skilled, lucky, a bot or a manipulator from the trades alone.

## Bittensor wallet record

Ask how one coldkey has traded. The MCP tool `trade_wallet_record` gives its
trading record: its round trips in each subnet (alpha bought, then sold),
their cost, proceeds and result, overall and per entry timing and speed. It
sends one `graph_query_batch` of two reads, `TraderRecord` and
`TraderRoundTrip`. When one read fails, the answer keeps the other and names
the failed one in `not_read`. Each page sends both reads again.

```json
{"network":"bittensor","wallet":"5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY","limit":25}
```

- `network` is `bittensor`.
- `wallet` is the coldkey, the full key of 48 characters, its case as written.
- `from_day` and `to_day` (YYYY-MM-DD, UTC) keep the round trips inside a day
  range. Leave them out for the latest.
- Round trips are listed for the last 400 days. A `to_day` before them is
  refused before any read is sent. The record's totals count every day the
  record holds.
- `limit` is 1 to 100 round trips. The default is 25.

### Reading the answer

- Every amount is in TAO, in the `_native` fields. The USD at the day's TAO
  price stands beside it, in the `_usd` fields. `detail.unit` is `TAO`.
- `record` has one row per cell and one with cell `all`. A cell says when the
  coldkey entered (launch, early, live) and how fast it sold (fast, steady).
  Each row gives `round_trips_judged`, `round_trips_won`, `realized_native`
  and `realized_usd`, `income_native`, `open_cost_native`,
  `open_value_native`, `realized_native_90d` and `realized_usd_90d`, and
  `through_day`.
- `income_native` is TAO from alpha the coldkey earned and never bought. It
  is no trade and never counts as won.
- `realized_native` counts closed round trips only. Read two fields beside it
  before calling a coldkey a winner:
  - `open_realized_native`: the result so far of positions still open, in TAO.
  - `withdrawn_cost_native`: the cost in TAO of units that left without a sale,
    such as a transfer to another wallet or liquidity added. A record with a
    large withdrawn cost holds part of its result outside this record: a
    transfer to another key, or liquidity added.
- `round_trips_on_bag` counts round trips that began on a bag held at cost 0.
  `round_trips_won` never counts them. A round trip with `began_on_bag` true
  counts neither as judged nor as won, whatever its `judged` field says.
- `detail.note` says in one sentence what realized leaves out, when the row
  with cell `all` holds a number other than 0 in either field, in TAO with 9
  decimals. It then says the day the record counts through, whenever the
  server gives that day. A field the server does not send is null, never 0,
  and the note says nothing of it.
- `round_trips` lists the round trips and later bag sales, latest day first.
  `token` is the subnet's alpha as `alpha:<subnet>@<registered height>`, and
  `subnet` and `registered_height` give its two numbers. Each row gives
  `kind`, `position_kind` (long, short, buy_long or mixed), `ended`, `cost_native`,
  `proceeds_native`, `realized_native` and their USD, and `judged`.
  `mixed` is one row for positions of different kinds that one extrinsic
  opened on the subnet and that ended on one day, such as a stake beside a
  short: their TAO is summed.
- A round trip with `handed_in_units` (alpha handed in by another key) or
  `spent_units` (alpha that left without a sale) true is shown and not
  judged. Each round trip also marks `withdrawn` (units left without a sale),
  `sold_by_chain` (the chain sold the units itself), `began_on_bag` and
  `unpriced` (a sale with no price, realizing 0): true, false or null.
- When the record holds nothing for the coldkey, or no round trip falls in
  the range, `hint` says so, with the day the record counts through when the
  server names it. No round trip is no proof that the coldkey never traded: a
  position still open and alpha never sold write no round trip. The single
  trades of the coldkey are listed by `trade_bittensor_wallet_trades`.
  `cia` prints the hint.
- A failed read is never zero: there is no answer, which is not "no trades".

### Reading every round trip

1. A full page sets `next_to_day`, and `page.truncated` is true. `next` holds
   the same call with `to_day` set to it. Rows of that day can repeat: tell
   them apart by `day`, `token`, `tx_key`, `opened_tx_key` and `kind`.
2. A full page of one day sets `day_cut` too. `next` then also holds the read
   of that one day with `limit` 100.
3. A day with 100 round trips in one read may hold more. It is named in
   `hint`: the page holds its newest 100.
4. Stop when `next_to_day` and `day_cut` are both null. Every listed round
   trip is then read. Round trips are listed for the last 400 days only, and
   `hint` names the first listed day; the record's totals count further back.
   `page.returned` counts the round trips of the page.

The answer states the record with its numbers. It never calls the coldkey
skilled, lucky, a bot or a manipulator from the record alone, and never
advises.

## Pick the layer first

A graph query goes to one of three layers. Name the layer at the start of the
query: `USE topology`, `USE facts` or `USE chain`.

Route by what the question names: an address, a pair with a day, a transaction or a block. Topology searches outward from an address, while facts and chain look up one known thing.

1. I know an address and want its links, senders, receivers, hops or a route: `USE topology`, anchored on that address.
2. I know both addresses of a pair and one day, and want the rows of that day: `USE facts`.
3. I want the chain's own record of a transaction by its `tx_id`, a block by its `block_height` or `block_hash`, an address at one block (`Address`), or the head: `USE chain`.

"What is this contract" and "what can its owner do", for one contract address, is a `USE facts` `Contract` read by that address, with no pair and no day.

`USE chain` with `Address` reads the balance, the nonce or the kind of one address, now or at a past block with `at_block`. A past block must be at least `chain_admission.at_block_min_depth` blocks below the tip. To find the counterparties of an address, search `USE topology`, then read the pair and one day on `USE facts`.

A transaction is a chain question: read it on `USE chain` by its `tx_id`. Chain gives its `block_date`; the transfers between a pair on that day are a `USE facts` read.

The layers hand each other keys, and each key keeps its name. Topology gives the pair and the first and last seen time. Facts gives the `tx_id` and the `block_height`. Chain takes an `address`, a `tx_id`, a `block_height` or a `block_hash`, and gives the `block_date` of a transaction or a block.

`SWEPT` runs from an exchange deposit to the hot wallet it swept into (layer `cex_sweeps`, family annotations), and `exchange_role` on an `:Exchange` address says which wallet of its exchange it is: `deposit`, `hot_wallet`, `cold_wallet` or `withdrawal`. A trail that reaches a `SWEPT` link ends there: say the money entered the exchange at that deposit, swept n times into that hot wallet, name the exchange from `labels`, and never walk on past a hot wallet. Read `SWEPT` anchored on an address; call `aml_exchange_deposit_check` for one address and `meta_exchange_lookup` for an exchange by name. With no `exchange_role`, `inferred_exchange_role` (`deposit` or `hot_wallet`, with its `ml:exchange-roles:` entry in `inferred_sources`) is the exchange model's guess, never a label: say it is inferred by that model, never a confirmed exchange address.

A question about the whole chain (recent activity, the biggest senders, a top list) is a `USE topology` search: bound it by time with `f.last_seen_timestamp >= <epoch ms>` on the `FLOWED_TO` link, then sort and `LIMIT`. A search has 10 s. Read `Head` first (`USE chain MATCH (h:Head) RETURN h.behind_money, h.behind_dex, h.behind_transfers`, under a second): a `FLOWED_TO` or `ROUTED_TO` search is sent when `behind_money` is at most 100000; a `SWAPPED`, `ADDED_LIQUIDITY` or `REMOVED_LIQUIDITY` search when `behind_dex` is at most 100000; a `TRANSFERRED` search when `behind_transfers` is at most 100000 (100000 blocks is a few hours: a robinhood block is about a tenth of a second apart from the next). When the family is further behind, the search cannot finish, so do not send it: say which family, how many blocks, and ask for an address. On a server whose Head has no `behind_money`, read `h.graph_blocks_behind` and hold it to the same limit. On a server whose Head has no `behind_transfers`, it serves no `TRANSFERRED` link: send no `TRANSFERRED` search. Never turn the block count into days or hours by head. To say how fresh the data is, give the newest `_utc` time you read on the layer you used: a family's lag counts its slowest layer, and the links of an address and the facts rows are often newer than it. If the server refuses the search with `anchor_missing` or `family_behind`, or stops it with `query_timeout`, it cannot search the whole chain now: say so in one line, name the family the refusal names, and ask for an address or drop the link type that is behind. A narrower window times out the same way, so do not send it again.

Money is read on three levels: level 2 (`FLOWED_TO`, `ROUTED_TO`) traces money, one link per pair of addresses in USD, level 1 (`TRANSFERRED`, `SWAPPED`, `ADDED_LIQUIDITY`, `REMOVED_LIQUIDITY`) holds the assets and the pools, and a single transaction is a `USE facts` row.
Where money went or came from is a walk on `FLOWED_TO` and `ROUTED_TO`: a `ROUTED_TO` step is a swap that changes the asset, a self link when the payer got the bought asset itself, and the payer's `SWAPPED` links name what it sold, what it got and at which pool. A router or a pool never holds the money. Who traded at a pool is its `SWAPPED` links, each from a trader to the pool, and who provides its liquidity is `ADDED_LIQUIDITY` and `REMOVED_LIQUIDITY`.
A lane whose `money` family in `meta_network_capabilities` lists no `ROUTED_TO` has the graph of before: there `SWAPPED` runs from a payer to a recipient and holds the whole route, with its `pools`.
A pool has no level 2 link. Asked about a pool, say it is a pool and offer its traders and its liquidity providers from level 1, never an empty trace.
A guarded walk or route writes `FLOWED_TO|ROUTED_TO` on a lane whose `money` family lists `ROUTED_TO`, and `FLOWED_TO|SWAPPED` on the graph of before; nothing else in it changes.
On a lane whose `money` family lists `ROUTED_TO`, the actor exposure read over one `LINKED` hop walks `FLOWED_TO|ROUTED_TO` and returns `r.amount_usd_sum` and `r.tx_count`, which both links carry, in place of `FLOWED_TO|SWAPPED` and `coalesce(r.amount_usd_sum, r.bought_usd)`.
The proxy reads the shape per lane: `meta_evm_dex_lookup` answers with
`swap_links: levels` and builds its first reads on `SWAPPED` into the pool and
`ROUTED_TO`, and `meta_schema` adds the level sentences above to its notes. On
the graph of before both answer as before.

On a lane with the levels a pool, a pool manager or a bonding curve has no
address totals (`tx_total_count`, `total_volume_usd` and the rest): its
transactions are not on `FLOWED_TO`. Its trade is the sum of its `SWAPPED`
links. `meta_evm_dex_lookup` ranks the pools of an exchange that way, and each
pool row carries `swapped_usd` (the USD sold into the pool) and `swap_count`
in place of `total_volume_usd` and `tx_total_count`.

The graph layers are grouped into six families, and each family is as fresh
as its slowest layer: `money` (`FLOWED_TO`, `ROUTED_TO`, `OPERATED_BY`), `dex` (`SWAPPED`,
`ADDED_LIQUIDITY`, `REMOVED_LIQUIDITY`), `interactions` (`APPROVED`,
`BRIDGED`, `DEPLOYED_CONTRACT`, `SIGNED_AUTHORIZATION`), `smart_accounts`
(`SPONSORED`, `BUNDLED`, `SIGNED_FOR`, `LINKED`), `annotations` (labels,
kinds and `SWEPT`, which follow runs, not blocks) and `transfers` (`TRANSFERRED`).
`cia network <name>` prints one
row per family with its height and its blocks behind the head, and
`annotations` as `fresh` or `walking`. The `Head` node of `USE chain` serves
`behind_money`, `behind_dex`, `behind_interactions`,
`behind_smart_accounts` and `behind_transfers` (integers) and
`annotations_fresh` (a boolean);
`graph_blocks_behind` equals `behind_money`. A search bounded only by time is
refused with `family_behind` when a link type it names belongs to a family
too far behind the head: the refusal names the family and its lag, and its
`fix` names the link types to drop.

| The question                                               | Layer      | First query                                                                 |
| ---------------------------------------------------------- | ---------- | --------------------------------------------------------------------------- |
| Recent activity or newest links of one address?            | `topology` | `FLOWED_TO` out of the address, `ORDER BY last_seen_timestamp`.              |
| Who sent money to an address? Who received from it?        | `topology` | `FLOWED_TO` into or out of the address, with a `LIMIT`.                      |
| Where did the money go, or come from, in N hops?           | `topology` | A guarded quantified walk, at most 4 hops, with a `LIMIT`.                  |
| Is there a route between A and B?                          | `topology` | `SHORTEST 1` with both addresses.                                           |
| How many, how much, first or last active, for one address? | `topology` | The address node: `degree_in`, `tx_total_count`, `last_activity_timestamp`. |
| What moved between A and B on one day?                     | `facts`    | `TRANSFER` with both addresses and `block_date`.                            |
| What is this contract? What can its owner do?              | `facts`    | `Contract` with its address: `capabilities` and `observed`.                 |
| Which days did A and B trade?                              | `topology` | The link's `first_seen_timestamp` and `last_seen_timestamp`.                |
| Did transaction `0x…` succeed? Which block, which day?     | `chain`    | `Transaction {tx_id}`.                                                      |
| Which day is block N?                                      | `chain`    | `Block {block_height}`, and return `block_date`.                            |
| Does this address hold a balance? Is it a contract?        | `chain`    | `Address {address}`, with `at_block` for a past block.                      |
| How far behind are the graph and the warehouse?            | `chain`    | `Head`.                                                                     |
| Recent addresses, biggest senders, a top list of the chain | topology   | A search bounded by `f.last_seen_timestamp`, then sort and LIMIT.           |

The server publishes the limits of a layer in `meta_network_capabilities`
(`cia network robinhood --json` prints the same reply): the `chain_admission`
block today, and `topology_admission` and `facts_admission` when the server
sends them. Read a limit there. Do not write one down.

## One name on every layer

A thing has one name on topology, facts and chain. Copy a value from one layer
into the next as it is. The layers differ by properties only.

| Thing      | `USE topology`                                | `USE facts`                   | `USE chain`                                         |
| ---------- | --------------------------------------------- | ----------------------------- | --------------------------------------------------- |
| An address | `:Address {address}`, and a kind label        | `:Address {address}`, no kind | `Address {address}`, optional `at_block`            |
| A kind     | `:Account` or `:Contract`, `is_contract` kept | none: refused with a hint     | `is_contract`, `nonce` and `delegated_to`, no label |
| A tx       | `tx_id` on `DEPLOYED_CONTRACT` only           | `tx_id` on every row          | `Transaction {tx_id}`                               |
| A block    | `block_height` on `DEPLOYED_CONTRACT` only    | `block_height` on every row   | `Block {block_height}` or `Block {block_hash}`      |
| Time       | epoch milliseconds                            | epoch milliseconds            | epoch milliseconds                                  |
| `network`  | the query's `network`                         | the query's `network`         | the query's `network`                               |

`network` is a property of every node and every relationship, and its value is
the query's `network`. It is never stored, except on a `:Chain` node, where it
names the remote chain. A filter on another value gives no rows. A kind is a
second label that topology takes from chain facts: `:Account` for a key holder,
`:Contract` for a contract. An address that only received has none. Facts
serves no kind on a relationship. One `Contract` node by its address is its own
facts read, see [One contract by its address](#one-contract-by-its-address).

## When a query is refused

A refusal is an answer, not an outage: the endpoint is up.

A refused, killed, busy or failed query comes back with `error_detail`: `code`, `rule`, `class`, `fix` and `example`. The `class` decides your next move.

- Class `refused`: read `fix`, rewrite the query from `example`, and send it once.
- Class `killed`: narrow the query (fewer properties, rows or hops) and send it once.
- Class `capacity`: wait at least 5 seconds, then send the same query once.
- Class `failed`: tell the user what is down. Do not retry.

A `fix` that names another layer means move to that layer.

One rewrite or one retry for each query. When it is refused or busy again, stop and tell the user. Quote the `fix` text and send nothing more for that question.

Never send the same text again after `refused` or `killed`.

In a batch, send again only the members that came back `capacity`.

`cia mcp call` prints the server's own text for a refusal, then one line:
`code <code> · class <class> · <fix>`. It exits with a non-zero status. It never
reports a refusal as an unreachable endpoint: only a dropped connection reads
"Could not reach the Chain Insights Graph endpoint". The
[`chain-insights-cypher` skill](../skills/chain-insights-cypher/SKILL.md#when-a-query-is-refused)
lists every code with its layer, its class and the next move.

## Chain lookups

`USE chain` asks the chain node for one known thing by its key. It serves the
lookups that `chain_admission.lookups` lists: `Transaction` by `tx_id`, `Block`
by `block_height` or `block_hash` (exactly one), `Address` by `address` (with an
optional `at_block`), and `Head`, which takes no key. A lookup is one node with
literal keys in braces and a `RETURN` of `var.property` items. It takes no
`WHERE`, no relationship and no range. The names `hash` and `height` are no key
and no property of any label: they are refused like any name a label lacks. The
properties of each lookup are named in the refusal of an unknown property, and
`meta_schema` lists the lookups the network serves.

A transaction, with its result and the day it was mined:

```bash
cia mcp call graph_query \
  network=robinhood \
  'query=USE chain MATCH (t:Transaction {tx_id: "0x..."}) RETURN t.status, t.block_height, t.block_date'
```

An address at the newest block, and at a past block:

```bash
cia mcp call graph_query \
  network=robinhood \
  'query=USE chain MATCH (a:Address {address: "0x..."}) RETURN a.balance, a.nonce, a.is_contract'
cia mcp call graph_query \
  network=robinhood \
  'query=USE chain MATCH (a:Address {address: "0x...", at_block: 79000000}) RETURN a.balance, a.nonce, a.is_contract'
```

The head of the chain, and how far the graph and the warehouse are behind it:

```bash
cia mcp call graph_query \
  network=robinhood \
  'query=USE chain MATCH (h:Head) RETURN h.block_height, h.age_seconds, h.warehouse_blocks_behind, h.graph_blocks_behind'
```

`block_timestamp` is an integer number of epoch milliseconds on every layer,
chain included. `network` is served on every label, from the query's `network`.
An `Address` lookup reads the kind from `is_contract`, `nonce` and
`delegated_to`, and a past block must be at least
`chain_admission.at_block_min_depth` blocks below the tip. A chain lookup that
comes back `chain_unavailable` means the chain layer is off or behind: read
`chain_admission.status`. Topology and facts still work.

## One contract by its address

"What is this contract" and "what can its owner do" is one `USE facts` read of
the `Contract` node, by its address. The answer states what the bytecode allows
and what the chain shows. It is never a verdict.

```bash
cia mcp call graph_query \
  network=robinhood \
  'query=USE facts MATCH (c:Contract {address: "0x5fc5360d0400a0fd4f2af552add042d716f1d168"}) RETURN c.contract_address AS contract, c.capabilities AS capabilities, c.observed AS observed, c.standards AS standards, c.roles AS roles, c.listings AS listings, c.implementation_address AS implementation, c.beacon_address AS beacon, c.created_block AS created_block'
```

One row answers, here for a proxy whose code lets its owner create new tokens,
block an address, pause the token and replace the code:

```json
{
  "contract": "0x5fc5360d0400a0fd4f2af552add042d716f1d168",
  "capabilities": ["blacklist", "owner_mint", "pause", "upgradeable"],
  "observed": [],
  "standards": ["erc20", "eip1967_proxy"],
  "roles": [],
  "listings": [],
  "implementation": "0x68184c449e1a8f34fa18d289737129fd27b66f8f",
  "beacon": null,
  "created_block": 57
}
```

- The address is the only key: a 42-character literal, in either case. One
  node, no relationship, no day, no `WHERE` and no `$parameter`. `LIMIT` is
  optional and only 1.
- Any other form is refused with `facts_no_anchor`, and its `example` is the
  read above: a search by capability, by role or by implementation, another
  key, or a property outside the nine.
- Each word of a list is one billed element.

| Property                 | What it holds                                                                                                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `contract_address`       | The address read                                                                                                                                                                           |
| `capabilities`           | What the code lets its owner do: `owner_mint`, `blacklist`, `pause`, `fee_set`, `max_tx_set`, `upgradeable`, `self_destruct`, `owner_withdraw`, `trading_switch`, `self_destruct_unproven` |
| `observed`               | What the chain shows happened: `owner_minted`, `issuer_froze`, `taxed_transfer`, `traded_as_pool`                                                                                          |
| `standards`              | The standards the code follows, such as `erc20`, `erc4626`, `eip1967_proxy`                                                                                                                |
| `roles`                  | What the contract is used as, such as `pair_pool`, `vault`, `router`                                                                                                                       |
| `listings`               | The lists it is on: `dex_venue`, `bridge`, `bridge_token`, `mixer`, `smart_account`                                                                                                        |
| `implementation_address` | For a proxy, the contract that holds its code                                                                                                                                              |
| `beacon_address`         | For a beacon proxy, its beacon                                                                                                                                                             |
| `created_block`          | The block that created the contract                                                                                                                                                        |

How to read the answer:

- **Can is not did.** `capabilities` is what the code allows. `observed` is what
  happened: `owner_minted` (the contract's creator minted new supply after its
  creation day), `issuer_froze` (the issuer froze or wiped a holder),
  `taxed_transfer` (the token is proven as taxed from its transfers) and
  `traded_as_pool` (the contract is the pool of a trade).
- **An empty list is an answer.** `[]` means the contract is classified and
  holds none.
- **Zero rows means not classified yet.** It never means "no capability" and
  never "safe".
- **A proxy answers for its code.** Its row already holds what its
  implementation allows.
- **Never a verdict.** The read states what the bytecode allows. It gives no
  score, and no word of it means "scam", "rug pull" or "safe". `upgradeable` is
  a capability like every other. In an answer, say it in plain words: the owner
  can create new tokens (`owner_mint`), the owner can block an address from
  moving the token (`blacklist`), the code behind the address can be replaced
  (`upgradeable`).

## Swaps, liquidity pools and bridges

The topology graph holds lifetime totals per pair. The facts layer holds the
single events behind them. Both read the warehouse, which stays the source
of truth.

| Topology edge       | Shape                                                                | One edge per                                      |
| ------------------- | -------------------------------------------------------------------- | ------------------------------------------------- |
| `SWAPPED`           | `(:Address)-[:SWAPPED]->(:Address)`                                  | payer, recipient, sold asset and bought asset     |
| `ADDED_LIQUIDITY`   | `(:Address)-[:ADDED_LIQUIDITY]->(:Pool)`                             | named provider and pool                           |
| `REMOVED_LIQUIDITY` | `(:Pool)-[:REMOVED_LIQUIDITY]->(:Address)`                           | pool and named receiver                           |
| `BRIDGED`           | `(:Address)-[:BRIDGED]->(:Chain)`, `(:Chain)-[:BRIDGED]->(:Address)` | address and remote bridge endpoint, per direction |

| Facts relationship | Shape                                                      | One row per       |
| ------------------ | ---------------------------------------------------------- | ----------------- |
| `SWAP`             | `(payer:Address)-[:SWAP]->(recipient:Address)`             | swap route        |
| `LIQUIDITY_ADD`    | `(provider:Address)-[:LIQUIDITY_ADD]->(pool:Address)`      | liquidity add     |
| `LIQUIDITY_REMOVE` | `(pool:Address)-[:LIQUIDITY_REMOVE]->(receiver:Address)`   | liquidity removal |
| `BRIDGE_CROSSING`  | `(sender:Address)-[:BRIDGE_CROSSING]->(recipient:Address)` | bridge event      |

- `:Pool` is a second label on an `Address`: a pool contract the DEX indexer
  knows, traded or not. A bonding curve, a Virtuals starting pool and an empty
  pair are `:Pool` from discovery. A singleton pool manager is never `:Pool`.
  It carries the pool's liquidity totals once there are some.
- `:Token` is a second label on an `Address` for every ERC20, ERC721, ERC1155
  and ERC6909 contract the asset scan knows. `:NFT` is beside it on ERC721 and
  ERC1155 contracts. `token_standard` on the node says which standard. A token
  name from an explorer gives `:Token`, not `:Protocol`. One contract can carry
  both `:Token` and `:Pool`: a Uniswap v2 pair is an ERC20 token of its
  liquidity providers. These are marks, not
  stops: the pool trace rule and the walk guards do not change.
- `SWAPPED` joins two different addresses. A self swap is a `SWAP` row only.
  `strength` is `swap` (the whole route is proven) or `swap_like` (the shape
  is a swap, the pool's code is not proven).
- Today no route is `swap`. The swap reader reads transaction receipts only,
  with no execution trace, and the proof needs the trace. Every served route
  is `swap_like`, with `reason` `unknown_pool_code` and `families` `unknown`.
  A Uniswap V2 or V3 swap reads this way. `unknown` does not mean the
  protocol is unsupported. A filter on `strength = 'swap'` or on a known
  family matches nothing.
- A route that could not be paired (`swap_unsplit`) is never served. It has
  no payer, recipient or pool. It makes no `SWAPPED` edge and no `SWAP` row,
  and it exists in the warehouse only. Every Uniswap v4 swap reads this way
  today, by design, so v4 swaps are hidden. The share of `swap_unsplit` rises
  with v4 use.
- `ADDED_LIQUIDITY` and `REMOVED_LIQUIDITY` have one link per party, pool and
  asset, with `asset`, `amount_raw_sum` and `usd`; a removal adds
  `fees_raw_sum`. `BRIDGED` has one link per address, endpoint, direction,
  event kind and asset, with `kind`, `asset`, `events` and `amount_raw_sum`.
- `REMOVED_LIQUIDITY` carries `receiver_added_usd` and `receiver_provided`,
  the same on every asset link of a pair. A receiver's profit from a pool is
  the sum of `usd` over its links minus `receiver_added_usd`, taken once.
- `SWAP`, `LIQUIDITY_*` and `BRIDGE_CROSSING` rows follow the rule of
  `TRANSFER` rows: a facts read names an address pair with one day, or one
  `tx_id`.
- A `USE facts` `SWAP` row carries no route: it has no `pools` and no
  `families` column. A read that names one of them, to return it, to filter on
  it or to order by it, is refused. The route of a swap stays a topology
  question.
  - For the pools of the swaps of an address, read `SWAPPED.pools` and
    `SWAPPED.families` on `USE topology`, anchored on the payer or the
    recipient. `SWAPPED` has one link per payer, recipient, sold asset and
    bought asset, so its `pools` cover every route on the link, not one route.
  - Read `SWAP` rows by `tx_id`, or by the payer, the recipient and one day.
    `route_id` stays on the row. It ties every leg of one route together and
    names no pool.
- `block_timestamp` on `SWAP` and `LIQUIDITY_*` rows is epoch milliseconds,
  in filters and in results, as on `TRANSFER`.
- On a facts row, USD comes from the daily price services, never from a swap.
  With no price, USD is empty and the matching `…price_missing` property is
  true.
- `SWAPPED` sums its routes, and a route side with no price adds 0 to
  `sold_usd` or `bought_usd`. So 0 can mean no price. Do not read 0 as worth
  nothing. The facts `SWAP` row says which side had no price:
  `sold_price_missing` and `bought_price_missing`.
- Swap attribution is read from `SWAPPED`, the aggregate (`strength`, pools,
  families), or from the facts `SWAP` row, one route. `FLOWED_TO` carries value
  only.
- A missing `SWAPPED` edge or `SWAP` row is not proof that no swap happened.

`FLOWED_TO` into and out of pools stays as it is. A trace that reaches a
`:Pool` follows the pool trace rule:

- The rule is stated once, in the
  [`chain-insights-cypher` skill](../skills/chain-insights-cypher/SKILL.md#pool-trace-rule).
- The MCP server instructions serve the same four steps, word for word,
  because an MCP client loads no skill. A test keeps the two equal.
- It stops a trace from fanning out to every trader who used the pool, and
  it still reaches the address that took the liquidity out.
- Every documented `FLOWED_TO` walk carries the pool guard on its start and
  on every address in its middle: a walk may end at a `:Pool`, but never
  starts at one or passes through one.
- Every documented trace walks `SWAPPED` beside `FLOWED_TO`, so it crosses a
  swap from payer to recipient without passing through the pool.

Route between two addresses under the rule. It walks `FLOWED_TO` and
`SWAPPED`. The guards sit inside the path pattern, on the start and on every
address in the middle, so the search finds the shortest route that avoids
pools. `ANY SHORTEST` takes the same pattern in place of `SHORTEST 1`. Ask for
one path only:

```bash
cia mcp call graph_query \
  network=robinhood \
  'query=USE topology MATCH p = SHORTEST 1 (a:Address {address: "0x..."} WHERE NOT a:Pool AND NOT a:Protocol AND NOT a:System AND NOT a.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"]) (()-[:FLOWED_TO|SWAPPED]-(via:Address) WHERE NOT via:Pool AND NOT via:Protocol AND NOT via:System AND NOT via.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"] AND NOT via:Exchange){0,4} ()-[:FLOWED_TO|SWAPPED]-(b:Address {address: "0x..."}) RETURN [n IN nodes(p) | n.address] AS route LIMIT 5'
```

The `chain-insights-cypher` skill shows how to read the properties of a link
from a sample.

Rug-pull check from a victim, under the rule:

```bash
cia mcp call graph_query \
  network=robinhood \
  'query=USE topology MATCH (victim:Address {address: "0x..."})-[paid:FLOWED_TO]->(pool:Pool)-[removal:REMOVED_LIQUIDITY]->(receiver:Address) WHERE NOT victim:Pool AND NOT victim:Protocol AND NOT victim:System AND NOT victim.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"] AND receiver.address <> victim.address RETURN pool.address AS pool_address, receiver.address AS receiver_address, max(paid.amount_usd_sum) AS paid_in_usd, sum(removal.usd) AS removed_usd, max(removal.receiver_added_usd) AS receiver_added_usd, sum(removal.usd) - max(removal.receiver_added_usd) AS receiver_profit_usd, max(removal.receiver_provided) AS receiver_provided ORDER BY removed_usd DESC LIMIT 25'
```

One transaction's swap routes, with their strength and the two sides:

```bash
cia mcp call graph_query \
  network=robinhood \
  'query=USE facts MATCH (payer:Address)-[s:SWAP]->(recipient:Address) WHERE s.tx_id = "0x..." RETURN payer.address AS payer, recipient.address AS recipient, s.strength AS strength, s.reason AS reason, s.route_id AS route_id, s.sold_asset_symbol AS sold, s.sold_usd AS sold_usd, s.bought_asset_symbol AS bought, s.bought_usd AS bought_usd LIMIT 10'
```

The pools of the swaps from one payer, from `USE topology`. `SWAPPED` carries
the route, so this is the read for pools:

```bash
cia mcp call graph_query \
  network=robinhood \
  'query=USE topology MATCH (payer:Address {address: "0x..."})-[s:SWAPPED]->(recipient:Address) RETURN recipient.address AS recipient, s.sold_asset AS sold_asset, s.bought_asset AS bought_asset, s.pools AS pools, s.swap_count AS swap_count LIMIT 25'
```

A relationship is served only where its data exists. Check
`meta_network_capabilities` before querying one.

## Tokens: one link per sender, receiver and token

`FLOWED_TO` is the total of a pair over every token. `TRANSFERRED` splits that
total by token: one link for each sender, receiver and token, in the
`transfers` family. `FLOWED_TO` stays the pair total, and the `TRANSFERRED`
links of a pair add up to it.

| Property               | Meaning                                                                 |
| ---------------------- | ----------------------------------------------------------------------- |
| `asset`                | the token's contract in lowercase, or `native` for the chain's own coin |
| `asset_key`            | bookkeeping: the server's own number for the token, never a name to query by; it differs per server and changes on a rebuild |
| `token_standard`       | the standard of the token                                               |
| `tx_count`             | transfers of that token between the pair                                |
| `amount_raw_sum`       | exact total in base units, as text; not dollars                         |
| `amount_usd_sum`       | value at the day prices in USD; a transfer with no price adds 0         |
| `unpriced_count`       | transfers with no price; above 0 means `amount_usd_sum` is a floor      |
| `first_seen_timestamp` | first transfer, in epoch milliseconds                                   |
| `last_seen_timestamp`  | last transfer, in epoch milliseconds                                    |

The tokens of one pair, one row for each token:

```cypher
USE topology
MATCH (a:Address {address: "0x04911a118f11c75667e4d0dfb8e640af5a353550"})-[t:TRANSFERRED]->(b:Address {address: "0x7e3702e9dfaa847f9829a258f1e26fa431160662"})
RETURN t.asset AS asset, t.tx_count AS tx_count, t.amount_raw_sum AS amount_raw_sum, t.amount_usd_sum AS amount_usd_sum, t.first_seen_timestamp AS first_seen_timestamp, t.last_seen_timestamp AS last_seen_timestamp ORDER BY t.amount_usd_sum DESC LIMIT 50
```

Where one token went, up to 3 hops out. Every hop carries the same `asset`:

```cypher
USE topology
MATCH p = (a:Address {address: "0x04911a118f11c75667e4d0dfb8e640af5a353550"} WHERE NOT a:Pool AND NOT a:Protocol AND NOT a:System) (()-[t:TRANSFERRED WHERE t.asset = "0x5fc5360d0400a0fd4f2af552add042d716f1d168"]->(via:Address) WHERE NOT via:Pool AND NOT via:Protocol AND NOT via:System AND NOT via.address IN ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"] AND NOT via:Exchange){0,2} ()-[:TRANSFERRED {asset: "0x5fc5360d0400a0fd4f2af552add042d716f1d168"}]->(b:Address)
RETURN b.address AS to_address, length(p) AS hops LIMIT 25
```

The biggest receivers of one token among the pairs active since a time. The
sums are lifetime totals of those pairs, not the money of the window:

```cypher
USE topology
MATCH (a:Address)-[t:TRANSFERRED]->(b:Address)
WHERE t.asset = "0x5fc5360d0400a0fd4f2af552add042d716f1d168" AND t.last_seen_timestamp >= 1792368000000
RETURN b.address AS receiver, sum(t.amount_usd_sum) AS received_usd, count(*) AS links
ORDER BY received_usd DESC LIMIT 10
```

A `TRANSFERRED` search over the whole chain, with no address anchor, names one
`asset` literal and a lower bound `t.last_seen_timestamp >=`, joined by `AND`.
The server refuses any other with `transfer_search_unbounded`. For several
tokens, send one search per token, in one `graph_query_batch`. A read anchored
on a full address needs neither bound. Tokens are not dollars, and a token is
named by its full contract.

An `asset` that names no token of the graph, or a symbol such as `USDC`, is
refused with `anchor_missing` whose fix names the contract: the graph holds no
token at that address. Check the contract, all 42 characters in lowercase, and
send the same query again with the right one. The server turns the contract
into its own `asset_key` itself; a query never needs the key.

## Role labels and flags

The graph labels an address with role words: `Exchange`, `Malicious`,
`Victim` and `IssuerFrozen`. Each is a node label too, and each has a flag on
the node.

| Role           | Node label      | Flag               |
| -------------- | --------------- | ------------------ |
| `Exchange`     | `:Exchange`     | `is_exchange`      |
| `Malicious`    | `:Malicious`    | `is_malicious`     |
| `Victim`       | `:Victim`       | `is_victim`        |
| `IssuerFrozen` | `:IssuerFrozen` | `is_issuer_frozen` |

- `:Malicious` covers scammers, poisoners, drainers, the wallets that carry
  their money on (mules) and sanctioned addresses. `case_judgements` says
  which kind.
- `:IssuerFrozen`: an issuer froze this wallet; the token in `labels` says
  which (`USDG` or `PAXG` on robinhood). An unfreeze removes it. The freeze
  alone never makes an address `:Malicious`. A frozen wallet that is also on
  a sanctions list carries `:Malicious` beside it.

### Judgement marks and their claims

Why a judgement mark is there sits in a sorted list on the node, beside the
mark. Every judged address also carries two lists in the same words:

- `categories`: `malicious`, `suspect` or `victim`, one per kind of case.
- `case_judgements`: one entry per case, `category|type|role|case`. The type
  of a malicious case is `fake-token`, `poisoning`, `inbound-impersonation`,
  `phantom-transfer`, `permission-abuse`, `approval-drainer` or
  `sanctioned`. The role is what the address did in it, such as `scammer`,
  `deployer` or `mule`.

| Mark          | List               | Holds                                                     |
| ------------- | ------------------ | --------------------------------------------------------- |
| `:Malicious`  | `malicious_claims` | the malicious values below; the entity name on a sanctioned address |
| `:Victim`     | `victim_claims`    | `VICTIM`                                                  |
| none          | `suspect_labels`   | `FAKE_TOKEN`, `FAKE_TOKEN_LP`, `MIXER_WITHDRAWER`         |

What each value means:

| Value                        | Meaning                                                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `FAKE_TOKEN` on `:Malicious`, in `malicious_claims` | A fake-token scam: a token that copies a listed token and was sent to holders of the real token, or used as poisoning bait. |
| `FAKE_TOKEN` in `suspect_labels` | A copied name: a token that copies the name of a listed token. A record that accuses nobody: no `:Malicious`, no `is_malicious`, never called a scam. |
| `FAKE_TOKEN_DEPLOYER`        | The sender of the transaction that created a fake-token scam, even through a factory.                                    |
| `FAKE_TOKEN_LP`              | In `malicious_claims`: the wallet that seeded a fake token's pool and pulled its liquidity after the buyers paid. In `suspect_labels`: it opened such a pool, and no buyer is proven to have lost money there. |
| `FAKE_TOKEN_MASS_SENDER`     | The signer of the transactions that sent a fake token to many wallets.                                                   |
| `ADDRESS_POISONING`          | A poisoner: a look-alike address that sent worthless dust so the target copies it from its history.                      |
| `INBOUND_IMPERSONATION`      | A look-alike address that paid the target to get into its history.                                                      |
| `PHANTOM_TRANSFER`           | A contract that writes fake transfer events, claiming a transfer that never happened.                  |
| `PHANTOM_TRANSFER_EMITTER`   | A contract that writes fake transfer events, claiming a transfer that never happened.                  |
| `PHANTOM_ENTRYPOINT`         | A contract that writes fake transfer events, claiming a transfer that never happened.                  |
| `SWEEPER_DELEGATE`           | An EIP-7702 delegate that empties the accounts that delegate to it.                                                      |
| `SWEEP_BENEFICIARY`          | Where a sweeper sends the funds.                                                                                         |
| `APPROVAL_DRAINER`           | A spender that moved the tokens of at least three owners with their approval or Permit2 within 72 hours of the grant, and paid nothing back. |
| `VICTIM`                     | Lost money to a scam the evidence walk traced: it paid the accused, was swept, or was drained after the attempt. Receiving a fake token or dust never makes a victim. |
| `MIXER_WITHDRAWER`           | It took money out of a mixer pool. A warning, not a theft.                                                               |

A mule, the role `mule` in `case_judgements`, received the accused's money
along the walk: it holds it, moved it on, or paid it into a mixer pool. It
carries no claim, only its case.

- Ask by mark, `MATCH (a:Malicious) WHERE "FAKE_TOKEN" IN a.malicious_claims`
  for fake tokens, `MATCH (a:Malicious) WHERE any(j IN a.case_judgements
  WHERE j STARTS WITH "malicious|sanctioned|")` for sanctioned addresses, or
  anchor on one full address.
- A fake-token list asks both lists and keeps them apart: the scams on
  `:Malicious`, then the copied names, `MATCH (a:Token) WHERE "FAKE_TOKEN" IN
  a.suspect_labels`. A copied name is a record, never a scam. The mark is the anchor, and a
  `WHERE` on its own properties is allowed. A `WHERE` with no mark and no
  address is refused.
- The graph holds no link from an accused address to its victims. Answer per
  address.
- An answer says what a value means in plain words: "a fake-token scam", never
  the list name or the code.

#### Older cards

A card of `card_version` below 4 carries older marks. The graph served today
holds none of them, so never ask by them. The tools (`aml_address_risk`,
`aml_evm_token_risk`, `aml_evm_deployer_screen` and the flows view) still read both
cards.

| Older mark      | Flag            | List                | Values                                     |
| --------------- | --------------- | ------------------- | ------------------------------------------ |
| `:Scam`         | `is_scam`       | `risk_claims`       | the malicious values above, and the two below |
| `:Poisoned`     | none            | `risk_claims`       | `ADDRESS_POISONING`                        |
| `:Sanctioned`   | `is_sanctioned` | `risk_claims`       | `SANCTIONED`: on a sanctions list          |
| `:Victim`       | `is_victim`     | `protection_claims` | `VICTIM`                                   |
| `:Targeted`     | none            | `protection_claims` | `ADDRESS_POISONING_TARGET`                 |
| `:OnMoneyTrail` | none            | `traced_claims`     | `LAUNDERED`, `RECEIVED`, `FUNDER`, `MIXED` |
| none            | none            | `suspect_labels`    | `FAKE_TOKEN`, `MIXER_DEPOSITOR`, `MIXER_WITHDRAWER` |

| Older value                  | Meaning                                                                                       |
| ---------------------------- | --------------------------------------------------------------------------------------------- |
| `UNSAFE_DELEGATE`            | A delegate any caller can use to empty the account.                                           |
| `APPROVAL_DRAIN_BENEFICIARY` | The receiver of an approval drainer's takings.                                                |
| `ADDRESS_POISONING_TARGET`   | A poisoning target the walk has not proven lost money. Not a victim.                          |
| `LAUNDERED`                  | It received the accused's money along the walk and moved it on.                               |
| `RECEIVED`                   | It received that money and still holds it. It becomes `LAUNDERED` when it forwards it.        |
| `FUNDER`                     | It funded the accused address.                                                                |
| `MIXED`                      | It received that money and paid it into a mixer pool, where the walk ends.                    |
| `MIXER_DEPOSITOR`            | It put money into a mixer pool. A warning, not a theft.                                       |

- Each flag is absent unless true. An address carries the flag only while it
  has a live label of that role. A flag is never `false`.
- Test a flag with `IS NOT NULL` or `IS NULL`. Do not test `= false`.
- Only `is_exchange` ends a walk: every `:Exchange` address is a terminal, a
  hot wallet and a deposit alike, and a node with no `is_exchange` is walked
  through. A quantified walk carries `NOT via:Exchange` on every address in
  its middle. A walk that ends at a deposit names the exchange from its
  `SWEPT` link (`aml_exchange_deposit_check`).
- The `chain-insights-cypher` skill shows how to read every property from a
  sample.

### Behaviour kinds and operator groups

A busy account can carry two more properties. Neither is a mark, a word in
`labels`, a flag or a claim.

- `behaviour_kind`: how the account behaves, from a rule over one week of its
  own on-chain counts. The rule reads accounts with 200 or more payers plus
  receivers in the week that no other label names. Every other address has
  none, and the kind goes when the account goes quiet. It is a counted fact,
  not a model's guess.
- `behaviour_group`: `<behaviour_kind>:<first payer address>`, 3 or more
  accounts of one kind whose first ever payer is that address: one operator's
  wallets. When that payer is an exchange wallet, a `:Pool` or a `:Protocol`
  contract, the group is the accounts it funded first, not one operator.

| Value                      | Meaning                                                                                                                       |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `SWAP_BOT_FARM_WALLET`     | One wallet of a swap-bot farm: takes funds from hundreds of brand-new wallets, swaps through a router, pays hundreds of other brand-new wallets. |
| `DEX_TRADER_BOT`           | An automated trader: most of its transfers touch pools or routers and it swaps hundreds of times a week.                      |
| `VOLUME_RING_HUB`          | The hub of a volume ring: pays a standing set of its own wallets, which pay it back.                                          |
| `WALLET_FARM_CONTROLLER`   | Funds hundreds of brand-new wallets in a burst and sweeps them back.                                                          |
| `FIXED_AMOUNT_DISTRIBUTOR` | Pays one fixed amount to hundreds of wallets that never pay back.                                                             |
| `MIXER_LOOP_HUB`           | Collects from wallets that withdrew from a mixer and pays wallets that deposit into one. Not proof of laundering.            |
| `PAYOUT_DESK`              | Payers and receivers are different people, active almost every hour of the week: the shape of a payment desk.                 |

- A behaviour kind describes automation or volume, it is not a risk signal by
  itself; say so, and never present it as an accusation.
- Read both anchored on one full address. The members of a group are the
  receivers of its first payer that carry the group, read anchored on that
  payer, with a literal `LIMIT`. A `WHERE` on `behaviour_kind` or
  `behaviour_group` with no address is refused.
- The `graph_query` description carries the values and the rule, so a host
  that loads no skill has them. The `chain-insights-cypher` skill shows the
  three reads.

## Query Rules

- `network` is required. Do not guess it in agent workflows.
- GQL/Cypher must be read-only.
- Use `USE topology` for topology (the address / FLOWED_TO / OPERATED_BY / LINKED graph,
  covering unified recent and full historical activity in one graph, plus the
  the `SWAPPED`,
  `ADDED_LIQUIDITY`, `REMOVED_LIQUIDITY` and `BRIDGED` totals, and the
  `:Pool` label).
- Use `USE facts` for bounded individual `TRANSFER` rows and their amount,
  `amount_usd`, asset, transaction, and block facts, and for single `SWAP`,
  `LIQUIDITY_ADD`, `LIQUIDITY_REMOVE` and `BRIDGE_CROSSING` rows. Address
  labels, risk, lifetime metrics, and `FLOWED_TO`/`LINKED` relationships
  belong to `USE topology`.
- Use `USE facts` with one `Contract` node for what a contract is and what its
  code lets its owner do, by its address. See
  [One contract by its address](#one-contract-by-its-address).
- Use `USE chain` for the chain node's own record of one known transaction,
  block, address or the head. It looks up one key and never searches.
- A facts read names an address pair with one day. A transaction is read on
  `USE chain` by its `tx_id`, not on facts. The pair is both endpoint addresses, from
  then to, and the day is a `block_date` equality. `block_timestamp` bounds in
  epoch milliseconds may narrow the day to a time window. One address, a day
  alone, a window of days, a block range and a bare `LIMIT` are not enough. A
  reply holds at most 200 rows. A facts read has one relationship and no hop,
  and takes no `ORDER BY`: sort the page yourself.
- A link covers all time and a facts read covers one day: read the transfers
  of a pair one day at a time.
- Every `TRANSFER` row has a `kind`: `token`, `native` or `internal`. An
  `internal` row is ETH a contract sends while it runs a call, such as the ETH
  leg of a wrap. `FLOWED_TO` `tx_count` counts all three, so the rows of a pair
  are the transfers its link counts, up to the height the link was built to.
  `kind` is a column and a filter. Add `t.kind = "internal"` to the pair and the
  day to read only the internal rows.
- Use `account_usage_status` through Chain Insights before public hosted reads
  when you need the caller's remaining free-tier allowance.
- Free `graph_query` and `graph_query_batch` calls require a signature.
  `cia` signs them automatically. All installations share 250,000 units per day. Each installation can use up to 1,250 units or
  2,500 with context sharing. Users and agents on the same public IP
  share 25,000 units a day. Daily limits reset at midnight UTC.
  Check `account_usage_status` for the [limits](../README.md#free-tier).
  In `facts.usage.free_tier`, `global_units_remaining` shows the shared
  balance. `global_full` is false or names the limit reached
  (`units`, `calls` or `slots`). Schema reads (`meta_schema`) stay free.
- A query costs its rows or its time on the database, whichever is larger,
  and at least 5 units. Rows: one unit for each returned row, node, edge or
  list element (`billable_units`). Time: 100 units for each second on the
  database. One query costs at most 5,000 units. Each answer states
  `billed_units` and `billed_by` (`answer`, `time` or `floor`). A query that
  names its address and a small `LIMIT` stays cheap; a count or a sum over
  many links pays for its time.
- Pay as you go on x402 (and the ACP offering) costs one cent per 100 units.
  Paid per call in USDC, the queries of one minute add up and round up to
  the next cent together. There is no daily limit and no rate limit for
  paying agents.
- A subscription in $CIA (not yet live) gives 100,000 units a day at 60
  requests a minute.
- Prepared wallet users receive the daily free tier first; after it is used,
  x402 payment continues automatically from the configured wallet.
- Use explicit LIMIT and pagination in your query when you want bounded result
  sets.
- Chain Insights Graph does not append `LIMIT`; Chain Insights recipes own their
  own limits and pagination.
- Use bounded `graph_query` calls for public no-wallet free-tier usage.
  `graph_query_batch` is also included in the free tier; use it for related
  reads that should share one call.
- `per_query_timeout_seconds` is a `graph_query_batch` argument only. It is
  optional and capped at `60` by default (`30` for `USE facts`). It can lower a
  limit. It cannot raise one. `graph_query` takes no timeout argument.
- Returned rows live in `body.rows` of the reply, `chain-insights.result.v2`
  (docs/mcp-proxy.md, "The reply of every investigation tool"): at most
  `CIA_RESULT_PAGE_ROWS` of them, with `body.columns` naming each column's
  meaning as the server gives it. A longer result is kept on your machine:
  `graph_query` with `cursor` set to `page.cursor` reads the next rows from it
  at no cost, while a new query is paid. For a question about every row, ask
  for a count or a sum.

Agent installers ship one core skill and the protocol skills beside it:

- `chain-insights-cypher`: ISO GQL dialect, layer routing, one query for each
  kind of graph search (routes, walks, shared counterparties, ownership
  clusters, operators, swaps, pools and bridges), how to find the fields of
  the graph, and the move for every refusal, for `graph_query` and
  `graph_query_batch`.
- `chain-insights-virtuals`: Virtuals Protocol investigations on robinhood,
  loaded only when a question names Virtuals: how an agent is built on
  chain, who its creator is, one tested query for each step of "who is
  behind", "who rugs" and "cartel", and the hub contracts to keep out of
  buyer and funder lists.

Check public-free usage:

```bash
cia mcp call account_usage_status
```

Example single query:

```bash
cia mcp call graph_query \
  network=robinhood \
  "query=USE topology MATCH (a:Address) RETURN a.address AS address, a.network AS network, a.labels AS labels LIMIT 10"
```

Example facts queries, one transaction and one time window of a pair:

```bash
cia mcp call graph_query \
  network=robinhood \
  'query=USE facts MATCH (from:Address)-[t:TRANSFER]->(to:Address) WHERE t.tx_id = "0x350065e1a55d7272de562706fdea5f48ae83cf10e468e56b2209f8cfbaaf1901" RETURN from.address AS from_address, to.address AS to_address, t.amount AS amount, t.asset_symbol AS asset_symbol LIMIT 10'

cia mcp call graph_query \
  network=robinhood \
  'query=USE facts MATCH (from:Address {address: "0x..."})-[t:TRANSFER]->(to:Address {address: "0x..."}) WHERE t.block_date = "2026-07-11" AND t.block_timestamp >= 1783738500000 AND t.block_timestamp < 1783738560000 RETURN t.tx_id AS tx_id, t.block_timestamp AS block_timestamp, from.address AS from_address, to.address AS to_address, t.amount AS amount LIMIT 10'
```

Example batch query:

```bash
cia mcp call graph_query_batch \
  network=robinhood \
  'queries=[{"id":"count","query":"USE topology MATCH (a:Address) RETURN count(a) AS count LIMIT 1"},{"id":"flows","query":"USE topology MATCH (src:Address)-[f:FLOWED_TO]->(dst:Address) RETURN src.address AS source, dst.address AS target, f.amount_usd_sum AS amount_usd_sum, f.tx_count AS tx_count LIMIT 3"},{"id":"linked","query":"USE topology MATCH (a:Address)-[l:LINKED]-(b:Address) RETURN a.address AS address, b.address AS linked_address, l.basis AS basis, l.confidence AS confidence LIMIT 3"}]'
```

A batch is one call. Each of its queries is billed on its own, the floor
included, and the call costs their sum (`billed_units`). The free
tier includes batches. On public hosted endpoints, a batch that would pass
the remaining free-tier allowance can ask for paid x402 access.

Batch result facts include:

```json
{
  "batch": {
    "count": 2,
    "completed": 2,
    "failed": 0,
    "live_tier_timeout_seconds": 60,
    "starrocks_tier_timeout_seconds": 30,
    "total_query_elapsed_ms": 1345,
    "billable_units": 12,
    "billed_units": 135
  }
}
```

## Topology limits and errors

Hosted `USE topology` queries share one graph database, so every query is
bounded:

- **Time:** the graph database stops a query when its time budget ends
  (60 seconds by default, or the lower `per_query_timeout_seconds` of a batch).
- **Concurrency:** topology queries share the slots of the hosted endpoint, so
  a query waits for a free slot inside its own time budget, and a busy endpoint
  answers `topology_busy`. The number of slots is the server's to publish, not
  this guide's: read `topology_admission` in `meta_network_capabilities`
  (`cia network robinhood --json` prints the same reply), and when the server
  sends no `topology_admission` block, the `fix` of the refusal names the
  limit.
- **Memory:** a query that grows past the per-query memory limit is stopped.
- **Batch:** the queries of one batch run one after another and share a
  100-second budget. A query that would start with less than 1 second left
  does not run. A topology query then fails with `query_timeout`. The results
  of earlier queries still come back. `USE facts` queries stop at 30 seconds.
  A client that sets its own request timeout needs at least 100 seconds for a
  batch and 65 seconds for one query. `cia` waits 5 minutes.

A stopped query fails with one of these codes. The code starts the error text
and is also returned as `refusal_code` in the response metadata.

| Code                 | Meaning                                                          | What to do                                                                                   |
| -------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `topology_busy`      | No slot freed before the time budget ended. The query never ran. | Retry later. The wait is not billed; the usual 1-second minimum still applies.               |
| `query_timeout`      | The query ran out of time.                                       | Anchor it on an exact address, lower the hop bound, or add a tighter `LIMIT` or time window. |
| `query_memory_limit` | The query needed more memory than one query may use.             | Return fewer rows or properties, or split the read.                                          |

These errors mean the query was stopped, not that data is missing. Path
searches that cross hub addresses, such as the zero address or large routers,
are the most common cause of `query_timeout`: one hop through a hub can touch
millions of edges. A route or an open target keeps its one guarded shape: change
only its addresses, never its `{0,4}` bound.

A topology read that filters on a link property needs an address anchor. With
no address in its pattern, the read starts from every link of the type it
names. Do not count on the filter to narrow that. `WHERE x.strength = 'swap'`
on `SWAPPED` checks every `SWAPPED` link. `LIMIT` stops the read only after it
has found enough rows, so a filter that matches few or none can run to the
60-second limit and fail with `query_timeout`. A discovery probe with no
filter, such as
`MATCH (:Address)-[r:FLOWED_TO]->(:Address) RETURN r.tx_count LIMIT 20`, finds
its rows at once and stays valid.

Put an address in the pattern, and pick one with few links. Read `degree_out`
and `degree_in` on the node first. They are a rough guide, not a guarantee:
they count neighbours, not links, and one pair of addresses can hold many
`SWAPPED` links. An address with hundreds of thousands of neighbours can fail
the same way. The queries of one batch share a 100-second budget.

Anchored on one address:

```cypher
USE topology
MATCH (a:Address {address: "0x…"})-[x:SWAPPED]->(b:Address)
WHERE x.swap_count >= 2
RETURN b.address AS recipient, x.swap_count AS swap_count
ORDER BY x.swap_count DESC
LIMIT 25
```

## Operator topology recipe

`OPERATED_BY` is the owner-to-operator topology edge. The operator is the
transaction sender that moved the owner's tokens (ERC-20/721), or the event
operator (ERC-1155); not the approved spender. Use it to see which owners an
operator moved tokens for, and how much moved — the shape behind drainer
investigations. It is topology-only and carries no risk label; a high owner
count alone is not an accusation.

The hosted-endpoint recipe is point-anchored and sub-second. Pass
`network=robinhood` explicitly — the tool argument scopes the graph — and
own the `LIMIT`:

```bash
cia mcp call graph_query \
  network=robinhood \
  "query=USE topology MATCH (owner:Address)-[operation:OPERATED_BY]->(operator:Address {address: \"0x…\"}) RETURN owner.address AS owner_address, operation.tx_count AS tx_count, operation.amount_usd_sum AS amount_usd_sum, coalesce(operation.token_standard, \"mixed\") AS token_standard, operation.last_seen_timestamp AS last_seen_timestamp ORDER BY operation.tx_count DESC LIMIT 10"
```

Notes:

- Use `USE topology`. `OPERATED_BY` is not available on `USE facts`.
- Zero rows is a healthy result — the address simply has no mediated
  transfers.
- Whole-graph high-fan-in sweeps (every operator grouped by distinct owner)
  are valid but heavy; at millions of edges they can exceed the 60-second
  per-query limit. See `docs/graph-query-compatibility.md` for the
  time-bounded sweep shape.
- Confirm any lead with `FLOWED_TO` money-flow context and address labels
  before drawing conclusions.

## Full addresses and units

Write every address in full, 42 characters with the `0x` prefix, in every
query and every answer. On `bittensor`, an account key is written in full too:
all 48 characters, with its case as written. Never shorten one with dots or an ellipsis: a shortened
address is not an address, and no read can use it. The graph is address-grain,
so there is no identity-resolution step.

Timestamps are integer milliseconds since the Unix epoch, UTC. `block_date` is
the string `"YYYY-MM-DD"`. Compare a timestamp with a number, never with an ISO
string.

CLI output is human-readable by default. Add `--json` to print indented JSON:

```bash
cia mcp call --json graph_query network=robinhood \
  "query=USE topology MATCH (a:Address) RETURN a.address AS address LIMIT 10"
```

## Manual Fund-Flow Traversal

Manual searches for routes between addresses use `graph_query` / `graph_query_batch`
with `USE topology` (read-only). Exchange hot wallets are terminal endpoints
only: manual traversal must not expand from, through, or classify exchange
nodes as deposit, suspect, or intermediate candidates; every non-terminal
traversal node must be non-exchange.

Liquidity pools are the other trace boundary. At a `:Pool`, manual traversal
follows the
[pool trace rule](../skills/chain-insights-cypher/SKILL.md#pool-trace-rule),
so a trace does not fan out to every trader who used the pool. The start and
every address in the middle of a manual `FLOWED_TO` walk must satisfy
`NOT src:Pool` and `NOT mid:Pool`, and the walk follows `SWAPPED` beside
`FLOWED_TO` to cross a swap. On a walk of two or more hops the same addresses
also satisfy the system guard of the skill: `NOT x:Protocol`,
`NOT x:System`, and `NOT x.address IN [...]` with the zero and the dead
address until the graph writes the `System` kind. Shared infrastructure such
as a PoolManager, a router or a bridge, and the mint and burn addresses, link
millions of unrelated wallets, so a route through one connects nothing.

These two rules are the only trace norms; role labels such as victim,
suspect, or deposit are hypotheses for review, not automatic writes.

## Runtime Schema Capture

Before the first graph query against a network, read the live graph schema and
use the observed labels, relationship types, and property names in subsequent
queries. The `meta_schema` tool does it in one call, and
`cia network robinhood --schema` prints the same schema. It reads the catalog
statements of the graph (`CALL db.labels()`, `CALL db.relationshipTypes()`,
`CALL db.propertyKeys()` and `SHOW INDEXES`) and a sample of an address and of
each main link in one session when the network offers topology. Fields
come from a sample, so a rare field may be missing. Ethereum reads live.
Other networks cache the answer for 24 hours. Use the probes below only
when the [selected network](#choose-the-network) offers that layer.
`network` is the query's network on every node and relationship, never stored,
except on `:Chain`. Do not infer support for unadvertised networks from
internal database names or historical examples.

Useful schema probes:

```bash
cia mcp call graph_query_batch \
  network=robinhood \
  per_query_timeout_seconds=5 \
  'queries=[{"id":"address_sample","query":"USE topology MATCH (a:Address) RETURN a.address AS address, a.network AS network, a.labels AS labels, a.is_exchange AS is_exchange LIMIT 10"},{"id":"flow_sample","query":"USE topology MATCH (src:Address)-[flow:FLOWED_TO]->(dst:Address) RETURN src.address AS from_address, dst.address AS to_address, flow.amount_usd_sum AS amount_usd_sum, flow.tx_count AS tx_count LIMIT 10"},{"id":"linked_sample","query":"USE topology MATCH (a:Address)-[l:LINKED]-(b:Address) RETURN a.address AS address, b.address AS linked_address, b.network AS linked_network, l.basis AS basis, l.confidence AS confidence LIMIT 10"},{"id":"operated_by_sample","query":"USE topology MATCH (owner:Address)-[operation:OPERATED_BY]->(operator:Address {address: \"0x...\"}) RETURN owner.address AS owner_address, operation.tx_count AS tx_count, operation.amount_usd_sum AS amount_usd_sum LIMIT 10"},{"id":"node_metric_sample","query":"USE topology MATCH (a:Address) RETURN a.address AS address, a.tx_out_count AS tx_out_count LIMIT 10"}]'
```

Use endpoint-safe property projections like `a.address` and `flow.tx_count`
in probes. Metadata
functions such as `keys()`, `labels()`, and `type()` are not portable across
every Chain Insights Graph layer.
