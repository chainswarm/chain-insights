# Exchanges: the rules for contributors

## Exchanges

An exchange (DEX) reaches every host through one served file and one tool.

- `registry/robinhood.md` is the reviewed exchange registry: one row per
  exchange and role, with a source link and a chain check. The review rule is
  in `registry/README.md`. The key column is `dex`; the prose word is
  "exchange".
- `registry/robinhood.json` is its served copy. Regenerate it with
  `node scripts/pin-dex-registry.mjs registry/robinhood.md`. CI runs
  `node scripts/pin-dex-registry.mjs --check registry/robinhood.md` on every
  pull request, and `tests/dex-registry.test.ts` runs it too. Bump
  `Registry version:` in every row change.
- The proxy tool `meta_evm_dex_lookup` (`src/mcp/dex-tool.ts`) reads the served
  copy from `main` over `raw.githubusercontent.com`, cached one hour, with the
  packaged copy as the offline fallback. A row merged on `main` reaches every
  running proxy within the hour, with no release.
- `tests/fixtures/dex-adapters.json` pins the adapters of the indexer
  registry file. Refresh it with
  `node scripts/pin-dex-adapters.mjs <registry.json> --write`.
- `node scripts/render-dex-registry.mjs` renders the exchange memo between
  `<!-- dex-registry:start -->` and `<!-- dex-registry:end -->` in the
  `chain-insights-dex` and `chain-insights-virtuals` skills. The memo is for a
  host with no `meta_evm_dex_lookup` tool. `tests/dex-registry.test.ts` runs its
  `--check`.
- `tests/dex-coverage.test.ts` holds every adapter to three things: an
  exchange row, a trail-type skill, and a name-only eval. The trail skills are
  `chain-insights-dex-gauge`, `-vault`, `-launchpad`, or plain in
  `chain-insights-dex`. The eval is `plugin/evals/dex-<dex>/case.yaml`. Its
  prompt names the exchange and holds no `0x` address.
- An adapter of discovery kind `launch` (`v4-launch-factory-v1`) is a generic
  rule with no exchange and no registry row, on purpose. It is covered when
  the launchpad trail skill names its id and a `plugin/evals/dex-*` case
  names it too.
- A new exchange of a known trail type is one registry row plus one eval. No
  skill edit.
- A hand-typed exchange address belongs only inside a rendered block.
- `plugin/skills/` must equal `skills/`. Run
  `node scripts/sync-plugin-skills.mjs`; `tests/plugin.test.ts` fails on drift.
- Every trail skill keeps one shared rule: a contract recipient (a router, a
  pool manager) is never the buyer.
- Every registry row is read against a live graph by the
  maintainers' checks (`docs/testing.md`), not by a test here.

## Centralized exchanges

A centralized exchange (Binance, OKX, Bitget) reaches every host through one
served file per network and two tools.

- `registry/exchanges/<network>.json` lists every exchange of the
  maintainers' exchange registry of the network (id, display name, aliases), and
  under each only the wallets proven on that chain's own data: hot wallets,
  gas wallets and spenders, each with its payer proof in `evidence` and
  `proven_at_block` above 0. An exchange tag, or a wallet of another chain at
  the same address, stays in that registry and reaches the graph,
  never this file. Write it with
  `node scripts/pin-exchange-registry.mjs <registry/<network>.json> --write`;
  `tests/exchange-registry.test.ts` holds every file to the rules.
- `meta_exchange_lookup` (`src/mcp/exchange-tool.ts`) reads the file like
  `meta_evm_dex_lookup` reads the DEX registry: from `main`, cached one hour, the
  packaged copy offline. It sends no graph read.
- `aml_exchange_deposit_check` (`src/mcp/exchange-deposit-check.ts`) reads one
  address's `exchange_role` and its `SWEPT` links on the graph, anchored on the
  address, and its behaviour as counts (`behaviour`: payers, receivers, DEX
  pools, approvals). Whether an address is a deposit is always read from the
  graph, never from the file, and never judged again from the counts: the
  tool sets no threshold, and `does_not_fit_deposit` names only what needs
  none (a swap, a payment to an address that is no exchange wallet). Every
  answer carries `deposit_profile`, how a deposit address behaves.
- Every walk of the cypher skill stops at an `:Exchange` address: each
  address in its middle carries `NOT via:Exchange`, and the served route
  shapes in `tests/skills-contract.test.ts` hold it.
- The skill `chain-insights-aml-exchange` names both doors. A trail that
  reaches a `SWEPT` link ends at the deposit.
- No file, tool answer or skill says an exchange is missing or unsupported.
