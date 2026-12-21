Worker: wallet
Entrypoint: src/wallet
Package: wallet
Language: typescript
Tests: tests/wallet.test.ts, tests/wallet-tools.test.ts

# wallet

## Purpose

CIA creates EVM and Bittensor accounts from one 24-word recovery phrase. The system password manager protects a fresh local encryption secret. Earlier EVM accounts keep their existing storage and original recovery method.

## Reads

- **~/.chain-insights/wallet.json:** Encrypted wallet data (salt, iv, tag, data fields)
- **Local unlocking.** Use the system password manager for new wallets. Older EVM keys use their original machine identity.
- **Private key input:** Generated locally by `cia wallet create` or provided by the user through `cia wallet import`

## Writes

- **~/.chain-insights/wallet.json:** Encrypted wallet file (AES-256-GCM, 0o600 permissions)
- **x402 payment operations:** Base Mainnet USDC transactions (approve, transfer) via viem
- **MCP tool responses:** account_wallet_balance result (address, network, token, amount)

## Flow

```mermaid
flowchart TB
  A[cia wallet create or restore] --> B[Derive EVM and Bittensor keys]
  B --> T[Protect both Bittensor roles with the device key]
  A1[cia wallet import] --> C
  B --> C[Generate random salt]
  C --> D[Derive local key using device secret and salt]
  D --> E[Generate random IV]
  E --> F[AES-256-GCM encrypt]
  F --> G[Write wallet.json with 0o600]

  H[Payment operation] --> I[Read wallet.json]
  I --> J[Parse salt, iv, tag, data]
  J --> K[Derive local key using device secret and salt]
  K --> L[AES-256-GCM decrypt]
  L --> M[Return private key]
  M --> N[Sign x402 transaction]

  O[New device] --> P[cia wallet restore]
  P --> Q[Check both public addresses]
```

## Invariants

- **0x-prefixed 64-char hex:** Private keys must be /^0x[0-9a-fA-F]{64}$/ (viem validation)
- **AES-256-GCM:** Encryption algorithm with authenticated encryption (GCM tag verification)
- A 24-word English phrase restores every newly created account. CIA never persists it.
- EVM uses `m/44'/60'/0'/0/0`. Bittensor uses the sr25519 root for receiving TAO and `//cia//gamma//0` for spending Gamma.
- A fresh device secret protects the local keys. Each encrypted key has a fresh salt. Wallet files are private to the user.
- An existing account keeps its original backup. A new phrase cannot reproduce an unrelated imported key.

## Run

```bash
# Create a new wallet (CLI)
cia wallet create
# Record the recovery phrase and type BACKED UP.

# Import wallet (CLI)
cia wallet import 0x1234...cdef (example 64-hex private key)
# → Validates key, reminds the user to retain the original backup, encrypts, writes wallet.json, returns address

# Check wallet ready for payments
cia wallet ready
# → Decrypts wallet, checks Base USDC balance, runs one-time approve if needed, returns funding status

# Topup wallet
cia wallet topup
# → Displays QR code and address for USDC deposit on Base

# Wallet balance (MCP tool)
{"name": "account_wallet_balance", "arguments": {}}
# → Decrypts wallet, calls wallet on Base, returns address, network, token, amount
```

## Verify

```bash
# Test wallet import
cia wallet import 0xabc...
ls -la ~/.chain-insights/wallet.json
# Should show -rw------- (0o600)

# Test wallet structure
jq -e '(.salt | length) == 32 and (.iv | length) == 24 and (.tag | length) == 32 and (.data | length) > 0' ~/.chain-insights/wallet.json
# Should contain hex-encoded salt (32 chars), iv (24 chars), tag (32 chars), data (variable)

# Test decryption
cia wallet ready
# Should succeed without errors (if wallet imported on same machine)

# Test machine binding failure (simulate)
# Change hostname or username, then:
cia wallet ready
# Should error: "Wallet decryption failed. If you changed your hostname or username, re-import..."

# Test address derivation
cia wallet import 0x1234... # Known key
# Should return deterministic address for that private key
```
