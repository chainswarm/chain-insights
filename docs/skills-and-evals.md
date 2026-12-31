# Host parity and plugin evals: the rules for contributors

## Host parity

A rule a host never loads does not exist for that host. Claude Desktop chat
and claude.ai load no skill file, ignore the server instructions and never
call `meta_rules`. They read only tool descriptions and result hints.

- Every protocol skill, `skills/chain-insights-<protocol>/SKILL.md`, names a
  tool door in its frontmatter: `door: meta_evm_dex_lookup` for the exchange and
  Virtuals skills, `door: meta_exchange_lookup, aml_exchange_deposit_check`
  for `chain-insights-aml-exchange`. Each door is checked.
- The door is a local tool of the proxy, listed in `LOCAL_TOOL_NAMES` of
  `src/mcp/proxy.ts`. Its description carries the rule the skill opens with
  and names the skill's trigger words.
- The skill names the door as its first step.
- `tests/host-parity.test.ts` fails on a skill with no door, a door that is
  not a local tool, or a door whose description misses the skill's trigger
  words. The core skill `chain-insights-cypher` is exempt: its door is
  `meta_rules` plus the `graph_query` description.
- A new door is proven in Claude Desktop normal chat with a name-only
  question before its release is called done.
- The host matrix is in `docs/mcp-proxy.md`, section "Host parity".

## Plugin evals

The eval suite is how a skill, a tool description or a result hint is proven.
`docs/evals.md` is the guide.

- `plugin/evals/<case>/case.yaml` is one case. Its first tag is its skill
  (for example `aml-money-trail` or `aml-exposure`) and it carries one style tag:
  `plan-only`, `pasted-answer` or `tool-call`. `tests/eval-suite.test.ts`
  holds every case to that.
- A `tool-call` case calls the proxy's tool for real. A stand-in under
  `plugin/evals/mocks/chain-insights/` answers with a recorded answer.
  `_tools.json` there is the proxy's own `tools/list` entry of each mocked
  tool: after a change to a title, a description or an input schema, run
  `npm run build && node scripts/pin-eval-tools.mjs`.
- The recorded answers come from a Chain Insights Graph endpoint, through
  `node scripts/record-eval-fixtures.mjs`. Never write one by hand. Record
  them again after a change to a result or its hint.
- The exchange deposit cases (`plugin/evals/aml-exchange-check-*`) are written
  from `plugin/evals/datasets/aml-exchange-check.json` by
  `node scripts/render-deposit-evals.mjs`. Edit the dataset, never a case.
- `npm run eval` runs the suite and prints the scorecard
  (`scripts/eval-kpis.mjs`). A change to a skill or to a door's description
  adds a row to `plugin/evals/SCORECARD.md`, with the model named.
