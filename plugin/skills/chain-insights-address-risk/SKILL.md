---
name: chain-insights-address-risk
door: aml_address_risk
description: Use for the risk of one address (address-risk) — a question that asks whether a wallet or an address is risky, who it is, what labels or risk score it carries, or whom it exchanged money with.
---

# Chain Insights: the risk of one address

For Bittensor subnet trading, whales or sandwich activity use
`chain-insights-subnet` and `trade_bittensor_subnet_activity` on `bittensor`.
Resolve the current registration for each subnet number.


Load `chain-insights-cypher` first. Its answer rules hold here, and these
hold even when it cannot load:

- Write every address in full: 0x plus 40 hex, or the full Bittensor key
  of 48 characters with its case as written, every time. Never shorten
  one with `…` or `...`.
- A transfer moves tokens: "tokens worth about N USD", never "sent N USD".

## Reading a version 3 risk reply

For one wallet, call `aml_address_risk`. Read `body.risk`, `body.exposure` and
`body.counterparties`.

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

## How to present an address check

For a successful lookup, give a short answer in the parts of `answer.v1`
(the full rule: "Answer format (answer.v1)" in `chain-insights-cypher`). Use
these headings, in this order, and no other heading: Summary, Evidence,
Limits and Next actions, and the Verdict second, after the Summary, only
when the tool gave a risk word. An explanation (why the word is medium, what
the twin means) goes inside the Summary or the Evidence. Use plain language:
a field name or a code (`rules_word`, `counterparties_read`,
`exchange_hot_wallet`) never stands in a sentence; say it in words, and name
the field only in the pointer that starts an Evidence item. Show raw JSON
only if the user requests it.

1. **Summary.** Name the network and full address. Give the service and
   wallet role when known. Never open with the risk word.
2. **Verdict.** Only when the tool gave a risk word: that word and who set
   it. An unscored address has no Verdict: say in the Summary that safety
   remains unknown.
3. **Evidence.** Explain what labels establish and what the model
   predicts separately. Cite the sources the result supplies. Start each
   item, right after the bullet, with its pointer: one token in backticks,
   the tool in lower case, a colon and the path of the field it stands on in
   the answer you read, `aml_address_risk: risk.reasons[0]`, and nothing
   else inside the backticks. One item stands on one field: a fact from a
   second field is a second item, never a field name in the sentence, and
   never one in brackets after it, and never a second pointer in the same
   item. Write "none of them is flagged", not "(`exposure.with_risk` is
   empty)". Two fields, such as the counterparties read and the flagged
   ones, are two items, as in the example below. The tool is `aml_address_risk` also
   when you read a pasted result or an excerpt; never this skill's name. If the
   rules found no risk and the model gave no score, say both. When
   available, give the number of counterparties checked and how many were
   flagged. Limit the conclusion to that sample.
4. **Limits.** State what the evidence leaves open, once. If the check was
   skipped or incomplete, explain the gap. Never turn missing data into a
   zero.
5. **Next actions.** A next check when it would answer the user's question.

A worked example, for an address the rules mark as an impersonator and the
model also reads high:

```markdown
**Summary.** On Robinhood Chain, 0x9e2d4c6b8a0f1e3d5c7b9a2f4e6d8c0b1a3f5e7d
is marked as an impersonator: it copies the first and last characters of
real addresses to catch mistaken payments.

**Verdict.** High, set by both the rules and the model.

**Evidence.**
- `aml_address_risk: risk.reasons[0]` The label is impersonation, with proven standing.
- `aml_address_risk: model.level` The model reads it high on its own. That is a prediction that agrees with the label.
- `aml_address_risk: exposure.counterparties_read` 20 counterparties were read.
- `aml_address_risk: exposure.with_risk` 2 of them are flagged. This covers that sample only.

**Limits.**
- The address has more links than the 20 read, so the sample may miss others.

**Next actions.**
- `aml_top_counterparties` on the address, to see who paid it.
```

