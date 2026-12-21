Worker: investigation
Entrypoint: src/investigation
Package: investigation
Language: typescript
Tests: tests/investigation-workflows.test.ts, tests/truth-proposal.test.ts

# investigation

## Purpose

Holds the workflow catalogue (`workflows.ts`) and the truth proposal payload
(`truth-proposal.ts`). The catalogue names each CIA workflow, the tool it
runs and its command. The CLI shares its handlers with the MCP proxy.

| Scope | Screens |
| --- | --- |
| Generic | Address and transaction risk, exchange deposits, top counterparties and bridge rankings |
| EVM | Token risk, deployer screening, DEX decoding and volume origin |
| Bittensor | Subnet activity |

## Reads

- **Workflow catalogue:** static entries, no graph read
- **Truth proposal:** the investigator config and the findings it is given

## Flow

```text
cia workflows → CIA_WORKFLOWS → grouped table or JSON
cia workflow <name> --help → usage and flags
cia workflow <name> with inputs → local handler → graph reads → facts or error
```

## Invariants

- Addresses remain full raw chain-native values.
- The canonical tool name determines scope. The example network does not establish coverage.
- Stateless calls do not write local investigation files.
