---
name: chain-insights-dex
door: meta_evm_dex_lookup
description: Use when a question names a decentralized exchange by name with no address — Aero, Aerodrome, Velodrome, up., Raphael, Topaz, Uniswap, Balancer, PancakeSwap, Trader Joe, Curve, Metric, Penguin — or asks who trades on, sold into, bought from or provides liquidity on an exchange or a DEX, which pools an exchange has, how to trace money through a swap, or which wallets have a trader role in a token market.
---

# Chain Insights: exchanges by name

Load `chain-insights-cypher` first. Its answer rules hold here, and these
four hold even when it cannot load:

- Write every address in full, 42 characters, every time. Never shorten
  one with `…` or `...`, not even for a repeat mention.
- A transfer moves tokens: "tokens worth about N USD", never "sent N USD".
  Write USD after the number, never a dollar sign.
- Never print the query, its `USE` line or its `LIMIT` in the answer. Write
  a time from its `_utc` twin.
- No drawn graph in text.

This skill turns an exchange's name into the addresses a query needs, finds
the exchange's pools, and follows the plain trail. For an exchange name, start with
the `meta_evm_dex_lookup` tool. For a trader role, use the reads below. Three trail-type skills
add the step past the contract a swap names:

| Trail | The contract past the swap | Load |
|---|---|---|
| plain | none: the swap's recipient is the buyer | this skill |
| gauge | a router | `chain-insights-dex-gauge` |
| vault | one pool manager that holds every pool | `chain-insights-dex-vault` |
| launchpad | a bonding curve, then its first pool | `chain-insights-dex-launchpad`, or `chain-insights-virtuals` for Virtuals |

The queries are in [reference.md](reference.md).

## Is this wallet a trader? Who trades this token?

Use one `graph_query` on the selected EVM network. If the network is unclear,
ask which one. Never combine networks. On Bittensor, use the EVM address
for `bittensor_evm` and the subnet guide for a native coldkey. Replace
the sample address with
a lowercase 20-byte hex address starting with `0x`. Keep field names and
order. Use `trader` for a wallet. If it has no trader properties, say it
has no card. Describe only trades you can verify.

```cypher
USE topology MATCH (a:Address {address:'0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'})
RETURN a.address AS address, labels(a) AS marks,
 a.trader_kind AS trader_kind, a.trader_status AS trader_status,
 a.trader_habits AS trader_habits, a.trader_rule AS trader_rule,
 a.trader_result_amount AS trader_result_amount,
 a.trader_result_unit AS trader_result_unit,
 a.trader_result_from AS trader_result_from, a.trader_result_to AS trader_result_to,
 [] AS blocked LIMIT 1
```

Use `traders` for a token contract. A sale belongs to the payer and a buy
to the final recipient. A purchase through three pools gives one buyer.
Keep distinct recipients, including recognised smart accounts. Never
count a signer by default, a router, a pool or a zero net change. Using
a decentralised exchange alone does not make the wallet an exchange.

```cypher
USE topology MATCH (m:Token {address:'0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'})<-[:TRADED_TOKEN]-(a:Trader)
RETURN DISTINCT m.address AS market, a.address AS address, labels(a) AS marks,
 a.trader_kind AS trader_kind, a.trader_status AS trader_status,
 a.trader_habits AS trader_habits, a.trader_rule AS trader_rule,
 a.trader_result_amount AS trader_result_amount,
 a.trader_result_unit AS trader_result_unit,
 a.trader_result_from AS trader_result_from, a.trader_result_to AS trader_result_to,
 [] AS blocked ORDER BY address LIMIT 1000
```

Read each row in this order.

1. State `:Malicious` and `:Exchange` marks first. Check `blocked` even if the
   marks look clear. The server fills it with live labels (`malicious`,
   `exchange`), an accepted exchange claim (`accepted_exchange`), an exchange
   model inference (`gnn_exchange`) or an unverified read (`unavailable`).
   An inference proves no identity. Any block overrides an old role. Keep
   observed habits on a busy card, suppress a blocked `smart` card and omit
   blocked wallets from market lists. A missing check also withholds the role.
