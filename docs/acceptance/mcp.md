# mcp acceptance

## Scenario: run

### Given

- Chain Insights installed and configured with valid graphMcpEndpoint
- ~/.chain-insights/config.json exists with endpoint configuration
- Wallet configured (optional, for payment tools)

### Run

```bash
# Start MCP proxy in background
chain-insights-mcp-proxy &
PROXY_PID=$!
sleep 2

# Test tool listing via JSON-RPC
echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | chain-insights-mcp-proxy | jq '.result.tools[].name'
# Expected: Returns the twenty-nine public tool names (graph_query, graph_query_batch, meta_rules, meta_help, meta_session_context, meta_network_capabilities, meta_schema, meta_exchange_lookup, meta_evm_token_lookup, meta_evm_dex_lookup, aml_address_risk, aml_transaction_risk, aml_money_trail, aml_exposure, aml_exchange_deposit_check, aml_top_counterparties, aml_bridge_top_wallets, aml_evm_token_risk, aml_evm_deployer_screen, dex_evm_decode_transaction, trade_evm_volume_origin, trade_bittensor_subnet_activity, trade_bittensor_wallet_trades, trade_wallet_record, account_usage_status, account_subscription_status, account_wallet_balance, account_wallet_topup, account_subscription_topup) and graph_expand, which hosts keep out of the model's list.

# Test local tool (no Graph connection required)
echo '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"meta_help","arguments":{}}}' | chain-insights-mcp-proxy | jq '.result.content[].text' | head -5
# Expected: Returns help text describing Chain Insights tools and workflow

# Test remote tool with Graph connection
echo '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"meta_network_capabilities","arguments":{}}}' | chain-insights-mcp-proxy | jq '.result.structuredContent'
# Expected: Returns structured content with network capabilities (robinhood, tools, layers)

# Test payment-required scenario through the CLI (if wallet not configured)
cia mcp call graph_query network=robinhood "query=USE topology MATCH (a:Address) RETURN a.address AS address LIMIT 1" 2>&1 | grep -i "payment"
# Expected: Payment required with wallet approval and access-key set as next steps.

# Test the local address risk tool: a malformed address is refused before any read
echo '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"aml_address_risk","arguments":{"network":"robinhood","address":"0xtest"}}}' | chain-insights-mcp-proxy 2>&1 | grep -i "invalid_address"
# Expected: "invalid_address: address is required: 0x plus 40 hex characters."

# Test structured logging
tail -f ~/.chain-insights/runtime/logs/mcp-proxy.jsonl | head -5
# Expected: JSONL lines with ts, level, event, pid fields

# Test proxy shutdown
kill $PROXY_PID
sleep 1
# Expected: Clean exit, mcp-proxy.jsonl contains "proxy.shutdown" event
```

### Expected

- Proxy starts without errors
- Tools list includes local and remote tools
- Local tools work without Graph connection
- Remote tools call Graph MCP endpoint
- PaymentRequiredError returns actionable guidance
- Structured logs written to mcp-proxy.jsonl
- Clean shutdown on SIGTERM

---

See [components/mcp.md](../architecture/components/mcp.md) for component details.
