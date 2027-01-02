---
name: chain-insights-aml-money-trail
door: aml_money_trail
description: Use aml-money-trail to trace a Bittensor TAO or EVM payment, choose an event and edge, continue a trace of observed transfers, or check related wallets for exchange contacts.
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

A transaction alone shows the choices when several transfers fit.
One selected transfer starts at the recipient and follows later spending. The sender and recipient are observed. Both roles
stay unknown unless reported. A reported `victim` must match the sender
and a reported `scammer` must match the recipient. Either or both can
narrow the transaction. Neither changes the direction.

**Read the dates in `detail.observations` when present.** A hosted case can
request receipts from a verified start through an exclusive end. The final
block is inclusive. A complete page covers the requested observations only.
Keep opening balances, staking, fees and the share attributable to each
sender unknown. A later payment by the recipient does not prove which funds
paid for it. Keep any missing reads open.

## Bridge receipts

Check the endpoint's available networks and dates. A listed peer is a lead.
The tool can compare Across and CCIP messages when the service advertises
verified history for both ends. Use `bridge_end` for the exclusive UTC end.
Keep it unchanged on resume. The default covers the dispatch day and the next
UTC day. A longer requested interval can leave open work.

- For `detail.crossing.result.state=delivered`, use the destination network,
  receipt transaction and credit event and edge from the result. Follow
  `next` only for that receipt. A separate `result.payout` requires a
  matched action, unwrap and native payment in the same receipt. Reopen
  that payment at `payout_call` and edge 2. Count the principal once.
- When a hosted observation window returns `detail.router_order`, follow
  its exact deposit transaction and debit event. Keep the order ID,
  deposit ID and action ID separate. A missing match leaves the order open.
  Never follow a pooled balance or choose a route by amount alone.
- For `gap`, cite the actual `end_exclusive`. For `open`, describe what is
  missing and keep the branch unresolved. Never guess from a matching amount.
- For `detail.issuances`, show the token and recipient. A zero-address mint
  establishes no payer. Keep a separate local observation when its source is
  unknown. Never link it to a deposit by timing.
- For `detail.incoming_issuances`, reopen each receipt on its network using
  `tx_id`, `log_index` as the event and edge zero. Follow later debits
  separately. Keep graph exclusions in `other_asset_facts` separate from
  checked receipts in `other_asset_proofs`. Neither establishes a payment
  of the selected asset or an exchange deposit.
- For `detail.crossing.native_input`, count the payer's ETH debit once.
  The pool's wrapping call and WETH deposit log prove how it funded the
  bridge. They add no payment. Require a separate delivery receipt.
- A reported participant can help select a unique debit. Preserve all choices
  when several debits match. Never assign roles from a hash.

## Gateways, routers and sales

Read `detail.handover` on native Bittensor. The native block and EVM block
have separate hashes. The native debit and EVM call value represent one
payment.

- For a gateway, follow the exact native payout in `next`. Keep its event
  index separate from the debit in the same extrinsic.
- For a router, separate gross, refund, execution, charge and rounding in
  rao. Follow only the verified token principal in `next` on `bittensor_evm`.
  An outside route ends at the source. If dispatch proof is missing, keep
  the branch open. Never follow a fee or refund as a bridge payment.
- For `detail.sale`, cite the network, order ID, trade event, seller debit
  and buyer asset credit. Follow the recorded receiver, which can differ
  from the seller. A trade event alone cannot establish proceeds.
  Preserve separate totals for each token contract and native asset.

## Selecting a payment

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
- To read paused or completed evidence locally, use the original selection,
  `first_page` as `continuation` and `view=saved`. Add the returned
  `saved_page` for subsequent pages until it is null. Omit the budget.
  Saved pages cost zero units and remain on this device until removed.
- Report `checked_reads` and `saved_receipts` on pauses. Use
  `incomplete_reason` when present. Do not assign shares on a pause.
- When paused, report `pause_reason` and cumulative `billed_units`. Respect
  `retry_after_seconds`. Never retry an unknown bill or switch to payment.
  Raise `budget_units` only with the user's direction. The last batch can
  exceed this threshold. Report any `over_budget_units`.

Read `body.detail.state` and `not_read` first. Cite only the observed
forward transfers in `body.rows`. Use `body.sections` for context. If opening
balances or history are unknown, a later payment even for the same amount
cannot establish that the same funds moved again.

For `native-trail` rows, distinguish the full amount from the share.
`allocation: estimate` spends older observed funds first. Give it separately
in raw asset units (rao for native TAO). Keep token contracts separate.
A transfer-only estimate excludes Root staking, fees and opening balances.
A missing share is unknown. Show the named exchange and each
deposit or sweep receipt. Never total both hops. The cluster shows reached
wallets. Withdrawal candidates are leads with no confirmed owner.

When asked for the full trail, read every saved page. Group the evidence
by branch. Use an ASCII tree if requested, with a key of full addresses.
Include every checked receipt, its coordinates and any missing receipts.

Show `body.detail.related.links` as a separate network of contacts.
Match full addresses, direction and the link's time interval with
`body.rows` and `related.extra_receipts`. Label a link without a receipt as unverified
for amount. Show the exchange on the correct end. A `from_exchange`
payment is an outgoing exchange transfer. A `to_exchange` payment reaches
a deposit only with a deposit role. Require a separate `SWEPT` record for
a sweep. Do not count it twice or identify an owner.

When asked to find the exchanges of related wallets, use the original
selection and `first_page` as `continuation` with `view=exchanges`.
This checks up to 40 wallets using the same free budget. Respect the
pause rules and report unchecked wallets, clipped directions, missing
receipt days and any conflicts. List the network, both addresses, time,
amount and exact receipt coordinates for each inquiry lead. A longer
exchange link may include receipts on a traced arrival day or the next
day. Check the actual times. Report partial receipt counts even when
every link has at least one receipt. Timing alone cannot trace value.

Stop attribution at `SHARED_ACTIVITY`. Several senders and many payees
use this wallet. In a dated hosted case, `related.shared_follow_up`
checks the largest recipient by total native amount on the next chain
day through the cutoff. Show the number of recipients checked. Report
a tie or an incomplete read. Keep later deposits and direct deposits
to the same venue separate from the source total. These observations
cannot identify whose funds reached the exchange.

Treat links as leads. Activity alone cannot establish theft, custody,
a service or a bridge. Never call an address safe. For exposure paths
of one address, use `chain-insights-aml-exposure`.