2. With neither mark and an empty `blocked` list, read `trader_kind`.
   For `bot`, say “trades by a stated rule” and quote `trader_rule`. For
   `smart`, say “earned over these days” with the result. List only these
   two kinds for the requested market, once per address. Flag a full
   1,000-row page as possibly incomplete.
3. Give `trader_habits` as observations. `trader_status` alone grants no role.
   A busy wallet can have `rule` without a role. For `no_rule`, say it trades
   at a high rate and no rule was found. For `too_new`, say there was too
   little history to test. Never infer a role from trades or a result.
4. Report the exact decimal result in USD and both dates,
   inclusive. This covers closed trades across the whole wallet on this
   network, even in a list for one token. If any result field is missing,
   say the result is unavailable. Do the same for missing rule or habit
   details. Never invent a value or turn a failed read into an empty answer.

`:Trader` is separate from `:SelfTrader`. It carries no risk judgement and
makes no forecast. Never present an expired forecast as current. Never
recommend copying a wallet or making a trade.

## Name the exchange: the tool, then the memo, never the user

The user names an exchange and no address. Every address the question needs
comes from `meta_evm_dex_lookup` or from the memo below. **Never ask the user
for a pool, factory or router address.**

1. **`meta_evm_dex_lookup`.** Call it first, with the network and the name as
   the user wrote it: `{"network": "robinhood", "name": "Aerodrome"}`. It
   reads the served exchange registry, takes a typo within two letters, and
   returns the exchange's key, its trail type, its factories, routers or
   pool manager, each confirmed on the graph, its biggest pools, the lag of
   each family and the first reads of its trail, every address in full.
   - `took_for` set: say which you took in one line, "I took Aero for
     areo." Then go on; ask nothing.
   - `candidates` set and `matched` null: the name fits several exchanges.
     "Balancer" is the Balancer v2 vault (Swaap v2) and the Balancer v3
     vault. Call the tool once for each key in the same turn, read both,
     and say so.
2. **The memo**, only when the host offers no `meta_evm_dex_lookup` tool.
   Compare the name with the key and the "Also written" column after
   dropping case, spaces, dots, hyphens and underscores: "alan dale" is
   Alandale, "up." is up, "uni v4" is Uniswap v4. Take a typo that is one or
   two letters away from one entry ("areo", "Aerodome", "pancakswap"), and
   say which you took in one line.
3. **Not covered.** When the tool returns `matched` null with no
   candidates, or the memo has no match, say so in one line and list the
   covered exchanges by name: "Kyber is not covered yet. Covered: Aero, up.,
   Uniswap v4, …". **Send no query for the name.** The graph has no name
   search: a `p.name CONTAINS`, a `labels CONTAINS`, a scan of
   `:Launchpad`, `:Protocol` or `:Pool` by a word, and a count of `SWAPPED`
   families all walk the whole chain and are stopped at 10 s or refused.
   Twenty such reads cost the user four minutes and answer nothing.

Rules for the match:

- "Uniswap" is the Uniswap v4 row; say that Uniswap v3 and v2 are separate
  rows.
- Never guess an exchange from a token name, a pool name or a symbol.
- An adapter mark in a pool's `labels`, such as `cl-gauge-v1`, is the
  indexer's reading of a pool family, never an exchange: two exchanges can
  share one. Never find an exchange's pools by searching the whole chain for
  a mark.
- Virtuals is a launchpad row. A question that names Virtuals, VIRTUAL or a
  Virtuals agent loads `chain-insights-virtuals`, and this skill adds
  nothing.

## The memo

The memo below is rendered from the exchange registry, the same file
`meta_evm_dex_lookup` reads. Every address in it is in full. Never edit it by
hand. When the tool and the memo differ, follow the tool: it reads the
newest file.

<!-- dex-registry:start -->
Memo of the exchange registry, version 10, robinhood, recorded 2026-12-22.

