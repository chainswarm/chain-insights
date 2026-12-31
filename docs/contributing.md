# Contributing To Chain Insights

Chain Insights is an AML investigation framework layered on top of Chain Insights Graph
MCP. Contributions should keep the product easy to try while preserving precise
tool contracts for agents and analysts.

## Local Setup

```bash
npm install
npm run build
node bin/cli.js --help
```

## CLI conventions

Use plural nouns to list items and singular nouns to inspect or run one.
Put the exact identifier first and show the next command once below the table.
For example, `cia workflows` groups investigations by family. `cia workflow`
lists the commands. Use `cia workflow <name> --help` for per-screen flags.

- A bare command that needs input prints its own `--help` to stdout and exits
  with status 0. Discovery never prompts or accesses a wallet, browser or network.
- A complete command still runs. For example, `cia privacy` shows settings
  even though `cia privacy forget` is a separate action.
- A typo or a partial invocation such as `cia network --schema` fails with
  a diagnostic on stderr. Keep successful `--json` output free of prose.
- Build every screen with `src/lib/screen.ts`: the title
  `Chain Insights  ·  <what>` and `Label:  value` rows. Put a command inside a
  sentence in backticks, and none after `Next:`.
- A command that a hint or an error names is visible in help.
  `tests/cli-conventions.test.ts` collects every `cia ...` hint in `src` and
  checks it against the visible command tree.
- Confirm money with one typed `yes` (any case), new keys with `BACKED UP`,
  an overwritten wallet with `REPLACE` beside the new addresses, and
  everything else with `[y/N]`. No prompt has a time limit.
- Register required arguments and flags in Commander. Classify new commands
  and aliases in `tests/cli-conventions.test.ts`. Preserve payment confirmations.
- Every top-up goes through `runTopup` in `src/wallet/topup.ts`: USDC,
  $CIA, TAO and Gamma. It prints the same terminal text and starts the one
  page of `startTopupServer` on one localhost port until Ctrl+C. Only the
  rail text differs; the USDC page on Base is the reference look.
- A top-up shows an address and a public balance, nothing else. It reads no
  session, purchase or payment history and changes no payment setting. Keep
  all quotes, fees and checks in `cia credits buy`. `--json` prints the facts
  and exits, with no server and no browser.
- Add a workflow to `src/investigation/workflows.ts` only with a working
  command and a tested mapping to its tool. The canonical tool name determines
  whether it is generic, EVM or Bittensor. Keep existing CLI names stable.

## Adding AML Tools

The MCP proxy has nine local AML tools. Some report a risk word. Others
report observations only.

- `aml_address_risk`: one address's risk word with every reason, the risk
  model's score and its risky partners.
- `aml_transaction_risk`: every party of one mined transaction with its word,
  and the party that raised the transaction's word.
- `aml_money_trail` follows a selected Substrate or EVM payment forward.
- `aml_exposure` separates exposure paths from direct payments for one
  address on its selected network.
- `aml_exchange_deposit_check`: whether an address is an exchange deposit, and
  into which hot wallet it was swept.
- `aml_top_counterparties`: the biggest receivers or senders of one address
  over a window.
- `aml_bridge_top_wallets`: the wallets that used a bridge the most over a
  window.
- `aml_evm_token_risk`: the same as `aml_address_risk` for a token or a pool,
  with its founder, factory, gas wallets and pools beside it.
- `aml_evm_deployer_screen`: who is behind a token or a wallet, never a score.

`trade_evm_volume_origin`, a trade tool, says who made a token's trading
volume and who is net buying it, by wallet kind.

When adding a tool, document:

- User problem.
- Required and optional inputs.
- Chain Insights Graph primitive calls.
- Use of `topology` and `facts`.
- Result contract.
- Tests and dogfood path.

## Documentation Updates

- README stays product-first.
- Detailed graph contracts belong in `docs/graph-tools.md`.
- MCP proxy/client setup belongs in `docs/mcp-proxy.md`.
- Debug and UAT details belong in `docs/debugging.md`.
- Agent-facing contributor guidance belongs in shipped skills under `skills/`.

## Tests

Run focused tests while developing:

