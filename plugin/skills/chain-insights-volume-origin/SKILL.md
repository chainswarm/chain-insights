---
name: chain-insights-volume-origin
door: trade_evm_volume_origin
description: Use for who made a token's trading volume (volume-origin) — a question that asks whether a token's volume is real or organic, about wash trading, bots, a pump, whales or net buying, or "is it real" about a token's trading.
---

# Chain Insights: who made a token's volume

For Bittensor subnet trading, whales or sandwich activity use
`chain-insights-subnet` and `trade_bittensor_subnet_activity` on `bittensor`.
Resolve the current registration for each subnet number.


Load `chain-insights-cypher` first. Its answer rules hold here, and these
hold even when it cannot load:

- Write every address in full, 42 characters, every time. Never shorten
  one with `…` or `...`.
- USD figures are tokens worth at day prices: "tokens worth about N USD".
  Write USD after the number, never a dollar sign. A null figure is unpriced,
  never 0.

## The one call

Call `trade_evm_volume_origin` with `network` and `token` as the user wrote it:
the ticker with or without its dollar sign, such as `PONS`, or the full
contract. Add `as_of` (a UTC day, `YYYY-MM-DD`) only when the user asks
about the 30 days that end on a past day. Do not call `meta_evm_token_lookup` first. The tool picks the contract
itself, because tickers collide and copies reuse a symbol.

```
  question ──▶ trade_evm_volume_origin (token as written)
                    │
        ┌───────────┴────────────┐
   a volume                resolution.stopped
        │                        │
  say which contract       name the candidates
  and how it was chosen    in full, ask which one
        │
  biggest share, growth,
  the tail, liquidity (lifetime)
```

## Say which contract first

Your first sentence to the user names the contract the tool read, in full,
and how the tool chose it, before any share: "The tool read the verified
PONS, 0x39dbed3a2bd333467115de45665cc57f813c4571, the one verified contract
of that symbol." A plan written before the answer says that this is its
first sentence, and says nothing yet about the volume.

`resolution` says how the tool chose. A contract verified by a listing
(CoinGecko, Uniswap or the Robinhood list) counts before one verified only
because DEX pools price it; `verification_source` names the source of the
contract read.

- `verified`: the one verified contract of the symbol. "The verified PONS,
  0x39dbed3a2bd333467115de45665cc57f813c4571, …".
- `verified_busiest`: several contracts of the symbol are verified, and this
  one made 90 % or more of their swaps in the window. Say so, and name the
  others from `others`, each with its swaps.
- `oldest_traded`: no contract of the symbol is verified; this is the oldest
  one traded in the last 30 days. Say so, and name `others` beside it.
- `given_address`: the user gave the contract. When `copy_of_verified` is
  true, say first that this contract carries the symbol of a verified token
  it is not, and name that token from `others`.
- `stopped` set: there is no volume. `several_verified` means two or more
  verified contracts carry the symbol and none made 90 % of their swaps; `none_traded` means none traded in the
  window; `no_contract` means none carries it. Name every candidate in full
  and ask which one the user means. Never pick one yourself.

The tool reads the wallets it names on the graph, at most 25 a read. One
such read, shown so a host without the tool can send it through
`graph_query`:

```cypher
USE topology MATCH (a:Address) WHERE a.address IN ["0x39dbed3a2bd333467115de45665cc57f813c4571"] RETURN a.address AS address, labels(a) AS node_labels, a.is_contract AS is_contract, a.behaviour_kind AS behaviour_kind, a.behaviour_group AS behaviour_group LIMIT 1
```

## How to read the answer

- `totals` and `window` are full sums over every swap of the last 30 UTC
  days and today. They are the numbers to quote for swaps, wallets, volume
  and net.
- `window.closed_through` is the last closed day. Every day through it is
  summed in full and will not change. A day after it is in
  `window.open_days`, and its `net_flow.days` row has `day_state` `open`:
  it is still being written. The last open day is today so far, never a
  full day. `window.days_note` says it in one sentence. Say it beside the
  numbers: "closed days through 30 November; 1 December is today so far".
  When `closed_through` is absent, say nothing about closed days.