| Exchange | Key | Also written | Trail | Factories, or the manager | Router |
|---|---|---|---|---|---|
| Aero (Aerodrome and Velodrome, merged) | `aero` | Aero, Aerodrome, Velodrome, AERO, Aero Slipstream | gauge | `0xc63d7338c178e805c544b8f897066bd3bbcbe136` | `0x72e46c9edf828002fdbfdd0952419790576c0f18`, `0x0fef9e88a7b76bcdbf451780c6774fe32965ee98`, `0x9ee35bf1bd69a03c6f0393582030fce8bb93d418` |
| up. | `up` | up., up, UP, up33, UP33, up.finance | gauge | `0x1ac9db4a2608ba45d6127b1737949b51bb54b7f3`, `0xfa5429aeba338bea2bfcc1b9a889862ee395bc28` | `0xc062b870e813fca720f1e002c234369ab3ab9415`, `0xf5198743240fac98db71868f34c70139b1eb0474` |
| Alandale | `alandale` | Alandale, LUTE, alandale.xyz | gauge | `0x2fadf533d9a098310007978730554f842547fc5f` | `0x8971d5a8f950f021e97583855925b021bfae2b35` |
| Raphael Exchange | `raphael` | Raphael, RAPH, Raphael Exchange, Raphael Finance | gauge | `0x5481864ddd46a2d798df0925c23b7846e776e5e3`, `0x1a6745f84099fa7e84d1f3b34c23482865194bd1` | `0x2f0e010edc989bb4dc3bfaf07750480bc16285d4` |
| Sheriff | `sheriff` | Sheriff, Sheriff Exchange, sheriff.exchange | gauge | `0x9ac30d72168a4498ae5c80226f4d3c86278e8f80` | `0xcb0615a1478838dea20e57447309be97f45dca0f` |
| Topaz DEX | `topaz` | Topaz, TOPAZ, Topaz DEX, topazdex.com | gauge | `0xaa5865dc3a60b25d305226d66fd573021f0d8ffb` | `0x2e7395a6e0de6ee1f390bece891069cd18ff8572` |
| Kittenswap | `kittenswap` | Kittenswap, KITTEN, KittenSwap | gauge | `0x45362763166cfed6174d312fa1449ea1fc37988a` | `0x7064c7bb85979f008212877c4ce41285ddf5374c` |
| Morpheus | `morpheus` | Morpheus, Morpheus Farm | gauge | `0xd7cb0e0692f2d55a17ba81c1fe5501d66774fc4a` | none proven yet |
| SwapHood | `swaphood` | SwapHood, SwapHood Finance, SWT, swaphood.finance | gauge | `0xe7206ecac3a51afe7e6179182ad4130a26068dd1` | `0x8f8056fec03159ebcc4aee1b8ea5a61d8fe405fc` |
| Uniswap v2 | `uniswap-v2` | Uniswap v2, Uni v2 | plain | `0x8bceaa40b9acdfaedf85adf4ff01f5ad6517937f` | `0x89e5db8b5aa49aa85ac63f691524311aeb649eba` |
| Uniswap v3 | `uniswap-v3` | Uniswap v3, Uni v3 | plain | `0x1f7d7550b1b028f7571e69a784071f0205fd2efa` | none |
| unnamed ETH/USDG swap router (routes into Uniswap v3 and v4) | `eth-usdg-router` | ETH/USDG router, ETH/USDG swap router, USDG swap router | plain | `0x1f7d7550b1b028f7571e69a784071f0205fd2efa` | `0x7a39b98d31f84152bc724bc5ddb41dbcb338f2a5` |
| Uniswap v4 | `uniswap-v4` | Uniswap, UNI, Uniswap v4, Uni v4, PoolManager | vault | manager `0x8366a39cc670b4001a1121b8f6a443a643e40951` | the manager |
| PancakeSwap Infinity | `pancakeswap` | PancakeSwap, Pancake, CAKE, PancakeSwap Infinity | vault | manager `0xee04c68742e6bf434be8039580d2e89bbe55bc6f` | the manager |
| PancakeSwap v2 | `pancakeswap-v2` | PancakeSwap v2, Pancake v2 | plain | `0x02a84c1b3bbd7401a5f7fa98a384ebc70bb5749e` | none |
| PancakeSwap v3 | `pancakeswap-v3` | PancakeSwap v3, Pancake v3 | plain | `0x0bfbcf9fa4f9c56b0f40a671ad40e0805a091865` | none |
| SushiSwap V4 | `sushiswap` | Sushi, SushiSwap, SUSHI, Sushi V4 | vault | manager `0x81d732702f87d2d652ae79e9f52bf44928eca210` | the manager |
| Orvex | `orvex` | Orvex, Orvex MetaDEX, orvex.fi, ORVX | vault | manager `0xd01c774d4a66408326bc65728ac5ae5aaf004032` | the manager |
| Swaap v2 | `swaap` | Swaap, Swaap Finance, swaap.xyz, Balancer, Balancer v2, Balancer v2 vault | vault | manager `0xd315a9c38ec871068fec378e4ce78af528c76293` | the manager |
| unnamed Balancer v3 vault | `balancer-v3` | Balancer, Balancer v3, Balancer v3 vault | vault | manager `0x28082618ba2073e602230188e4f4c46e9b2169eb` | the manager |
| Ekubo | `ekubo` | Ekubo, Ekubo Protocol, ekubo.org | vault | manager `0x00000000000014aa86c5d3c41765bb24e11bd701` | the manager |
| unnamed stock-token market with one reserve holder | `stock-token-market` | stock-token market, stock token market | vault | manager `0x2f4579ca81717d3d61bf8b6f06571877bbe54a07` | the manager |
| Tessera | `tessera` | Tessera, Tessera market maker | vault | manager `0x907d1d174569b11624bdcefd20dcef27600237f8` | the manager |
| WOOFi | `woofi` | WOOFi, WooFi, WOOFi Swap, WooPP | vault | manager `0x5520385bfcf07ec87c4c53a7d8d65595dff69fa4` | the manager |
| unnamed quoted stock-token market | `quoted-stock-market` | quoted stock-token market, quoted stock market | vault | manager `0x9d9806fe54de0dca35eb6839374d2222aca3c967` | the manager |
| Ramses | `ramses` | Ramses, Ramses Exchange, RAM, ramses.xyz, Ramses DLMM | plain | `0xdcd5f77697914e27f56fd263ef82923c8524abac`, `0x43b2bf9f33036a02fc7a00935571c2a6b0108e66` | `0xd0019e86edb35e1fedaab03aed5c3c60f115d28b` |
| SectorOne | `sectorone` | SectorOne, SectorOne DLMM | plain | `0x3d8dc63ddc9b992cfde89f7aea6f18717e84687d` | none |
| Hoodit | `hoodit` | Hoodit, hoodit.xyz | plain | `0x22602d966defd638ee94e97a92e2eb0934c3fe1b` | none |
| GIGA | `giga` | GIGA, GIGA DEX, GigaDEX, gigadex.fi | plain | `0x6fdf38f92ead1adfc04b73aaa947ab254f6c0916` | none |
| Flap | `flap` | Flap, Flap launchpad, flap.sh | launchpad | `0x0d1ebb179cdbca88d74c923c4255cb2b17474afd` | none |
| Curve | `curve` | Curve, Curve Finance, CRV, curve.finance | plain | `0x8271e06e5887fe5ba05234f5315c19f3ec90e8ad` | none |
| Metric | `metric` | Metric, Metric OMM, metric.xyz | plain | `0x2e0a99a2e352043d1ca489cf45bf7b511bccc738` | none |
| Penguin | `penguin` | Penguin, Penguin launchpad | launchpad | `0x09f1b640d53c9c4c1807bf5aa306745128ee4375` | none |
| SPCX launchpad | `spcx` | SPCX, SPCX launchpad, spcx launchpad | launchpad | `0x3d6ea4e97b8ab9e1a1b4943febffe22d8c920091`, `0x3d69104da2518f4833d71444d6611310f2d685f2` | `0x190b452d16e12e3beedd76a030ea991fe3856c33`, `0x3c7476e8be0efd5b9667421448a99e217b806e80` |
| pons | `pons` | pons, pons launchpad | launchpad | `0x7ed598bcef8bd9edd8c97a195c6d13f40801ec7e` | none |
| unnamed native-ETH bonding-curve launchpad | `eth-curve-launchpad` | native-ETH bonding-curve launchpad, ETH bonding-curve launchpad | launchpad | `0xc4210279fb1e1de24a87d6f5cc597c9422aef899` | none |
| unnamed single-router bonding-curve launchpad | `single-router-launchpad` | single-router bonding-curve launchpad, single-router launchpad | launchpad | `0x006fee8a9a5482dd7cdf7f21b4d78fa6e246ca4c`, `0x4ed0f046d97d508df86d6b7b058e763dbfb0027f` | `0x4ed0f046d97d508df86d6b7b058e763dbfb0027f` |
| Virtuals Protocol | `virtuals` | Virtuals, VIRTUAL, Virtuals Protocol | launchpad | `0xfc2e4da3edb2e18100473339c763705d263d20a9` | none |
| unnamed WETH-unwrap helper of Uniswap sell routes | `weth-unwrap-helper` | WETH-unwrap helper | plain | `0x1f7d7550b1b028f7571e69a784071f0205fd2efa` | `0x0849c295bc609da9fde347834f92a75c2c4eb178` |
| Realm ETF launchpad | `realm-etf` | Realm, Realm ETF, RealmEtf | launchpad | `0x124ad86c732b16366ed26445e3943adef635f123` | `0x74dd0a05540f7c1ae419c18f8d55ff220076e8c8` |
| Pangea launch factory | `pangea` | Pangea, Pangea launch | launchpad | `0xadf9c12eaf14da2f7780c0587cc06034f1edf8d3` | none |
| IceCreamSwap aggregator | `icecreamswap` | IceCreamSwap, IceCream, Ice Cream Swap | plain | `0x1f7d7550b1b028f7571e69a784071f0205fd2efa` | `0x603206d6105217dd972e4ab30676a220ca393346`, `0x2ca37ff95caf25366ef16fc2e655b78a165d125f`, `0xec9aa0a6c2372131a0502aba6188269ab52cacb5`, `0xe6eeda550918638529c6cf2ea14f9ea0572d6f88` |
| unnamed per-launch Uniswap v4 swap routers | `per-launch-v4-router` | per-launch router, per-launch v4 router | vault | manager `0x8366a39cc670b4001a1121b8f6a443a643e40951` | the manager |
<!-- dex-registry:end -->

