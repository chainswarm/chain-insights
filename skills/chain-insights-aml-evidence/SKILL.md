---
name: chain-insights-aml-evidence
door: aml_evidence
description: Use aml-evidence to trace one native TAO payment on Bittensor, choose an event and edge, or continue a trace of observed transfers.
---

# Trace a Bittensor payment

Load `chain-insights-cypher` first. Call `aml_evidence` with the network and
the transaction ID as a `block-extrinsic` string. For example, to select
event 7 and edge 0 of a transaction, use these arguments.

```json
{"network":"bittensor","tx_hash":"1234567-2","event_index":7,"edge_index":0}
```

- Omit both indexes if unknown. If several transfers match, show the
  choices and ask which payment to follow. Never guess from the amount.
- Cite the network, transaction, event and edge for each transfer.
  A transfer count or row number cannot identify it. Keep every address
  in full with its original case.
- To continue, repeat the same selection and add the returned
  `continuation` token unchanged. Never reuse it for another payment.

Read `body.detail.state` and `not_read` first. Cite only the observed
transfers in `body.rows`. Use `body.sections` for context. If opening
balances or history are unknown, a later payment even for the same amount
cannot establish that the same TAO moved again.

Treat links as leads. Activity alone cannot establish theft, custody,
a service or a bridge. Never call an address safe. For exposure paths
of one address, use `chain-insights-aml-exposure`.
