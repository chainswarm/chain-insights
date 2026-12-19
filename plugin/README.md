# Chain Insights for Claude

Chain Insights is an anti-money-laundering (AML) investigation toolkit for
blockchain addresses. This plugin starts the Chain Insights MCP (Model Context
Protocol) proxy on your computer and adds the skills Claude needs to write
correct graph queries.

## Where it runs

| Claude app                            | Works                |
| ------------------------------------- | -------------------- |
| Claude Desktop                        | yes                  |
| Cowork, in a session on your computer | yes                  |
| Claude Code                           | yes, answers as text |
| claude.ai on the web                  | no                   |
| Claude mobile apps                    | no                   |
| Cowork, in a cloud session            | no                   |

The plugin starts a program on your computer. Claude apps that run in the
cloud cannot start it.

## What it adds

- **The local Chain Insights proxy**: `chain-insights-mcp-proxy` from the
  `chain-insights` npm package, started over stdio with `npx`. It needs
  Node.js 22.12 or newer. It serves the Chain Insights tools and views on your
  computer and reads the Chain Insights Graph for the data.
- **`chain-insights-cypher`**: the graph query dialect, the rules every
  `graph_query` must follow, one query for each kind of graph search, and how
  to find the fields of the robinhood graph.
- **`chain-insights-virtuals`**: Virtuals Protocol investigations on
  robinhood, loaded only when a question names Virtuals: who created an
  agent, who is behind a creator wallet, whether an agent was dumped, and
  whether its buyers form a cartel.
- **`chain-insights-dex`**: exchanges by name, loaded when a question names
  Aero, Uniswap, Balancer, PancakeSwap, Trader Joe, Curve, Metric, Penguin
  or another exchange with no address: `meta_evm_dex_lookup` first, the memo of
  each exchange's factories and router when the tool is absent, the pools of
  an exchange, the plain trail. It loads one of three
  trail skills: **`chain-insights-dex-gauge`** (Aero, up., Raphael, Topaz:
  the router is not the buyer), **`chain-insights-dex-vault`** (Uniswap v4,
  Balancer, PancakeSwap Infinity: the pool manager is not the buyer) and
  **`chain-insights-dex-launchpad`** (Penguin and bonding curves).

## Use it

1. Install the plugin from the Chain Insights marketplace.
2. Ask Claude about an address, for example: "Show the recent money flows of
   0x04911a118f11c75667e4d0dfb8e640af5a353550 on robinhood."
3. In Claude Desktop and Cowork, the answer comes with an interactive graph,
   chart or table, picked from the column names of the query Claude wrote. In
   Claude Code the same answer comes as text.

Every tool is read-only. The graph is never written.

## Payment wallet

The proxy pays for graph reads from a local payment wallet when your access
needs one. Create it with the `cia` command line tool from the same package
(`npm install -g chain-insights`, then `cia wallet create`). The wallet stays
on your computer.

## Licence

MIT. See `LICENSE`.

## Answer check

A Stop hook (`hooks/answer-check.cjs`) reads the last answer and asks for one rewrite when it finds a dollars-sent phrase, a `$` figure or a shortened address. It never changes an answer itself.