## Find the pools of an exchange

`meta_evm_dex_lookup` returns them: the pools its factories deployed, ranked by
lifetime volume. With no tool, send one `graph_query_batch`:

1. **By factory** (reference R3): one batch member per factory of the row,
   each anchored on its factory. Anchored reads are always admitted and
   answer in under 100 ms, however far behind a family is. Merge the
   members into one ranking by volume. An exchange with three factories is
   three members of one batch, never three turns.
2. **By manager** for a vault row: a pool manager deploys nothing. Load
   `chain-insights-dex-vault`, which reads the pools from the swaps the
   manager settles.

A pool with no volume yet has no `total_volume_usd` and is left out of the
ranking. Name each pool in full with its lifetime volume: "tokens worth about
228,559,848 USD over its life". A pool's `labels` carry the adapter mark; say
"an Aero pool", never the mark.

Where `meta_evm_dex_lookup` says `swap_links: levels`, a pool has no address
totals: its transactions are not on `FLOWED_TO`. Rank the pools by their
`SWAPPED` links instead (reference R3L). Each pool row then carries
`swapped_usd`, the USD sold into the pool, and `swap_count`, its swaps, in
place of `total_volume_usd` and `tx_total_count`. Say "tokens worth about
1,667,147,965 USD sold into the pool in 1,279,600 swaps", never its lifetime
volume. A pool nobody swapped in is left out.

