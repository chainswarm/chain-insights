---
name: chain-insights-subnet
door: trade_bittensor_subnet_activity
description: Use for Bittensor subnet price action, TAO and alpha flow, SN90 or any netuid, KubeTEE, whales, rotations, owners, manipulation, sandwich trading, traders in one subnet, and the role, trades and trading record of one coldkey.
---

# Investigate a Bittensor subnet

Load `chain-insights-cypher` first and follow its session context rule.
Call `meta_session_context` once first. For a trader question, see “Is this
coldkey a trader” below. For subnet activity start with `trade_bittensor_subnet_activity`. Use network `bittensor`,
the user's subnet name or number as `subnet`, and `hours` (default 24,
one week 168, maximum 168). Use `end_timestamp` in epoch milliseconds
for an exclusive historical end. For example, for KubeTEE over six hours:

```json
{"network":"bittensor","subnet":"KubeTEE","hours":6}
```

Use only Chain Insights for on-chain facts. Never fetch a market tracker,
website, explorer or public API to fill a gap. Name missing evidence.
If all market sections are missing, stop. Do not switch time windows,
use EVM tools, or repeat discovery to fill the gap. Return only verified
registration and ownership facts and say which claims remain unverified.
Keep full case-sensitive 48-character keys. Keep the subnet and period
across turns unless the user changes them. Resolve each comparison target
separately and use the same end time. If there are multiple matches or a
misspelling, show candidates when present and ask for the netuid. Never
silently change a name. Check registration height. A recycled number has
separate pools. Never add an earlier registration to the active one.

## Follow-ups

For a follow-up, first reconstruct the latest request. Retain the prior
subnet unless a new one is named. For “same period for SN21”, send SN21
even if the earlier request named another subnet. Retain the prior duration unless the
user replaces it. Use 24 hours by default even if a funding claim refers
to a past payment. Check prior funding separately. The activity tool
checks network capabilities itself, even when chain lookup is disabled.

## One coldkey's trades

When the question names a coldkey (what it bought or sold, in which subnets,
who signed for it), call `trade_bittensor_wallet_trades`. Use network
`bittensor`, the coldkey as `coldkey` (48 characters, its case as written),
and `subnet` when the user names one. `hours` is 1 to 168 (default 24),
`limit` 1 to 100 trades (default 50). Trades come newest first. The price of
a trade is its TAO per alpha. `operator` is the proxy that signed for the
coldkey: write it in full. When `page.truncated` is true, older trades of the
window are not on the page and its oldest block may be incomplete: send the
read in `next`, which repeats that block. Drop the trades you already hold
(same `block_height`, `extrinsic_index` and `event_index`) and any trade before
the start of the window asked. Stop when a page is not truncated, or when it
holds a trade before the start of the window asked. A coldkey with
more trades in one block than the limit is read with `subnet`. A trade with no
hotkey is a limit order filled in a batch: its TAO includes the order fee.
State the trades with their numbers. Never call
the coldkey skilled, lucky, a bot or a manipulator from this alone, and never
advise.

## One coldkey's trading record

When the question asks how a coldkey has traded (its round trips, what it
won, what it realized), call `trade_wallet_record`. Use network `bittensor`
and the coldkey as `wallet` (48 characters, its case as written).
`from_day` and `to_day` (YYYY-MM-DD) keep the round trips inside a day range;
`limit` is 1 to 100 round trips (default 25). Every amount is in TAO in the
`_native` fields, with USD beside in the `_usd` fields: say "about N TAO
(about M USD)". `income_native` is TAO from alpha the coldkey earned and never
bought: it is no trade and never counts as won. `realized_native` counts
closed round trips only: before you call a coldkey a winner, read
`open_realized_native` (the result so far of positions still open) and
`withdrawn_cost_native` (the cost of units that left without a sale) beside
it. A record with a large withdrawn cost holds part of its result outside
this record: a transfer to another key, or liquidity added.
`round_trips_won` never counts the round trips on a bag (`round_trips_on_bag`).
A round trip with `began_on_bag` true counts neither as judged nor as won,
whatever its `judged` field says.
A field that is null was not sent: never read it as 0. A round trip with
`handed_in_units` or `spent_units` true is shown and not judged. When
`next_to_day` or `day_cut` is set, the page is cut: send the reads in `next`,
tell repeated rows apart by `day`, `token`, `tx_key`, `opened_tx_key` and
`kind`, and stop when both are null: every listed round trip is then read.
Round trips are listed for the last 400 days only; the record's totals count
further back. An empty record, or a range with no round trip, says so in
`hint` with the day the record counts through: no round trip is no proof
that the coldkey never traded. A failed read is no answer, never "no trades". State the record with its
numbers. Never call the coldkey skilled, lucky, a bot or a manipulator from
this alone, and never advise.

## Is this coldkey a trader?

Use one `graph_query` on `bittensor`. Keep the field names and order.
For `trader`, replace `<coldkey>` with the full case-sensitive 48-character
SS58 key. If the address has no trader properties, say it has no card and
use `trade_wallet_record` for the trading record.