If the lookup failed or the address was not found, lead with that
outcome. Do not assign a risk word from missing results.

## The one call

Call `aml_address_risk` with `network` and the full `address`: 0x plus 40
hex on an EVM network, the full Bittensor account key (48 characters,
starting with 5, case kept) on `bittensor`. Add
`surroundings: true` only when the host draws a picture. A token contract
or a pool goes to `aml_evm_token_risk`; a ticker or a name goes to
`meta_evm_token_lookup` or `meta_exchange_lookup` first.

The tool's first read, shown so a host without the tool can send the same
one through `graph_query`:

```cypher
USE topology MATCH (a:Address {address: "0x766bd6598182586beda76414dc5f8deb1530a213"}) RETURN labels(a) AS node_labels, a.card_version AS card_version, a.identity AS identity, a.identity_name AS identity_name, a.identities AS identities, a.address_roles AS address_roles, a.behaviour AS behaviour, a.evidence AS evidence, a.judgements AS judgements, a.categories AS categories, a.case_judgements AS case_judgements, a.malicious_labels AS malicious_labels, a.is_malicious AS is_malicious, a.exposed AS exposed, a.sources AS sources, a.risk_level AS risk_level, a.risk_score AS risk_score, a.risk_peak_day AS risk_peak_day, a.risk_current_score AS risk_current_score, a.risk_current_level AS risk_current_level, a.risk_current_day AS risk_current_day, a.body_level AS body_level, a.body_score AS body_score, a.body_confirmed AS body_confirmed, a.body_set_by_side AS body_set_by_side, a.body_twin_address AS body_twin_address, coalesce(a.exchange_role, a.cex_role) AS exchange_role, a.degree_total AS degree_total, a.degree_out AS degree_out, a.auth_kind AS auth_kind, a.auth_scheme AS auth_scheme, a.auth_all AS auth_all LIMIT 1
```

## How to read `risk`

- `risk.word` is `critical`, `high`, `medium`, `low` or `unscored`. It is the
  higher of `rules_word`, what the labels prove, and `model_word`, what the
  risk model predicts. Only a label gives `critical`.
- `set_by` says who set it: `rules`, `model`, `both`, `mark` or `none`. A
  word set by the model alone is a prediction: say so.
- `set_by: mark` means the address has no card and no model score, but a
  judgement mark (sanctioned, scam, poisoned look-alike) sits on it. The word
  is the level the card dictionary gives the mark (`critical` for sanctioned
  and scam), and the mark and its claims are the reasons. Say the word comes
  from the mark. It is never `unscored` beside such a mark.
- `risk.score` is the model's number from 0 to 1, or null. A label never
  makes a number.
- `risk.peak_day`, when present, means the model's level and score are the
  highest risk ever seen for the address, set on that day. A risk once seen
  does not fade: the peak is the word you report, even when the address has
  gone quiet. `risk.current` is the newest window (level, score, day), and is
  context beside the peak. Say it as `risk.reading` does:
  "highest risk ever seen: HIGH (0.92), on 2024-05-14; current: LOW (0.08) as
  of 2026-12-08".
- With no `risk.peak_day`, the level and score are the newest reading. Never
  name a day for them.
- `unscored` means neither the labels nor the model speak about the
  address. It is not `low`, and it is not safe.
- Each reason carries its fixed `plain` sentence. A reason with the word
  `suspect` sets no word, yet the address is not fully safe: say so. On an
  older card the same reason reads `pattern`.
- A partner in `exposure.with_risk` is listed beside the word and never
  changes it. Receiving money from a risky address is a fact, not guilt.

## Malicious labels: how bad, and how sure

Two questions stay apart. How sure are we: the reason's `standing`, and its
`trail`. How bad is the act: its `malicious_kind` and its level.

- A malicious reason names its kind of harm in `malicious_kind`: `theft`,
  `sanctioned`, `drain`, `deception`, `mev`, `pool_obfuscation` or
  `dust_farm`. Say the kind in plain words.