To say which exchange a pool belongs to, read its creator with one anchored
hop (`DEPLOYED_CONTRACT` into the pool) and find that factory in the list
`meta_evm_dex_lookup` returns with no name, or in the memo.

## The plain trail

For a `plain` row (Metric, Curve, Trader Joe, Uniswap v3), a swap pays the pool and the
pool pays the buyer.

Money is read on three levels: level 2 (`FLOWED_TO`, `ROUTED_TO`) traces money, one link per pair of addresses in USD, level 1 (`TRANSFERRED`, `SWAPPED`, `ADDED_LIQUIDITY`, `REMOVED_LIQUIDITY`) holds the assets and the pools, and a single transaction is a `USE facts` row.

Which reads apply follows the lane. `meta_evm_dex_lookup` says `swap_links:
levels` where the lane serves `ROUTED_TO`; with no `swap_links` the lane has
the graph of before.

```
 levels:  trader ──SWAPPED──▶ pool        trader ──ROUTED_TO──▶ buyer
 before:  seller ──FLOWED_TO──▶ pool      seller ──SWAPPED────▶ buyer
```

1. **Traders at the pool.** Levels: its `SWAPPED` links (reference R4L),
   ranked by sold USD. Before: its senders on `FLOWED_TO` (R4), ranked by
   lifetime volume; a sender that also adds liquidity is a liquidity
   provider, not a seller. A trader that is a contract is often an
   aggregator or a router: say "a contract". One that carries `SelfTrader`
   is a self-trading contract, such as an arbitrage bot: it trades for
   itself, on its self link, and there is no buyer to name.
