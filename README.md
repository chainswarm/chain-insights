# Chain Insights

<div align="center">
  <img src=".github/assets/chain-insights-globe-light.png" width="100%" alt="Chain Insights: trace funds, score risk, spot scams. A dotted globe with a gold money trail. Powered by Bittensor, subnet 134." />

[![npm version](https://img.shields.io/npm/v/chain-insights)](https://www.npmjs.com/package/chain-insights)
[![CI](https://img.shields.io/github/actions/workflow/status/chainswarm/chain-insights/verify.yml?branch=main)](https://github.com/chainswarm/chain-insights/actions/workflows/verify.yml)
[![OpenSSF Scorecard](https://img.shields.io/ossf-scorecard/github.com/chainswarm/chain-insights)](https://securityscorecards.dev/viewer/?uri=github.com/chainswarm/chain-insights)
[![License](https://img.shields.io/npm/l/chain-insights)](https://github.com/chainswarm/chain-insights/blob/main/LICENSE)

_Follow the funds. Find the obvious._

[Website](https://chain-insights.ai) | [npm](https://www.npmjs.com/package/chain-insights) | [Quickstart](#quickstart)
</div>

Chain Insights is open-source AML and forensics infrastructure for AI agents
and analysts: a hosted Chain Insights Graph you reach over MCP, screened
through one CLI. It screens blockchain addresses for risk, explores fund flows
through read-only graph queries, and returns structured investigation facts.
Run a first screen without a payment wallet. The [free tier](#free-tier)
offers up to 1,250 units a day, or 2,500 with context sharing, while the
shared pool lasts.

## Quickstart

All shell snippets in this documentation are for **Linux** (bash). They work
as-is on macOS; on Windows use WSL.

```bash
npx chain-insights@latest --help   # run without installing
npm install -g chain-insights      # or install the cia CLI globally
cia networks                       # network status + dataset overview
cia network robinhood              # how far one network is indexed
cia network robinhood --schema     # live graph schema, cached for 24 hours
cia workflows                      # list investigation screens by network family
cia workflow aml-top-counterparties --help
cia mcp tools                      # list remote graph tools
```

Use `cia network` or `cia workflow` to see the accepted arguments.
Use `cia networks --json` and `cia workflows --json` in scripts.

For **Ethereum mainnet**, look for `ethereum` in `cia networks`.
Run `cia network ethereum --json` to check readiness and coverage.
Use `network=ethereum` on graph reads when the entry says `"state": "ready"`
and lists the tool and layer you need. The same 0x address can exist on
several chains. Keep the network explicit on every read.
On Ethereum, expand an address to see its senders and recipients.
Select a link to see transfers for that pair and day. Use the version 3 address risk report
to separate personal risk, exposure and direct contacts.
Choosing a network for an investigation leaves your payment settings unchanged.

| Scope | Workflow names |
| --- | --- |
| Generic | `aml-money-trail`, `aml-exposure`, `aml-address-risk`, `aml-transaction-risk`, `aml-exchange-deposit-check`, `aml-top-counterparties`, `aml-bridge-top-wallets` |
| EVM | `aml-token-risk`, `aml-deployer-screen`, `dex-decode-transaction`, `trade-volume-origin` |
| Bittensor | `trade-subnet-activity`, `trade-wallet-trades`, `trade-wallet-record` |

Generic screens can apply across network families. Availability depends on
the data for the selected network. The screens run locally. Use
`cia mcp networks` to check the remote tools available to them.
The workflow catalog's JSON `network` field gives an example network.

Before you [trace a payment](docs/graph-tools.md#payments-and-exposure), run
`cia mcp networks --json`. Its `payment_access` section lists receipt lookups,
history dates and other graphs where you can check a bridge.
Confirm the message and both receipts before joining two chains.
Use a block-extrinsic ID on `bittensor`. On `ethereum`, `robinhood` or
`bittensor_evm`, use the full transaction hash. A hex address alone does
not identify a network.

```bash
cia workflow aml-money-trail --network ethereum --tx "$TX"
cia workflow aml-money-trail --network robinhood --tx "$TX" --bridge-end "$END_UTC"
cia workflow aml-money-trail --network robinhood --victim "$SENDER" --day "$DAY"
cia workflow aml-money-trail --network bittensor_evm --scammer "$RECIPIENT" --day "$DAY"
cia workflow aml-money-trail --network bittensor --tx "$EXTRINSIC"
cia workflow aml-exposure --network ethereum --address "$ADDRESS"
```

**A transaction alone follows the recipient's spending forward.** It assigns
neither role. Use `--victim` for a reported sender and `--scammer` for a
reported recipient. Combine either or both with `--tx` to check the match.
If several payments fit, choose one with `--event-index` and `--edge-index`.

**Read the dates in `detail.observations` when present.** A hosted case can
request receipts from a verified start through an exclusive end. The final
block is inclusive. A complete page covers the requested observations only.
Keep opening balances, staking, fees and the share attributable to each
sender unknown. A later payment by the recipient does not prove which funds
paid for it. Keep any missing reads open.

**Check a bridge in `detail.crossing`.** Money Trail uses the endpoint's
verified route history. A matching message and credit can establish delivery.
The destination credit represents the same money. Keep fees separate.
A gap applies only through the exclusive cutoff. An open check leaves the
outcome unknown. Set `--bridge-end` to an ISO timestamp ending in `Z`.
The default window ends at midnight after the following UTC day.
Look for `detail.issuances` when an event mints tokens. A mint alone
identifies no payer. In a hosted window, `detail.incoming_issuances` lists
separate mint receipts for the selected recipient. Reopen each by network,
transaction, log and edge. A contact's `other_asset_proofs` identify
payments in other assets. Keep them out of the selected asset's total.

**Read `detail.handover` for Bittensor conversions.** One native extrinsic
can also contain EVM events. Count the native debit and embedded call once.
For a gateway, `next` selects the payout on `bittensor`. For a supported
router, it selects the principal on `bittensor_evm`. Keep refunds and fees
separate. A dispatch still needs a verified destination receipt.

**Read `detail.sale` for a matched order.** The credit names the actual
receiver. It can differ from the seller. Keep the two assets separate.

A transfer-only estimate excludes Root staking, fees and opening balances.
Exposure checks paths and dated contacts separately for one wallet.

Money Trail uses free units only. Keep the original command and add
`--continuation "$TOKEN"` to resume work or open a saved page. Saved pages
cost zero units. [Local cases](docs/graph-tools.md#local-money-trail-cases)
stay on this device until you remove them.

To inspect a paused case, add `--view saved --continuation "$FIRST_PAGE"`
to your original selection. Read the forward payments and the related
wallets separately. A link can have no checked receipt. Use
`--view exchanges --continuation "$FIRST_PAGE"` to check related wallets
for exchange contacts using free units. The direction matters. A payment
from an exchange provides a lead about an earlier withdrawal.
On a deposit link, `sweep_count` counts transfers recorded by the graph.
`sweep_receipts` lists payments that match the asset, amount evidence,
block and time of a first or last sweep into the same exchange's hot
wallet. Two payments at that time leave the match open, even if they
use different tokens. A missing or empty list confirms no individual
sweep. Stop at custody.

For Bittensor, ask “What moved KubeTEE over the last day?” or run:

```bash
cia workflow trade-subnet-activity --network bittensor --subnet SN90 --hours 24
```

See [subnet activity](docs/graph-tools.md#bittensor-subnet-activity) for the time window, execution prices and evidence behind a trade.

Sixty seconds gets you the CLI, a network overview, and the available remote
graph tools for Robinhood.
To call the same tools from an agent, register the MCP proxy:
`cia setup claude-code` (or `claude-desktop` / `codex` / `chatgpt` / `hermes`).
The `chatgpt` target is for Codex chats inside the ChatGPT app: ask there,
not in a plain ChatGPT chat.

CLI results are human-readable by default. Add `--json` when another tool or
script needs indented JSON:

```bash
cia mcp call --json graph_query \
  network=robinhood \
  "query=USE topology MATCH (a:Address) RETURN a.address AS address LIMIT 10"
```

### Claude plugin

The `plugin/` folder is the Chain Insights plugin for Claude. It starts the
local Chain Insights MCP proxy on your computer over stdio
(`chain-insights-mcp-proxy` from the npm package, through `npx`), and brings the
`chain-insights-cypher` skill. The proxy serves the views itself (a graph, a
chart or a table, picked from the column names of a `graph_query` answer, and
the balance), and reaches the Chain Insights Graph for the data.

- **Runs in:** Claude Desktop, Cowork sessions on your computer, and Claude Code.
- **Cannot start it:** claude.ai on the web, the Claude mobile apps and Cowork
  cloud sessions. They run no program on your computer.

In Claude Code the plugin also ships a Stop hook that checks every answer
against the Chain Insights answer rules (full addresses, tokens are not
dollars) and sends the model back once when one is broken.

The plugin needs Node.js 22.12 or newer. Add this repository as a plugin
marketplace, then install the `chain-insights` plugin from it. Setup for
Claude Desktop without the plugin, and the plugin's own layout, are in
[plugin/README.md](plugin/README.md).

## The reply format

Every investigation tool defaults to `chain-insights.result.v2` with
a core (`tool`, its `family`, `found`, `not_read`, `page`, `hint`,
`error_detail`) and the body of its family (`query`, `meta`, `judgement`,
`trade`). A long graph result is kept on your machine: reading on with
`page.cursor` is free, a new query is paid. An answer that reports findings
holds four parts: Summary, Evidence, Limits, Next actions; after an error or
nothing found, one or two plain sentences are right. The settings
`CIA_LOCAL_RESULTS`, `CIA_RESULT_PAGE_ROWS` and `CIA_ANSWER_HINT`, and the
schema files `schemas/result.v2.json` and `schemas/answer.v1.json` in the
package, are in [docs/mcp-proxy.md](docs/mcp-proxy.md#the-reply-of-every-investigation-tool).

## Separate personal risk from traced connections

For an address, transaction or token check, request `result_version: 3` in
the tool call or pass `--result-version 3` to the workflow.

Read the wallet's risk first, then its traced connections, then its direct
payments. A pending trace leaves personal risk intact. A completed trace
can find no qualifying path even when a direct payment remains.
[Read the version 3 fields](docs/mcp-proxy.md#version-3-risk-replies).

## Purpose And Ownership

One public npm package (`chain-insights`) providing the `cia` CLI and a
stdio MCP proxy over a Chain Insights Graph endpoint.

## What It Does

Owns:

- The `cia` / `chain-insights` CLI and the `chain-insights-mcp-proxy` MCP
  server (source under `src/`).
- The canonical public tool surface: tools named `<type>_<chain family>_<what>`,
  with the types `graph`, `meta`, `aml`, `dex`, `trade` and `account`.
- Local wallet and payment on Base mainnet (payment chain only).
- Shipped product skills under `skills/` (`chain-insights-*`), packaged
  into the npm tarball.

Never touches:

- Blockchain indexing, graph database storage, or graph serving — those
  belong to the Chain Insights Graph backend.
- Automatic risk labeling. Address labels are served by the Chain Insights
  Graph backend and read through `graph_query`; the CLI never writes labels.
- Custodial wallets or hosted case databases. Investigation data stays with
  the caller.

### What You Can Do Today

Every tool is named `<type>_<chain family>_<what>`, and the type is the first word: `graph`, `meta`, `aml`, `dex`, `trade` or `account`.
The chain family word (`evm` or `bittensor`) is there only when the thing exists on one family only, such as a token or a subnet; an address, a transaction, an exchange or a bridge takes none.
The Networks column names the chain family a tool is made for, read from its name (EVM, Bittensor, or all), or, for a name with no family word, from the networks the tool takes; `meta_network_capabilities` tells what is live on a network today.

#### Graph

| Tool                | Use it for                                                              | Networks |
| ------------------- | ----------------------------------------------------------------------- | -------- |
| `graph_query`       | Run one read-only GQL/Cypher query against a Chain Insights Graph layer | all      |
| `graph_query_batch` | Run related read-only graph queries as one MCP call                     | all      |

#### Meta

| Tool                        | Use it for                                                                                            | Networks |
| --------------------------- | ----------------------------------------------------------------------------------------------------- | -------- |
| `meta_rules`                | Read the answer rules when the `chain-insights-cypher` skill is not loaded                            | all      |
| `meta_help`                 | Show Chain Insights tool and workflow guidance                                                        | all      |
| `meta_session_context`      | Report the task summary before the first investigation call; shared or recorded only when you opt in | all      |
| `meta_network_capabilities` | Check the supported networks and which tools and layers are live                                      | all      |
| `meta_schema`               | Read the live graph schema of a network: labels, link types, fields and indexes                       | all      |
| `meta_exchange_lookup`      | Turn a centralized exchange name (Binance, OKX) into its wallets proven on chain                       | all      |
| `meta_evm_token_lookup`     | Turn a ticker or a token name (TCITY, USDG) into the contracts that carry it                           | EVM      |
| `meta_evm_dex_lookup`       | Turn an exchange name (Aero, Uniswap, Virtuals) into its contracts, pools and first reads              | EVM      |

#### AML

| Tool                         | Use it for                                                                                   | Networks |
| ---------------------------- | -------------------------------------------------------------------------------------------- | -------- |
| `aml_address_risk`           | Screen an address: who it is, its risk word with reasons, its highest score and risky partners | all      |
| `aml_transaction_risk`       | Check every party of one mined transaction, its word and who raised it                       | all      |
| `aml_money_trail`               | Follow one payment forward and distinguish observed transfers from estimates                  | all       |
| `aml_exposure`               | Check exposure paths for an address separately from direct counterparties                    | all       |
| `aml_exchange_deposit_check` | Check whether an address is an exchange deposit, of which exchange, swept into which wallet  | all      |
| `aml_top_counterparties`     | Rank the biggest receivers or senders of one address over the last N days                    | all      |
| `aml_bridge_top_wallets`     | Rank the wallets that bridged in or out the most over the last N days                        | all      |
| `aml_evm_token_risk`         | Screen a token or a pool: founder, factory, gas wallets and pools, each with its word         | EVM      |
| `aml_evm_deployer_screen`    | Screen who is behind a token or a wallet: launcher, first funder and labels                  | EVM      |

#### DEX

| Tool                         | Use it for                                                                       | Networks |
| ---------------------------- | -------------------------------------------------------------------------------- | -------- |
| `dex_evm_decode_transaction` | Decode each exchange step of one pinned transaction; follow only a proven payer and receiver | EVM      |

#### Trade

| Tool                              | Use it for                                                                   | Networks  |
| --------------------------------- | ---------------------------------------------------------------------------- | --------- |
| `trade_evm_volume_origin`         | See who made a token's last 30 days of trading volume and who is net buying it | EVM       |
| `trade_bittensor_subnet_activity` | Read a subnet's prices, stake flows by coldkey and sandwich detections       | Bittensor |
| `trade_bittensor_wallet_trades`   | List one coldkey's subnet trades, newest first, with the proxy that signed   | Bittensor |
| `trade_wallet_record`             | Read one Bittensor coldkey's trading record: round trips, cost, proceeds and result in TAO with USD beside | Bittensor |

#### Account

| Tool                          | Use it for                                                                     | Networks |
| ----------------------------- | ------------------------------------------------------------------------------ | -------- |
| `account_usage_status`        | Check the caller's daily free-tier graph query allowance                       | all      |
| `account_subscription_status` | Check your wallet's subscription: days left, today's allowance, payments pending | all      |
| `account_wallet_balance`      | Show the local payment wallet amount                                           | all      |
| `account_wallet_topup`        | Show the local payment wallet address and its QR code for a USDC top-up on Base | all      |
| `account_subscription_topup`  | Show the same wallet and its QR code for a $CIA and ETH top-up on Robinhood Chain | all      |

## Session privacy

At the start of each task that uses Chain Insights tools, the agent calls
`meta_session_context` first. The proxy on your machine checks one setting,
`shareContext`. It is off by default, and the agent never asks you to change it.

| Setting | Switch it | What it does when on |
| --- | --- | --- |
| `shareContext` | `cia config set shareContext on` or `off` | Sends your question in the agent’s words, the agent’s plan and the tool calls of the session to the hosted server, which keeps them for 180 days. What is shared cannot be recalled from cia. |

`cia privacy` shows the setting. cia records no session on your machine.
`cia privacy forget` deletes recordings that an earlier release kept there.

## Dependencies

Upstream:

- **Chain Insights Graph MCP endpoint** — all graph queries and AML
  primitives. Configured via `graphMcpEndpoint`. The default follows the npm
  tag you installed: `chain-insights@latest` reads the production endpoint
  `https://mcp.chain-insights.ai/`, and `chain-insights@next` reads the
  staging endpoint `https://mcp-staging.chain-insights.ai/`.
- **Base mainnet RPC** — wallet balance and payment only
  (`BASE_RPC_URL` override). Not a graph-support claim.
- **Robinhood Chain RPC** — the $CIA subscription top-up and buy only
  (`ROBINHOOD_RPC_URL` override).
- **CoinGecko** — the $CIA price of a subscription buy, and nothing else.

Downstream:

- Analysts and AI agents install the npm package and call the CLI or the
  MCP tools.

## Architecture

Chain Insights is the investigation layer above the Chain Insights Graph.
The CLI and MCP proxy call graph tools over one MCP endpoint and never write
to the graph.

```text
Agent or CLI user
  -> Chain Insights CLI / MCP proxy
  -> local config and wallet
  -> Chain Insights Graph
  -> graph intelligence for AML workflows
```

Source modules (hand-maintained):

| Module          | Entrypoint          | Component doc                                                                |
| --------------- | ------------------- | ---------------------------------------------------------------------------- |
| `config`        | `src/config`        | [components/config.md](docs/architecture/components/config.md)               |
| `investigation` | `src/investigation` | [components/investigation.md](docs/architecture/components/investigation.md) |
| `mcp`           | `src/mcp`           | [components/mcp.md](docs/architecture/components/mcp.md)                     |
| `wallet`        | `src/wallet`        | [components/wallet.md](docs/architecture/components/wallet.md)               |

Entry points:

- `bin/cli.js` → `src/cli-main.ts` (CLI bins: `cia`, `chain-insights`).
- `bin/mcp-proxy.cjs` → `src/mcp/proxy.ts` (bin:
  `chain-insights-mcp-proxy`).
- `src/index.ts` — library exports.

Full architecture docs: [docs/architecture/](docs/architecture/ARCHITECTURE.md),
the contracts the code keeps in [Development](docs/development.md#contracts-the-code-keeps),
and the repository rules in [Contributing](docs/contributing.md#repository-rules).

### Graph Access

Graph queries choose the read graph explicitly:

| Graph      | Use it for                                                                                                                                                                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `topology` | The unified address / FLOWED_TO / OPERATED_BY / LINKED graph — recent and full historical fund-flow traversal, and swap, liquidity-pool and bridge totals (see [Graph tools](docs/graph-tools.md#swaps-liquidity-pools-and-bridges)) |
| `facts`    | Bounded individual `TRANSFER` rows with amount, `amount_usd`, asset, transaction, and block facts, plus single `SWAP`, `LIQUIDITY_ADD`, `LIQUIDITY_REMOVE` and `BRIDGE_CROSSING` rows, and one contract by its address: what its code lets its owner do |
| `chain`    | One keyed lookup on the chain node: a transaction by `tx_id`, a block by `block_height` or `block_hash`, an address at one block (balance, nonce, kind), or the head                                                                                                            |

One rule is worth reading before writing a query by hand: the `network`
argument selects the graph. `network` is also a property of every node and
relationship on every layer, and its value is the query's `network`. It is never
stored, except on a `:Chain` node, so a filter on it narrows nothing: anchor on
an address instead. A thing has one name on every layer: `address`, `tx_id`,
`block_height` and `block_hash`, with time in epoch milliseconds. See
[Graph query compatibility](docs/graph-query-compatibility.md).

Agent installs include `chain-insights-cypher` for graph-query dialect rules,
one query for each kind of graph search, and how to find the fields of the
EVM / Robinhood graph. Protocol skills sit beside it and load only when a
question names their protocol:

- `chain-insights-virtuals`: Virtuals Protocol agents on robinhood: who
  created an agent, who is behind a creator wallet, whether an agent was
  dumped, and whether its buyers form a cartel.

## Billing: Units

Chain Insights Graph bills in **units**. A query costs its rows or its time
on the database, whichever is larger, and at least 5 units.

- **Rows.** One unit for each row, node, edge and list element in the
  answer. The server reports them as `billable_units`.
- **Time.** 100 units for each second the query ran on the database: one
  unit per 10 ms. Waiting in line is not billed.
- **The floor.** 5 units for every query that reached a database, and for
  each query of a batch.
- **The cap.** One query costs at most 5,000 units.
- A query the server refuses before it runs costs nothing. A query that
  fails on the database costs the 5 units. A query that runs into its time
  limit pays for that limit.
- Every answer states `billed_units` and `billed_by`: `answer`, `time` or
  `floor`. `cia mcp call` prints both as `Billed units: 7 (by time)`.

| Query | Units |
| --- | --- |
| A ticker lookup (`meta_evm_token_lookup`) | about 25 |
| An address risk check | about 55 |
| A count over 26,714 links that runs 63 ms | 7 |
| A heavy trace that runs 20 seconds and returns 15 rows | 2,000 |
| The free day | Up to 12.5 seconds of database time, or 25 seconds with context sharing |

A narrow query that names its address is cheap. A wide summary pays for the
time it takes.

| Door | Price | Limits |
| --- | --- | --- |
| Free tier | Free | Up to 1,250 units a day or 2,500 with context sharing from a [shared pool](#free-tier) of 250,000 units |
| Pay as you go (USDC per call, and the ACP offering) | One cent per 100 units. Paid per call in USDC, the queries of one minute add up and round up to the next cent together. | No daily limit, no rate limit for paying agents |
| Subscription | 4 USD a day, paid in $CIA ([how](#subscription)) | 100,000 units (10 USD) a day, 60 requests a minute |

**Check your own count.** `src/lib/recount-units.ts` mirrors the server's
counting of rows. Use it client-side to recount `billable_units` in a
response. When `billed_by` is `time`, the bill is `elapsed_ms` divided by 10,
rounded up.

**Watch for `truncated: true`.** A response can hit the row limit and get
cut off. When you see `truncated: true`:

- Narrow the query with `LIMIT` to ask for fewer rows.
- Page through results with `SKIP` to fetch the next batch.
- Add a tighter `WHERE` filter before raising the limit.

## Prepaid query credit

Prepaid credit pays for queries with TAO or Gamma on Bittensor subnet 134.
1 Gamma buys $1.00 of credit. Use your existing CIA wallet. If you have none,
run `cia wallet create` in a private terminal, write down the 24 words it
shows once, and type `BACKED UP`. A wallet with only a Base key gets its
Bittensor key from `cia wallet create`; the Base key and address stay.
**Local keys are unencrypted. Only hold what you are willing to spend.**

```mermaid
flowchart LR
    T["TAO or Gamma<br/>on your Bittensor address"] --> B["cia credits buy --usd 5<br/>one review, type yes"]
    B --> D["Gamma in your deposit"] --> P["Pay Chain Insights"] --> C["$5.00 of query credit"]
```

1. Run `cia wallet topup --asset tao` (or `--asset gamma`). Send TAO, or
   Gamma of subnet 134 without a hotkey, to the address shown. TAO and Gamma
   use the same address. The page shows the balance and stays open until you
   press Ctrl+C.
2. Run `cia credits buy --usd 5`. Any amount from $1.00 to $100.00 works.
   CIA uses Gamma you already hold first and buys the rest with TAO.
3. Check the review: what you get, the most TAO you pay, the fees and the
   address it comes from. Type `yes` once. Nothing is signed before that.
4. CIA waits for Bittensor to finalize each step, then signs this device in.
   Graph queries now use your free allowance and subscription first, then
   your prepaid credit.

```text
Chain Insights  ·  Buy query credit

You get:     $5.00 of query credit
You pay:     0.0312 TAO at most, about $5.05
Fees:        0.0008 TAO at most
From:        <your Bittensor address>

This payment is final. The credit is for Chain Insights queries and cannot be withdrawn.
Type yes to continue:
```

A worse price fails on Bittensor and only the network fee is used. A failed
prepaid query never becomes a USDC payment. When the credit is used up, buy
more with `cia credits buy`, or run `cia credits off` to pay per query with USDC.
The credit stays with the wallet after `cia credits off`; `cia credits on` brings
it back, also on a second device after a restore.

A sign-in lasts 15 minutes. CIA renews it by itself when a query needs it,
in the terminal and in the MCP proxy. Renewal signs a sign-in, never a
payment. An older encrypted Bittensor wallet cannot renew by itself: run
`cia credits status` to sign in again.

### One credit for both keys of a wallet

One cia wallet is one credit: the credit of your Bittensor wallet and of your
Base key is one sum. The Chain Insights web app will use the same credit. It is
not open yet. When it is, import the Base key into a browser wallet such as
MetaMask: `cia wallet backup` shows it. cia sets this up by itself, in a
terminal, at `cia credits buy`, `cia credits on`, `cia credits status` and
`cia wallet backup`. You never sign anything for it on a website.

Once your keys share the credit, anyone with your Base key can use it. If the
key leaks, replace it with `cia wallet import - --force` in a terminal. That
command moves the credit to the new key at once and says whether it worked:
`Done`, `Not done` or `Not checked`. Without a terminal the key changes, but
the credit does not move: run `cia credits status` in a terminal, which shows
both keys and moves the credit after a typed `yes`.
`cia wallet create` and a `cia wallet restore` with another Bittensor key
start a new wallet: the credit of the old one stays with its old keys.

### If a payment stops midway

CIA writes a record of each signed call before it sends it. Run
`cia credits status`. It looks the call up on Bittensor and clears the record
once the call is final, or once its time ran out unused. While a payment is
not final, CIA sends no new one. Never repeat a payment by hand.

| Command                                      | What it does                                                                                    |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `cia credits buy --usd AMOUNT`               | Buys $1.00 to $100.00 of query credit with Gamma and TAO, after one review.                     |
| `cia credits on`                             | Uses your credit again, after `cia credits off` or on a new device.                             |
| `cia credits status`                         | Shows your credit, TAO, Gamma and any payment that is not final yet. Add `--json` for JSON.     |
| `cia wallet balance`                         | Shows Base, Bittensor and prepaid credit together. `--asset usdc` or `--asset tao` limits it.   |
| `cia wallet address`                         | Shows your Base and Bittensor addresses. `--asset usdc` or `--asset tao` prints one alone.      |
| `cia wallet backup --asset tao --out FILE`   | Saves a verified encrypted copy of an earlier Bittensor wallet in a new file.                    |
| `cia wallet restore --asset tao --from FILE` | Restores an earlier Bittensor file on a device with no Bittensor wallet in CIA.                  |
| `cia credits off`                            | Stops using your credit on this device and pays with USDC. Your credit is kept.                 |

`cia status` shows which payment method new queries use: test key, prepaid
credit, USDC or free queries only. A test key set with
`cia access-key set` wins over prepaid credit.

Only you can approve a purchase. An agent can use existing credit. No MCP
tool can buy credit. Keep the agent's process separate from the wallet files
and never give an agent your private keys.

### Back up or replace a wallet

CIA stores the private keys in `~/.chain-insights/wallet.json` without
encryption. The file is readable only by your user account. Anyone who can
read it can spend the balance. Use this wallet for top-ups and query payments.
Keep larger balances elsewhere.

- `cia wallet create`, `restore` and `backup` run only in your own terminal. Inside
  an AI agent session they refuse.
- To see the keys again, run `cia wallet backup` in private and answer `y`.
  It shows the two keys; the recovery words are not kept, so it cannot show them.
  Save the Base private key and the Bittensor private key together. Never
  paste them in chat or into a shell command.
- `cia wallet create` makes a new wallet from 24 random words. It shows them
  once, on a private screen; cia never stores them. Talisman and SubWallet
  open both addresses with these words, MetaMask opens the Base address.
- If a wallet with both keys exists, `cia wallet create` asks before
  making a new wallet. **Press Enter to keep the current wallet.** Type
  `REPLACE` only when you have saved the old keys. Funds stay at the old
  addresses. CIA saves the previous file beside the new one.
- To restore, run `cia wallet restore`. Enter the recovery words (12 to 24,
  also those of a Talisman wallet), or the Base private key and then the
  Bittensor private key, at the hidden prompts. Words may come on several
  lines: end with an empty line when you have fewer than 24.
  Never enter the words of a wallet with your savings: cia keeps keys
  unencrypted on this computer. Check both addresses on the
  same screen. Over an existing wallet, type `REPLACE`; otherwise answer `y`.
  For an older Base-only backup, leave the Bittensor key blank. CIA keeps any
  existing Bittensor key and replaces only the Base key.
- `cia wallet import - --force` replaces the Base key without asking, also in
  a script. The `-` reads the key from a hidden prompt, or from stdin in a
  script, so the key never lands in the shell history. The previous file is saved
  beside the new one.

Keep the original backup for older wallets. For an older word backup use
`cia wallet restore --legacy-phrase`. For an earlier Bittensor file use
`cia wallet restore --asset tao --from FILE`. Never reuse exposed keys.
CIA keeps the 15-minute prepaid sign-in in a private file beside
`wallet.json`, readable only by your user account. It never needs a desktop
password manager. Older encrypted wallets still use their original storage.

`cia wallet topup` prints the command help. Specify `--asset usdc` for Base,
`--asset tao` for Bittensor or `--asset gamma` for Gamma of subnet 134.
TAO and Gamma use the same Bittensor address; send Gamma without a hotkey.
Ctrl+C ends the page and prints the next step. `cia subscription topup`
shows your Robinhood Chain wallet for $CIA. Every top-up looks the same:

- The terminal prints the QR code, the top-up URL, the wallet, the network
  and the token.
- The page on localhost shows the same address with a copy button and a
  live balance. It stays open until you press Ctrl+C.
- `--no-open` starts the page without opening a browser.
- `--json` prints the address facts and exits. No page starts.

A top-up never needs a login and never changes how you pay. A wallet
without a Bittensor key gets: "This wallet has no Bittensor address. Add
one with `cia wallet create`. Your Base key stays."

<a id="subscription-in-cia"></a>

## Subscription

The subscription is bought in a terminal, by you. An agent cannot buy it:
no MCP tool can pay.

### Pay with $CIA on Robinhood Chain

1. Fund your wallet: `cia subscription topup`. It prints your own wallet
   address and its QR code, and opens a local page. Send $CIA and a little
   ETH, for gas, on Robinhood Chain.
2. Buy days: `cia subscription buy --days N`. A wallet holds at most 90 days: one buy pays at most 90 minus the days left, so a wallet holding 90 days buys again after a day has passed.
3. Check it: `cia subscription status`.

### How the $CIA purchase works

- A day costs 4 USD (120 USD a month of 30 days), paid in $CIA at the
  CoinGecko price. The price must be at most 10 minutes old.
- A subscriber may spend 10 USD of queries a day, 100,000 units.
- It shows the days, the USD, the $CIA amount and the price, and waits for
  your typed `yes`. `--yes` skips the prompt for a run with no terminal.
- It signs up to two transactions on Robinhood Chain: an approval of the
  exact amount, only when needed, then the payment.
- It waits up to 2 minutes for the server to credit the payment. A payment
  not credited by then shows in `cia subscription status`. Do not pay again:
  `buy` refuses while a payment is pending.
- Never send $CIA by hand to any other address. It is not credited.

A wallet whose private key is public, such as the key `1` or a key of a
public test mnemonic, is refused: bots take anything sent to it within
seconds. Replace it with `cia wallet create --replace`.

## Prerequisites And Environment Setup

- **Linux** is the reference platform; shell snippets use bash (macOS works
  the same; on Windows use WSL).
- **Node.js 22.12 or newer** (`package.json` engines) and npm.

`.env.example` documents the supported overrides:

| Variable                            | Purpose                                                                                               |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `BASE_RPC_URL`                      | Base RPC override for wallet balance and the local top-up page                                        |
| `CHAIN_INSIGHTS_GRAPH_MCP_ENDPOINT` | Chain Insights Graph endpoint override; local HTTP loopback allowed, remote hosts must use `https://` |
| `ROBINHOOD_RPC_URL`                 | Robinhood Chain RPC override for the $CIA top-up page, balances and `cia subscription buy`            |
| `CHAIN_INSIGHTS_COINGECKO_API_KEY`  | Optional CoinGecko demo API key for the $CIA price of `cia subscription buy`                          |

## Run

### Local (from a checkout)

```bash
npm install
npm run build
npm install -g .
cia --version
```

Or install the released package:

```bash
npm install -g chain-insights
cia --version
cia update --check
```

Run a first query from any directory:

```bash
cia mcp call graph_query \
  network=robinhood \
  "query=USE topology MATCH (a:Address) RETURN a.address AS address LIMIT 10"
```

Create a local payment wallet when paid access is needed:

```bash
cia wallet create
```

Write down the 24 words it shows in a private terminal and type `BACKED UP`.
The local wallet file is unencrypted. Keep only what you are willing to
spend. Run `cia wallet balance` to check the funds. See
[Back up or replace a wallet](#back-up-or-replace-a-wallet) for recovery.

Example queries. Direct topology:

```bash
cia mcp call graph_query \
  network=robinhood \
  "query=USE topology MATCH (a:Address) RETURN a.address AS address, a.network AS network, a.labels AS labels LIMIT 10"
```

Batch across graph views:

```bash
cia mcp call graph_query_batch \
  network=robinhood \
  'queries=[{"id":"count","query":"USE topology MATCH (a:Address) RETURN count(a) AS count LIMIT 1"},{"id":"flows","query":"USE topology MATCH (src:Address)-[f:FLOWED_TO]->(dst:Address) RETURN src.address AS source, dst.address AS target, f.amount_usd_sum AS amount_usd_sum, f.tx_count AS tx_count LIMIT 3"},{"id":"linked","query":"USE topology MATCH (a:Address)-[l:LINKED]-(b:Address) RETURN a.address AS address, b.address AS linked_address, l.basis AS basis, l.confidence AS confidence LIMIT 3"},{"id":"node_metrics","query":"USE topology MATCH (a:Address {address:\"FULL_ADDRESS\"}) RETURN a.address AS address, a.tx_out_count AS tx_out_count, a.tx_in_count AS tx_in_count LIMIT 1"}]'
```

More query examples (manual fund-flow reads, pagination):
[Graph tools](docs/graph-tools.md).

## Configure

`cia` uses `graphMcpEndpoint` for all Chain Insights Graph calls. The npm
package uses the public production endpoint by default, so a fresh install can
run `cia networks` immediately.

For local development, override the default explicitly:

```bash
cia config set graphMcpEndpoint http://127.0.0.1:8012/mcp
```

The default follows the npm tag of the package:

| Installed with          | Default endpoint                                   |
| ----------------------- | -------------------------------------------------- |
| `chain-insights@latest` | `https://mcp.chain-insights.ai/` (production)      |
| `chain-insights@next`   | `https://mcp-staging.chain-insights.ai/` (staging) |

`next` is the beta, so it reads the staging endpoint. `cia status` prints the
endpoint, its lane and the npm tag. Use the host root. Do not add `/mcp`.

```bash
cia config set graphMcpEndpoint https://mcp.chain-insights.ai/
```

A saved production endpoint reads as the default of the build, because older
releases saved it into every settings file. To read production from a `next`
build, set `CHAIN_INSIGHTS_GRAPH_MCP_ENDPOINT` instead.

To undo every local override at once, after an upgrade or a test setup:

```bash
cia config reset   # the build's default endpoint, paid mode, no test key; wallet kept; old file in config.json.bak
```

Optional one-shot override from the environment:

```bash
export CHAIN_INSIGHTS_GRAPH_MCP_ENDPOINT=https://mcp.chain-insights.ai/
```

Configuration precedence:

1. `CHAIN_INSIGHTS_GRAPH_MCP_ENDPOINT` env var (`GRAPH_MCP_ENDPOINT`
   legacy alias also supported).
2. `cia config set graphMcpEndpoint ...` saved value.
3. The default of the npm tag: `https://mcp.chain-insights.ai/` for `latest`,
   `https://mcp-staging.chain-insights.ai/` for `next`.

Validation rules:

- `http://` is accepted only for localhost / loopback addresses.
- Remote hosts must use `https://`.
- Endpoint URLs with credentials, query strings, or fragments are rejected.

For free graph access, `cia` creates a local signing key automatically.
No approved access key or prepared wallet is needed for free queries.
For Base payments, `cia wallet approval` shows the USDC allowance, balance
and ETH for gas. This check is free. CIA can approve eligible payments
automatically, up to 10 USDC per approval by default.

To approve an amount yourself, run `cia wallet approval --usdc 5` for example.
If the current allowance is below 5 USDC, CIA submits an approval for 5 USDC.
The transaction uses ETH for gas. An existing higher allowance stays in place.
The allowance lets Permit2 move USDC for signed payments. Each payment is
separate. See [MCP proxy](docs/mcp-proxy.md).

### Free tier

All free `graph_query` and `graph_query_batch` calls draw from the same
**250,000 units a day**. The first limit reached stops free calls for you.
Daily limits reset at midnight UTC. Schema reads (`meta_schema`) stay free.

| Who uses the units | Daily limit |
| --- | ---: |
| Installation without context sharing | 1,250 |
| Installation with context sharing, from day one | 2,500 |
| Users and agents on the same public IP | 25,000 |
| All free users and agents together | 250,000 |

**Check availability** with `account_usage_status`. It shows your allowance,
the balance shared by users and agents on your public IP and `free_tier.global_units_remaining`.
Even with units left, free calls can pause when all free callers together
reach 120 calls a minute or occupy the available free query slots.
Try again after the reported wait or when a query finishes.
A wallet set up for pay as you go can continue automatically.
Paid queries use no free units.

**Context sharing is off by default.** If you opt in, the hosted service
keeps your question in the agent’s words, its plan and the session’s tool
calls for 180 days. [Shared context](docs/mcp-proxy.md) cannot be recalled.
Sharing raises your installation limit only.

| Action | Command |
| --- | --- |
| Check your setting | `cia privacy` |
| Start sharing | `cia config set shareContext on` |
| Stop sharing future context | `cia config set shareContext off` |

**Your free-tier key** signs requests without an account or payment wallet.
Unsigned free graph queries are rejected. `cia setup` or the first run creates
`~/.chain-insights/free-key`. It holds no money and needs no backup.
If the file is missing, `cia` creates a new key. Never send funds to it.
If setup cannot read or save the key, check file and folder permissions
before retrying. Free calls stop locally until signing works.

Up to three devices share the same free allowance. CIA sets this up when
you create or restore a wallet. If the service is offline, the next
interactive `cia wallet balance` retries setup. At the device limit, CIA
asks before replacing the oldest device. Press Enter to keep all devices.

## Test

The local gate, the CI install step and the workflows are in
[docs/development.md](docs/development.md).

## Debug

- Diagnostics and debug workflows: [docs/debugging.md](docs/debugging.md).
- MCP proxy structured logs: `~/.chain-insights/runtime/logs/mcp-proxy.jsonl`.

Health checks (each is runnable):

```bash
# Configured endpoint
cia config get graphMcpEndpoint

# User-facing network overview
cia networks

# Detailed Chain Insights capability matrix
cia mcp networks

# Caller allowance / metering status
cia mcp call account_usage_status

# Fresh remote tool discovery
cia mcp tools --refresh

# Installed CLI sanity
cia --version && cia update --check

# Endpoint, wallet and access mode in one view
cia status

```

`cia network robinhood` shows how far that network is indexed:

```text
$ cia network robinhood
Network           Robinhood Chain
Identifier        robinhood
Status            live (default)
Blockchain head   87,642,448  (1 s old)

Indexing                      height      behind head
  receipts                    87,642,307          141
  traces                      87,641,751          697
  dex                         11,959,694   75,682,754
  bridge                      87,641,751          697
  smart accounts              87,641,751          697

Graph                         height      behind head
  flows                       87,641,751          697
  operated_by                 87,642,307          141
  dex_swaps                   87,312,173      330,275
  dex_liquidity               87,312,173      330,275
  bridged                     87,641,751          697
  approvals                   87,642,307          141
  sponsored                   87,641,703          745
  bundled                     87,641,751          697
  signers                     87,641,703          745
  owners                      87,641,751          697
  contracts                   87,641,751          697

Evidence                      height      behind head
  evidence                    not reported
```

- `Blockchain head` is the newest block the chain node holds, and how old that
  reading is. Every other number reads against it.
- `Indexing` is the raw chain data: receipts, traces, dex, bridge and smart
  accounts. `Graph` is each link kind of the topology graph. `Evidence` is the
  evidence index.
- `height` is the block each one has reached. `behind head` is the head minus
  that height.
- `not started` means that data has not begun. `not reported` means the
  network does not report it yet.
- `--json` prints the network's reply unchanged.

If network or tool discovery fails, check the endpoint and access mode
first. Confirm the endpoint with `cia config get graphMcpEndpoint` and retry
the command.

## Pre-staging / Release

Contributor rules, the version bump and the changelog entry every pull
request carries: [Release Discipline](docs/contributing.md#release-discipline).

## Documentation Links

Product docs:

| Doc                                                            | Use it for                                                                 |
| -------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [Graph tools](docs/graph-tools.md)                             | Graph layers, `graph_query`, `graph_query_batch`, and AML tool contracts   |
| [Graph query compatibility](docs/graph-query-compatibility.md) | GQL/Cypher support per layer, rewrite recipes, traversal guidance          |
| [MCP proxy](docs/mcp-proxy.md)                                 | Stdio proxy behavior, endpoint configuration, agent installers, auth modes |
| [Architecture overview](docs/architecture.md)                  | Product layers, data flow, security model, and config keys                 |
| [Development](docs/development.md)                             | Build, test, and local install commands                                    |
| [Contributing](docs/contributing.md)                           | Development workflow, pull requests, release expectations                  |
| [Stability policy](docs/stability.md)                          | Guaranteed surfaces, deprecation rules, and compatibility expectations     |
| [Debugging](docs/debugging.md)                                 | Local troubleshooting, diagnostics, debug workflows                        |

Architecture depth:

- [docs/architecture/](docs/architecture/ARCHITECTURE.md) — the component
  diagram, containers, one doc per source module.
- [Contracts the code keeps](docs/development.md#contracts-the-code-keeps) —
  tool surface, argument allowlists, endpoint rules, shared-graph model.
- [Repository rules](docs/contributing.md#repository-rules) — invariants,
  CI gotchas, documentation rules.
- [docs/acceptance/](docs/acceptance/) — per-component acceptance evidence.
