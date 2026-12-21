---
name: chain-insights-token-risk
door: aml_evm_token_risk
description: Use for the risk of one token or one pool (token-risk) — a question that asks whether a token, a pool or a coin launched on Virtuals is risky, who founded or deployed it, who funded the founder, or who adds and removes its liquidity.
---

# Chain Insights: the risk of one token or pool

Load `chain-insights-cypher` first. Its answer rules hold here, and these
hold even when it cannot load:

- Write every address in full, 42 characters, every time. Never shorten
  one with `…` or `...`.
- USD figures are tokens worth at day prices: "tokens worth about N USD".
  A null figure is unpriced, never 0.

## Reading a version 3 risk reply

Call `aml_evm_token_risk` for a token or pool. Use `body.word` for the overall
verdict, `body.risk` for the contract and `body.parties` for the other wallets.
Name the party that raised the word.

Use result_version 3 to separate personal risk, Exposure and direct counterparties.
Report the peak before the current score, each with its day and model. A null score
means no reading. When Exposure is updating, omit old paths. Ready with no paths
means no qualifying path. A path alone proves neither participation nor victim
status. Never call a possible victim confirmed. Give the direct counts and limits
separately. Neither paths nor partners change personal risk.

Apply the same order to each party. Give the source and reasons, including any twin
raise. An unscored address has no risk word to rely on. Version 2 remains the
default. Its exposure field covers direct money partners only. The version 2
examples below apply only to that format.

## The one call

Call `aml_evm_token_risk` with `network` and the full address of the token
contract or the pool. A ticker is no address: call `meta_evm_token_lookup`
first, because tickers collide. A wallet goes to `aml_address_risk`. Add
`surroundings: true` only when the host draws a picture.

An answer with `found: false` holds no token or pool at that address: say
so in one or two sentences, and offer to look the token up by its name or
ticker with `meta_evm_token_lookup`, since a wrong or copied address finds
nothing.

Two of the tool's reads, shown so a host without the tool can send the same
ones through `graph_query`. The deployment, whose `tx_origin` is the
founder:

```cypher
USE topology MATCH (d:Address)-[r:DEPLOYED_CONTRACT]->(t:Address {address: "0x766bd6598182586beda76414dc5f8deb1530a213"}) RETURN d.address AS deployer, r.tx_origin AS tx_origin, r.factory_address AS factory_address, r.kind AS kind, r.tx_id AS tx_id, r.block_timestamp AS block_timestamp LIMIT 1
```

The providers of the token, one row per pool address and provider: one read
gives the pools, their providers and their biggest adders at once:

```cypher
USE topology MATCH (a:Address)-[r:ADDED_LIQUIDITY {asset: "0x766bd6598182586beda76414dc5f8deb1530a213"}]->(p:Address) RETURN p.address AS pool, a.address AS address, sum(r.usd) AS tokens_worth_usd, count(r.usd) AS priced, sum(r.event_count) AS events, min(r.first_seen_height) AS first_seen_height, max(r.last_seen_height) AS last_seen_height, labels(a) AS node_labels, a.identity AS identity, a.identity_name AS identity_name, a.identities AS identities, a.evidence AS evidence, a.judgements AS judgements, a.risk_level AS risk_level, a.risk_score AS risk_score, a.risk_peak_day AS risk_peak_day, a.risk_current_score AS risk_current_score, a.risk_current_level AS risk_current_level, a.risk_current_day AS risk_current_day ORDER BY tokens_worth_usd DESC LIMIT 200
```

## How to read `risk`

- `risk.word` is the highest of the token's own word, its founder's word
  and each detailed pool's own word. `raised_by` says whose (`token`,
  `founder` or `pool`) and `raised_by_address` names it. `risk.own` is the
  token's own block.
- The founder is the wallet that sent the deployment. `factory.name` comes
  from the exchange registry, or from the token's launchpad identity;
  `named_by` says which. A factory or
  launchpad (such as Virtuals), a first funder in `gas_wallets` and a
  liquidity provider never raise the word: each carries its own beside it.
- Every word is the higher of what labels prove (`rules_word`) and what the
  risk model predicts (`model_word`); `set_by` says which. A word set by the
  model alone is a prediction: say so.
- `unscored` means neither the labels nor the model speak. It is not `low`,
  and it is not safe.
- A risk block that carries `peak_day` (`risk.own`, the founder's, a pool's)
  holds the highest risk the model ever saw for that address, set on that
  day. A risk once seen does not fade: report the peak with its day, and the
  `current` reading as context beside it, as its `reading` says: "highest
  risk ever seen: HIGH (0.92), on 2024-05-14; current: LOW (0.08) as of
  2026-12-08". A block with no `peak_day` names no day.
- A pool row is one address. The pools inside one pool manager (such as
  Uniswap v4) are answered as one row for the manager (`is_manager: true`),
  with its providers and this token's side (`token_side`), not pool by pool.
  A manager row has no word and never raises the token's. A manager asked
  about itself lists no adders, removers or tokens (`pool_tokens: []`): its
  parties and its tokens are answered per token, so ask the token.
