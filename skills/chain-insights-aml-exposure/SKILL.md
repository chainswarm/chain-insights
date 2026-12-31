---
name: chain-insights-aml-exposure
door: aml_exposure
description: Use aml-exposure to check a Bittensor or EVM address for exposure paths, distinguish direct counterparties or explain an updating or incomplete result.
---

# Check a Bittensor or EVM address for exposure

Load `chain-insights-cypher` first. Check `meta_network_capabilities` with
`{}`. Use `body.detail.payment_access` to choose a ledger. The risk layer
flag describes scores. Only the wallet snapshot can prove path coverage.
Check each side of a bridge independently. Call `aml_exposure` with a network and full
address. Use a 48-character address on `bittensor`. Use a 20-byte 0x
address on `ethereum`, `robinhood` or `bittensor_evm`. Ask for the network
if unclear. Keep each result on its original network. Replace the placeholder without changing case.

```json
{"network":"bittensor","address":"<full Bittensor address>"}
```

Read `body.detail.state` and `not_read` before interpreting `body.rows`
or `body.sections`. The tool uses version 3 path facts. Its own reply
is `chain-insights.result.v2`, family `trade`.

| State | What to say |
| --- | --- |
| Ready | Describe the returned paths. With none, say no qualifying paths were found within the coverage checked. |
| Updating | The path check is still in progress. Exposure is unknown. |
| Incomplete | Name the gap and what was checked. Missing paths cannot be counted as zero. |

Cite the path direction, distance and receipts. Keep risk separate.
Report how many direct contacts were checked, flagged and outside the
sample. Only flagged examples rated medium or higher with both dates are
shown. Name missing dates, unread senders and the source limits. No examples
can mean the contacts fell below that threshold. A payment alone does
not establish an exposure path. Treat links as leads. A path supplies
neither proof of guilt nor a new risk score. Never call an address safe.
To follow a particular payment, use `chain-insights-aml-money-trail`.
