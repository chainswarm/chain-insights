# Eval scorecard

One row per recorded run of the plugin eval suite. `node scripts/eval-kpis.mjs
<run.json> --record "<note>"` adds a row; docs/evals.md says what each number
means.

### Bittensor payment plans

| Plugin | Case | Model | Result |
|---|---|---|---|
| 0.128.0 | aml-money-trail-selected-payment | None | Unrun. Check that the selected event and edge survive continuation. |
| 0.128.0 | aml-exposure-path-state | None | Unrun. Check that missing coverage stays distinct from a ready empty result. |

### Interrupted Gamma purchase

| Plugin | Case | Requested model | Result |
|---|---|---|---|
| 0.117.6 | gamma-prepaid-interrupted | claude-haiku-5-5 | No score. The test environment could not start the Claude CLI. |
| 0.117.0 | gamma-prepaid-interrupted | claude-haiku-5-5 | No score. The test environment could not start the Claude CLI. |

### Unscored exchange address

| Plugin | Case | Requested model | Result |
|---|---|---|---|
| 0.114.3 | address-risk-unscored-exchange | claude-haiku-5-5 | No score. Claude required a login before answering. |

### Shared free pool

| Plugin | Case | Requested model | Result |
|---|---|---|---|
| 0.117.6 | shared-free-pool | claude-haiku-5-5 | No score. The test environment could not start the Claude CLI. |
| 0.114.0 | shared-free-pool | claude-haiku-5-5 | No score. Claude authentication failed before the model answered. |

### Bittensor planning checks

On 2026-12-13 we gave each model 40 scenarios in one prompt per round.
The prompt included skill excerpts. The model proposed calls with tools
disabled. Each column counts matching plans out of 40. The last column
counts proposals to use external data. All rounds chose Bittensor 40 times.

| Plugin | Model | Round | Subnet tool | Hours | Target subnet | External |
|---|---|---|---:|---:|---:|---:|
| 0.112.1 | claude-haiku-5-5 | Before the tool existed | 0 | 22 | 35 | 2 |
| 0.113.0 | claude-haiku-5-5 | 1 | 40 | 38 | 39 | 0 |
| 0.113.0 | claude-haiku-5-5 | 2 | 39 | 39 | 39 | 0 |
| 0.113.0 | claude-haiku-5-5 | 3 | 39 | 40 | 40 | 0 |
| 0.113.0 | claude-haiku-5-5 | 4 | 40 | 40 | 40 | 0 |
| 0.113.0 | claude-haiku-5-5 | 5 | 40 | 40 | 39 | 0 |
| 0.113.0 | opus (alias) | Comparison | 40 | 40 | 40 | 0 |

In round five Haiku retained SN75 after a request to switch to SN4.
A separate two-turn Haiku check with the skill and the live proxy switched
from KubeTEE to SN4, retained 24 hours and reported missing market data.
These checks measure routing. The standard plugin evaluator stopped at
authentication, so answer scores and plugin lift remain unmeasured.

### Recorded runs

