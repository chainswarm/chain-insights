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

- `~/.chain-insights/wallet.json` contains the Base private key, the
  Bittensor private key and public addresses. An imported Base key can stand
  alone; `cia wallet create` adds the missing Bittensor key and keeps it.
- Earlier encrypted wallets and explicitly exported backups remain readable.
- `~/.chain-insights/gamma-tokens/` (0700) holds the 15-minute prepaid sign-in, one 0600 file per sign-in. A purchase proves it can save, read and remove a probe there before it asks for the yes.

## Writes

- CIA writes the unencrypted spending wallet with owner-only permissions
  (`0600`). A confirmed replacement saves the previous file alongside it.
- A purchase writes `bittensor/purchase-<address>.json` before it sends a
  signed call: phase, hash, nonce, amount, block, era and the spent total
  before. One lock per wallet serializes purchases, status and wallet changes
  across processes. `cia credits status` looks the hash up in the blocks of
  its era and clears the record when the call is final, or when the era ended
  with the nonce unused. An unknown result blocks a new payment and a change
  of the Bittensor key. Neither the record nor a query receipt holds a key.

## Flow

```mermaid
flowchart TD
  A[Run cia wallet create] --> B{Wallet present?}
  B -->|Base key only| H[Show the new Bittensor key] --> F
  B -->|Both keys| C{Old keys saved and REPLACE confirmed?}
  C -->|No| D[Keep current wallet]
  B -->|No| E[Show both keys in the private terminal]
  E --> F{BACKED UP confirmed?}
  F -->|No| D
  F -->|Yes| G[Check the original and publish one complete wallet]
  C -->|Yes| E
```

## Invariants

- Two independently generated keys control the Base and Bittensor accounts.
  The Bittensor key restores the receiving address for TAO and Gamma and
  the payment key at `//cia//gamma//0`. Both use sr25519 with SS58 format 42.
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
