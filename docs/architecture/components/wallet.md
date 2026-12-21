Worker: wallet
Entrypoint: src/wallet
Package: wallet
Language: typescript
Tests: tests/wallet.test.ts, tests/wallet-tools.test.ts

# wallet

## Purpose

One local spending wallet pays for top-ups and x402 requests. Keep only what
you are willing to spend. Anyone who can read the file can use the keys.

## Reads

- `~/.chain-insights/wallet.json` contains the payment key, the Gamma key
  and public addresses. An imported payment key can stand alone.
- Earlier encrypted wallets and explicitly exported backups remain readable.
- The system password manager holds the Gamma session credential.

## Writes

- CIA writes the unencrypted spending wallet with owner-only permissions
  (`0600`). A confirmed replacement saves the previous file alongside it.
- CIA records pending orders separately from wallet data. Payment records
  and query receipts never contain private keys.

## Flow

```mermaid
flowchart TD
  A[Run cia wallet create] --> B{Wallet present?}
  B -->|Yes| C{Old keys saved and REPLACE confirmed?}
  C -->|No| D[Keep current wallet]
  B -->|No| E[Show both keys in the private terminal]
  E --> F{BACKED UP confirmed?}
  F -->|No| D
  F -->|Yes| G[Check the original and publish one complete wallet]
  C -->|Yes| E
```

## Invariants

- Two independently generated keys control the payment and Gamma accounts.
  The Gamma key restores the Bittensor receiving address and the distinct
  spending address at `//cia//gamma//0`. Both use sr25519 with SS58 format 42.
- Device sign-in binds the payment address to a short-lived request for
  this service, signer and nonce. The server uses this address to check
  free and subscription allowances before charging prepaid credit.
  Subsequent queries use the device session and make no wallet signatures.
- The CLI checks public addresses against the stored keys. It rejects
  shared files, links, an active session and unresolved purchase records
  before replacing a wallet.
- Only a person at an interactive terminal can create, reveal or restore
  the two keys. The CLI writes no keys to standard output or JSON.

## Run

In a private terminal, run `cia wallet create` once. Copy both keys
and type `BACKED UP`. Run `cia wallet backup` and type `SHOW` to see
your keys again.

## Verify

Restore in a second private terminal with `cia wallet restore`. Its prompts
hide both keys. Compare `cia wallet address` and `cia wallet address --asset tao`
on both devices. See [wallet checks](../../acceptance/wallet.md).