```cypher
USE topology MATCH (a:Address {address:'<coldkey>'})
RETURN a.address AS address, labels(a) AS marks,
 a.trader_kind AS trader_kind, a.trader_status AS trader_status,
 a.trader_habits AS trader_habits, a.trader_rule AS trader_rule,
 a.trader_result_amount AS trader_result_amount,
 a.trader_result_unit AS trader_result_unit,
 a.trader_result_from AS trader_result_from, a.trader_result_to AS trader_result_to,
 [] AS blocked LIMIT 1
```

For `traders`, replace `subnet:1@2` with the resolved generation address
`subnet:<netuid>@<registered_height>`. Use `trade_bittensor_subnet_activity`
to resolve a name or number first. `TRADED_WITH_RESULT` links the coldkey
to that generation for closed trades. `SHORTED` and `LONGED` describe
positions only. Neither link proves a trading role or a realised gain.

```cypher
USE topology MATCH (m:Subnet {address:'subnet:1@2'})<-[:TRADED_WITH_RESULT]-(a:Trader)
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
4. Report the exact decimal result in TAO and both dates,
   inclusive. This covers closed trades across the whole wallet on this
   network, even in a list for one subnet. If any result field is missing,
   say the result is unavailable. Do the same for missing rule or habit
   details. Never invent a value or turn a failed read into an empty answer.

`:Trader` is separate from `:SelfTrader`. It carries no risk judgement and
makes no forecast. Never present an expired forecast as current. Never
recommend copying a wallet or making a trade.

## Price and capital flows

1. Give the period and coverage. State first, last, high and low **execution**
   prices in TAO per alpha. Change is (close / open − 1) × 100 for a positive
   open. A single execution gives no trend. An empty period gives no price.
   Keep the event ratio distinct from spot, a fee-free quote and a daily USD mark.
2. Count each price-moving leg once. Gross TAO = buys + sells. Net into the
   pool = buys − sells. An internal move between hotkeys in the same pool
   can leave the price unchanged. Never add the enclosing swap a second time.
3. Rank coldkeys by net buying or selling within the returned scope. Distinguish
   largest single sale, most active trader and biggest net seller. Report
   truncation. For concentration divide matching gross volume by all gross
   volume only with complete positive totals. A share of net outflow can exceed
   100% and never measures a share of the price decline.
4. For rotation require the destination on the same swap and cite the block
   and extrinsic. A later purchase alone is insufficient. Report the amount
   only from a matching event. For liquidity report additions and removals
   separately from stake volume.

## Investigate a claim

- For sandwich trading read the subnet's dated sandwich records. Give actor,
  block, ordered front and back legs, intervening trades and shape. A mirror
  starts with a sale. Keep actor profit separate from the affected amount.
  A buy and sale, a high trade count or a round trip alone proves no sandwich.
  State any gap between trade and detection coverage.
- For a team sale compare the booked coldkey with the subnet owner at that
  block. Separate proxy signer, coldkey and validator hotkey. Check roles
  at the time. Delegation, a common exchange, a payment or a shared validator
  alone never proves common control. Do not assign identity or intent.
- Separate observed selling pressure, capital rotation, automated activity
  and evidence of manipulation. Avoid accusations. Give no price forecast.

## Follow-up reads

Use `meta_network_capabilities` and `meta_schema` for bittensor when needed.
Use `graph_query_batch` for independent reads. Use the registration returned
by the tool. A topology read for the current number is:

```cypher
USE topology MATCH (s:Subnet) WHERE s.netuid = 90 AND s.removed_height IS NULL RETURN s.address AS subnet, s.name AS name, s.registered_height AS height LIMIT 3
```

- TRADED_ALPHA connects coldkey to subnet. SWAPPED_STAKE_TO connects
  source subnet to destination and carries the coldkey. SANDWICHED connects
  actor to affected account across pools. These aggregates can span months.
  Filtering by last activity does not restrict amounts to a window.
- Check OWNS_SUBNET, OWNS_HOTKEY, MINES_ON, VALIDATES_ON, CONTROLS and
  PROXY_SIGNED_FOR for role evidence. FLOWED_TO can corroborate funding.
  Stop at exchanges. Use ADDED_SUBNET_LIQUIDITY and REMOVED_SUBNET_LIQUIDITY
  to identify liquidity providers. Date each claim to the evidence available.
- Use only advertised event reads. If a section is missing, refused, stale
  or partial, report its scope and withhold affected totals. Never convert
  a missing section to zero. Follow the Cypher refusal rule.

## Answer format

When the tool reports findings, answer in the parts of `answer.v1`: Summary,
Evidence, Limits, Next actions, each a heading with something under it, in
this order. After an error or nothing found, one or two plain sentences: what
happened and the next step. The full rule, with the Evidence bound and its
pointers, is "Answer format (answer.v1)" in `chain-insights-cypher`. The rules
of this skill fill the parts; every one of them still holds.