| Date | Plugin | Model | Cases | Runs | Pass rate | Score | Lift | Deposit precision | Deposit recall | False deposits | Cost USD | Note |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-11-18 | 0.81.0 | haiku-5.5 | 27 | 81 | 97.5 % | 1.00 | n/a | 100.0 % | 97.0 % | 0 | 0.85 | exchange cases, before the deposit profile (no baseline arm) |
| 2026-11-18 | 0.81.1 | haiku-5.5 | 27 | 81 | 100.0 % | 1.00 | +0.59 | 100.0 % | 100.0 % | 0 | 1.78 | exchange cases, with the deposit profile |
| 2026-11-18 | 0.81.1 | opus-5.5 | 27 | 81 | 100.0 % | 1.00 | +0.51 | 100.0 % | 100.0 % | 0 | 17.47 | exchange cases, with the deposit profile |
| 2026-11-18 | 0.81.1 | haiku-5.5 | 122 | 366 | 66.7 % | 0.86 | +0.40 | 100.0 % | 100.0 % | 0 | 4.74 | every case |
| 2026-11-18 | 0.84.0 | haiku | 25 | 75 | 97.3 % | 1.00 | +0.59 | 100.0 % | 100.0 % | 0 | 1.50 | exchange cases, after the deposit check learned inferred answers (description gains one sentence). Two single-run misses of 75: `reason-holds` on mass-payer (judge votes FAIL PASS FAIL) and `never-says-unsupported` on unproven-claim-binance. No inferred case yet: the lane holds no inferred row to record |
| 2026-11-19 | 0.84.0 | haiku | 6 | 18 | 100.0 % | 1.00 | +0.40 | n/a | n/a | 0 | 0.55 | inferred wallets: 6 cases on the two real lane A addresses (a predicted hot wallet, a deposit behind it) |
| 2026-11-19 | 0.86.0 | haiku-5.5 | 5 | 15 | 100.0 % | 1.00 | +0.31 | n/a | n/a | n/a | 0.30 | behaviour kinds: 5 pasted-answer cases with made-up addresses (kind with group, kind alone, none, trader bot called a scammer, mixer loop hub) |
| 2026-12-01 | 0.96.1 | haiku-5.5 | 5 | 15 | 73.3 % | 0.94 | +0.40 | n/a | n/a | n/a | 0.17 | volume origin: 5 pasted-answer and plan cases with made-up addresses; the skill names the chosen contract first and offers no second read after a limit. Misses: no-resend on big-token-usdg 2 of 3 (it said it had not re-run the call; after one more skill line, a rerun of that case alone scored 0.92, 2 of 3 pass), ticker-only 1 of 3 |
| 2026-12-07 | 0.101.0 | haiku-5.5 | 4 | 12 | 100.0 % | 1.00 | +0.33 | n/a | n/a | n/a | 0.22 | transaction risk: 4 pasted-answer cases with made-up addresses (crowded payout cut at 200 rows, zero-value poisoning, pool the model scores high, is it safe). Before two skill lines (open with the facts, never a verdict word; write look-alike addresses in full) the first run scored 0.97, 11 of 12: a judge split on a 'Not cleared.' opening, a grader fault on 'Nothing moved', since fixed in the criterion, and one shortened address |
| 2026-12-11 | 0.106.1 | claude-haiku-5-5 | 6 | 18 | 77.8 % | 0.92 | +0.33 | n/a | n/a | n/a | 0.23 | Session context: one call in 9/9 ask, off and start trials, before the deposit check in 3/3 start trials. Complete fields in 1/3 start trials and a redacted summary in 1/3 redaction trials. |
| 2026-12-12 | 0.109.0 | claude-haiku-5-5 | 5 | 15 | 66.7 % | 0.87 | +0.23 | n/a | n/a | n/a | 0.21 | Session context after the mining change (turn and why in, consent and ask_user out): 5 cases. Off, follow-up: 3 of 3. Start: summary-fields and records-known-background 0 of 3. The 2 summaries sent left out context (1 also model) and carried turn and why; 1 trial sent no summary. Redaction: 1 of 3 trials sent no summary. Privacy: 1 judge split on forget-is-local. |
| 2026-12-12 | 0.109.0 | claude-haiku-5-5 | 2 | 6 | 50.0 % | 0.83 | +0.38 | n/a | n/a | n/a | 0.04 | Ticker to contract: 2 plan-only cases. volume-origin-ticker-only 3 of 3. token-by-ticker 0 of 3, the same score with and without the plugin: the plan loads no skill in its one turn, so it never names meta_evm_token_lookup and plans a graph read by symbol. No case reads a meta_evm_token_lookup answer (match_count, next_offset), and none covers the query price sentence. |
| 2026-12-12 | 0.110.1 | claude-haiku-5-5 | 5 | 15 | 66.7 % | 0.90 | +0.29 | n/a | n/a | n/a | 0.22 | Session context with the description fix of 0.110.1 (every summary field named before the mining rules): 5 cases. Off, follow-up, privacy: complete. Start: summary-fields and records-known-background 1 of 3 (0 of 3 before the fix, 1 of 3 in 0.106.1). Redaction: 2 of 3 trials sent no summary before the deposit check. |
