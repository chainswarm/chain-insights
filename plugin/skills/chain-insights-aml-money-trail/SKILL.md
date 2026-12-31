---
name: chain-insights-aml-money-trail
door: aml_money_trail
description: Use aml-money-trail to trace a Bittensor TAO or EVM payment, choose an event and edge, or continue a trace of observed transfers.
---

# Trace a payment forward

Load `chain-insights-cypher` first. Check `meta_network_capabilities` with
`{}`. Read `body.detail.payment_access` for the receipt lookup and history
interval on each side. `bridge_lookup_peers` lists places to check.
Require a matching message and two receipts before linking a delivery.
If the destination has no graph, stop at the verified receipt.
Call `aml_money_trail` with a network and transaction.
Use `bittensor` for native TAO and a `block-extrinsic` ID. For `ethereum`,
`robinhood` or `bittensor_evm`, use the full 0x transaction hash and
20-byte 0x addresses. Ask which network if it is unclear.

A transaction alone selects a transfer and follows the recipient's
later spending. The sender and recipient are observed. Both roles
stay unknown unless reported. A reported `victim` must match the sender
and a reported `scammer` must match the recipient. Either or both can
narrow the transaction. Neither changes the direction.

For example, to select
event 7 and edge 0 of a transaction, use these arguments.

```json
{"network":"bittensor","tx_hash":"1234567-2","event_index":7,"edge_index":0}
```

- For a reported robbery without a transaction, use `victim` for the
  sender or `scammer` for the recipient. Give the full address on that network.
  Narrow with `day` in YYYY-MM-DD form (UTC). These are reported roles.
  When asked to choose, confirm the transaction, event and edge.
- Omit both indexes if unknown. If several transfers match, show the
  choices and ask which payment to follow. Never guess from the amount.
- Cite the network, transaction, event and edge for each transfer.
  A transfer count or row number cannot identify it. Keep every address
  in full with its original case.
- If a native Bittensor row has `evm_tx_hash`, inspect that transaction on
  `bittensor_evm`. Keep the two event indexes separate. The hash alone
  cannot establish a bridge delivery. Never add both sides of a conversion.
- To continue, repeat the same selection and add the returned
  `continuation` token unchanged. Never reuse it for another payment.
- For a completed case, `first_page` reopens the first page. Saved pages
  cost zero units and remain on this device until the owner removes them.
- When paused, report `pause_reason` and cumulative `billed_units`. Respect
  `retry_after_seconds`. Never retry an unknown bill or switch to payment.
  Raise `budget_units` only with the user's direction. The last batch can
  exceed this threshold. Report any `over_budget_units`.

Read `body.detail.state` and `not_read` first. Cite only the observed
transfers in `body.rows`. Use `body.sections` for context. If opening
balances or history are unknown, a later payment even for the same amount
cannot establish that the same funds moved again.

For `native-trail` rows, distinguish the full amount from the share.
`allocation: estimate` spends older observed funds first. Give it separately
in raw asset units (rao for native TAO). Keep token contracts separate.
A transfer-only estimate excludes Root staking, fees and opening balances.
A missing share is unknown. Show the named exchange and each
deposit or sweep receipt. Never total both hops. The cluster shows reached
wallets. Withdrawal candidates are leads with no confirmed owner.

Treat links as leads. Activity alone cannot establish theft, custody,
a service or a bridge. Never call an address safe. For exposure paths
of one address, use `chain-insights-aml-exposure`.