```bash
npm test -- tests/skills-contract.test.ts
npm test -- tests/cli.test.ts
```

Run the full local gate before a PR:

```bash
npm run typecheck
npm test
npm run build
npm run release:check
git diff --check
```

## Repository rules
### Repository Invariants

- `AGENTS.md` is the one agent instruction file. Never add a `CLAUDE.md`.
- Every PR that changes tracked files must bump `package.json`,
  `package-lock.json`, and `CHANGELOG.md`. Enforced by
  `npm run release:check` (`scripts/check-release-gate.mjs`) in
  `verify.yml` on pull requests.
- This is a **public** repo. No private repository names, local workspace
  paths, internal planning catalogs, private deployment details, or
  org-only workflow names in tracked files. Use the name
  "Chain Insights Graph" for the graph layer.
- Check network support with `cia mcp networks`. Payment support on a
  network does not imply graph coverage.
- Node 22.12 or newer is required (`package.json` engines). CI installs with
  `npm ci --ignore-scripts`.

### Data And Findings Invariants

- Address labels are served by the Chain Insights Graph backend, never
  written by this CLI.

### Development Workflow Rules

- `npm run build` is not plain compilation. It also copies wallet MCP-proxy
  assets to `dist/assets`. Skipping it stales the packaged assets. See the
  `dist/` trap in [development.md](development.md).
- `package.json` `files[]` ships `bin`, `dist`, `skills` and `docs/*.md`.
  Adding a skill or doc changes the published tarball.
  `verify.yml` runs `npm pack` and lists contents.
- npm overrides pin `ws` to 8.23.4 (`package.json`).

### CI Gotchas

- `verify.yml` runs by hand and before a release, never on a pull request.
  Its three jobs are the files under `ci/` (`t1.sh`, `lint.sh`, `build.sh`),
  so `bash ci/t1.sh` runs the same check locally. See `docs/testing.md`.
- Repo CI has a release gate blocking non-release PRs and a secret scan
  flagging `0x{64}` hex. Avoid committing 64-hex strings.
- UATs expecting unprefixed tool names (`address_risk`, `trace_funds`, …)
  are stale. Those names are deliberately hidden, and
  `assertPublicMcpToolName()` throws with a suggested `aml_*` / `meta_*`
  replacement.
- Backend big-query memory limits can surface as generic timeout-like
  errors on archive queries. Do not diagnose these as proxy bugs.

### Method Ownership (Reference, Do Not Restate)

- Inspector / ACP surface audits (tools/list, prompts/list, prefixed-name
  sync): internal maintainer tooling, not part of this package.
- ACP release method: internal maintainer tooling.
- Real local UAT against the GraphRAG MCP: internal maintainer tooling.
- npm release testing: internal maintainer tooling.
- Graph serving tiers and sync detail: internal system knowledge, not this
  repo.

### Documentation Rules

- Keep docs product-first and user-workflow-first: install → configure graph
  access → run AML tools.
- Localhost endpoints are fine in debugging docs. Private paths are not.
- The shipped product skills live under `skills/`: one core skill,
  `chain-insights-cypher`, and any number of protocol skills beside it, such
  as `chain-insights-virtuals`. A protocol skill is a directory named
  `chain-insights-<protocol>` with a `SKILL.md` whose description names its
  protocol, so an agent loads it only on demand. The installer, the proxy's
  skill refresh and the plugin read the list from `skills/`, so a new
  protocol skill needs no list edited. Skills are a separate product surface
  packaged into the npm tarball and enforced by
  `tests/skills-contract.test.ts`. A capability no skill mentions is
  invisible to agents — keep the skills in step with any change.
- Eval cases for the plugin skills live in `plugin/evals/<case>/case.yaml`.
  A protocol skill's cases start with its protocol name, such as
  `virtuals-creator-ranking`. Each case is tagged with its skill and its
  style. `npm run eval` runs the suite and prints the scorecard;
  [Plugin evals](evals.md) explains the cases, the recorded tool answers and
  the numbers.

## Release Discipline

Every PR to `main` must:

- Bump `package.json` and `package-lock.json`.
- Add a matching `CHANGELOG.md` entry.
- Pass the GitHub verification checks.