- `mix` gives the 50 biggest wallets by volume one kind each, by the first
  rule that matches, in this order:
  1. `contract_trader`: a contract, or a contract that trades with itself.
  2. `bot_farm`: a wallet of a farm (its behaviour says so), or three or
     more of the biggest wallets share one operator group or one first payer
     that is no exchange, pool or protocol.
  3. `volume_ring`: the hub of wallets that pay each other in a ring.
  4. `round_trip`: 20 or more swaps, bought and sold within 10 percent.
  5. `high_frequency`: an automated trader, or 100 or more swaps a day.
  6. `spread`: a human pace, mostly one direction.
- `tail` is every other wallet: the total minus the 50 biggest. It is
  counted, never guessed. Always name it.
- `volume_share` and `swap_share` add up to 1 with the tail.
- `concentration` is the share of the 10 and the 50 biggest wallets.
- `growth` is the last 7 days against the 7 before: volume, wallets, the
  share of new wallets, and the price change.
- `net_flow.days` is bought, sold and net per day. `net_buyers` and
  `net_sellers` are the 25 biggest each, ranked by net over the whole
  window, each with its kind. `in_top_50` false means its volume is small,
  yet it is a big net buyer or seller.
- `liquidity` is lifetime, never the 30 days: the share of all liquidity
  added that one party added and took back at one pool, within 10 percent,
  over 50 or more events.
- `not_read` names a part that was not read. Say it was not read; never
  say none, and never show it as 0.
- A `not_read` part with code `facts_query_memory_limit` or
  `facts_query_cpu_limit` was too big for the server's limits: say "this
  token could not be read in one window". When the part is `window`, the
  answer holds no volume: say that, which is not "no volume". Do not send
  the same call again, or another window of this token (an `as_of` day):
  each meets the same limit. Say nothing to the user about sending again,
  not even that you did not, and never quote this skill; say what the
  answer holds.

## How to word it

Lead with the biggest share, then growth, then the tail:

- "About 54 % of the volume came from 10 wallets."
- "Wallets that buy and sell the same amount made about 30 % of the swaps."
- "Liquidity added and taken back by one contract: about 98 % of all
  liquidity ever added."
- "The tail, every wallet outside the 50 biggest, made about 22 % of the
  volume."

A behaviour kind describes automation, not risk. Say it in plain words.

## The judgement is yours, within these rules

1. State the shares and name the wallets. The tool gives no word for the
   token, and neither do you.
2. Never call a token safe, fake volume, manipulated, organic or a scam.
3. Never give a buy, sell or hold call, and never a price call. When the
   user asks "should I buy", give the shares again and say the choice is
   theirs.
4. Name the tail every time.
5. Say liquidity cycling is lifetime.

## Check a claim: "whales bought +530K of PONS"

1. Call `trade_evm_volume_origin` with `PONS`.
2. Read `net_flow.days` for the days the claim names. Add the `net_usd` of
   those days. Compare that sum with the claim.
3. Read `net_flow.net_buyers`: who the biggest net buyers are, their net,
   their swaps and their kind. A `contract_trader` or a `bot_farm` is no
   person. A `round_trip` buys and sells the same amount, so its net is
   small.
4. Say what the numbers show: "net buying over those days was tokens worth
   about N USD; the 5 biggest net buyers were …, of which 2 are contracts".
   Never say the claim is true or false in one word.

## A second step, when asked

For the founder, the factory and the pools of the token, call
`aml_evm_token_risk` with the contract this tool chose.

## Answer format

When the tool reports findings, answer in the parts of `answer.v1`: Summary,
Evidence, Limits, Next actions, each a heading with something under it, in
this order. After an error or nothing found, one or two plain sentences: what
happened and the next step. The full rule, with the Evidence bound and its
pointers, is "Answer format (answer.v1)" in `chain-insights-cypher`. The rules
of this skill fill the parts; every one of them still holds.
