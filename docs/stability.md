# Stability and Deprecation Policy

**Summary.** Chain Insights is pre-1.0. The surfaces listed here are the ones
you can build on. Everything else may change without notice. When a guaranteed
surface must change, we deprecate first, announce in the CHANGELOG, and keep
the old behavior for at least one minor release when technically possible.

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
- `dex_decode_transaction`
- `meta_dex_lookup`
- `meta_session_context`
- `meta_token_lookup`
- `aml_deployer_screen`
- `meta_exchange_lookup`
- `aml_exchange_deposit_check`
- `aml_address_risk`
- `aml_token_risk`
- `aml_transaction_risk`
- `trade_subnet_activity`
- `trade_volume_origin`
- `aml_top_counterparties`
- `aml_bridge_top_wallets`
- `trade_smart_flow`
- `trade_token_smart_money`
- `trade_wallet_record`
- `meta_rules`
- `meta_help`
- `meta_usage_status`
- `meta_subscription_status`
- `wallet_balance`
- `wallet_topup`
- `subscription_topup`

`graph_expand` is the twentieth tool the proxy registers. The view calls it
when you click in a picture; hosts keep it out of the model's tool list. It
is not part of the public surface.

Tool names are contract. Removing or renaming one is a deprecation event.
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

## How deprecation works

1. The CHANGELOG announces the deprecation in the release that introduces it.
2. Where possible, the old behavior keeps working for at least one minor
   release and prints a warning.
3. The removal release notes the removal at the top of its CHANGELOG entry.

## Versioning

Pre-1.0 semver: minor versions (`0.x.0`) may add or — after deprecation —
remove surface; patch versions (`0.0.x`) are fixes and docs only. At 1.0 this
policy tightens to standard semver.