- Its level follows how bad that kind is. Theft, drain and a sanctions
  listing read `critical`. A sandwich trader (`mev`) and a hidden pool
  payment (`pool_obfuscation`) read `medium`: value was taken or hidden, and
  no theft is proven.
- A `dust_farm` label reads `low`. The address sent worthless dust to many
  wallets at scale. It is a nuisance sender. Never call it a thief, and
  never say it took money.
- A reason with `trail` was reached along a money trail. `uncertain_points`
  counts the points the trace could not see through. `path_certainty` is
  from 0 to 1. The reason's level is the `shown_level` after that loss.
- When `uncertain_points` is above 0, say so in plain words: "reached
  through one point the trace could not see through, so it is shown
  medium". Say the label's own level beside it. Then the link to the label
  is less certain in every part of the answer, the Limits included: never
  call the address a known or proven thief or mule.
- `labels` in the answer lists each malicious label once: its kind, its own
  `level` before any loss, and its `trail` when it has one.
- An address with several labels takes the highest level among them.

## Raised by its twin

- `body`, when present, is the risk of the one holder behind the address and
  its twin: the address of the same holder on the other side of the network.
  It holds `level`, `score`, `confirmed`, `set_by_side` and `twin_address`.
- When the body level is above the address's own word, the word is the body
  level. `risk.raised_by` is `twin`, and `body.reason` says why. Say it:
  "raised by its twin address", and write the twin in full.
- When the body level is the same or lower, the word stays. The block is
  still shown, with no `raised_by`. The body never lowers a word.

## Exposed, a grade below proof

When the answer holds `exposed`, the address sits in the blast radius of a
scam kind: one block per kind, with its `band` (`top`, `high` or `raised`),
the payments away (`steps`) and the `way` of addresses, nearest the address
first. Read each block's `text` as written.

- Exposed is a grade below proof. It is never evidence against the address,
  and it never changes `risk.word`. An address with a label of its own is
  answered by the label first.
- A block with `paid_once` true says the address paid once and may be a
  victim: say so.
- There is no number. Never make one up from the band.
- No `exposed` in the answer means there is nothing to show. Say nothing
  about it.

## A delegated account

When the answer holds `delegation`, the account runs an EIP-7702 delegate
now, read live from the node. Say, in plain words:

- which delegate it runs (`delegate`, in full) and since which block;
- what the delegate lets anyone do, from `delegate_capabilities`:
  `unguarded_call`, any caller can make it call any address with its value;
  `open_initializer`, whoever calls its setup first owns the account;
  `unbound_signature`, a signature it accepts can be reused for another call;
  `plain_storage`, its state sits where another delegate also writes;
  `trusts_plain_caller`, it trusts that its caller is a plain key. With
  `delegate_classified` false the delegate is not classified yet, never
  safe;
- what the account itself signed, from `signer_facts`: a delegation that
  works on every chain, or a move between two delegates that keep their
  state in the same place;
- how to undo it: a signed delegation to the zero address removes it.

These are facts. They never change `risk.word`, and you never call one a
scam. Never print a capability word or a column name: say what it means.

## How the account signs

The answer names the account's auth kind in `auth_kind`, with
`auth_scheme` and, for an account with more than one, `auth_all`: how the
account proves it owns its address. A post-quantum, delegated or smart
account is not by itself a risk: the kind never changes `risk.word`. No
`auth_kind` in the answer: say nothing about it.

## A hub

The zero address and the dead address are hubs, whatever their link count.
So is an address with more than 50,000 money links, such as a pool manager.
For a hub, `exposure.hub` is `true`, its counterparties are not
ranked, and `not_read` names `counterparties` with code `hub`. Its word still
comes from its card and the model. Say that its counterparties were not
ranked, and ask about one counterparty, or one token, instead.

## The judgement is yours

The tool states facts and measures. You write the judgement:

1. Say which reasons you rely on, in their plain words.
2. Say when the word comes from the model alone that it is a prediction.
3. Never call an address safe.
4. Name a part listed in `not_read` as not read, never as "none found".
