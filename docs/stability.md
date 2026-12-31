# Stability and Deprecation Policy

**Summary.** Chain Insights is pre-1.0. The surfaces listed here are the ones
you can build on. Everything else may change without notice. When a guaranteed
surface must change, the CHANGELOG announces it. Before 1.0 a tool rename may
land in one minor release with no alias (see "Tool renames before 1.0"). From
1.0 the old behavior keeps working for at least one minor release.

## Guaranteed surfaces

### CLI exit codes

- `0` — success.
- `1` — usage or runtime error (bad arguments, unreachable endpoint, failed command).
- `2` — reserved for partial failure in batch-style commands. No current
  command exits `2`.

Exit codes are contract. Scripts and agent harnesses may rely on them.

### MCP tool names

The proxy exposes the following public MCP tools.

- `graph_query`
- `graph_query_batch`
- `meta_network_capabilities`
- `meta_schema`
- `dex_evm_decode_transaction`
- `meta_evm_dex_lookup`
- `meta_session_context`
- `meta_evm_token_lookup`
- `aml_evm_deployer_screen`
- `meta_exchange_lookup`
- `aml_exchange_deposit_check`
- `aml_address_risk`
- `aml_evm_token_risk`
- `aml_transaction_risk`
- `aml_money_trail`
- `aml_exposure`
- `trade_bittensor_subnet_activity`
- `trade_bittensor_wallet_trades`
- `trade_wallet_record`
- `trade_evm_volume_origin`
- `aml_top_counterparties`
- `aml_bridge_top_wallets`
- `meta_rules`
- `meta_help`
- `account_usage_status`
- `account_subscription_status`
- `account_wallet_balance`
- `account_wallet_topup`
- `account_subscription_topup`

`graph_expand` is the thirtieth tool the proxy registers. The view calls it
when you click in a picture; hosts keep it out of the model's tool list. It
is not part of the public surface.

Tool names are contract. Removing or renaming one is announced in the
CHANGELOG. Before 1.0 a rename follows "Tool renames before 1.0" below; from
1.0 it is a deprecation event.
Tool _arguments_ may grow additively at any time; existing argument names and
meanings are stable.

The CLI supports `--json` for indented structured output.

### Config keys

Documented config keys (see `docs/architecture.md`, "Supported config keys")
are contract. Unknown keys in config files are ignored, never errors.

## Not covered

- Command _output text_ not consumed as JSON (headings, wording, colors).
- Anything under `src/` — internal APIs are not public.
- Experimental or hidden flags, even if visible in `--help` output marked
  experimental.

## Tool renames before 1.0

Before 1.0 a tool may be renamed in one minor release with no alias:

1. The old name stops working in that release. It is an unknown tool, and a
   call to it answers with its new name ("renamed to `<new>`"), from the MCP
   server and from `cia mcp call` alike.
2. The CHANGELOG entry of that release carries the old to new table.

0.131.0 renamed `aml_evidence` to `aml_money_trail`. The previous CLI command
`cia workflow aml-evidence` is deprecated and runs `cia workflow aml-money-trail`.

0.115.0 renamed twelve tools this way, to the convention
`<type>_<chain family>_<what>`.

## How deprecation works

From 1.0, and before 1.0 for every surface but a tool rename:

1. The CHANGELOG announces the deprecation in the release that introduces it.
2. Where possible, the old behavior keeps working for at least one minor
   release and prints a warning.
3. The removal release notes the removal at the top of its CHANGELOG entry.

## Versioning

Pre-1.0 semver: minor versions (`0.x.0`) may add or — after deprecation —
remove surface; patch versions (`0.0.x`) are fixes and docs only. At 1.0 this
policy tightens to standard semver.