- `pools_found` counts every pool address of the token, exact up to 500,
  and each pool's `providers` counts every provider. Only the 10 biggest
  are detailed (`detail: true`); `pools_truncated` says when more exist,
  and `parties_truncated` when a pool's 5 biggest adders or removers may
  miss a party.

## The buy check

A token answer carries three facts for a buyer. None changes `risk.word`
or `set_by`. Say each in plain words, as a fact, never as a scam or a rug
pull:

- `contract`: what the code lets the owner do (`capabilities`: the owner can
  mint new tokens, block an address, pause transfers, set a fee, replace the
  code) and what the chain shows it did (`observed`). `classified: false`
  means not classified yet, never safe.
- `liquidity_pull`: per pool, the first liquidity adder and the share of
  what it added that it took back out after the pool first traded
  (`removed_share`, with the time in `removed_after_first_trade_utc`). Say
  "the first liquidity provider pulled 90 % of it after trading began",
  never "a rug pull". `null` means the first trade is not known.
- `holders`: the 10 top holders with their balances. `top10_share` shows
  only when the total supply is known: never compute a share yourself.

A part listed in `not_read` (`contract`, `liquidity_pull`, `holders`) was
not read: say so, never "none found". `holders` with code `not_filled` means
the holder table has not reached the token yet: say its holders are not
known yet, never that it has none. When its reason names a block, say the
holder table is filled through that block so far.

## A hub

A token or a pool with more than 50,000 money links is a hub, and so are the
zero address and the dead address, whatever their link count: `exposure.hub` is
`true` and its own counterparties are not ranked (`not_read` names
`counterparties`). Its founder, factory and pools are still answered. To see
who traded with it, ask about one counterparty.


## Raised by its twin

A party's word may be raised by its twin, the address of the same holder on
the other side of the network. Its `risk.raised_by` is then `twin`, and its
`body` block gives the twin and the reason. Say "raised by its twin
address", and write the twin in full. The body never lowers a word.

## Malicious labels: how bad, and how sure

Every reason of a malicious label names its kind of harm in
`malicious_kind`: `theft`, `sanctioned`, `drain`, `deception`, `mev`,
`pool_obfuscation` or `dust_farm`. Its level follows how bad that kind is.

- Theft, drain and a sanctions listing read `critical`.
- A sandwich trader (`mev`) and a hidden pool payment (`pool_obfuscation`)
  read `medium`: no theft is proven.
- A `dust_farm` label reads `low`: a nuisance sender of worthless dust, never
  a thief.
- A `FAKE_TOKEN` reason comes in two kinds. With the word `malicious` and a
  proven standing, the token was sent to many wallets or used as bait: say
  that. With the word `suspect`, its symbol only copies the symbol of a
  verified token: a copied name, which accuses nobody and gives no risk
  word. Say "its symbol copies a verified token's", never a scam or a fake
  token used against anyone.
- A reason with `trail` was reached along a money trail. Its level is the
  `shown_level` after the points the trace could not see through
  (`uncertain_points`). When there is one or more, say so in plain words.

## Answer format

When the tool reports findings, answer in the parts of `answer.v1`: Summary,
Evidence, Limits, Next actions, each a heading with something under it, in
this order. When the tool gave a word, a Verdict, that word and who set it,
stands second, after the Summary. After an error or nothing found, one or two
plain sentences: what happened and the next step. Each Evidence item
starts, right after the bullet, with its pointer: one token in backticks,
the tool and the field it stands on, `aml_evm_token_risk: body.reasons[0]`, and
one field per item. At most 10 items: the reasons of the word first, then the
founder, the factory and the buy check; past ten, one line "and N more".

A worked example, for a token whose word the model alone set:

```markdown
**Summary.** On Robinhood Chain, the token
0x6b3d9f1a7c5e2b8d4f0a6c2e8b4d0f6a2c8e4b1d was deployed by
0x2f8a4c6e0b2d4f6a8c0e2b4d6f8a0c2e4b6d8f0a and carries no label of its own.

**Verdict.** High, set by the risk model alone: a prediction.

**Evidence.**
- `aml_evm_token_risk: body.word` The model reads the token high; no label proves it.
- `aml_evm_token_risk: body.detail.founder` The founder is unscored.
- `aml_evm_token_risk: body.detail.contract` The code lets the owner mint new tokens.

**Limits.**
- The pools were not read: the graph's DEX data is behind.

**Next actions.**
- `aml_address_risk` on the founder, to see who funded it.
``` The full rule, with the Evidence bound and its
pointers, is "Answer format (answer.v1)" in `chain-insights-cypher`. The rules
of this skill fill the parts; every one of them still holds.

## The judgement is yours

The tool states facts and measures. You write the judgement:

1. Say which reasons and whose word you rely on.
2. Say when a word comes from the model alone that it is a prediction.
3. Never call a token or a pool safe.
4. Name a part listed in `not_read` as not read, never as "none found".
