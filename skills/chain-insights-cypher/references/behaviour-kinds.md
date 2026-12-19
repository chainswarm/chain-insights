### Behaviour kinds: busy accounts and their operator groups

A busy account can carry `behaviour_kind`: how it behaves, from a rule over one week of its own on-chain counts. The rule reads accounts with 200 or more payers plus receivers in the week that no other label names. Every other address has none. The kind goes when the account goes quiet. It is a counted fact about the account, not a model's guess: never call it inferred.

A behaviour kind describes automation or volume, it is not a risk signal by itself; say so, and never present it as an accusation.

Say the kind in its plain words, never the constant alone:

| Kind | Say |
| --- | --- |
| `SWAP_BOT_FARM_WALLET` | one wallet of a swap-bot farm: takes funds from hundreds of brand-new wallets, swaps through a router, pays hundreds of other brand-new wallets |
| `DEX_TRADER_BOT` | an automated trader: most of its transfers touch pools or routers and it swaps hundreds of times a week |
| `VOLUME_RING_HUB` | the hub of a volume ring: pays a standing set of its own wallets, which pay it back |
| `WALLET_FARM_CONTROLLER` | funds hundreds of brand-new wallets in a burst and sweeps them back |
| `FIXED_AMOUNT_DISTRIBUTOR` | pays one fixed amount to hundreds of wallets that never pay back |
| `MIXER_LOOP_HUB` | collects from wallets that withdrew from a mixer and pays wallets that deposit into one |
| `PAYOUT_DESK` | payers and receivers are different people, active almost every hour of the week: the shape of a payment desk |

`behaviour_group` is `<behaviour_kind>:<first payer address>`: 3 or more accounts of one kind whose first ever payer is that address, one operator's wallets. It is absent when the account is in no group, and never there without the kind.

How to answer:

- A trader bot is no scammer. A user who asks "is this bot a scam" gets the kind in plain words, the sentence above, and the judgement marks of the address: a scam is a `:Malicious` mark with its `malicious_claims` and `case_judgements`, never a behaviour kind.
- `MIXER_LOOP_HUB` is a pattern of payments around a mixer, not proof of laundering. Say what the account does, and name a laundering trail only when a `case_judgements` entry with the role `mule` says so.
- A kind is no mark and no word in `labels`. A judgement mark on the same address is read and said on its own.
- When the first payer of a group is an exchange wallet (`is_exchange`), a `:Pool` or a `:Protocol` contract, the group is the accounts it funded first, not one operator: say that, and send no members read.

What kind is this address, and in which group? One read, anchored on the address:

```cypher
USE topology
MATCH (a:Address {address: "0x1111111111111111111111111111111111111111"})
RETURN a.address AS address, labels(a) AS node_labels, a.labels AS labels, a.behaviour_kind AS behaviour_kind, a.behaviour_group AS behaviour_group, a.malicious_claims AS malicious_claims, a.case_judgements AS case_judgements LIMIT 1
```

Its group mates, or the members of a group someone names: the first payer is the address after the colon in `behaviour_group`. Read the payer first, anchored on it:

```cypher
USE topology
MATCH (p:Address {address: "0x2222222222222222222222222222222222222222"})
RETURN p.address AS address, labels(p) AS node_labels, p.labels AS labels, p.is_exchange AS is_exchange, p.degree_out AS receivers LIMIT 1
```

Then its receivers that carry the group, anchored on the payer. Every member's first payment came from it, so each member is one of its receivers. Write the group in full, the kind and the 42-character address:

```cypher
USE topology
MATCH (p:Address {address: "0x2222222222222222222222222222222222222222"})-[f:FLOWED_TO]->(b:Address) WHERE NOT p:Pool AND b.behaviour_group = "DEX_TRADER_BOT:0x2222222222222222222222222222222222222222"
RETURN p.address AS from_address, b.address AS to_address, f.amount_usd_sum AS amount_usd_sum, f.tx_count AS tx_count, f.first_seen_timestamp AS first_seen_timestamp, f.last_seen_timestamp AS last_seen_timestamp, p.labels AS from_labels, b.labels AS to_labels, p.is_exchange AS from_is_exchange, b.is_exchange AS to_is_exchange ORDER BY f.first_seen_timestamp LIMIT 25
```

When 25 rows come back, say there may be more members. Never write `MATCH (a:Address) WHERE a.behaviour_kind = ...` or a `WHERE` on `behaviour_group` with no address: neither is a mark, the read has no anchor and the server refuses it. A question for every account of one kind gets the same answer as a whole-chain search: ask for an address, a group or its first payer.
