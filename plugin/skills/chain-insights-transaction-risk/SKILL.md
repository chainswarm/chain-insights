---
name: chain-insights-transaction-risk
door: aml_transaction_risk
description: Use for the risk of one mined transaction (transaction-risk, know your transaction, KYT) — a question that asks who paid or who was paid in a transaction hash, whether a payment received or sent touched a risky, sanctioned, mixer or scam address, or whether a zero-value transfer to a wallet is address poisoning.
---

# Chain Insights: know your transaction

Load `chain-insights-cypher` first. Its answer rules hold here, and these
hold even when it cannot load:

- Write every address in full. Keep all 42 characters on EVM networks.
  Preserve all 48 characters and the exact case of a native Bittensor address.
  Never shorten one with `…` or `...`.
- USD figures are tokens worth at day prices: "tokens worth about N USD".
  A null figure is unpriced, never 0.

## Reading a version 3 risk reply

Call `aml_transaction_risk` for a mined transaction. Use `body.word` for the
overall verdict. Read each wallet in `body.parties`. A contract prediction alone
cannot raise the transaction word.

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

Call `aml_transaction_risk` with `network`, the full `tx_hash` of a mined
transaction, and `me`, the user's own address, when the user gives one. Add
`surroundings: true` only when the host draws a picture.

- `me` picks the side to check. `me` received: who paid is checked
  (`side_checked: input`). `me` sent: who was paid (`output`). Without `me`,
  or when `me` did both, both sides are checked.
- On `network: bittensor` a TAO payment has no `0x` hash. Pass its extrinsic as
  `tx_hash`: the block, a dash and the extrinsic number, such as
  `5913583-11`, and `me` as the full account key. The answer names the payer
  and the payee, never who signed. Use `result_version: 2`, the default.
- A payment not signed yet is no transaction. Before you send, use
  `aml_address_risk` on the recipient.

Two of the tool's reads, shown so a host without the tool can send the same
ones through `graph_query`. The transaction, its sender and the contract it
called:

```cypher
USE chain MATCH (t:Transaction {tx_id: "<tx_hash>"}) RETURN t.status, t.from_address, t.to_address, t.created_contract, t.block_height, t.block_date, t.block_timestamp, t.value, t.input_selector
```

Its transfers, at most 200 rows. A host without the tool then screens each
address with `aml_address_risk`:

```cypher
USE facts MATCH (a:Address)-[t:TRANSFER]->(b:Address) WHERE t.tx_id = "<tx_hash>" RETURN a.address AS from_address, b.address AS to_address, t.kind AS kind, t.asset_contract AS asset_contract, t.asset_symbol AS asset_symbol, t.amount AS amount, t.amount_usd AS amount_usd, t.price_missing AS price_missing LIMIT 200
```

## How to read the answer

- `parties` lists every address of the transaction except `me`, the zero
  address and the dead address: those two are a mint or a burn in
  `movements`. Each party has its `roles` (`sender`, `called`, `payer`,
  `payee`, `swapper`, `pool`, `asset` and more) and its `side`.
- Every party is screened: `screen.word` is the word `aml_address_risk`
  gives it. A party with `check: full` carries the whole `aml_address_risk`
  answer in `answer`, and `full_check_reason` says why: `sender`,
  `counterparty_of_me`, `risk` or `top_by_usd`. A party of the other side
  keeps the screen only.
- `risk.word` is the highest of each checked-side account's word and each
  other checked-side party's label or mark level. `raised_by` names the
  party and `raised_by_role` its role. A model score of a contract, a token
  or a pool is shown in its `screen` and never raises the word. A word set by
  the model alone is a prediction: say so.
- `unscored` means neither the labels nor the model speak. It is not `low`,
  and it is not safe.
- A `screen` with `model_reading`, or a full `answer` whose `risk` carries
  `peak_day`, holds the highest risk the model ever saw for that party, with
  its day. Report the peak with its day, and the current reading as context:
  "highest risk ever seen: HIGH (0.92), on 2024-05-14; current: LOW (0.08) as
  of 2026-12-08". With neither, name no day.
- `touches` lists the parties with a malicious case, a sanctions listing, a
  mixer or a pattern. `step: 0` is the party itself; `step: 1` is a risky
  partner of a checked party, named in `via`. A touch never changes a word:
  receiving money from an address that was paid by a mixer is a fact, not
  guilt.
- A zero-value transfer to `me` from a look-alike address is how address
  poisoning starts. Its sender gets the full check whatever its amount: say
  what its answer shows. To show how alike two addresses are, write both in
  full, one under the other; never shorten one to its ends, not even a
  third address named on the side.
- `movements_truncated: true` means a read by hash stopped at 200 rows, and
  `not_read` names it. With `me`, its own rows were read by `me` past the
  cut. A transaction newer than the warehouse has its parties from the chain
  row only, and `not_read` names `movements`.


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
the tool and the field it stands on, `aml_transaction_risk: body.word`, and
one field per item. At most 10 items: the word and who raised it first, then
the parties checked in full, then the malicious, sanctioned, mixer and
pattern touches; past ten, one line "and N more".

A worked example, for a payment whose word the model alone set:

```markdown
**Summary.** On Robinhood Chain, the transaction
0x7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e sent
tokens worth about 900 USD on 2026-11-03 from
0x5d1f3b7a9c2e4d6f8a0b1c3e5d7f9a2b4c6e8d0f to your wallet
0x6e2a4c8b0d1f3e5a7c9b2d4f6a8c0e1b3d5f7a9c.

**Verdict.** Low, set by the risk model alone: a prediction, raised by the sender.

**Evidence.**
- `aml_transaction_risk: body.word` The model reads the sender low; no label proves it (predicted).
- `aml_transaction_risk: body.detail.parties[0]` The sender is the payer and was checked in full (proven).
- `aml_transaction_risk: body.detail.touches` No party is listed as malicious or sanctioned (proven).

**Limits.**
- None: every part was read.

**Next actions.**
- `aml_address_risk` on the sender, to see who funded it.
```

The full rule, with the Evidence bound and its pointers, is "Answer format
(answer.v1)" in `chain-insights-cypher`. The rules of this skill fill the
parts; every one of them still holds.

## The judgement is yours

The tool states facts and measures. You write the judgement:

1. Say which party raised the word and which reasons you rely on.
2. Say when a word comes from the model alone that it is a prediction.
3. Never call a transaction, a payment or a party safe, and never write accept or reject for the user: they decide. Open with what the answer found, never with a verdict word such as cleared, not cleared, safe, unsafe, clean or tainted.
4. Name a part listed in `not_read` as not read, never as "none found".