2. **Who bought.** Levels: the trader's `ROUTED_TO` links (R5L); the
   receiver is the buyer, and a link to the trader itself means it bought
   for itself. Before: the trader's `SWAPPED` links (R5), kept where `pools`
   hold the pool; the recipient is the buyer. An account as buyer needs no
   second read.
3. **When the buyer is a contract**, look it up in the `meta_evm_dex_lookup`
   result or the memo. A router of a gauge row loads
   `chain-insights-dex-gauge`, a pool manager of a vault row
   `chain-insights-dex-vault`. Never call that contract the buyer.
4. **The events** behind a link (R6): the facts `SWAP` rows of the trader
   and the buyer on one day. The day comes from the link's `last_seen_height`
   (R7), or from the `_utc` twin of a `ROUTED_TO` link's `last_seen_timestamp`.

## How to answer

- When the tool reports findings, answer in the parts of `answer.v1` (the
  full rule: "Answer format (answer.v1)" in `chain-insights-cypher`); after
  an error or nothing found, one or two plain sentences. In the Summary and the Evidence,
  the exchange you took and its pools, then the sellers, the swap's
  recipient named for what it is (the buyer, the router, the pool manager).
- **The next lead.** Give who to trace next as the Next actions: the buyer's biggest
  receivers, or the seller's first funders. Both are the newest-links read of
  `chain-insights-cypher`, anchored on that one address. A receiver that is an `:Exchange` address (`is_exchange` set, a deposit or a hot wallet) is no lead to trace: the money entered that exchange. Name the exchange from its `labels`, and for a deposit the hot wallet it was swept into, with `aml_exchange_deposit_check` (skill `chain-insights-aml-exchange`).
- A pool's volume and a link's totals are lifetime totals. The money of one
  day is a facts read of a pair and that day.
- Zero pools from a factory is not "the exchange has no pools": say the
  graph shows none yet for that factory, and name the other factories read.
- A refusal is an answer: `family_behind`, `anchor_missing` and
  `query_timeout` say the lane cannot search the whole chain now. Say that in
  one line and go on with the anchored reads. Never rephrase the same search.
