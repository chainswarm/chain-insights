# MCP Proxy

The Chain Insights stdio proxy lets AI agents consume Chain Insights tools as
an MCP server. It connects to the configured Chain Insights Graph endpoint and
adds local wallet behavior.

For a Bittensor subnet, use the local tool `trade_bittensor_subnet_activity`. It
resolves the active registration, then batches the owner and available
event reads. Hosts that load skills can use `chain-insights-subnet`.
See [subnet activity](graph-tools.md#bittensor-subnet-activity).

## Basic Configuration

Use this MCP server configuration:

```json
{
  "mcpServers": {
    "chain-insights": {
      "command": "chain-insights-mcp-proxy"
    }
  }
}
```

The proxy reads the same local Chain Insights config as the CLI.

## Chain Insights Graph Endpoint Configuration

The endpoint lives in Chain Insights config, not in the MCP client registration.
The default follows the npm tag of the package: `chain-insights@latest`
reads production, `https://mcp.chain-insights.ai/`, and `chain-insights@next`
reads staging, `https://mcp-staging.chain-insights.ai/` (host root, no `/mcp`
path). The publish workflow writes the tag into the package as
`channel.json` at its root; a build with no such file reads production. The proxy
prints the endpoint, its lane and the tag on stderr when it starts. A fresh install
can use `cia networks` without endpoint setup. MCP client JSON does not carry
the endpoint; use Chain Insights config for the default or an override.

Set local development:

```bash
cia config set graphMcpEndpoint http://127.0.0.1:8012/mcp
```

Set public production:

```bash
cia config set graphMcpEndpoint https://mcp.chain-insights.ai/
```

A saved production endpoint reads as the default of the build, because older
releases saved it into every settings file, so a `next` build still reads
staging. Use `CHAIN_INSIGHTS_GRAPH_MCP_ENDPOINT` to read production from a
`next` build. The default is never saved into the settings file.

Use a one-shot environment override:

```bash
export CHAIN_INSIGHTS_GRAPH_MCP_ENDPOINT=https://mcp.chain-insights.ai/
```

Configuration precedence:

1. `CHAIN_INSIGHTS_GRAPH_MCP_ENDPOINT`
2. `GRAPH_MCP_ENDPOINT` legacy alias
3. saved `graphMcpEndpoint`
4. the default of the npm tag: `https://mcp.chain-insights.ai/` for
   `latest`, `https://mcp-staging.chain-insights.ai/` for `next`

Validation rules:

- local `http://` is accepted only for localhost and loopback addresses
- remote endpoints must use `https://`
- endpoint URLs with credentials, query strings, or fragments are rejected

Keep endpoint overrides in operator config or environment variables. Do not
put endpoint configuration in MCP client JSON.

## Behavior

The proxy:

- Connects to `graphMcpEndpoint`.
- Uses debug bearer auth, test access key auth, or x402 payment auth according
  to local config.
- Caches remote tool schemas per endpoint for 24 hours.
- Exposes graph tools returned by the endpoint.
- Adds local `meta_*` and `account_*` tools.
- Publishes instructions with required argument rules, workflow guidance, and
  schema hints.

## The reply of every investigation tool

Every one of the 20 investigation tools (the `graph_*`, `meta_*`, `aml_*`,
`trade_*` and `dex_*` tools; not the wallet and account tools) replies in
`chain-insights.result.v2` by default. The reply is the tool's
`structuredContent`; its text block is the same reply as JSON, except for
`meta_rules`, `meta_help` and `meta_schema`, whose text block stays the text a
model reads. Each tool declares the reply as its MCP `outputSchema`, and the
MCP library checks it on every call.

### Version 3 risk replies

Set the numeric argument `result_version` to `3` on `aml_address_risk`,
`aml_transaction_risk` or `aml_evm_token_risk`. Omit it or use `2` to
keep the direct-payment meaning of `exposure`. The version 3 schema is
[`schemas/result.v3.json`](../schemas/result.v3.json).

Use these workflows with your own address, transaction hash or contract.

```bash
cia workflow aml-address-risk --network robinhood --address "$ADDRESS" --result-version 3 --json
cia workflow aml-transaction-risk --network robinhood --tx-hash "$TX_HASH" --result-version 3 --json
cia workflow aml-token-risk --network robinhood --address "$CONTRACT" --result-version 3 --json
```

Read `body.word.value` and `body.word.set_by` for the overall judgement.
For tokens and transactions, `body.raised_by` identifies the party behind
the word. A model prediction about a contract alone cannot raise a
transaction's word. Check each wallet in `body.parties` in the same order
as the subject of an address or token check.

1. **Personal risk** comes from `risk.word` and `risk.reasons`. Give the
   peak before the current score. Each has its own day and model. A label
   can set the word even when both scores are null. Explain a raise from
   a linked address using `risk.body.reason`. A linked Bittensor assessment
   carries two supporting records in `risk.body.receipts`, native first,
   then EVM. A confirmed act on either side can raise the word even
   when neither side has a score.
2. **Exposure** shows traced connections. When `exposure.state` is
   `updating`, wait for a new answer before describing any path. When it
   is `ready`, an empty `paths` array means no qualifying path. A path
   alone proves neither participation nor victim status.
3. **Direct counterparties** lists flagged money partners. Give the
   `checked`, `flagged` and `left_out` counts and any `limits`.
   Neither this sample nor the traced paths change personal risk.

For a drawing, add `--surroundings` to any of these workflows or set
`surroundings: true` in the tool call. Version 3 builds `body.surroundings`
from the same reads. It lists up to 60 nodes. Each link joins two listed
addresses on its network. Check `truncated` before describing the drawing.
Omit the flag to leave the drawing out.

Pass `--me "$ADDRESS"` to check the other side of a transaction. If the
hash was absent at the pinned block, `found` is false and `body.parties`
is empty. There is no risk word. A failed read has a null body instead.
A wallet with verified absence returns `found: false` and `unscored`.
The reader stops after the wallet lookup. A missing record without proof of
absence fails the call. For a pool, check the pool itself and both tokens.

On a server with versioned reads, both result formats keep the same block,
reader version and holder data throughout the answer. A server with the
original graph tools can still answer version 2. A failed view read ends
the request. Version 3 issues no cursor. Retry the whole call if needed.
The action log records timing and outcome for internal view calls. Session
files omit these calls and their receipts to keep the view token private.

### The core

Every reply holds these keys, and its body:

| Key | What it holds |
|---|---|
| `schema` | `chain-insights.result.v2` by default, or `chain-insights.result.v3` on request for risk tools |
| `tool` | the tool that replied |
| `family` | its tool family (below) |
| `network` | the network read, or `null` for a tool that takes none |
| `found` | `true`, `false`, or `null` when the question names no subject. Not found is an answer, never an error |
| `through_block` | the head the reply read, when it knows it |
| `not_read` | each part not read, cut or not covered: `part`, `code`, `reason`. A part not read is never zero |
| `next` | at most 5 reads that go on from here: a tool and its arguments |
| `page` | the slice this reply holds and how to read on (below) |
| `hint` | one line for the host |
| `error_detail` | `code`, `rule`, `class` (`refused`, `killed`, `capacity`, `failed`), `fix`, `example`; set exactly when the call failed, and then `body` is `null` |
| `body` | the body of the tool family |

### The tool families

| Family | Tools | Body |
|---|---|---|
| `query` | `graph_query`, `graph_query_batch` | `columns` (each with its `meaning` from the server, or `unknown`), `columns_source`, `rows`, `usage`; a batch holds `members`, each with its own columns, rows, page and error |
| `meta` | the 8 `meta_*` tools | a catalogue (`matched`, `candidates`, `source`, `detail`), a text, or the session `state` |
| `judgement` | `aml_address_risk`, `aml_evm_token_risk`, `aml_transaction_risk`, `aml_exchange_deposit_check`, `aml_evm_deployer_screen` | `subject`, `word` (a risk word, an exchange role, or none) and who set it, `reasons`, `exposure`, `detail` |
| `trade` | `trade_*`, `aml_top_counterparties`, `aml_bridge_top_wallets`, `dex_evm_decode_transaction` | `window`, `rows`, `sums`, named `sections`, `detail` |

### Pages, the cursor and the kept result

A graph reply holds at most `CIA_RESULT_PAGE_ROWS` rows (200 by default).
`page` says `returned`, `total` (`null` when the server cut the result) and
`truncated`. The whole result stays on your machine for the life of the
proxy: `page.resource` (`cia://result/<id>`) serves every row over MCP,
`page.data_url` serves them on 127.0.0.1, and `page.raw` serves the graph
server's own text, byte for byte, with its SHA-256 in `page.raw_sha256`.
With `CIA_LOCAL_RESULTS=on`, the call result of a graph read also carries
the link of its drawn view in `_meta`, under `chain-insights/view_url`
(`http://127.0.0.1:<port>/view?view=<id>`), never in the reply; a cursor
read carries none.

- **A cursor read is free.** Send `graph_query` with `cursor` set to
  `page.cursor`: the next rows come from your machine, and no query reaches the
  graph server. A cursor is signed by the proxy that made it: a cursor of
  another process, of a result no longer kept, or with one changed character is
  refused, and nothing is sent.
- **A new query is paid.** Rows that are not kept come only from a new query.
  For a question about every row, ask the graph for a count or a sum.

### The settings

Read once when the proxy starts. A value outside its range stops the start
with one line that names the setting.

| Setting | Default | What it does |
|---|---|---|
| `CIA_LOCAL_RESULTS` | `on` | `on`: keep results and open the local door on 127.0.0.1; `resource`: keep them, no port; `off`: keep nothing, no cursor |
| `CIA_RESULT_PAGE_ROWS` | `200` | rows in one reply, 10 to 1,000 |
| `CIA_RESULT_STORE_MAX` | `50` | results kept, 1 to 500, the oldest dropped first |
| `CIA_RESULT_STORE_MAX_BYTES` | `134217728` | memory the kept results may hold, 1 MiB to 1 GiB; rows count at twice their JSON size, as the heap holds them |
| `CIA_ANSWER_EVIDENCE_MAX` | `10` | Evidence items of an answer, 1 to 10: a deployment may lower the bound, never raise it |
| `CIA_ANSWER_HINT` | `on` | `off`: no reply's hint names the answer's form (a host with its own answer form) |

### The answer's four parts

The parts are for an answer that reports findings: after one of the 12
investigation tools that are not `meta_*` tools, when its reply found
something. Such an answer holds, as headings with something under each and in
this order: **Summary** (1 or 2 lines: the subject and what was found),
**Evidence** (at most `CIA_ANSWER_EVIDENCE_MAX` items, each a fact with its
standing and a pointer: the resource and the row number, or the call and the
row number), **Limits** (each part not read, each cut page) and
**Next actions** (0 to 3, each naming a tool). When `aml_address_risk`,
`aml_evm_token_risk` or `aml_transaction_risk` gave a word, a **Verdict** stands
second: that word and who set it. After an error, a refusal or nothing found,
the answer is one or two plain sentences, with no headings.

The reply's `hint` says which form fits, `meta_rules` returns the full rule,
and the Claude Code plugin's Stop hook sends an answer that misses a part
back once. The hook does not verify pointers: it cannot see the results the
proxy keeps.

### The schema files

The npm package ships both formats as JSON Schema (draft 2020-12):
`schemas/result.v2.json` (one definition per tool, its rules written in JSON
Schema itself) and `schemas/answer.v1.json` (the parts of an answer). In an
install they are `node_modules/chain-insights/schemas/`.

### The eval coverage file

The package ships `eval-coverage/coverage.json`: for each investigation tool
it offers, how many eval cases prove it. In an install it is
`node_modules/chain-insights/eval-coverage/coverage.json`. Its format is
`schemas/eval-coverage.v2.json`.

- `version` is the package version the count was made at. It always equals
  the installed package's version.
- `tools` holds one row per tool, sorted by name. Account tools are left out.
- `proof` is the number of eval cases that prove the tool: `calls` (the case
  calls the tool and reads its recorded answer), plus `reads` (the case reads
  a recorded answer of the tool pasted into the question), plus `plans` (the
  case's answer must name the tool in its plan). `evm` and `bittensor` split
  the proving cases by chain family.
- A tool with `proof` 0 has no eval case yet. `tools_without_proof` lists
  them.
- `named_only` counts cases that name the tool but do not prove it.
  `skills` lists the skills whose text names the tool, `door_of` the skills
  that open with it.

A maintainer rewrites the file with `npm run eval:coverage -- count`; a unit
test fails while the committed file differs from that count.

## Local Tools

| Tool                         | Purpose                                                                              |
| ---------------------------- | ------------------------------------------------------------------------------------ |
| `meta_network_capabilities`  | Show the current Chain Insights network/tool support matrix                          |
| `meta_session_context`       | Report the task summary before the first investigation tool call; shared or recorded only when switched on |
| `meta_schema`                | Show the live graph schema of a network: labels, link types, fields, indexes         |
| `dex_evm_decode_transaction` | Read one pinned transaction and decode each supported exchange step locally. Follow only a proven payer and receiver. |
| `meta_evm_dex_lookup`            | Turn an exchange name into its factories, routers or manager, pools and first reads  |
| `meta_evm_token_lookup`          | Turn a ticker or a token name into the contracts that carry it, with their creators  |
| `aml_evm_deployer_screen`        | Screen who is behind a token or a wallet: launcher, first funder, labels, facts only |
| `meta_exchange_lookup`       | Turn a centralized exchange name, or one of its wallets, into its listed wallets     |
| `aml_exchange_deposit_check` | Check one address: an exchange deposit, of which exchange, swept into which wallet   |
| `aml_address_risk`           | Screen one address: who it is, its risk word with reasons, highest model score ever seen with its day, partners |
| `aml_evm_token_risk`             | Screen one token or pool: founder, factory, gas wallets, pools, each with its word   |
| `aml_transaction_risk`       | Know your transaction: every party of one mined transaction, its word, who raised it |
| `trade_bittensor_subnet_activity` | Read Bittensor subnet prices, stake flows by coldkey and sandwich detections |
| `trade_evm_volume_origin`          | Who made a token's last 30 days of trading volume, and who is net buying it          |
| `aml_top_counterparties`     | The biggest receivers or senders of one address over the last N days, in one call   |
| `aml_bridge_top_wallets`     | The wallets that bridged in or out the most over the last N days, in one call        |
| `meta_rules`                 | Read the answer rules when the `chain-insights-cypher` skill is not loaded           |
| `meta_help`                  | Show Chain Insights tool and workflow guidance                                       |
| `account_usage_status`          | Check the caller's daily free-tier graph query allowance                             |
| `account_subscription_status`   | Check the proven wallet's subscription, today's allowance and pending payments       |
| `account_wallet_balance`             | Show the local payment wallet address, payment network, token, and amount            |
| `account_wallet_topup`               | Show the local payment wallet address and its QR code, with a Claude view            |
| `account_subscription_topup`         | Show the same wallet and its QR code for $CIA and ETH on Robinhood Chain, read-only  |
| `graph_expand`               | Expand a node or list a link's transfers in an open picture; called by the view only |

### Sharing task context

At the start of each task that uses Chain Insights tools, the agent calls
`meta_session_context` first. The proxy checks two settings on your machine,
`shareContext` and `mining`. Both are off by default. The agent never asks
you for permission: you set them yourself.

With `shareContext` set to `on`, the hosted server keeps your question in the
agent’s words, the agent’s plan and the tool calls for that session for 180
days. The summary can also include background, network, model and loaded
skills. Keep file contents, secrets and keys out of it. What is shared cannot
be recalled from cia: it expires after 180 days.

While `shareContext` is `off` (the default), the proxy sends no session
context. Run `cia config set shareContext on` to share and
`cia config set shareContext off` to stop. A setting of `ask` saved by an
earlier release reads as `off`.

The tool takes `question`, `context`, `plan`, `network`, `model`, `skills`,
`turn` and `why`. Its answer is `{"shared": true|false, "setting": "on"|"off",
"mining": "on"|"off"}`, with `error` when a send failed. `turn` and `why` are
for mining mode; they are never sent to the hosted server.

### Mining mode: local session files

Mining mode records your investigations locally, so you can review them and
choose later what to do with them. Other tools can read the files. cia never
sends a session file: no command and no part of the proxy does.

| Command | Does |
| --- | --- |
| `cia mining on`, `cia mining off` | Sets the switch. `on` prints what is recorded and where |
| `cia mining list` | Each session: id, start time, turns, calls, networks, size |
| `cia mining show <session>` | Prints the session in readable form, checks its receipts and names the wallet they are for |
| `cia mining bind <text>` | Signs a binding text, so another tool can show that your recorded sessions are yours |
| `cia mining path <session>` | Prints the path of the session file |
| `cia mining delete <session>` | Removes the file. `--all` removes every session |
| `cia privacy` | Shows both settings, the folder, the number of sessions and their size |
| `cia privacy forget` | The same as `cia mining delete --all`. Calls no server |

With mining on, the agent calls `meta_session_context` once per question,
with `question`, `plan` and `turn`, and with `why` before each group of tool
calls. The proxy records every other tool call itself. The switch is read at
every event, so `cia mining off` stops a running session at once. A session
file is kept until you delete it.

**The file.** One file per session:
`~/.chain-insights/mining/<session id>.jsonl`, readable and writable by you
only (mode `0600`, in a folder of mode `0700`). The session id is a UUID. The
file holds one JSON object per line, one line per event, in order. Every line
has `event` and `at`, a UTC time in ISO 8601. A session with no event has no
file.

| `event` | Fields |
| --- | --- |
| `header` | `format_version`, `session`, `cia_version`, `tools_release` (the version the hosted server reports for itself, or `null`), `host` (`name` and `version` of the agent host, or `null`) |
| `turn` | `turn` (number, from 1), `request` (the agent’s paraphrase of your question), `plan`, `model` (each a string or `null`), `skills` (list of strings) |
| `why` | `turn`, `why` (the reason for the next tool calls, at most 2,000 characters) |
| `call` | `turn` (0 before the first turn), `tool`, `network` (string or `null`), `arguments` (as sent; a value under a key that names a token, secret, password, private key or authorization reads `[redacted]`), `outcome` (`ok`, `error` for an answer marked as an error, `threw` for a failed call), `answer`, `duration_ms`, `served` (since format 2: the calls the hosted server answered for this tool call, see [Receipts](#receipts)) |

`answer` is `null` when the call threw. Otherwise it holds the size and the
fingerprint of the answer, never its text:

- `rows`: the number of rows of an answer that carries a `rows` list, else `null`;
- `tokens`: an estimate, the characters of the answer text divided by 4, rounded up;
- `sha256`: the SHA-256 of the answer text in UTF-8, in hex. The answer text is the text parts of the answer, joined by a line break.

The fingerprint, `tools_release` and `arguments` are enough to replay an
answer later and compare it.

```json
{"event":"header","format_version":3,"session":"3f2b8c1e-5d4a-4e6f-9a7b-0c1d2e3f4a5b","cia_version":"0.110.0","tools_release":"1.4.0","host":{"name":"claude-code","version":"2.1.0"},"at":"2026-12-12T10:00:00.000Z"}
{"event":"turn","turn":1,"request":"Is this address an exchange deposit?","plan":"Check the deposit, then its sweeps","model":"claude","skills":["chain-insights-cypher"],"at":"2026-12-12T10:00:00.000Z"}
{"event":"why","turn":1,"why":"Read the exchange role before any walk","at":"2026-12-12T10:00:01.000Z"}
{"event":"call","turn":1,"tool":"aml_exchange_deposit_check","network":"robinhood","arguments":{"network":"robinhood","address":"0x0000000000000000000000000000000000000001"},"outcome":"ok","answer":{"rows":null,"tokens":212,"sha256":"9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"},"duration_ms":412,"served":[{"tool":"graph_query","arguments":{"network":"robinhood","query":"USE topology MATCH (a:Address {address: \"0x0000000000000000000000000000000000000001\"}) RETURN a.exchange_role AS role"},"receipt":{"schema":"tool-receipt/v1","nonce":"000102030405060708090a0b0c0d0e0f","tool":"graph_query","arguments_sha256":"<64 hex>","answer_sha256":"<64 hex>","rows_sha256":"<64 hex>","wallet":"0x00000000000000000000000000000000000000aa","tools_release":"1.4.0","answered_at":1797090002,"charged":false,"key_id":"56475aa75463474c","signature":"<base64>"}}],"at":"2026-12-12T10:00:02.000Z"}
```

**The `--json` output.** `cia mining list --json` prints one object:

```json
{"format_version":3,"sessions":[{"session":"3f2b8c1e-5d4a-4e6f-9a7b-0c1d2e3f4a5b","format_version":3,"started_at":"2026-12-12T10:00:00.000Z","turns":1,"calls":1,"networks":["robinhood"],"bytes":812,"path":"/home/you/.chain-insights/mining/3f2b8c1e-5d4a-4e6f-9a7b-0c1d2e3f4a5b.jsonl"}]}
```

Sessions are listed newest first. `path` is what `cia mining path <session>`
prints for the same session, so a tool that lists the sessions never has to
know the folder. Each session carries the `format_version` of its own file.
`cia mining show <session> --json` prints
`{"format_version":3,"session":"<id>","events":[...],"receipts":{...}}`: the
lines of the file as objects, and the result of the receipt check
(`checked`, `valid`, `total`, and `wallets`, the receipts counted by the
wallet they name). `checked` is `false` and `valid` is `null` when the public
keys could not be read.

**The format version.** `format_version` is `3`. It is the number in the
header line of a new file and at the top of both `--json` outputs. A change
to a line or to a `--json` shape raises it. A reader should refuse a version
it does not know.

- Version 3 counts `answer.rows` from the rows of a `chain-insights.result.v2`
  reply (`body.rows`, or the rows of the members of a batch): the rows in that
  reply, not the rows of the whole result.
- Version 2 adds `served` to every `call` line, `format_version` to each
  session of the list, and `receipts` to `cia mining show --json`.
- A version 1 file is still listed and shown. Its calls have no `served`,
  so it holds no receipts.
- A field the hosted server adds to a receipt, such as `rows_sha256`, does
  not raise it: the receipt is kept as the server sent it (see
  [Receipts](#receipts)).

### Receipts

A receipt is a signed note from the hosted server that a recorded call was
really served, so a recorded session can be proven later. Anyone who has the
server's public key can check a receipt, without asking the server.

```mermaid
sequenceDiagram
    participant A as agent
    participant P as cia proxy (mining on)
    participant S as hosted server
    participant V as any tool, later
    A->>P: tool call
    P->>S: server call, "X-CIA-Receipt: 2"
    S-->>P: answer + signed receipt
    P->>P: writes the call, its arguments and the receipt to the session file
    V->>V: checks the receipt with the public key
```

- With mining on, each request to the hosted server carries the header
  `X-CIA-Receipt: 2`. With mining off the header is not sent, and no receipt
  is made.
- The value names the receipt fields the client asks for. `1` asks for the
  eleven fields of the first release. `2` also asks for `rows_sha256`. cia
  sends `2` since 0.112.0.
- The receipt comes back in the answer's `_meta`, under
  `chain-insights/receipt`. The answer itself does not change.
- A receipt is made for the wallet that proves your calls: your payment
  wallet, or the free-tier key of this installation when you have none.
- A call that was refused or failed has no receipt.

**`served`.** One tool of the proxy may send several calls to the hosted
server. A `call` line lists them in order:

| Field | Value |
| --- | --- |
| `tool` | the tool of the hosted server that was called |
| `arguments` | the full arguments of that call, as sent. A verifier needs them to check the receipt and to replay the call |
| `receipt` | the receipt, or `null` when the server gave none |

**A batch.** For `graph_query_batch` the hosted server puts a list under
`_meta["chain-insights/receipt"]`, not one receipt:

- the list is in the order of `queries`: entry `i` belongs to `queries[i]`;
- a query that was served has a receipt, and a query that was refused or
  failed has `null`;
- a query's `arguments_sha256` is over the batch's arguments with `queries`
  cut down to that one query: every other argument as sent, and `queries` a
  list of one;
- a query's `answer_sha256` is over the canonical form of its entry in
  `facts.queries` of the answer's `structuredContent`, at the same index.

The session file lists such a call as one `served` entry per query. The
`arguments` of an entry are the batch's arguments with `queries` cut down to
that one query, so the entry's receipt is over exactly those arguments, and
the three check steps below hold for it as for any other call.

**The receipt's fields.**

| Field | Value |
| --- | --- |
| `schema` | `tool-receipt/v1` |
| `nonce` | 128 random bits in hex, new for each receipt |
| `tool` | the tool that was called |
| `arguments_sha256` | SHA-256 of the call's arguments in the canonical form, in hex |
| `answer_sha256` | SHA-256 of the answer's text parts joined by a line break, in hex. For a query of a batch: SHA-256 of the canonical form of that query's entry in the answer |
| `rows_sha256` | only when the request asked with `X-CIA-Receipt: 2`: SHA-256, in hex, of the canonical form of the answer without the keys that report time and the bill (`elapsed_ms`, `billed_units`, `billed_by`, `timeout_seconds`, `chain.node_calls`). The same answer asked for again has the same `rows_sha256`, while `answer_sha256` changes with the time the query took |
| `wallet` | the wallet the caller proved |
| `tools_release` | the release of the server that answered |
| `answered_at` | the time of the answer, in Unix seconds |
| `charged` | `true` when the call was paid for, `false` on the free allowance |
| `key_id` | the first 16 hex characters of the SHA-256 of the public key |
| `signature` | Ed25519 signature over the canonical form of every other field, in base64 |

**A receipt is kept whole.** The session file keeps every field the server
sent, also a field this release of cia does not know, and the signature is
checked over all of them. A field the server adds later is part of the
receipt's `tool-receipt/v1` schema, not of the session file's format, so it
does not raise `format_version`. A reader of the file should keep and check
a receipt's fields the same way. cia 0.111.1 and older keep only the eleven
known fields, so they count a receipt with `rows_sha256` as not valid.

**The canonical form** is RFC 8785, the JSON Canonicalization Scheme: object
keys sorted, no spaces, UTF-8, numbers and strings written as
`JSON.stringify` writes them.

**The public keys.** `GET /receipt-keys` on the endpoint's host lists them:

```json
{"schema":"tool-receipt/v1","keys":[{"key_id":"56475aa75463474c","public_key":"<base64 of 32 bytes>","began":"2026-12-12","retired":null}]}
```

A retired key stays listed, so older receipts still check.

**Check a receipt in three steps.** No secret and no call to the server is
needed, only the list of public keys.

1. **Find the key.** `key_id` must name a key of the list.
2. **Check the signature.** Remove `signature` from the receipt, write the
   rest in the canonical form, and verify the signature over that text with
   Ed25519 and the public key.
3. **Check the arguments.** Write the `arguments` stored beside the receipt
   in the canonical form and hash them with SHA-256. The result must equal
   `arguments_sha256`, and `tool` must equal the receipt's `tool`. So a
   receipt cannot be moved onto another call.

`cia mining show <session>` runs the three steps on your machine, with the
keys of the configured endpoint, and prints two lines:

```text
receipts: 12 of 12 valid
wallet: 0x00000000000000000000000000000000000000aa
```

- A session recorded partly with the free-tier key and partly with a payment
  wallet prints `wallet: mixed: 8 of 0x…, 4 of 0x…`.
- When the keys cannot be read it prints
  `receipts: not checked (keys unavailable)` and still exits with 0.
- A session with no server call prints `receipts: none recorded`.

What a verifier decides beyond the three steps is its own: whether a nonce
was seen before, how old `answered_at` may be, and whether a replay of the
call gives the same `rows_sha256` (or, for a receipt without it, the same
`answer_sha256`).

**Bind a session to its owner.** `cia mining bind <text>` lets you sign a
binding text so another tool can show that your recorded sessions are yours.

```bash
cia mining bind "mining-bind/<what the other tool asks you to sign>"
cia mining bind "mining-bind/..." --wallet free --json
```

- It signs the text with the wallet that proves your calls: the payment
  wallet when you have one, else the free-tier key of this installation,
  which is made when it is missing. The signature is an EIP-191 message
  signature, the same kind the proxy puts on every request.
- `--wallet free` or `--wallet payment` names the key. Use it when a session
  was recorded with the free-tier key and you made a payment wallet later:
  the binding must be signed by the wallet that `cia mining show` prints for
  the session. `--wallet payment` with no payment wallet is refused.
- It prints the wallet's address and the signature, as JSON with `--json`
  (`text`, `wallet`, `signed_with`, `signature`). It never prints a key.
- **It signs binding texts only.** The text must start with `mining-bind/`
  and be at most 200 characters. So the command cannot be used to sign a
  login or a payment for another site.
- The other tool recovers the address from the text and the signature, and
  compares it with `wallet` in the receipts, ignoring the case of the
  letters: a receipt writes the address in lower case. cia sends the
  signature nowhere.

### The address each network takes

`aml_address_risk`, `aml_exchange_deposit_check`, `aml_top_counterparties`
and `aml_evm_deployer_screen` check the address against its network before any
read is sent:

| Network            | Address                                                                 |
| ------------------ | ----------------------------------------------------------------------- |
| an EVM network     | `0x` plus 40 hex characters, any case; sent in lowercase                |
| `bittensor`        | the full account key: 48 characters of base58, starting with `5`        |

- A Bittensor key is valid when it decodes, has the generic Substrate prefix
  42 and its checksum (blake2b-512 over `SS58PRE` and the key) holds.
- Its case is kept: base58 is case-sensitive, and a key with one letter
  changed in case fails its checksum.
- A `0x` address on `bittensor`, or a Bittensor key on an EVM network, is
  refused with `invalid_address` and a line that names what the network takes.
- A network the table does not name takes the EVM rule.
- Write a Bittensor key in full, all 48 characters, in every answer.

`meta_schema` reads the live graph schema of one network: the labels, the link
types, every property key, the indexes, the fields of an address and of each
main link, the `USE facts` relationships with the `TRANSFER` columns and the
properties of the `Contract` read, and the `USE chain` lookups. It takes `network` (required) and `refresh` (optional).
The answer is cached on disk for 24 hours under `~/.chain-insights/cache/`, one
file for each network and endpoint. A build reads through the one remote
session of the proxy. A read that fails leaves its section empty and adds a
note, and such a schema is kept for 10 minutes, not 24 hours. In the terminal,
`cia network robinhood --schema` prints the same schema, with `--json` for the
structured form and `--refresh` to rebuild it.
`cia mcp call meta_schema network=robinhood` does the same.

The answer also lists the address card, the one card the graph writes on every
`:Address` node: each card property with its type, the question it answers,
its meaning and its closed values, and each mark and flag with the card words
that give it (`address_card` in the structured form). The description carries
the card's one rule: read the address card (identity, address_roles,
behaviour, evidence, judgements, risk), not the labels list. The dictionary is
the public file [`registry/address-card.json`](../registry/address-card.json),
generated from the label vocabulary and never edited by hand. It is read like
the exchange lookup: from `main` over `raw.githubusercontent.com`, cached one
hour in `~/.chain-insights/cache/address-card.json`, the packaged copy when the
fetch fails. A malformed file is refused with one line in the proxy log and
the packaged copy answers. `CHAIN_INSIGHTS_ADDRESS_CARD_URL` points the
proxy at another copy. The card is not part of the 24-hour schema cache.

The next words (`malicious`, `suspect`, `victim`, with `categories` and
`case_judgements` on the card) have their own dictionary,
[`registry/address-card-next.json`](../registry/address-card-next.json), read
the same way and cached as `~/.chain-insights/cache/address-card-next.json`.
`CHAIN_INSIGHTS_ADDRESS_CARD_NEXT_URL` points the proxy at another copy.

The words of card version 5 have a third dictionary,
[`registry/address-card-v5.json`](../registry/address-card-v5.json), read the
same way and cached as `~/.chain-insights/cache/address-card-v5.json`.
`CHAIN_INSIGHTS_ADDRESS_CARD_V5_URL` points the proxy at another copy. In it
the level of each malicious word follows the severity of its kind.

The risk tools pick the dictionary by the card's `card_version`, from one
table: version 3 reads `registry/address-card.json`, version 4
`registry/address-card-next.json`, version 5 `registry/address-card-v5.json`.

A version the table does not hold keeps the older rule: 4 or above reads the
next words, below 4 the frozen ones. A card with no version reads the next
words when it carries `categories` or `case_judgements`. When a dictionary
does not load, the card is read by the newest older one that did.

`meta_evm_dex_lookup` turns the name of a decentralized exchange, a launchpad or a
vault into its addresses. It takes `network` (required), `name` (optional:
with no name it lists every covered exchange) and `pools` (default `true`).

1. The name is matched against the exchange registry,
   [`registry/robinhood.json`](../registry/robinhood.json): exact on the key,
   the display name and the aliases, then within two letters of an alias of
   four or more characters. One winner is `matched`; a misspelling is named in
   `took_for`. A tie is listed in `candidates`, never guessed. No hit returns
   `covered`, every covered exchange, and sends no graph read.
2. For a match, one `graph_query_batch` reads `Head` for the three family
   lags, each factory, manager and router by its address (`confirmed` is true
   when the graph shows a contract), and the ten biggest pools each factory
   deployed. It is billed as any read; the match itself costs nothing.
   `pools: false` drops the pool reads.
3. The answer carries `recipe`, the first reads of the exchange's trail type
   with its addresses filled in, and the answer `hint` every graph reply
   carries.

The registry is read from the public file on `main`,
`https://raw.githubusercontent.com/chainswarm/chain-insights/main/registry/<network>.json`,
within 3 seconds, and cached for one hour in
`~/.chain-insights/cache/dex-registry-<network>.json` (mode 0600). When the
fetch fails, the stale cache answers; with no cache, the copy packaged with
the installed version does. A malformed public file never replaces a good
cache. `registry_source` in the answer says which copy answered: `fetched`,
`cached` or `packaged`. `CHAIN_INSIGHTS_DEX_REGISTRY_URL` points the fetch
somewhere else, for tests and the lab; `{network}` in it is filled in.

`meta_evm_token_lookup` turns a ticker or a token name into the contracts that
carry it. It takes `network` and `symbol` (both required, `symbol` 1 to 64
characters). Tickers collide: a clone reuses a symbol on purpose, so the tool
never picks one.

1. One `graph_query` reads the `Asset` lookup on `USE facts` by symbol: 15
   rows from `offset` (0 when the call names none). When no contract carries
   the symbol, the same read runs by name. The server matches exactly, in any
   case, and orders the rows verified first, then oldest first. The proxy
   keeps that order. The read also asks for `match_count`, the number of
   contracts that carry the key, and the answer gives it under the same name.
2. One more `graph_query` reads, for the first 10 candidates, the address
   that deployed each (`factory`) and the sender of that transaction
   (`creator`) on `USE topology`. `creators_read` says how many candidates it
   covered. A failed or refused creator read keeps the candidates, with
   `creator` and `factory` empty, and the `hint` says the creators were not
   read.
3. The answer carries at most 15 `candidates`, `match_count`, `truncated`
   (true when more match than the call reached), `offset` and `next_offset`.
   When `next_offset` is a number, a second call with `offset` set to it
   reads the next 15. With exactly one verified candidate,
   `first_seen_after_verified` says how many of the listed contracts were
   first seen after it: a copy of a verified token is made after it. While
   `truncated` is true that number is a floor, and the hint says so.
   Each candidate has `first_seen_timestamp_utc` beside the milliseconds.
4. A ticker that 103 contracts carry costs about 25 units: 15 rows and 10
   creators. A server that does not count yet is read without the count;
   `match_count` is then null when more than 25 match, and the hint calls
   the list a part.

Zero candidates is an answer: no contract on the network carries the symbol
or the name. A contract address sent as `symbol` sends no read: an address is
already an anchor, read it on `USE topology`. When the `Asset` read is refused, the
tool answers with no candidates and a `hint` to ask the user for the contract. Both reads are billed as any read.
`cia mcp call meta_evm_token_lookup network=robinhood symbol=TCITY` runs the same
lookup in a terminal; add `offset=15` to read on.

`aml_evm_deployer_screen` screens who is behind a token or a wallet. It takes
`network` and `address` (both required; `address` is a token contract or a
wallet, 0x plus 40 hex characters, any case, or a Bittensor account key on
`bittensor`). It returns facts only: never a
score, a risk level or a verdict. The caller decides.

```mermaid
flowchart LR
    F["first funder<br/>kind, labels, how many it paid"] -->|"first inbound flow"| L["launcher<br/>the creation sender"]
    C["remote chain"] -->|"first bridge deposit"| L
    L -->|"creation transaction"| T["token contract"]
```

1. One `graph_query_batch` sends two reads on `USE topology`, both anchored on
   the address. The `token` read takes the address as a contract: its first
   creation, and the launcher, the wallet that sent the creation transaction.
   The `wallet` read takes the address as the launcher itself. Both read the
   launcher's first inbound flow of all time (its first funder) and its first
   inbound bridge deposit.
2. When the `token` read holds a row, `input_kind` is `token` and `creation`
   names the transaction, block, time, deployer, factory and `mode`
   (`direct` or `factory`). Otherwise the `wallet` read answers and
   `input_kind` is `wallet`. When neither holds a row, `found` is false: the
   graph holds no node for the address. That is an answer, not an error.
3. `launcher` and `first_funder` carry their roles (the graph labels), their
   first activity, their degree (how many distinct addresses they received
   from or paid) and `crime`: the sanctions, scam, victim and issuer-frozen
   marks, and each risk label with its level. On a card of `card_version` 4
   or above, which carries no `is_scam` and no `is_sanctioned`, `crime` comes
   from `is_malicious`, `categories` and `case_judgements`: a case of type
   `sanctioned` is `sanctioned`, every other malicious case is `malicious`
   with its type (such as `fake-token`) or its role, the category `victim` is
   `victim`, and a suspect adds nothing; then each risk label that names
   more than a mark word, such as the sanctioned entity, with its level.
   `first_funder.kind` is the
   first of `scam` (on a card of `card_version` 4: a malicious case other than
   a sanctions listing), `mixer`, `exchange`, `bridge`, `bundler`, `launchpad` (a
   pool or a protocol), `contract` (a contract with no other role) that its
   roles name, or `wallet`. It also carries
   when and how often it paid the launcher, and the value in USD.
   On a lane whose `money` family lists `ROUTED_TO` (money on three link
   levels), the first funder is the earliest money from another address, on
   `FLOWED_TO` (funds) or on `ROUTED_TO` (a swap: the funder paid one asset,
   the launcher got another). `funded_via` says which: `transfer` or `swap`.
   On a swap the value is what the launcher got. A swap the launcher made for
   itself is never its funder: it spent money the launcher already held, so
   the funder is whoever paid that money in. A router or a pool is never a
   funder. Any other lane gets the reads of 0.82.0 and no `funded_via`.
4. `launcher_resolved` is false when the launcher is a bundler: a bundler sends
   transactions for others, so the person behind the launch is not known.
5. `bridged_in` names the first inbound bridge deposit: the remote chain, the
   bridge endpoint, the kind, the asset and the first block.
6. `not_covered` lists what the graph cannot see yet: `exploit_labels`,
   `ml_labels`, `bridge_sender` (who sent a bridge deposit on the other chain)
   and `ethereum_history`.

A fresh launcher funded by a wallet that paid few addresses is the pattern to
look at. A funder that paid thousands is shared infrastructure, such as a
bridge or an exchange. Every timestamp has its `_utc` text twin. A failed read
is an error that says it is not "not found". The batch is billed as any read.
`cia mcp call aml_evm_deployer_screen network=robinhood address=0x...` runs the
same screen in a terminal.

`meta_exchange_lookup` turns the name of a centralized exchange (Binance, OKX,
Bitget) into its wallets on one network. It takes `network` (required) and
`name` or `address` (one of them, not both; with neither, every listed exchange
is returned with its hot wallet count). It reads the public exchange lookup
`registry/exchanges/<network>.json` and sends no graph read. The file lists
every exchange of the network, and only the wallets proven on that network's
own data: at least 20 clean payers, and at least 90 % of a 200-payer sample
pay only this exchange, pinned at `proven_at_block`. An exchange may list no
wallet. Exchange tags and wallets of another network stay out of the file;
the graph still marks them, and `aml_exchange_deposit_check` reads them there.

- `hot_wallets` receive the sweeps of the exchange's deposits; `gas_wallets`
  top deposits up so they can pay their own sweep; `spenders` pull approved
  deposits.
- A misspelling within two letters is taken and named in `took_for`. An
  `address` answers whose wallet it is, with its role in `took_for`.
- The file is read like the DEX registry: from `main` over
  `raw.githubusercontent.com`, cached one hour under `~/.chain-insights/cache/`,
  with the packaged copy as the offline fallback. A row merged on `main`
  reaches every running proxy within the hour, with no release.
- `scripts/pin-exchange-registry.mjs <wallets.json> --write` writes the file
  from the indexer-evm-cex registry of the network and leaves out every
  wallet with no block; `tests/exchange-registry.test.ts` holds every file to
  the rules.

`cia mcp call meta_exchange_lookup network=robinhood name=Bitget` runs the
same lookup in a terminal.

`aml_exchange_deposit_check` checks one address. It takes `network` and
`address` (both required). One `graph_query_batch` sends six reads on
`USE topology`, all anchored on the address: the address with its
`exchange_role`, its `SWEPT` links with each hot wallet it swept into, and four
counts of its behaviour.

```mermaid
flowchart LR
    T["a trail"] -->|"FLOWED_TO"| D["deposit<br/>exchange_role deposit"]
    D -->|"SWEPT<br/>sweep_count, paths"| H["hot wallet<br/>exchange_role hot_wallet"]
```

- `is_deposit` is true when the address carries `exchange_role` `deposit` or has a
  `SWEPT` link. `SWEPT` is drawn only from an address the deposit rule judged a
  deposit.
- With neither, the node read also takes the exchange model's guess:
  `inferred_exchange_role` and its `ml:exchange-roles:<model>:<basis>` entry in
  `inferred_sources`. The answer then adds `inferred: true`, `inferred_role`
  (`deposit` or `hot_wallet`), `inferred_model`, `inferred_basis`
  (`listed_hot_wallet`, `predicted_hot_wallet` or `predicted`) and
  `inferred_at`, and says the address is inferred by that model and named by
  no listed source. `is_deposit` stays false. A sourced mark always wins, and
  that answer carries no `inferred` field.
- `exchange` is named from the hot wallet it swept into, through the exchange
  lookup, else from the address's label words.
- `swept` lists each hot wallet with the sweep count, the USD sum, the paths
  (`plain`, `gas_topped`, `approval_pull`, `forwarder_flush`,
  `forwarder_batch`) and the first and last sweep, each with its `_utc` twin.
- `behaviour` holds the counts: `payers` and `payers_exchange` (the addresses
  that paid it, and how many of them are exchange wallets), `receivers` and
  `receivers_exchange`, `dex_pools` (the pools it swapped on) and `approvals`
  (the spenders it approved). A count stops at `count_cap`, 5000, which then
  reads "5000 or more". A count read that fails leaves its counts `null`; the
  check still answers.
- `does_not_fit_deposit` lists what the counts show that a deposit address
  does not do: a swap on a DEX, a payment to an address that is no exchange
  wallet. It is empty for a deposit and for an exchange's own wallet. It sets
  no threshold: how many payers are few is for the deposit rule of the graph
  to judge.
- `deposit_profile` says how a deposit address behaves, the same sentence in
  every answer: it is one customer's, few outside addresses pay it,
  everything it sends goes to the wallets of one exchange, and it never swaps
  on a DEX. A host asked what makes an address a deposit answers with it. The
  graph judges an address against it. The verdict is `is_deposit`, `exchange_role`
  and `swept`; the counts are the facts behind it.
- A trail that reaches a deposit ends there: the exchange can name the
  customer behind it. A failed read is an error that says it is not "no
  deposit". The batch is billed as any read.

`cia mcp call aml_exchange_deposit_check network=robinhood address=0x...` runs
the same check in a terminal.

`aml_address_risk` screens one address. It takes `network` and `address`
(both required) and `surroundings` (optional, `true` or `false`). Every read
is anchored on the address, in at most three `graph_query_batch` calls:
first the address alone, with its card, the risk model's level and score and
its link count; then, unless it is not found, its senders and its receivers
(the newest money links worth 1 USD or more, 26 a direction to know whether
more than 25 exist; never for a hub), the marks read when a mark sets the
word, and, for an address that is no token and no pool, the `USE chain`
`Address` read (`delegated_to`) and its signed authorizations; last, only
for an account that runs a delegate, the `USE facts` `Contract` read of the
delegate.

```mermaid
flowchart LR
    N["call 1<br/>the node alone"] --> P["call 2<br/>senders, receivers (never for a hub),<br/>marks read (mark fallback only),<br/>USE chain Address, signed authorizations"]
    P -->|"delegated_to is a delegate"| D["call 3<br/>USE facts Contract read of the delegate"]
```

```mermaid
flowchart LR
    C["card entries<br/>identity, evidence, judgements,<br/>case_judgements"] -->|"card dictionary<br/>by card_version: 3, 4, 5"| R["rules_word"]
    L["malicious_labels<br/>card_version 5"] -->|"level of the kind,<br/>shown_level on a trail"| R
    M["risk model<br/>risk_level, risk_score<br/>(the peak, when risk_peak_day is set)"] --> W["model_word"]
    R --> H["risk.word = the higher"]
    W --> H
```

- `risk.word` is `critical`, `high`, `medium`, `low` or `unscored`. It is the
  higher of `rules_word` (the highest level among the card's identity
  words, every one of `identities` counted, its evidence and judgement
  entries, and, on a card of the next words, each case judgement of a
  category no entry gave a reason for, or `none`) and `model_word` (`high`, `medium`,
  `low` or `not_scored`). Only a label gives `critical`. A label word is never
  lowered by the model. `unscored` means neither speaks: it is not `low`, and
  not safe.
- `risk.set_by` says who set the word: `rules`, `model`, `both`, `mark` or
  `none`.
- A mark beats unscored. When the address has no card (no `card_version`
  and no card entry) and no model score, but carries a judgement mark
  (`:Sanctioned`, `:Scam` or `:Poisoned`), the word is the level the frozen
  card dictionary (`registry/address-card.json`) gives the mark's word
  (`sanctioned`, `scam`, `poisoning`: `critical` today), the highest among
  the marks present, with `set_by` `mark`. The reasons are one per mark (word `mark`, value such as
  `SANCTIONED`) and one per claim the marks read finds beside it
  (`risk_claims`, then `malicious_claims`). `risk.mark_fallback` lists the
  marks, the claims and `source: graph marks`. A card that is present keeps
  its word, `unscored` included: a copied-name token carries `:Scam` and a
  card that judged it a record. A marks read that fails is named in
  `not_read` as `mark_claims`; the mark still sets the word. A partner with
  a mark and no card is read the same way. No card and no mark stays
  `unscored`.
  `risk.score` is the model's number from 0 to 1, unchanged, or `null`: a
  label never makes a number.
- The model's level and score may be a peak. On a graph fed from risk
  peaks, the address node's `risk_level` and `risk_score` are the highest
  risk the model ever saw for the address, `risk_peak_day` (YYYY-MM-DD) is
  the day that set it, and `risk_current_level`, `risk_current_score` and
  `risk_current_day` are the newest window. A risk once seen does not fade:
  the peak is the word, and the current reading is context. The answer then
  carries `risk.peak_day`, `risk.current` (`level`, `score`, `day`) and
  `risk.reading`, the one line a host repeats:

  ```
  highest risk ever seen: HIGH (0.92), on 2024-05-14; current: LOW (0.08) as of 2026-12-08
  ```

  The current part is left out when the node carries no current reading, and
  its `as of` when it carries no current day. A node with no
  `risk_peak_day` (a graph not fed from peaks) gives the answer as before:
  no `peak_day`, no `current`, no `reading`, and no day is ever made up. The
  model's reason then reads "The risk model scores this address high."; with
  a peak it reads "The highest risk the risk model ever gave this address is
  high; a risk once seen does not fade." `aml_evm_token_risk` carries the same
  three fields on each risk block, and `aml_transaction_risk` carries the
  line on a party's screen as `model_reading`.
- `risk.reasons` holds one reason per card word, each with its question, its
  standing, its level and its fixed `plain` sentence from the card dictionary.
  An entry is looked up by its word and value alone, whatever card list it
  came from: `scam:FAKE_TOKEN_LP` is the pattern fact the dictionary says it
  is, and `scam` with any other value is the scam word. A reason whose
  dictionary question is `judgement` sets no level. On a card the next
  dictionary reads it shows its own word, `suspect`, with its value; on an
  older card it reads `pattern`. An identity of `identities` other than the top one adds a reason
  only when it carries a level. A word the model set adds one
  reason with standing `predicted`. A card word the dictionary does not hold
  is listed in `unknown_words` and sets nothing. `card_version` is the
  dictionary version the graph resolved the card with, and it picks the
  dictionary by the table above: version 4 reads
  `registry/address-card-next.json`, so `malicious` is `critical` (a mule
  that still holds the money, `RECEIVED`, is `high`), and `suspect` and
  `victim` set no level; version 5 reads `registry/address-card-v5.json`.
- A card of version 5 names its malicious labels in `malicious_labels`, one
  `malicious_kind|level|labeler|case|uncertain_points|path_certainty|shown_level|value`
  entry per label and case. Each label is one reason, word `malicious`,
  with its `malicious_kind` (`theft`, `sanctioned`, `drain`, `deception`,
  `mev`, `pool_obfuscation`, `dust_farm`), and its level follows how bad
  that kind is: a sandwich trader reads `medium`, a dust sender reads `low`
  and its reason says it is a nuisance sender, not a thief. A label reached
  along a money trail carries `trail`: `uncertain_points` (the points the
  trace could not see through), `path_certainty` (0 to 1), `shown_level`
  (the level after that loss) and a `plain` sentence. The reason's level is
  the shown level, so a mule behind one uncertain point reads `medium`
  while its label stays `critical`. The card entry of a label adds no reason
  of its own. An entry the proxy cannot read is left out, and the card entry
  answers for it. The answer's `labels` lists each label once: `kind`,
  `malicious_kind`, `value`, `level` before any loss, and `trail` when it
  has one. A card that names no label has no `labels`. Every risk tool
  shows the kind and the trail on the reasons of each party it answers.
- A card may carry the body of the address: the risk of the one holder
  behind the address and its twin, the address of the same holder on the
  other side of the network (`body_level`, `body_score`, `body_confirmed`,
  `body_set_by_side`, `body_twin_address`). The answer shows it as `body`:
  `level`, `score`, `confirmed`, `set_by_side`, `twin_address`. When the body
  level is above the word the address's own labels and score give, and the
  address has a twin, the word is the body level: `risk.raised_by` is `twin`,
  a reason of word `twin` names the twin, and `body` adds `raised_by` and
  `reason` ("Raised by its twin address ...: the two addresses belong to one
  holder, and the twin reads critical."). Otherwise the word stays and the
  block shows no `raised_by`. The body never lowers a word. A broken or
  missing field leaves the block out. A party of a token answer, and a
  transaction party with the full check, carries the same `body`; a
  screened transaction party takes the raised word.
- `category`, `type` and `role` show the card's strongest category from
  `categories` (malicious, then suspect, then victim; `suspect` reads
  `pattern` only on an older card) with the type and role of its first case judgement. They set no
  word.
- The word is computed from the entries and the served card dictionary, so a
  dictionary merged on `main` changes every answer within the hour.
- `exposure` lists the partners that carry a word of `medium` or above, each
  with its own word and reasons, computed by the same rule. A risky partner
  never changes the address's word. `pattern_partners` counts the partners
  with a judgement (`suspect`, or `pattern` on an older card) and no word of `medium` or above. A token contract and
  the zero addresses are left out and counted in `left_out`.
- `exposed` is present only when the node carries the `exposed` property
  (JSON text, an array with one block per scam kind, sorted by `scam_kind`).
  Each block holds `grade` (always `exposed`), `band` (`top`, `high` or
  `raised`), `scam_kind` and its name, `steps`, `path` (the trail id),
  `path_address`, `way` (addresses, nearest the address first),
  `link_payments`, `link_two_way`, `day`, `profile`, `paid_once` and one
  `text`: "Exposed (high band): in the blast radius of fake-token scams, 2
  payments away: pays 0xWAY, which paid 0xPATH_ADDRESS on the path" (at 1 step:
  "paid 0xPATH_ADDRESS on the path"), with "; paid once, may be a victim"
  when `paid_once` is true. The direction is fixed: the address paid the
  first of `way`, each paid the next, the last paid `path_address`. The
  sentence never says money came to the address. The words come from the card dictionary
  (`exposed`, `exposed_band`, `scam_kind`, `paid_once`, question `exposure`).
  Exposed is a grade below proof: never evidence against the address, no
  number, and it adds no reason and never changes `risk.word`. A value that
  is not valid JSON shows nothing and is logged; an absent property says
  nothing. `exposed_pass` is never read.
- `exchange_ends` lists the exchange wallets the address paid or was paid by,
  named through the exchange lookup.
- `delegation` is present for an account whose code is an EIP-7702
  delegation: the `USE chain` `Address` read, live from the node, names a
  delegate in `delegated_to`. It holds `delegate`; `since_block`, the newest
  block of a signed authorization (`SIGNED_AUTHORIZATION` to an
  `:EvmAuthorizationRequest` with eligibility `eligible_envelope` and
  recovery status `recovered`) whose delegate is this one (`null` when none
  is read); `delegate_capabilities`, the capability words of
  the delegate's `Contract` read, and `delegate_classified` (`false`: not
  classified yet, never safe); `signer_facts`, the account's own delegation
  facts from its card (`REPLAYABLE_AUTHORIZATION`: it signed a delegation
  that works on every chain; `REDELEGATION_STORAGE_CLASH`: it moved between
  two delegates that keep their state in the same place); and `undo`: a
  signed delegation to the zero address removes it. The delegate words say
  what the delegate lets anyone do: `unguarded_call` (any caller can make it
  call any address with its value), `open_initializer` (whoever calls its
  setup first owns the account), `unbound_signature` (a signature it accepts
  can be reused for another call), `plain_storage` (its state sits where
  another delegate also writes), `trusts_plain_caller` (it trusts that its
  caller is a plain key, which a 7702 account is not). It is absent when the
  account runs no delegate, or delegates to the zero address. `not_read`
  names `delegation`, `delegation_since` or `delegate_capabilities` for a
  read that did not answer. These are facts: they never change `risk.word`
  and are never called a scam.
- `auth_kind`, `auth_scheme` and `auth_all` say how the account proves it
  owns its address, read from the same properties of the address card. They
  are present only where the chain holds the fact. `auth_kind` is one of
  `classical` (one ordinary signing key), `delegated` (it runs an EIP-7702
  delegate), `smart_account` (a contract account its owners sign for, with a
  key or a passkey), `pq_ml_dsa` and `pq_slh_dsa` (a post-quantum key),
  `rotating` (a hashed key commitment that rolls to a new key), `pq_h160`
  (an EVM address bound to a post-quantum key) and `recovered` (the chain
  recorded a recovery of the account to a post-quantum key). An account with
  several kinds shows the strongest (`recovered`, then the post-quantum
  kinds, `rotating`, `smart_account`, `delegated`, `classical`) and lists
  the others in `auth_all`. `auth_scheme` names the
  scheme behind the kind, such as `secp256k1`, `eip7702`, `p256` or
  `ml-dsa-65`. A kind is a fact, never a risk: a post-quantum, delegated or
  smart account is not by itself a risk, and the kind never changes
  `risk.word`. A value the proxy does not know is left out.
  `meta_network_capabilities` lists the kinds each network serves in
  `auth_kinds`.
- The node is read first, alone, in its own call. A hub has its
  counterparties not ranked: the two partner reads are not sent,
  `exposure.hub` is `true` with its `degree_total`, `counterparties_read` is
  `0`, and `not_read` names part `counterparties` with code `hub`. Ask about
  one counterparty, or one token, instead. The word still comes from the card
  and the model. Two kinds of address are hubs:
  - the zero address `0x0000000000000000000000000000000000000000` and the
    dead address `0x000000000000000000000000000000000000dead`, whatever
    their `degree_total`. `degree_total` counts money links only, and these
    two hold millions of mint and burn links besides;
  - any other address whose node has more than 50,000 links
    (`degree_total`), such as a pool manager. A node with no `degree_total`
    is not a hub.
- `not_read` names a partner, marks or delegation read that did not answer,
  with its code; the answer still stands. A failed address read is an error.
- With `surroundings: true` the answer adds the nodes (at most 60) and the
  `FLOWED_TO` links behind it, built from the same reads, for a host that
  draws.
- The answer holds facts and measures only: no summary, no advice, no
  verdict. The host writes the judgement.

`cia mcp call aml_address_risk network=robinhood address=0x...` and
`cia workflow aml-address-risk --network robinhood --address 0x...` run the same
screen in a terminal.

`aml_evm_token_risk` screens one token contract or one pool, built on the address
answer. It takes the same three arguments. The node's labels decide what was
asked: a node with `Pool` is a pool (a launchpad pair carries `Token` and
`Pool`, and `Pool` wins), and so is a pool manager the exchange registry
lists; a node with `Token` is a token, and any other
address is answered with its own word only, to be asked again with
`aml_address_risk`. At most six `graph_query_batch` calls of at most 20
reads each, on `USE topology`, with the buy check's reads on `USE facts` and
`USE chain`. The first reads the subject's node alone; a hub's partner reads
are never sent, as for `aml_address_risk`:

```mermaid
flowchart LR
    B0["call 1<br/>the subject node alone:<br/>found, what it is, its link count"] --> B1["call 2<br/>senders and receivers (never for a hub),<br/>deployment, adders, removers, assets"]
    B1 --> B2["call 3, a token<br/>pools and providers by asset (both directions, first),<br/>founder, factory, gas wallets,<br/>Contract read, Holder read, first adders"]
    B1 --> P2["call 3, a pool<br/>its tokens and its deployer"]
    B2 --> B3["call 4<br/>the 10 biggest pools with their own address:<br/>node and deployment"]
    B2 --> L4["call 4, beside it<br/>the 5 biggest: the first adder's removal<br/>and the pool's first trade"]
    L4 --> L5["call 5<br/>the block time of each removal<br/>after the first trade"]
```

- The founder is the wallet that sent the deployment (`tx_origin`, else the
  deployer). The factory is the contract that deployed it, when the
  deployment kind is `factory`. Its `name` comes from the exchange registry
  row of the factory (`named_by: 'registry'`). A token factory with no row of
  its own, such as the Virtuals token factory, which creates tokens and no
  pools, is named from the token's `launchpad` identity: the first part of
  its value (`virtuals:CIA:graduated` gives `virtuals`) is the registry key
  (`named_by: 'launchpad'`). Otherwise `name` and `named_by` are `null`.
  The founder carries the full address answer: its word, its
  `exposure` and its `exchange_ends`.
- `risk.word` is the highest of the token's own word, its founder's word and
  each detailed pool's own word. `raised_by` (`token`, `founder` or `pool`)
  and `raised_by_address` say whose, and `set_by` how that word was set
  (`none` when unscored); `risk.own` is the token's own block and
  `risk.score` its own model score. A factory, a gas wallet (the first three
  accounts that paid the founder), an adder and a remover carry their own
  word and never raise it. A pool manager raises nothing. A pool answer
  carries the pool's own word only.
- The pools come from four whole-chain reads, first in their batch, two
  per direction (`ADDED_LIQUIDITY` into the pool, `REMOVED_LIQUIDITY` from
  the pool to its receiver), each by the token as `asset`:
  - a grouped read, one row per pool address (500 at most): its distinct
    providers, this token's USD sum and its events. It gives the exact
    `pools_found`, and each pool's `providers` and `token_side`;
  - a rows read, one row per pool and provider (200 at most), the biggest
    first. It gives the 5 biggest adders or removers of each pool.
    A read that is refused or times out is named in `not_read`; the other
    reads still answer. When the grouped read does not answer, the pools,
    providers and sums come from the rows read, as far as it reaches.
- A pool row is one address. The pools inside one pool manager (the manager
  of a vault exchange in the exchange registry, such as Uniswap v4) are
  answered as one row for the manager, not pool by pool: `is_manager: true`,
  `pools_inside: null`, its providers and this token's side. Its node sums
  are the manager's whole book, so `liquidity` is `null`, and it has no
  word. A manager asked about itself sends no adders, removers or assets read
  and lists none (`adders: []`, `removers: []`, `pool_tokens: []`): its
  parties and its tokens are answered per token, so ask the token.
- Every pool row carries `exchange`, the registry name by its manager or
  its factory, else `null`; `providers` (distinct adders of this token);
  and `token_side` (this token added and removed; `removed_usd` is `0` when
  the grouped removals read answered under 500 rows with no row for the
  pool, and `null` when that read did not answer, came back full, or the
  pool's removals carry no price). A pool with its own
  address, among the 10 biggest, adds its node: its own word in `risk` and
  both sides of `liquidity`.
- `pools_found` counts every pool address of the token, exact up to 500.
  The 10 biggest by tokens added are detailed (`detail: true`); a pool
  beyond them keeps its providers and `token_side`. `pools_truncated` says
  when more pools exist than are detailed; a grouped read full at 500 is
  named in `not_read` as part `pools` with code `truncated`.
  `parties_truncated` says a rows read came back full, so the adders and
  removers of a pool may miss a party; `not_read` names it as part
  `pool_parties` with code `truncated`.
- A USD sum with no priced link is `null`, never `0`.
- A token answer carries the buy check: three facts a buyer may cite. None
  changes `risk.word` or `set_by`, and none is called a scam.
  - `contract`: what the code lets its owner do, from the `USE facts`
    `Contract` read by the token address: `capabilities` (such as the owner
    can mint new tokens, block an address, pause transfers, replace the
    code), `observed` (what the chain shows it did) and `classified`
    (`false` when the read gives no row: not classified yet, never safe).
  - `liquidity_pull`: per pool, the 5 biggest with their own address, the
    first liquidity adder (the oldest `ADDED_LIQUIDITY` link of the token
    into the pool) and what it took back out on `REMOVED_LIQUIDITY`.
    `removed_share` is removed over added in base units. The links are
    lifetime sums with their first and last block, so the share counts every
    removal of the first adder; it is `0` when its last removal came at or
    before the pool's first trade (the lowest first block of the `SWAPPED`
    links into the pool), and `null` when the first trade is not known.
    `removed_after_first_trade_utc` is the time of its last removal when that
    came after the first trade.
  - `holders`: the 10 top holders from the `USE facts` `Holder` read
    (`MATCH (h:Holder {asset_contract: "0x…"}) RETURN h.holder_address,
    h.balance_raw, h.applied_through_height LIMIT 10`), their balances in base
    units and `through_block`, the lowest block every balance is applied
    through. `top10_share` is given only when the total supply is known.
  - A part whose read fails or is refused is absent and named in `not_read`
    (`contract`, `liquidity_pull` with its `pool` for one pool, `holders`).
    A server that does not serve the `Holder` read yet refuses it: then
    `holders` is absent and `not_read` names `holders`. A `Holder` read with
    no row means the holder table has not reached the token yet: `holders` is
    absent and `not_read` names `holders` with code `not_filled`, never an
    empty list that reads as "no holders". Its reason names the block the
    holder table is filled through, read from the chain head
    (`holders_through_block`), when the server serves it; a listed `holders`
    part gives that block as `through_block`.
  - The tool sends its graph batches one after the other, never two at once:
    the hosted free tier lets a caller hold one request open, and a request
    sent beside it is asked to pay.
- `not_read` names every part that did not answer (`pools`,
  `pool_removals`, `founder`, `factory`, `gas_wallets`, a pool's `pool`,
  `contract`, `liquidity_pull`, `holders`, and more), with its code: the code the refusal names, such as
  `query_timeout`, `family_behind` or `anchor_missing`. A part not read is
  never "none found". A failed subject read is an error.
- With `surroundings: true` the answer adds the nodes (at most 60; partners
  are dropped first, then removers, then adders) and the `FLOWED_TO`,
  `DEPLOYED_CONTRACT`, `ADDED_LIQUIDITY` and `REMOVED_LIQUIDITY` links
  between them.
- The answer holds facts and measures only: no summary, no advice, no
  verdict.

`cia mcp call aml_evm_token_risk network=robinhood address=0x...` and
`cia workflow aml-token-risk --network robinhood --address 0x...` run the same
screen in a terminal.

`aml_transaction_risk` answers one mined transaction: who is on each side and
how risky each is (know your transaction). It takes `network`, `tx_hash`, the
optional `me` (the user's own address) and the optional `surroundings`. It is
built on the address answer, and sends its reads one batch at a time, each of
at most 20 reads and at most 5 `USE chain` reads:

```mermaid
flowchart LR
    B0["batch 1<br/>the chain Transaction row, the facts rows by hash<br/>(TRANSFER, SWAP, LIQUIDITY_*, BRIDGE_CROSSING),<br/>with me: me's TRANSFER rows by hash and me"] --> B1["screen<br/>one list read per 25 parties,<br/>the node columns of the address read"]
    B1 --> B2["full checks<br/>the rest of a direct aml_address_risk call:<br/>partner reads (never for a hub), marks, delegation"]
    B2 --> B3["the delegate's Contract read,<br/>only for an account that runs one"]
```

- The parties are the chain row's sender, called contract and created
  contract, and both ends of every facts row, never the zero or the dead
  address (a mint or a burn) and never `me`. A token contract is the `asset`,
  never a payer or a payee.
- `me` picks the side: received checks the input side (who paid), sent the
  output side (who was paid), otherwise both. A party of the other side is
  screened only and never raises the word.
- The full check goes to the sender, every counterparty of `me` and every
  checked-side party with any risk, with no cap; of the rest, dust (under
  1 USD in all) is dropped and the 20 that moved the most USD get it.
- `risk.word` is the highest of each checked-side account's word and each
  other checked-side party's label or mark level; `raised_by` names the
  party. A model score of a contract, a token or a pool never raises it.
- `touches` lists the malicious, sanctioned, mixer and pattern parties, at
  the party (`step` 0) or one partner away (`step` 1, `via` the party). A
  touch never changes a word.
- A facts read cut at 200 rows sets `movements_truncated` and is named in
  `not_read`; a transaction newer than the warehouse names `movements`. A hash
  with no chain row answers `found: false` after batch 1.
- On `bittensor`, `tx_hash` also takes an extrinsic: the block, a dash and the
  extrinsic number, such as `5913583-11`. Batch 1 is then two: the Block row,
  which gives the day, then the facts rows by the id and that day. The payer
  and the payee are the parties, and no signer is named. An id with no movement
  answers `found: false` and says why in `not_read`. `me` is an account key.
  Version 3 takes a hash only.
- The answer holds facts and measures only: no summary, no advice, no
  verdict. A payment not signed yet has no hash: check its recipient with
  `aml_address_risk`.

`cia mcp call aml_transaction_risk network=robinhood tx_hash=0x... me=0x...` and
`cia workflow aml-transaction-risk --network robinhood --tx-hash 0x... --me 0x...`
run the same check in a terminal. For a TAO payment, use
`network=bittensor tx_hash=5913583-11`.

`trade_evm_volume_origin` says who made one token's DEX volume over the last 30 UTC
days and today, and who is net buying or selling it. It takes `network` and
`token`: the ticker as the user wrote it (`$PONS`, `PONS`) or the contract.
The optional `as_of` (a UTC day, `YYYY-MM-DD`, at most 365 days back) pins
the 30 days that end on that day; it rides on the anchor of every facts
lookup, and `window` gives the days the server read.

- A ticker is resolved in code, by the same Asset read as
  `meta_evm_token_lookup`. "Verified" means listed (`verification_source` names
  `coingecko`, `uniswap` or `rhj_assets`) when any contract is, else verified
  by DEX pools alone. Then: the one verified contract; with two or more verified,
  the busiest when it made 90 % or more of their swaps in the window
  (`verified_busiest`, the others listed with their swaps); with none
  verified, the oldest contract traded in the window. Otherwise no volume and
  the candidates (`resolution.stopped`). A given
  contract is read as given, and `copy_of_verified` says when a verified
  token with the same symbol is another contract.
- Every total and share denominator is a full sum the graph server makes:
  `TokenWindow` (one row, every swap of the window) and `TokenDay` (each day
  in full), and one sum over every liquidity link of the token. A list only
  names wallets: `TokenWallet` (the 50 biggest by volume), `TokenNetBuyer`
  and `TokenNetSeller` (25 each, ranked by net over the whole window).
- The rule set `volume-origin@v1` gives each of the 50 biggest wallets one
  kind by the first rule that matches: `contract_trader`, `bot_farm`,
  `volume_ring`, `round_trip`, `high_frequency`, `spread`. Every other
  wallet is `tail`: the total minus the classified wallets, never guessed.
- Liquidity cycling is lifetime: the share of all liquidity added that a
  party took back within 10 % at one of the 10 biggest pools, over 50 or
  more events.
- At most four `graph_query_batch` calls after the ticker lookup: the five
  facts lookups; the wallets' nodes (25 a read), the liquidity sums and the
  10 biggest pools; then the first payers of the 20 biggest plain wallets
  and the parties of the 10 biggest pools, sent together. A read that is
  refused or times out is named in `not_read`, never shown as zero.
- Closed days and today: `TokenWindow` names the last closed day
  (`sealed_through`) and `TokenDay` marks each day `closed` or `open`. The
  answer carries `window.closed_through`, `window.open_days` and one
  sentence, `window.days_note`: closed days run through that day, summed in
  full, and the last open day is today so far. A server that names no closed
  day gets no such fields; a server that does not serve the two properties
  is read again without them, once, by the tool itself.
- A read refused for the server's memory or CPU limit
  (`facts_query_memory_limit`, `facts_query_cpu_limit`) is named in
  `not_read` with the reason "this token could not be read in one window".
  When that read is `TokenWindow`, the answer names the token and holds no
  volume. The same call meets the same limit, so the tool never asks for it
  again.
- The answer states shares and wallets: no word for the token, no trade
  call. The skill `chain-insights-volume-origin` and the tool description
  carry the word rules.

`cia mcp call trade_evm_volume_origin network=robinhood token=PONS` and
`cia workflow trade-volume-origin --network robinhood --token PONS [--as-of 2026-11-29]` run the same
read in a terminal.

`aml_top_counterparties` answers "who received the most from this address, or
sent the most to it, in the last N days" in one call. It takes `network`,
`address`, `side` (`receivers`, the default, or `senders`), `days` (1 to 30,
default 7: the last whole UTC days plus today so far) and `limit` (1 to 20,
default 10).

- One `USE topology` read, anchored on the address: its `FLOWED_TO` links in
  the asked direction that were active in the window, the 100 biggest by
  lifetime total.
- A link first seen inside the window is exact (`basis: exact`): its lifetime
  totals are its window totals. A link first seen before the window is only
  bounded by its lifetime total. The tool reads such a link day by day on
  `USE facts` (one count and one sum per day, at most 20 days a batch), the
  biggest bound first, and only while it could still reach the list
  (`basis: day_reads`). At most 12 batches are sent; a link left unread is
  `basis: at_most`.
- `complete` is false when a link left unread, or a link beyond the 100 read,
  could still change the list. A day with no price adds no USD and is counted
  in `unpriced_transfers`.
- A failed first read is an error, never an empty list.

`cia mcp call aml_top_counterparties network=robinhood address=0x... side=senders days=7`
runs the same read in a terminal.

`aml_bridge_top_wallets` answers "which wallets received the most from a
bridge, or sent the most out through one, in the last N days" in one call. A
bridge is not an address in the graph: it is a `:Chain` endpoint with
`BRIDGED` links, so `aml_top_counterparties` cannot answer it. It takes
`network`, `direction` (`arrivals`, the default, or `departures`), `days` (1
to 30, default 7), `limit` (1 to 20, default 10), and optionally `endpoint`
(the bridge endpoint, 0x plus 40 or 64 hex) with `remote_network`.

- The links carry block heights, not times. Two `USE chain` reads, the head
  and one block a guess back, give the block rate, and from it the first
  block of the window (`window.from_height`, about `window.from_about_utc`).
- With no `endpoint`, one `USE topology` read ranks the endpoints active in
  the window by wallets, summed over event kinds; the busiest is picked and
  the top five are listed in `endpoints`.
- One `USE topology` read, anchored on the endpoint, returns its links active
  in the window, at most 200, most crossings first. Wallets are ranked by
  crossings, each with its assets and amounts in token base units, as text.
  A crossing has no price: there is no USD.
- `basis: exact` when every link of the wallet started in the window;
  `basis: at_most` when the wallet used the bridge before it, so its counts
  are lifetime counts. `complete` is false when the read hit 200 links.
- A failed read is an error, never an empty list. No crossing in the window
  is an empty answer.

`cia mcp call aml_bridge_top_wallets network=robinhood days=7 direction=departures`
runs the same read in a terminal.

## Host parity

**A rule a host never loads does not exist for that host.** Each host loads a
different part of what this package ships:

| What a host loads                                                   | Claude Code | Desktop Code mode | Codex | Hermes | scout agent    | Desktop chat / claude.ai |
| ------------------------------------------------------------------- | ----------- | ----------------- | ----- | ------ | -------------- | ------------------------ |
| skill files (`cia setup`)                                           | yes         | yes               | yes   | yes    | copied, 2 of 6 | no                       |
| server instructions                                                 | yes         | yes               | yes   | yes    | yes            | no (ignored)             |
| `meta_rules`                                                        | yes         | yes               | yes   | yes    | yes            | no (never called)        |
| tool descriptions                                                   | yes         | yes               | yes   | yes    | yes            | yes                      |
| result `hint`                                                       | yes         | yes               | yes   | yes    | yes            | yes                      |
| protocol tool doors                                                 | yes         | yes               | yes   | yes    | yes            | yes                      |
| task context `meta_session_context`                                 | yes         | yes               | yes   | yes    | yes            | yes                      |
| token door `meta_evm_token_lookup`                                      | yes         | yes               | yes   | yes    | yes            | yes                      |
| exchange doors `meta_exchange_lookup`, `aml_exchange_deposit_check` | yes         | yes               | yes   | yes    | yes            | yes                      |
| address risk `aml_address_risk`                                     | yes         | yes               | yes   | yes    | yes            | yes                      |
| token risk `aml_evm_token_risk`                                         | yes         | yes               | yes   | yes    | yes            | yes                      |
| transaction risk `aml_transaction_risk`                             | yes         | yes               | yes   | yes    | yes            | yes                      |
| Bittensor `trade_bittensor_subnet_activity` | yes | yes | yes | yes | yes | yes |
| volume origin `trade_evm_volume_origin`                                   | yes         | yes               | yes   | yes    | yes            | yes                      |
| top counterparties `aml_top_counterparties`                         | yes         | yes               | yes   | yes    | yes            | yes                      |
| bridge top wallets `aml_bridge_top_wallets`                         | yes         | yes               | yes   | yes    | yes            | yes                      |

The scout agent pins the CLI by version in its image and copies only
`chain-insights-cypher` and `chain-insights-virtuals` into its project, yet asks
an exchange question by name every run. Until 0.69.0 that question ran with no
exchange skill: the same gap as Desktop chat. From 0.69.0 the door answers it.

```mermaid
flowchart LR
    Q["a question that names an exchange"] --> D["meta_evm_dex_lookup<br/>the tool door, read by every host"]
    Q --> S["skills/chain-insights-dex*<br/>read by hosts that load skills"]
    S -->|"step 1"| D
    D --> R["addresses, pools, first reads, hint"]
```

The rule:

1. A protocol skill ships with a tool door: frontmatter `door: <tool>`, or
   `door: <tool>, <tool>` for a skill with two doors.
   `chain-insights-aml-exchange` has two: `meta_exchange_lookup` for an
   exchange by name and `aml_exchange_deposit_check` for one address.
   The risk skills `chain-insights-address-risk`,
   `chain-insights-token-risk`, `chain-insights-transaction-risk` and
   `chain-insights-volume-origin` open on `aml_address_risk`,
   `aml_evm_token_risk`, `aml_transaction_risk` and `trade_evm_volume_origin`. Their
   question is one address, token, pool or transaction, so they name no
   exchange.
2. Each door's description carries the rule the skill opens with, and names
   the skill's trigger words.
3. The skill names the door as its first step.

The subscription rules travel the same way. The descriptions of
`account_subscription_status`, `account_subscription_topup` and `account_wallet_topup` carry them:
buying is `cia subscription buy` in a terminal, an agent never buys, and $CIA
sent by hand to any other address is not credited. The core skill repeats them
as its rule 12. `tests/subscription-rules.test.ts` holds both.

A token named by its ticker takes the same path. The `meta_evm_token_lookup`
description carries the rule (tickers collide, zero candidates is an answer,
never search the web), the `graph_query` description sends a named token to
it, and the core skill `chain-insights-cypher` repeats it as a row of its
question table.

The behaviour kinds of busy accounts (`behaviour_kind`, `behaviour_group`)
take the path of the judgement marks. The `graph_query` description carries
every kind in plain words and the rule: a behaviour kind describes automation
or volume, it is not a risk signal by itself, and an answer never presents it
as an accusation. The server instructions and `meta_schema` say the same, and
the core skill repeats it in its section "Behaviour kinds".
`tests/behaviour-kinds.test.ts` holds every surface to it.

A host that loads skills gets both. A host that loads none gets the door.
`tests/host-parity.test.ts` checks it: every
`skills/chain-insights-<protocol>/SKILL.md` has a door, the door is in
`LOCAL_TOOL_NAMES` of `src/mcp/proxy.ts`, and its description names the
skill's trigger words. The core skill `chain-insights-cypher` is exempt: its
door is `meta_rules` plus the `graph_query` description.

## Views in Claude

Claude Desktop and Cowork sessions on your computer draw MCP Apps views next
to a tool answer. The local proxy serves every view itself. The Chain Insights
Graph endpoint serves data only:

- `ui://chain-insights/view` is one HTML file shipped in the package. It draws
  a `graph_query` answer from its column names: rows with `from_address` and
  `to_address` columns draw a graph (optional columns: `amount_usd_sum`,
  `tx_count`, `first_seen_timestamp`, `last_seen_timestamp`, `link_kind`,
  `from_labels`, `to_labels`, `from_is_exchange`, `to_is_exchange`; the list is
  `src/mcp/graph-row-columns.ts`, and `tests/graph-row-columns.test.ts` holds
  the view, the hint and the recipes to it), rows with a `day`, `date` or `*_timestamp` column
  and number columns draw a chart, and any other rows draw a table. It also
  draws the balance for `account_usage_status` and `account_subscription_status`.
  Nothing is fetched at run time. The proxy has no tool that composes a picture
  for the model: the model writes its own `graph_query`.
- In the money flow graph, one click on an address shows its details in the
  side panel; a double click (or Shift+Enter) loads its senders and receivers
  and rings the address, and a second double click folds them back. A click on
  a link shows its details and its transfers in pages of 25 in the same panel;
  the other links dim and come back with a click on the empty canvas. Gravity
  is the first layout, and an expansion settles around the address that was
  opened; Tree (senders left, receivers right, newest activity first) is one
  click away. The table follows the drawing, expansions included. Reset
  returns to the first answer. Outside the drawing, addresses are shown in
  full.
- `graph_expand` runs on your computer and answers the clicks in a picture. It
  takes `{network, address, in_offset?, out_offset?}` to load the newest senders
  and receivers of one address, up to 250 a side. That is at most five anchored
  topology `graph_query` reads: the node, then two reads a side, because one
  reply holds at most 200 rows. A side that ends early skips its second read.
  A busy address shows fewer, so the answer stays under 140,000 characters.
  The answer says how many senders and receivers are not loaded yet. On a lane
  whose `money` family lists `ROUTED_TO`, each side reads `FLOWED_TO` and
  `ROUTED_TO` together, newest first, so the 250 a side count both. A route is
  one step that changes the asset: who paid through an exchange and who got
  the bought asset, never a router or a pool. Its edge carries `link_kind`
  `ROUTED_TO`, `bought_usd` and `swap_count`; a funds edge carries
  `FLOWED_TO`, and a pair with both is one edge, `FLOWED_TO, ROUTED_TO`, with
  the sums added. The drawing shows a route as a dashed line with a swap mark,
  and a pair with both as the funds line with the mark; the legend names the
  two. A swap the address made for itself is a self edge, named in the text
  answer and drawn as a note under the address ("Swapped for itself, 3
  swaps"). On that lane the answer only says whether more remain (at least one),
  because the address counts name funds only. Any other lane gets the reads
  of 0.82.0, byte for byte. Or it takes
  `{network, from, to, day}` to list the transfers between two addresses on one
  UTC day, newest first, at most 50 (one `USE facts` `graph_query` read). With
  `limit` (1 to 50), and `skip` and `first_day` as the answer's `next` cursor
  hands them back, it lists a page of transfers from that day back across
  days, at most seven facts reads (a week) a call, never before `first_day`; the view's
  "More transfers". With `{network, address, details: true}` it answers the
  lifetime totals, counts, role and labels of one address in one topology
  read; the view fills its panel with it when the rows of a query carried no
  totals. Each read is billed as a graph query. A malformed address, a
  malformed day, a limit outside 1 to 50 or an offset over 10,000 is refused
  before any read and costs nothing.
- `graph_expand` carries `_meta.ui.visibility` `["app"]`: the view calls it,
  and hosts keep it out of the model's tool list.
- The endpoint's own `ui://` resources and `_meta.ui` are not forwarded.
- The answers of `graph_query` and `graph_query_batch` are
  `chain-insights.result.v2` replies (see "The reply of every investigation
  tool"); the endpoint's own text is kept unchanged behind `page.raw`.
- `account_wallet_topup` draws `ui://chain-insights/topup`: the wallet address, its QR
  code, Base Mainnet and USDC, in Claude's light or dark theme. The view signs
  nothing and sends nothing. Only the local proxy offers it.
- `account_subscription_topup` draws the same view with Robinhood Chain and $CIA, and
  its answer carries the $CIA and ETH balances. It takes no arguments and
  names only the user's own wallet. No tool buys: the user runs
  `cia subscription buy --days N` in a terminal.
- `account_subscription_status` takes no arguments. The server reads the wallet
  from the `X-CIA-Wallet-Proof` header the proxy signs, in paid and in debug
  mode. With no wallet, or a wallet whose key is public, there is no proof and
  the server answers `wallet proof required`.

Claude Code draws no views. Every tool answers in full as text.

Remote graph tools are discovered from the configured Chain Insights Graph endpoint.
The minimum graph primitive surface is `graph_query` and `graph_query_batch`;
backends can also expose capability metadata such as `network_capabilities`.
Chain Insights presents this as local, prefixed metadata through
`meta_network_capabilities`. The proxy repeats the backend's network list and
adds one field to a network it knows: `auth_kinds`, how the accounts of that
network prove they own their address, the `auth_kind` values
`aml_address_risk` answers there (robinhood: `classical`, `delegated`,
`smart_account`).

The CLI keeps these catalogs distinct: `cia workflows` lists high-level CIA
workflow tools, while `cia mcp tools` lists remote GraphRAG tools and caches
that schema for 24 hours. `cia networks` reports the network list.
`cia mcp networks` exposes the full network capability matrix, with each
network's advertised remote tools. Use `cia mcp tools --refresh` after a
backend tool change.

`cia network <name>` shows how far one network is indexed:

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

Use `cia mcp call graph_query` or `cia mcp call graph_query_batch` for
agent-authored graph reads.

`account_usage_status` is a Chain Insights proxy tool. On hosted Chain Insights Graph
backends it can reflect remote quota telemetry. On backends without a quota
tool, it returns a local unmetered primitive-backend status.

Graph queries take full blockchain addresses directly and return blockchain
addresses as the public result surface. The graph is address-grain, so there
is no identity-resolution step. Never shorten an address.

## Auth Modes

Local debug mode:

```bash
cia debug on --token chain-insights-dev-debug --endpoint http://localhost:8012/mcp
cia mcp tools --refresh
```

Invited tester access key mode:

```bash
cia access-key set ci_test_REDACTED --endpoint https://mcp.chain-insights.ai/
cia access-key status
```

Daily free-tier graph usage:

```bash
cia mcp call account_usage_status
cia mcp call graph_query \
  network=robinhood \
  "query=USE topology MATCH (n) RETURN count(n) AS count LIMIT 1"
```

Free `graph_query` and `graph_query_batch` calls require a signature.
`cia` signs automatically with a local key before wallet setup. No account is needed.
Unsigned free graph queries are rejected. The [shared free pool](../README.md#free-tier)
has 250,000 units per day. An installation can use up to 1,250 units or
2,500 with context sharing. Users and agents on the same public IP share a
25,000-unit limit. Daily limits reset at midnight UTC. A query costs its rows or its time on the database, whichever
is larger, and at least 5 units. Rows are one unit for each returned row,
node, edge or list element; time is 100 units a second on the database. Each
answer states `billed_units` and `billed_by` (`answer`, `time` or `floor`)
([README](../README.md#billing-units)).
Schema reads (`meta_schema`) cost nothing on every door.
`account_usage_status` shows the installation, network and shared balances.
On HTTP 402, `X-CIA-Free-Spent: global` means a shared limit stopped the call.
`X-CIA-Free-Full` names the limit (`units`, `calls` or `slots`).
`X-CIA-Free-Until` gives the retry time when known.
Wallet users receive the same free tier first. Once it runs out, x402 can
pay for further calls from a funded wallet.

The free tier includes `graph_query_batch`. Pay as you go on x402 (and the ACP
offering) costs one cent per 100 units. Paid per call in USDC, the queries of
one minute add up and round up to the next cent together. It has no daily limit and no rate
limit for paying agents. A subscription costs 4 USD a
day and gives 100,000 units (10 USD) a day at 60 requests a minute; the user
buys it with `cia subscription buy --days N` for $CIA.
Use explicit LIMIT and pagination in your query when you want bounded result
sets.

### CLI Output And Tool Versions

The CLI renders JSON graph results as a readable summary and table by default.
Use `--json` for indented machine-readable output:

```bash
cia mcp call graph_query \
  network=robinhood \
  "query=USE topology MATCH (a:Address) RETURN a.address AS address LIMIT 10"

cia mcp call --json graph_query \
  network=robinhood \
  "query=USE topology MATCH (a:Address) RETURN a.address AS address LIMIT 10"
```

For graph reads, install `chain-insights-cypher`. It teaches ISO GQL, the
three read layers, one query for each kind of graph search, and how to find
the fields of the graph.

Subscription in $CIA, paid on Robinhood Chain:

```bash
cia subscription topup
# Send $CIA and a little ETH on Robinhood Chain to the address it shows.
cia subscription buy --days 30
cia subscription status
```

Paid x402 mode:

```bash
cia config set graphMcpEndpoint https://mcp.chain-insights.ai/
cia debug off
cia wallet create
# Copy both keys privately, then type BACKED UP. The local wallet is unencrypted.
cia wallet topup
cia wallet approval
```

To use an existing wallet instead:

```bash
cia wallet restore
cia wallet approval
```

If `graphMcpAuthToken` is set, Chain Insights sends both
`X-MCP-Debug-Token` and `Authorization: Bearer <token>`. If it is empty,
Chain Insights uses the local spending wallet key with x402 payment
handling. `cia wallet approval` shows USDC, ETH for gas and the current
USDC allowance on Base. By itself it never signs a transaction. CIA handles
eligible approvals automatically up to 10 USDC by default.

To grant an allowance yourself, run `cia wallet approval --usdc AMOUNT`.
This can send a transaction and use ETH. CIA leaves a higher allowance
unchanged. Add `--check-only` to check without spending.

## Agent Installers

Install skills and MCP registration:

```bash
cia --claude
cia --codex
cia --hermes
```

The Hermes installer writes Chain Insights skills under the Hermes skills
directory and registers the stdio MCP proxy in the Hermes config.

For graph-language work, agents use `chain-insights-cypher`. A protocol
skill such as `chain-insights-virtuals` is installed beside it and loads only
when a question names its protocol.

## Supported Agent Setup

The supported setup targets are the same ones advertised by top-level installer
flags:

```bash
cia setup claude-code
cia setup claude-desktop
cia setup codex
cia setup chatgpt
cia setup hermes
```

`cia setup chatgpt` sets up the ChatGPT desktop app: its Codex chats run
Chain Insights. Ask there, not in a plain ChatGPT chat.

`cia setup claude` is an alias for `cia setup
claude-code`. `cia setup claude-desktop` writes the proxy into Claude
Desktop's `claude_desktop_config.json`, keeps every other entry, saves a
`.bak` copy, and refuses a file that is not valid JSON. Restart Claude
Desktop afterwards.

`cia setup codex` installs the Chain Insights Codex plugin: a local
one-plugin marketplace under `~/.chain-insights/codex-marketplace`, registered
in `~/.codex/config.toml` as `chain-insights@chain-insights`, with the skills
copied to `~/.codex/skills`. The Codex app draws the graph, chart and table
views only for a server that a plugin provides, so the plain
`[mcp_servers.chain-insights]` entry that earlier versions wrote is removed.
Every other entry in `config.toml` is kept. When the `codex` command is on
`PATH`, setup also runs `codex plugin add chain-insights@chain-insights`;
otherwise run it once yourself. Restart the Codex app afterwards. To remove
the plugin: `codex plugin remove chain-insights@chain-insights`, then
`codex plugin marketplace remove chain-insights`.

Current MCP prompts exposed by the local proxy:

- `meta-network-capabilities`
- `meta-schema`
- `meta-usage-status`
- `meta-subscription-status`
- `graph-query`
- `graph-query-batch`
- `wallet-balance`
- `meta-help`

Prompts use the current supported investigation network internally so Inspector
does not render a free-text network field. Tool calls still expose `network` as
an enum input where the Inspector can render a dropdown.

Useful prompt text:

```text
Use Chain Insights `meta_network_capabilities`. Report the supported networks and
available tools exactly as returned.
```

```text
Use Chain Insights graph_query on network robinhood with:
USE topology MATCH (a:Address)
RETURN a.address AS address, a.network AS network, a.labels AS labels
LIMIT 10
```

```text
Use Chain Insights graph_query_batch on network robinhood with these read-only Cypher queries:
1. USE topology MATCH (a:Address) RETURN count(a) AS count LIMIT 1
2. USE topology MATCH (src:Address)-[f:FLOWED_TO]->(dst:Address) RETURN src.address AS source, dst.address AS target, f.amount_usd_sum AS amount_usd_sum LIMIT 3
```

```text
Use Chain Insights `account_wallet_balance`. Show the wallet address, payment network,
token, and amount exactly as returned.
```

## Inspector Validation

Inspect a local Chain Insights Graph endpoint directly:

```bash
npx @modelcontextprotocol/inspector \
  --cli http://localhost:8012/mcp \
  --transport http \
  --method tools/list \
  --header "X-MCP-Debug-Token: chain-insights-dev-debug"
```

Inspect the local Chain Insights proxy:

```bash
npx @modelcontextprotocol/inspector \
  --cli chain-insights-mcp-proxy \
  --method tools/list
```
