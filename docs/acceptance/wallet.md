# Check a spending wallet

Use two isolated home folders and a private terminal. Use disposable keys
and leave both accounts unfunded. Keep private keys out of logs and chat.

## Create and restore

1. Run `cia wallet create`. Verify the warning about unencrypted storage and
   the spending limit. Save both private keys together. Type `BACKED UP`.
2. Run `cia wallet address` and `cia wallet topup --asset tao --json`.
   Keep the Base and TAO addresses for comparison. The JSON shows one
   TAO receiving address. No private keys or funding amounts should appear.
3. Check permissions with `ls -l ~/.chain-insights/wallet.json`. Expect
   `-rw-------`. Never print the file.
4. In the second home, run `cia wallet restore`. Enter the keys at the hidden
   prompts. Check the addresses and type `RESTORE`. Repeat step 2.
   Both receiving addresses must match. Run `cia wallet balance` to check
   the two networks together. An unavailable balance must never appear as zero.

## Protect an existing wallet

1. Run `cia wallet create` again. Press Enter. The old wallet must stay in
   place and no new private keys should appear.
2. Repeat the command. Confirm you have saved the previous keys by typing
   `REPLACE`. Press Enter at the backup prompt. The old wallet must remain.
3. Repeat with `REPLACE` and `BACKED UP`. Check that the addresses changed
   and the previous owner-only file was saved beside `wallet.json`.
4. Run `cia wallet backup`. Decline the prompt. No keys should appear.
5. Check that redirected input cannot create a wallet or reveal its keys.

See the [wallet component](../architecture/components/wallet.md) for storage
and signing details.
