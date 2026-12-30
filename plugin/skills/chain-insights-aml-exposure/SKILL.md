---
name: chain-insights-aml-exposure
door: aml_exposure
description: Use aml-exposure to check a Bittensor address for exposure paths, distinguish direct counterparties or explain an updating or incomplete result.
---

# Check a Bittensor address for exposure

Load `chain-insights-cypher` first. Call `aml_exposure` with the full
48-character address. Replace the placeholder without changing case.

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

Report how many direct contacts were checked, flagged and outside the
sample. Only flagged examples rated medium or higher with both dates are
shown. Name missing dates, unread senders and the source limits. No examples
can mean the contacts fell below that threshold. A payment alone does
not establish an exposure path. Treat links as leads. A path supplies
neither proof of guilt nor a new risk score. Never call an address safe.
To follow a particular native TAO payment, use `chain-insights-aml-evidence`.
