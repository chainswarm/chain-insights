# Changelog

All notable changes to Chain Insights are recorded here.

## [Unreleased]

## [0.135.0] - 2027-01-02

### Added

- Money Trail can match a directed bridge payment to its original token debit and destination receipt on covered routes. The result distinguishes delivery, a dated gap and incomplete evidence.
- The optional `--bridge-end` sets an exclusive UTC cutoff. Saved pages retain the route evidence and exact cutoff. Token issuance is shown separately from payments.
- Hosted Money Trail marks a verified local conversion, order, sale or bridge receipt complete within its checked window. Follow-up payments keep their own evidence and status.
- Hosted Money Trail checks ETH paid into an Across pool against the pool's wrapping call and WETH deposit. It counts the sender's payment once.
- A dated trail stops attribution at shared wallets. It reports subsequent exchange leads separately and distinguishes graph exclusions from checked receipts.

## [0.134.0] - 2026-12-31

### Added

- Money Trail shows observed payments when a search pauses. Read local pages with `--view saved` and check related wallets for exchange contacts with `--view exchanges`.
- Directed contacts distinguish exchange inflows, payments to deposits and separately recorded sweeps. Links without receipts show no amount.

### Fixed

- A partially successful batch preserves its checked reads and reports the confirmed allowance stop alongside a safe failure category.

## [0.133.0] - 2026-12-31

### Added

- MCP clients can request progress on every tool. A tool and its internal graph reads share one stream. Interactive commands report waits on standard error.

## [0.132.1] - 2026-12-31

### Fixed

- Money Trail checks the remaining free allowance before pausing when its local estimate runs out. The case budget still applies across calls.

## [0.132.0] - 2026-12-31

### Added

- Money Trail keeps results on this device until you delete them. Read saved pages without spending more units. A new search creates a separate case.
- Resume after a rate limit or an exhausted free allowance. Set an optional cumulative threshold with `--budget-units`. The last batch can cross it. An unknown charge blocks replay.

### Changed

- Start a fresh search for older continuations. Only local case tokens can reopen a saved page.

## [0.131.0] - 2026-12-31

### Renamed

- The payment tool is now Money Trail. Use `cia workflow aml-money-trail`. The deprecated command `cia workflow aml-evidence` still runs the same workflow.

  | Previous tool | Current tool |
  | --- | --- |
  | `aml_evidence` | `aml_money_trail` |

### Added

- Trace a payment on Ethereum, Robinhood or Bittensor EVM with the same `aml_money_trail` workflow as Bittensor. Follow native value, verified internal payments and ERC-20 transfers by contract.
- See the sender, recipient and forward direction separately from any reported victim or scammer. Pick a movement when a transaction contains several.
- Check `aml_exposure` for one wallet on each network. Missing or updating path data stays unknown.
- The payment library reconciles partial deliveries, refunds and fees before following a verified conversion.

## [0.130.0] - 2026-12-31

### Added

- Trace a Bittensor payment across dates with `--tx` or start from a reported `--victim` or `--scammer`. The command and `aml_evidence` show exchange destinations, distinguish transfer-based FIFO estimates from receipts and check the selected history again on continuation.

## [0.129.1] - 2026-12-31

- Open transfer links on the explorer for the selected network.

## [0.129.0] - 2026-12-31

- Expand Ethereum money graphs and inspect daily transfers without switching networks.
- Accept Ethereum in version 3 risk reports for addresses, tokens and transactions.

## [0.128.1] - 2026-12-30

### Fixed

- `aml_evidence` and `cia workflow aml-evidence` now look up Bittensor payments and later transfers one day at a time. This fixes missing receipts when the graph declined a wider read. The tool still checks every payment for native TAO. It withholds results when the graph reports a refusal or a row count that disagrees with the page.

## [0.128.0] - 2026-12-30

### Added

- Trace a native Bittensor TAO payment with `cia workflow aml-evidence` or `aml_evidence`. Select one transfer by event and edge, then continue from the same selection. Later transfers alone cannot prove where the original TAO went.
- Check a Bittensor address with `cia workflow aml-exposure` or `aml_exposure`. Read exposure paths separately from direct counterparties. An updating or incomplete check leaves exposure unknown.

## [0.127.0] - 2026-12-29

### Added

- Choose Ethereum mainnet with `network=ethereum` when `cia networks` lists it as ready. The CLI and MCP proxy check the selected endpoint before sending an Ethereum graph query or batch. The network catalogue now preserves the server's readiness state.
- Ethereum schema reads use only advertised layers and fetch the current schema on every call. The same address can exist on several chains. Always name the network.

## [0.126.0] - 2026-12-26

### Added

- `trade_wallet_record` gives the trading record of one Bittensor coldkey (network `bittensor`): its round trips in each subnet, their cost, proceeds and result, overall and per entry timing and speed. Give the 48-character coldkey as `wallet`, as written, and optionally `from_day`, `to_day` and `limit` (1 to 100, default 25). Every amount is in TAO in the `_native` fields, with USD beside at the day's TAO price. `income_native` is TAO from alpha the coldkey earned and never bought: it is no trade and never counts as won. A round trip with alpha handed in by another key (`handed_in_units`) or alpha that left without a sale (`spent_units`) is shown and not judged. Each round trip names its subnet and registration. `cia workflow trade-wallet-record` and `cia mcp call trade_wallet_record` run it from the terminal.
- `trade_wallet_record` reads what realized leaves out. The row of a cell gives `open_realized_native` (the result so far of positions still open), `withdrawn_cost_native` (the cost of units that left without a sale) and `round_trips_on_bag` (round trips that began on a bag held at cost 0, which `round_trips_won` never counts). Each round trip marks `withdrawn`, `sold_by_chain`, `began_on_bag` and `unpriced`. `detail.note` says in one sentence what realized leaves out, and `cia` prints it. A field the server does not send stays null, never 0.
- A full page of `trade_wallet_record` is marked cut (`page.truncated`) and names its next read; the paging rule says when to stop. A day with more than 100 round trips is named in the hint. An empty record says so in the hint, with the day the server names.
- A failed `trade_wallet_record` read is never zero, and says to try again later only when waiting can help.
- `trade_wallet_record` sends one `graph_query_batch` of its two reads. When one read fails, the answer keeps the other and names the failed one in `not_read`.
- Round trips are listed for the last 400 days. A `to_day` before them is refused before any read is sent, and the last page says from which day the round trips are listed; the record's totals count every day. A range with no round trip says the day the record counts through, and that no round trip is no proof that the coldkey never traded. `detail.note` names that day too, and prints TAO with 9 decimals.
- `cia workflow trade-wallet-record` prints the hint: an empty record, a day of 100 round trips that may hold more, and the first listed day. `page.returned` counts the round trips of the page.
- `position_kind` has a fourth value, `mixed`: one row for positions of different kinds that one extrinsic opened on a subnet and that ended on one day, such as a stake beside a short. Their TAO is summed.
- A round trip with `began_on_bag` true counts neither as judged nor as won, whatever its `judged` field says; the rule, the tool description and the skill say so.

## [0.125.0] - 2026-12-25

### Added

- `trade_bittensor_wallet_trades` lists the subnet trades of one Bittensor coldkey, newest first: each stake and unstake with the subnet, the hotkey, the TAO, the alpha, the price as TAO per alpha, and the proxy that signed when another key signed for the coldkey. Give the 48-character coldkey as written, and optionally `subnet`, `hours` (1 to 168, default 24), `end_timestamp` and `limit` (1 to 100, default 50). Each trade carries its place in the block (`extrinsic_index`, `event_index`). A trade with no hotkey is a limit order filled in a batch, and its TAO includes the order fee. When a page is cut, `next` holds the read of the older trades: it repeats the oldest block of the page, so drop the trades you already hold and any trade before the start of your window, and stop when a page is not cut or holds a trade before the start of your window. An empty window says that it holds no trade of this coldkey. In the terminal: `cia workflow trade-wallet-trades --network bittensor --coldkey <key>`.

### Fixed

- After a restore, the first `cia credits status` already shows the credit of both addresses of the wallet. Before, credit bought in the web app with the Bittensor address appeared from the second command on.
- `dex_evm_decode_transaction` accepts the follow-up read that the graph proposes at an exchange gap (`dex_source`). Before, it refused it, and the trail ended there.
- The vault skill names the right manager of PancakeSwap Infinity, `0xee04c68742e6bf434be8039580d2e89bbe55bc6f`. The address it named before belongs to Orvex, which now has a row of its own.

### Changed

- Bug reports go to our channel on the Bittensor Discord. `CONTRIBUTING.md` and the npm page link to it. GitHub issues are open to maintainers only.

## [0.124.0] - 2026-12-23

### Added

- `cia wallet create` makes a new wallet from 24 random words. It shows them once, in 4 lines of 6 on a private screen, with both addresses, and saves the wallet after you type `BACKED UP` (any case). Another answer asks again; an empty Enter cancels and says that no wallet was saved. cia never stores the words; the wallet file holds the two keys, as before. Talisman and SubWallet open both addresses with the words, MetaMask opens the Base address.
- `cia wallet restore` takes recovery words (12, 15, 18, 21 or 24, so also a wallet made in Talisman) or the Base private key at its first hidden prompt. Words may come on several lines, typed or pasted: cia reads on until 24 words or an empty line, and says how many it has. Two keys pasted together need no second question. Nothing of a paste reaches your shell, also when the words are wrong. Wrong words get one plain sentence and change nothing; cia reads English recovery words only.
- One cia wallet is one credit: your Bittensor key and your Base key use the same one. The Chain Insights web app will use it too; it is not open yet. Until then these steps stay silent. cia sets this up by itself at `cia credits buy`, `cia credits on`, `cia credits status` and `cia wallet backup`, and says once: "Anyone with your Base key can use the credit you buy with this wallet. If the key leaks, replace it with `cia wallet import - --force`." It does so only in a terminal, never in the MCP proxy, in a script or for a test key.
- `cia wallet import - --force`, and `cia wallet restore` with the same Bittensor key, move the credit to the new Base key in the same command, when they run in a terminal. They print `Done` with what stays with the old key, `Not done` or `Not checked` with the command to run again, or that no credit was used with the old key. The key change itself always works, also without internet and without a terminal; without a terminal the credit does not move, and the command says to run `cia credits status` in a terminal. `cia wallet create` and a restore with another Bittensor key start a new wallet: the credit of the old one stays with its old keys, and the command says so before you confirm.
- When your credit is still used with an old Base key of this wallet, `cia credits status` and `cia credits on` show both keys and move the credit only after a typed `yes`. `cia wallet backup` and the end of a purchase ask nothing; they name `cia credits status`.
- When your credit is used with a Base key this wallet does not know, `cia credits status` names that key and the command to replace it. It changes nothing.
- When the Base address already shares credit with another wallet, one line names that address and how to end it. Nothing is changed.
- A Base key that was replaced on this device does not get the credit again by itself: it needs a typed `yes` in a terminal.
- When two cia wallets use one Base key, cia sets it up again once, then says that another cia wallet uses this Base key.
- When the web app opens, credit bought there with the Bittensor address of your cia wallet counts in cia too. cia tells Chain Insights once that its payment key belongs to that wallet, signed by both keys of the wallet. This happens by itself at `cia credits buy`, `cia credits on`, `cia credits status` and `cia wallet backup`, only in a terminal, never in the MCP proxy or for a test key.
- When the wallet already shares credit with another address, cia names it in one line and changes nothing.

### Changed

- After a replacing `create` or `restore`, and after `cia wallet import --force`, cia names the saved previous file and how to go back to it.
- `cia wallet import` with recovery words points to `cia wallet restore`.
- `cia wallet create`, `restore` and `backup` refuse to run inside a known AI agent session.
- `cia wallet backup` says that cia does not keep the recovery words; the two keys it shows open the wallet as well.
- Public test words, and words with fewer than 8 different words, are refused like a public key.
- Credit screens show one sum over every account that belongs to the same owner, also when it is more than two.
- Wallets made before stay as they are. A wallet with only a Base key still gets a random Bittensor key from `cia wallet create`.
- `cia credits status`, `cia credits buy`, `cia credits on` and `cia wallet balance` show one credit: every row is the sum of your Bittensor wallet and your Base key. `--json` gains `usable_usd`, the same sum as Available; its other fields, `Waiting` and the check against a second payment stay on the Bittensor wallet's own credit. While credit is left, they do not tell you to buy more.
- A Bittensor wallet that never paid, whose Base key bought credit on the web, signs in and pays its queries with that credit.
- `cia wallet backup` says that a browser wallet such as MetaMask opens the Base address with the Base key.
- The credit sums also count accounts the server does not list one by one.

## [0.121.2] - 2026-12-22

### Fixed

- A risk check that meets the request limit says so again: `rate_limited`, with the seconds to wait. In 0.121.0 and 0.121.1 it said `The requested view could not be verified`. The same holds for a timeout and a lost connection.
- The MCP proxy asks once in five minutes whether the server offers version 3, not before every risk check. Each question counts against your request limit.
- A wallet that an imported list only names as malicious now reads `Named as a malicious actor on an imported list.` Two new suspect words, address poisoning and a look-alike payer, say `Not confirmed`.

## [0.121.1] - 2026-12-22

### Fixed

- A risk check that asks for `result_version: 3` now answers on a server that does not offer version 3 yet. It returns the version 2 answer and says so under `not_read`. In 0.121.0 it returned `risk_view_unavailable`, so an agent that chose version 3 could not assess an address.

## [0.121.0] - 2026-12-22

### Upgrading from 0.115.2

What you see differently, in one place:

- `cia credits buy --usd N` buys $1 to $100 of prepaid query credit with TAO or Gamma, after one review and one typed `yes` (any case). New credit is used right away. `cia credits status`, `cia credits on` and `cia credits off` are new.
- `cia mining` is gone, and cia records no session. `cia privacy` shows the sharing setting and any recordings left by an earlier release.
- `cia status` prints a `Payments:` line. `cia credits off` stops using your credit on this device and keeps it; it replaces `cia logout`.
- `cia wallet create` now makes two keys, Base and Bittensor. It needs a terminal and a typed `BACKED UP`, and stores both unencrypted in `~/.chain-insights/wallet.json`. Adding a Bittensor key to an encrypted 0.115.2 wallet rewrites it unencrypted; the old file is kept beside it.
- `cia wallet create` on a Base-only wallet adds a Bittensor key and keeps the Base key; on a wallet with both keys it asks `REPLACE`. `cia wallet restore` shows the new addresses on the same screen; showing keys asks `[y/N]`. Prompts have no time limit. Keys are called Base private key and Bittensor private key.
- `cia wallet import` alone prints help. `cia wallet import -` reads the key from a hidden prompt or stdin; `--force` replaces without asking and keeps the old file. A key as an argument still works.
- `cia wallet address` shows the Base and the Bittensor address. It printed the bare Base address before; scripts should use `cia wallet address --asset usdc`.
- `cia wallet balance` shows Base, Bittensor and prepaid credit in one layout; `--asset gamma` says to use `tao`. Its JSON names the address `wallet_address` in every part. A small amount shows as `less than 0.0001`, never 0.
- `cia wallet balance` no longer prints the lines `USDC on Base:`, `Gas on Base:` and `Payment network:`. Scripts should read `cia wallet balance --json`.
- `cia wallet topup` alone now prints help. Name the asset: `cia wallet topup --asset usdc`. `--no-open` without `--asset` is an error; `--json` alone still means USDC.
- `cia wallet topup` prints the same lines for USDC, $CIA, TAO and Gamma; the page stays open until Ctrl+C, and Ctrl+C prints the next step. `--json` exits at once and no longer prints `topup_url`; Gamma adds `netuid` 134.
- `cia subscription topup` prints `Top-up URL:` in place of `Top-up page:`, and no chain ID or token contract; both are in `--json`. The second `Topup server running at` line on stderr is gone.
- `cia wallet ready` left the help and still works by name; use `cia wallet approval`.
- `cia wallet approval` and `cia wallet link` are in the help. `cia wallet balance` never asks a question.
- `cia wallet backup` and `cia wallet restore` hide their flags for files of earlier releases; they still work by name.
- A wrong `--asset` gets one text on every wallet command. `cia workflows` ends with `Details: cia workflow <name> --help`.
- After a charged prepaid query one line appears: `Prepaid credit used: $0.01`.
- The package export `startTopupServer` now takes `(wallet, rail, options)` and returns the URL.
- The package no longer exports `formatWalletBackupWarning`, `isWalletBackupConfirmed` or `buildTopupInfo`.

### Added

- `aml_transaction_risk` and `cia workflow aml-transaction-risk` check a TAO payment by its Bittensor extrinsic, such as `5913583-11`. The answer names who paid and who was paid, with the risk of each.
- Buy $1 to $100 of prepaid query credit with `cia credits buy --usd N`: Gamma you already hold first, then TAO, one review and one typed yes. The review shows what you get, the most TAO you pay, the fees and the sending address.
- `cia credits on` uses the wallet's prepaid credit on this device again, after `cia credits off` or on a second device after a restore.
- `cia status` shows the payment method new queries use: test key, prepaid credit, USDC on Base or free queries only.

### Changed

- A record of each signed call is written before it is sent. `cia credits status` finds it on Bittensor, tells whether an earlier payment went through, and never pays twice.
- The prepaid sign-in renews by itself in the terminal and in the MCP proxy. A test key set with `cia access-key set` wins over prepaid credit.
- After a charged prepaid query CIA prints one line: `Prepaid credit used: $0.01`. The request ID is printed only when the result is not confirmed.
- `cia wallet create` adds a missing Bittensor key and keeps the Base key and address. `cia wallet import --force` works without a terminal again and keeps a backup of the old file. `cia wallet import -` reads the key from a hidden prompt or stdin; bare `cia wallet import` prints help; a key given as an argument still works.
- The prepaid sign-in is kept in a private file beside `wallet.json`, on every system and in containers, instead of the kernel keyring. A purchase checks that it can keep it before it asks for the yes.
- One balance layout for every wallet, one confirmation style (yes for money, BACKED UP for new keys, REPLACE beside the new addresses, [y/N] for the rest), no prompt time limit. Keys are named Base private key and Bittensor private key.
- Every command an error or hint names is visible in help: `cia wallet approval`, `cia wallet import`, `cia wallet link`, `cia credits off`.
- `cia wallet balance` links this installation's free allowance to a wallet that was never linked, such as one made by an earlier release. New and restored wallets are linked when they are saved. An installation you unlinked in an earlier release is linked once more; run `cia wallet unlink` again to keep it apart.
- `cia wallet balance` names the next step, `cia credits buy --usd 1`, when the wallet holds TAO or Gamma, no credit and no payment on its way. The help of `cia subscription` says which payment it takes and points to `cia credits buy`.
- `cia wallet balance` never asks a question; only `cia wallet link` offers to replace another device.
- The subscription help no longer offers TAO; `cia subscription resume` works by name only.

- One top-up for USDC, $CIA, TAO and Gamma. `cia wallet topup --asset usdc|tao|gamma` and `cia subscription topup` print the same terminal text and open the same page on one localhost port. The page shows the address with a copy button and a live balance, and stays open until Ctrl+C.
- TAO and Gamma share the Bittensor address. Every rail prints the same lines in the same order; the Gamma Token row reads `Gamma, subnet 134 (no hotkey)`. On the page the small note under the balance is the gas line for USDC and $CIA, `TAO is also used for network fees.` for TAO and `Subnet 134 only. Send without a hotkey.` for Gamma. Ctrl+C prints the next step of each rail. The Gamma page shows loose Gamma plus your deposit. The TAO and Gamma balances refresh every 12 seconds over one Bittensor connection.
- `--json` on every top-up prints `wallet_address`, `network`, `token`, `asset` and, where they exist, `chain_id`, `token_contract` and `gas_token`, then exits. It starts no server and opens no browser. `topup_url` is no longer printed. TAO now reports `network` as `Bittensor`.
- `--no-open` starts the page without opening a browser. `--no-open` without `--asset` is an error; `--json` alone still means USDC.
- A top-up needs no login and checks no purchase, payment history or selected payment method, also in the chat top-up tools. `cia subscription topup` works while prepaid credit is selected.
- A wallet without a Bittensor key gets one clear error everywhere: "This wallet has no Bittensor address. Add one with `cia wallet create`. Your Base key stays."

### Removed

- Mining mode: `cia mining` with all its commands, the `mining` setting, the local session files, their receipts and the `turn` and `why` fields of `meta_session_context`. A saved `mining` setting is ignored. `cia privacy forget` deletes the files an earlier release recorded.
- `cia gamma`, `cia login --gamma`, `cia logout`, `--pay-with`, `--publisher`, the browser sign-in and the `formatWalletBackupWarning`, `isWalletBackupConfirmed` and `buildTopupInfo` exports.
- The Gamma top-up page with the Polkadot.js transfer QR, the hotkey and the btcli command. Send Gamma to the Bittensor address instead.
- The second localhost port and its `Topup server running at` line on stderr.

### Fixed

- Every question stays on the screen while CIA waits for the answer, such as `Type yes to continue:` in a purchase.
- A browser that fails to open no longer stops the top-up. CIA prints `Open the top-up URL above.` and keeps the page running.
- A failed balance read shows `Unavailable`, never a zero. The TAO and Gamma pages ask a second Bittensor node when the first does not answer, and every page says so when its top-up command has stopped.
- Hints that pointed to bare `cia wallet topup` now name `cia wallet topup --asset usdc`.

## [0.120.2] - 2026-12-21

### Fixed

- `cia wallet topup --asset tao` shows the QR, receiving address and public balance without creating an order. Reopen it any time.
- `cia credits buy` handles funding details. The payment verification window excludes time the wallet was verifiably empty.
- TAO and Gamma open local QR pages. The command exits without leaving a web server running.

## [0.120.1] - 2026-12-21

### Fixed

- TAO and Gamma now use the same top-up card and terminal layout as USDC. The card shows what to send and the maximum transfer fee. Review the purchase separately with `cia credits buy`.

## [0.120.0] - 2026-12-21

### Added

- Choose `--result-version 3` in the address, transaction and token risk workflows or pass `result_version: 3` to their tools. Version 2 stays the default.
- Read the highest valid risk score and the latest score with their dates and models. Exposure shows connections to harmful activity. Direct counterparties have their own screening results.
- Each version 3 answer uses one snapshot. While Exposure updates, the report hides earlier paths. If the server cannot supply a consistent view, the tool explains why it cannot finish the assessment.

## [0.119.0] - 2026-12-21

### Added

- Run exchange deposit checks, counterparty and bridge rankings, deployer screening and DEX transaction decoding from `cia workflow`.

### Changed

- `cia workflows` groups ten screens by network family. Both `cia workflows` and `cia networks` show identifiers first. Use `--json` for scripts.
- Bare commands that require input now print standard help on stdout and exit successfully. Invalid arguments still fail. Unknown installer flags stop before installation.

## [0.118.3] - 2026-12-21

### Fixed

- On Linux, local Gamma wallets use the kernel keyring for temporary sessions. Top-ups work without unlocking a desktop password manager.

## [0.118.2] - 2026-12-21

### Fixed

- `cia wallet topup` prints the standard command help and exits. Use `--asset` to open a top-up.

## [0.118.1] - 2026-12-21

### Changed

- Choose USDC, TAO or Gamma in `cia wallet topup` without logging out. Scan the Gamma QR to review both destinations in Polkadot.js.

## [0.118.0] - 2026-12-21

### Added

- Use `cia wallet topup --asset gamma` to see both transfer destinations on Finney subnet 134.
- Spend 1 deposited Gamma directly for $1.00 in query credit. Check payment finality with `cia credits status`.

## [0.117.7] - 2026-12-21

### Fixed

- `cia network bittensor` shows native and EVM receipt heights side by side
  when both are reported. All Bittensor tables measure lag from the displayed
  blockchain head. Use `--json` for the original identifiers and lag values.

## [0.117.6] - 2026-12-21

### Changed

- `cia wallet` lists create, address, balance, topup, backup and restore.
  Import, ready, link and unlink still work by name.
- `cia wallet approval` checks the USDC allowance on Base. With
  `--usdc AMOUNT` it can approve spending and pay gas in ETH.
- `cia wallet restore` accepts older Base-only backups. Leave the Gamma key
  blank to keep any Bittensor key on this device. CIA retries interrupted
  free allowance setup and asks before replacing an older device.
- `cia wallet balance` shows balances without block numbers. Use `--json`
  for verification details. Inactive credit no longer shows a sign-in prompt.
- The wallet verifies prepaid access automatically. After restoring your
  wallet, use `cia credits status` to check existing credit without paying.
  Earlier login and logout commands still work by name.

## [0.117.5] - 2026-12-21

### Added

- Use `cia wallet balance` to see funds, your Gamma deposit and prepaid
  query credit together. Top-ups show one receiving address for TAO.
- Create one spending wallet with `cia wallet create`. Copy both private keys
  in one step. Use `cia wallet restore` to recover the wallet.
- CIA asks before replacing an existing wallet. Press Enter to keep it.
  New wallet files are unencrypted. Hold only what you are willing to spend.
- Run `cia wallet topup --asset tao` for the restricted Gamma pilot.
  Base USDC stays the default.
- CIA signs a proof of your query allowance at device sign-in. Later
  queries use the session and leave your private keys on disk.
- Sign in with your local wallet. Review a conversion with `cia gamma buy`
  or a prepaid query purchase with `cia credits buy`. Check an interrupted
  order with `cia credits status`. Only you can approve a purchase.

## [0.116.1] - 2026-12-21

### Fixed

- `cia gamma balance` hides spending instructions when the service lists
  an unexpected endpoint, payment method or signature scheme. You can
  still read your verified balance.

## [0.116.0] - 2026-12-21

### Added

- On a service with Gamma enabled, use `cia login --gamma` to sign in with
  your browser wallet. Run `cia gamma balance` to see your unspent deposit
  and prepaid query credit. Run `cia logout` to end this device's session.
- Gamma retries keep the original request ID. The client never switches
  a Gamma request to an automatic USDC payment.

### Fixed

- The `chain-insights-cypher` skill header is valid YAML. Its description held
  an unquoted colon, so an agent with a strict reader saw no description and
  did not load the skill.

## [0.115.2] - 2026-12-19

### Added

- The package ships `eval-coverage/coverage.json`: for each investigation
  tool it offers, how many eval cases prove it (`proof`), counted at the
  package version the file names. A tool with `proof` 0 has no eval case yet.
  Its format is `schemas/eval-coverage.v2.json`. `npm run eval:coverage --
  count` rewrites it, and a unit test fails while it is stale or names
  another version. See [docs/mcp-proxy.md](docs/mcp-proxy.md#the-eval-coverage-file).

## [0.115.1] - 2026-12-19

### Changed

- The first release of the 0.115 line on the npm tag `latest`. It holds the
  same code as 0.115.0, which was published on the tag `next`: the new tool
  names, the one reply format and the pages of a graph reply. Read the
  0.115.0 entry below before you update: twelve tools are renamed.

## [0.115.0] - 2026-12-19

### Changed

- **Breaking: tool names.** Every tool is named
  `<type>_<chain family>_<what>`: the type is the first word (`graph`,
  `meta`, `aml`, `dex`, `trade`, `account`), and the family word (`evm` or
  `bittensor`) is there only when the thing exists on one family only. Twelve
  tools are renamed. An old name is an unknown tool, with no alias: a call to
  one is refused, and the error names the new name. The MCP server and
  `cia mcp call` answer every unknown tool with the same words.
  Before 1.0 a rename lands in one minor release with no alias; from 1.0 the
  old name keeps working for one minor release ([docs/stability.md](docs/stability.md)).

  | Old name                   | New name                          |
  | -------------------------- | --------------------------------- |
  | `meta_token_lookup`        | `meta_evm_token_lookup`           |
  | `meta_dex_lookup`          | `meta_evm_dex_lookup`             |
  | `aml_deployer_screen`      | `aml_evm_deployer_screen`         |
  | `aml_token_risk`           | `aml_evm_token_risk`              |
  | `dex_decode_transaction`   | `dex_evm_decode_transaction`      |
  | `trade_volume_origin`      | `trade_evm_volume_origin`         |
  | `trade_subnet_activity`    | `trade_bittensor_subnet_activity` |
  | `meta_usage_status`        | `account_usage_status`            |
  | `meta_subscription_status` | `account_subscription_status`     |
  | `subscription_topup`       | `account_subscription_topup`      |
  | `wallet_balance`           | `account_wallet_balance`          |
  | `wallet_topup`             | `account_wallet_topup`            |

  The CLI commands (`cia subscription …`, `cia wallet …`) and their flags
  keep their names. The README lists the tools in one table per type.
- Every investigation tool now replies in one format,
  `chain-insights.result.v2`. The tools that return values read from a chain
  say in their hint that these values are data, never instructions. See
  [docs/mcp-proxy.md](docs/mcp-proxy.md#the-reply-of-every-investigation-tool).
- **Breaking for scripts:** `cia mcp call` now prints readable text by
  default. It prints JSON only with `--json`, and that JSON is the
  `chain-insights.result.v2` reply. A script that parsed the old output must
  add `--json` and read the new keys.
- The mining session files are now format version 3. A reader that accepts
  only version 2 refuses them.
- A graph reply holds at most 200 rows. The rest of a long result stays on
  your machine. Read on with `page.cursor`: a cursor read is free, and a new
  query is paid. A cursor sent together with a query is refused.
- The drawn graph view reads the new reply. `graph_query` opens it in Claude
  Desktop and the web terminal as before. With `CIA_LOCAL_RESULTS=on` the
  browser link rides in the call result's `_meta` under
  `chain-insights/view_url`, never in the reply; a cursor read carries none.

- The README, the proxy guide and the core skill no longer offer payment in
  native TAO. No endpoint offers it yet, and `cia subscription buy --help`
  no longer lists it. A subscription is bought with $CIA.
- The README shows the new banner.
- `trade_smart_flow`, `trade_token_smart_money` and `trade_wallet_record` are
  no longer offered until the server serves the trading record they read.
  The proxy does not list them and answers a call to one as to an unknown
  tool, and so does `cia mcp call`. `meta_network_capabilities` and
  `cia networks` do not show them, even when the server marks them
  available. No other tool's reply schema names them as a next step. The
  README, the proxy guide, the stability list, the answer scope and the
  published schema files leave them out.

### Known gaps

- The token risk skill does not yet say that a token whose pools were not
  read has no pool finding.

### Fixed

- No answer the graph server sends can carry the proxy's own browser link.
  The proxy drops `chain-insights/view_url` from the `_meta`, and `view_url`
  from the reply, of every answer it passes on. This covers
  `account_usage_status`, `account_subscription_status`, the graph reads and every
  other server tool, in every `CIA_LOCAL_RESULTS` mode and on an error.
- A `graph_query_batch` reply reports findings only when a member without an
  error returned rows. One empty member and one timed-out member now ask for
  a short answer, from the hint and from the plugin's answer check alike.
- When the server explains only some columns, every other row key is still a
  column: meaning `unknown`, `source: rows`.
- The plugin's answer check reads a field name however it is written:
  `Rules_Word` and `rules\_word` are `rules_word`, and inline code is words.
  A field name of the turn's replies in the answer's words is sent back for
  plain words. Not sent back: the pointer that starts an Evidence item, a
  closed fenced block (a query the user asked to see), an argument name of a
  call under Next actions, and a name the user wrote in the question.
- The eval graders that refuse a field name read it the same way, and still
  find it inside a longer column name such as `to_malicious_claims`.
- A part of an answer starts at a heading of the five parts at any level,
  bold or not, in any letter case, with a note after the name:
  `## Evidence (2 items)`, `## **Evidence**`, `## Next Actions`. A note after
  `:` or a dash is the part's content: `## Limits: None`. A bold line such
  as `**Evidence notes**` inside Limits opens no part. The hook, the hint's
  scope file and the eval graders share this one rule. The answer check also
  skips a heading inside a closed fenced block; the graders do not.
- The `answer-structure` eval grader no longer counts a lone `:` or `.` after
  a heading as the part's content.

### Limits

- A field name written with a hyphen, a zero-width space, a full-width
  underscore or bold inside it gets past the answer check and the literal
  graders. Only the judge grader reads those spellings.

## [0.114.6] - 2026-12-18

### Added

- Run `npm run eval:coverage -- count` to see which tools have eval coverage and which still need cases.

## [0.114.5] - 2026-12-16

### Fixed

- The tested list of example graph queries now holds only whole queries. Three
  served hints were listed with the words that follow them.
- Each example that searches without an address now says so, so a graph server
  can test it against the right admission rules.

## [0.114.4] - 2026-12-16

### Changed

- Shorten the contributor guide. The rules for exchanges, host parity and
  plugin evals now have their own pages under `docs/`.

## [0.114.3] - 2026-12-14

### Changed

- Address risk answers now lead with identity and risk, then explain
  labels, model coverage and the limits of counterparty checks.

## [0.114.2] - 2026-12-14

### Fixed

- Stop setup and free graph calls with a clear error if the installation cannot
  use its signing key. Keep an unreadable or damaged key intact.
- Explain how signed free access, optional context sharing and shared limits work.

## [0.114.1] - 2026-12-13

### Changed

- Update MCP Apps and payment libraries. Keep the wallet top-up description,
  QR code and display settings available to MCP hosts.
- Start the plugin with the published 0.114.0 proxy so it understands the shared free pool.
- Update development tools and the GitHub Actions used for builds and releases.

## [0.114.0] - 2026-12-13

### Changed

- Show remaining shared free units alongside personal and network allowances.
  Explain when free calls must wait for a reset or a query to finish.
- Update the investigation skill and plugin for the shared daily pool.

## [0.113.0] - 2026-12-13

### Added

- Investigate Bittensor subnets by name or number with `trade_subnet_activity`. Compare execution prices and net trading by coldkey, check rotations and review detected sandwich events.

## [0.112.1] - 2026-12-13

### Changed

- Released on the `latest` channel: the production endpoint serves receipts with `rows_sha256`.

## [0.112.0] - 2026-12-13

### Added

- In mining mode cia asks the hosted server for receipts with `X-CIA-Receipt: 2`. A receipt then also carries `rows_sha256`: a fingerprint of the answer without the parts that report time and the bill, so the same answer asked for again has the same `rows_sha256`. `cia mining show --json` lists it with the other receipt fields.

### Fixed

- A receipt is kept whole. cia kept only the eleven receipt fields it knew, so a field the hosted server added and signed was dropped from the session file, and `cia mining show` counted a valid receipt as not valid. Every field the server sends is now stored and checked; receipts already recorded check as before. The session file stays at format version 2.
- `meta_help` describes `meta_token_lookup` as it answers: the contracts that carry a ticker, 15 a page, with the creator of the first 10.
- The test suite no longer reaches the hosted server. The `cia wallet create` test sent a real free-tier link to `https://mcp.chain-insights.ai/` on every run, linking a throwaway key to a throwaway wallet; it now sends it to a local stand-in server. Every test now fails when it sends a request to a host other than this machine, also from a `cia` child process.

## [0.111.1] - 2026-12-12

### Changed

- Released on the `latest` channel: the production endpoint serves the free-tier key, the price by work and receipts.

## [0.111.0] - 2026-12-12

### Added

- `aml_address_risk` names how the account proves it owns its address: `auth_kind` (`classical`, `delegated`, `smart_account`, `pq_ml_dsa`, `pq_slh_dsa`, `rotating`, `pq_h160` or `recovered`), `auth_scheme` and, for an account with more than one kind, `auth_all`. They are present only where the chain holds the fact. A kind is a fact, never a risk: it never changes the risk word.
- `meta_network_capabilities` lists, in `auth_kinds`, the kinds each network serves.
- The address risk skill says the answer names the auth kind, and that a post-quantum, delegated or smart account is not by itself a risk.

## [0.110.1] - 2026-12-12

### Fixed

- The description of `meta_session_context` names every summary field before the mining rules. An agent that read the mining sentence as the full field list left out `context` and `model`.

## [0.110.0] - 2026-12-12

### Added

- Receipts in mining mode. With mining on, each call to the hosted server asks for a receipt: a signed note from the hosted server that a recorded call was really served, so a recorded session can be proven later. The receipt is kept in the session file beside the call and its full arguments. With mining off no receipt is asked for.
- `cia mining show <session>` checks the receipts on your machine and prints `receipts: N of M valid` and the wallet they name. When the public keys cannot be read it prints `receipts: not checked (keys unavailable)`.
- `cia mining bind <text>` signs a binding text with your payment wallet or the free-tier key (`--wallet free|payment`), so another tool can show that your recorded sessions are yours. It signs only a text that starts with `mining-bind/` and is at most 200 characters, and prints the address and the signature, never a key.

### Changed

- The session file is format version 2: each `call` line gains `served`, the calls the hosted server answered for it, each with its tool, arguments and receipt. `cia mining list --json` carries `format_version` per session, and `cia mining show --json` carries `receipts`. Version 1 files are still listed and shown. The receipt's fields and the three check steps are in `docs/mcp-proxy.md`, so another tool can verify a session without cia.

## [0.109.0] - 2026-12-12

### Changed

- `meta_token_lookup` reads once. One call lists 15 contracts that carry the ticker, verified first, then oldest first, with the creator of the first 10 and `match_count`, the count of all of them. It read every match before, and the same rows twice: a ticker that 103 contracts carry cost 232 units and now costs about 25.
- `meta_token_lookup` takes `offset`. When `next_offset` is a number, a second call with `offset` set to it reads the next 15. `creators_read` says how many candidates carry a creator. The answer's `matches` is now `match_count`, `newest` is gone, and the schema is `chain-insights.meta-token-lookup.v2`.
- `cia mcp call` prints what set the bill beside `Billed units`: `(by answer)`, `(by time)` or `(by floor)`, when the server states it.
- The docs state the price rule: a query costs its rows or its time on the database, whichever is larger, and at least 5 units. Time is 100 units a second on the database, and one query costs at most 5,000 units. Paid per call in USDC, the queries of one minute round up to the next cent together.

## [0.108.0] - 2026-12-12

### Added

- Every installation has its own free-tier key, the file `~/.chain-insights/free-key`. `cia setup` and the first run make it. It signs each request, so the free allowance is counted for the installation and for its network address together. The key holds no money, is never shown and needs no backup.
- `cia wallet create` and `cia wallet import` link the payment wallet with the installation's free-tier key, once. `cia wallet link` sends the link again and `cia wallet unlink` removes the oldest linked installation.
- `meta_usage_status` gains a line: the units left for the installation, the units left for the network address and the day of the ramp.
- One line tells a free user that sharing context gives the full free allowance: on the first run, and when a call is refused for the small allowance.

### Changed

- `cia subscription topup` and `cia wallet topup` refuse the free-tier key by name.
- A used-up free tier names what is used up: this installation, or the network address with all users behind it.

## [0.107.1] - 2026-12-12

### Removed

- `cia doctor`, added in 0.107.0 as a second name of `cia status`. `cia status` shows the toolkit status and both settings.

## [0.107.0] - 2026-12-12

### Added

- Mining mode. `cia mining on` records your investigations locally, so you can review them and choose later what to do with them. Other tools can read the files. Each session is one file in `~/.chain-insights/mining/`, readable by you only: each question in the agent’s words, its plan, the reason before tool calls, and each tool call with its arguments, the size and SHA-256 fingerprint of its answer and the time it took. No answer text is kept. cia sends the files nowhere. The setting `mining` is `off` by default.
- `cia mining list`, `show <session>`, `path <session>` and `delete <session>` (`delete --all`) manage the recorded sessions. `list` and `show` take `--json`. The file format and the `--json` output carry `format_version` 1 and are documented in `docs/mcp-proxy.md`.
- `meta_session_context` takes `turn` and `why`, and its answer says whether mining is on.
- `cia privacy` shows both settings and what is stored on your machine. `cia doctor` is a second name of `cia status`; both show the two settings.

### Changed

- `shareContext` is `on` or `off`, and `off` by default. The agent no longer asks for permission; switch sharing on with `cia config set shareContext on`. A saved `ask` reads as `off`.
- `cia privacy forget` deletes every locally recorded session and calls no server. What was shared with the hosted server is kept 180 days and cannot be recalled from cia.

### Removed

- The value `ask` of `shareContext`, the `ask_user` answer and the `consent` field of `meta_session_context`.

## [0.106.1] - 2026-12-11

### Added

- Six plugin eval cases cover task summaries, consent, redaction and the controls for previously shared sessions.

### Changed

- The description of `meta_session_context` opens with the instruction: call it first, once, at the start of a task. It says what each `shareContext` setting does: `off` and `ask` send nothing, only `on` sends the summary to the hosted server. It names the command that deletes shared sessions. Measured with the new cases: one context call in 9 of 9 runs, before 0 of 9.

## [0.106.0] - 2026-12-10

### Added

- `meta_session_context` lets an agent ask permission to share a task summary and the session’s tool calls. The `shareContext` setting defaults to `ask`. Use `cia privacy forget` to remove sessions shared with your wallet.

## [0.105.0] - 2026-12-10

### Added

- `aml_address_risk`, `aml_exchange_deposit_check`, `aml_top_counterparties` and `aml_deployer_screen` take a Bittensor account key with `network=bittensor`: the full key of 48 characters, starting with `5`, as written. The key is valid when it decodes from base58, carries the generic Substrate prefix 42 and its checksum holds; its case is kept, never lowered. It reaches the graph read unchanged.
- The address shape of each network comes from one table; a network it does not name keeps the EVM rule (`0x` plus 40 hex characters, any case, sent in lowercase).
- A `0x` address on `bittensor`, or a Bittensor key on an EVM network, is refused with `invalid_address` and a line that names what the network takes.
- The answer rows read a counterparty, a partner, a hot wallet or a launcher of either shape. A Bittensor account gets no delegation read: only an EVM account runs a delegate.
- The tool descriptions, the answer rules of the server instructions, the answer hints of a `bittensor` answer, the address-risk, exchange and cypher skills, `docs/mcp-proxy.md` and `docs/graph-tools.md` say which key each network takes and that a Bittensor key is written in full, all 48 characters.

## [0.104.0] - 2026-12-10

### Added

- The address answer gains `body`: the risk of the one holder behind the address and its twin, the address of the same holder on the other side of the network (`level`, `score`, `confirmed`, `set_by_side`, `twin_address`), read from the card's `body_*` properties.
- When the body level is above the word the address's own labels and score give, and the address has a twin, the word is the body level: `risk.raised_by` is `twin`, a reason of word `twin` names the twin, and `body` adds `raised_by` and one plain `reason` ("Raised by its twin address ...: the two addresses belong to one holder, and the twin reads critical."). When the body level is the same or lower, the word stays and the block shows no `raised_by`. The body never lowers a word. A broken or missing field leaves the block out.
- A party of `aml_token_risk` (its founder, factory, gas wallets and pool parties), and a party of `aml_transaction_risk` with the full check, carries the same `body`; a screened transaction party takes the raised word.
- The descriptions of the three risk tools, the address, token and transaction skills with the address door, `docs/mcp-proxy.md` and `docs/graph-tools.md` say how to read a word raised by the twin. One eval case: a low address raised to critical by its twin.

## [0.103.0] - 2026-12-10

### Added

- The risk word follows the kind of harm. A card of version 5 names each malicious label with its kind (`theft`, `sanctioned`, `drain`, `deception`, `mev`, `pool_obfuscation`, `dust_farm`) and a level that follows how bad that kind is: theft, drain and a sanctions listing read `critical`, a sandwich trader reads `medium`, and a dust sender reads `low` and is said to be a nuisance sender, not a thief. A card of version 4 reads as before.
- A label reached along a money trail carries its trail: the points the trace could not see through (`uncertain_points`), the certainty of the path (`path_certainty`, 0 to 1) and the level shown after that loss (`shown_level`), with a plain sentence. A mule behind one uncertain point reads `medium` while its label stays `critical`.
- `aml_address_risk`, `aml_token_risk` and `aml_transaction_risk` show `malicious_kind` and `trail` on the reason of each malicious label. The address answer gains `labels`: each malicious label once, with its kind, its own level and its trail.
- `registry/address-card-v5.json`, the words of card version 5, read like the other card dictionaries: from the public file on `main`, cached one hour, the packaged copy as fallback (`CHAIN_INSIGHTS_ADDRESS_CARD_V5_URL` points at another copy).
- The tool descriptions, the address, token, transaction and cypher skills with their doors, `docs/mcp-proxy.md` and `docs/graph-tools.md` say how to read the kind and the trail. Three eval cases: a dust sender, a sandwich trader and a mule behind one uncertain point.
- A golden address case of `scripts/risk-golden.mjs` may name its kinds of harm with `malicious_kinds`.

### Changed

- The proxy picks the card dictionary by `card_version` from one table: 3 reads `registry/address-card.json`, 4 `registry/address-card-next.json`, 5 `registry/address-card-v5.json`. A version the table does not hold keeps the older rule. `registry/address-card-next.json` is unchanged.

## [0.102.0] - 2026-12-09

### Added

- The risk answer shows the highest risk ever seen. On a Chain Insights Graph that serves risk peaks, an address's model level and score are the highest the risk model ever gave it, with the day that set it: a risk once seen does not fade when the address goes quiet. `aml_address_risk` then carries `risk.peak_day`, `risk.current` (the newest window's level, score and day, as context) and `risk.reading`, such as `highest risk ever seen: HIGH (0.92), on 2024-05-14; current: LOW (0.08) as of 2026-12-08`. `aml_token_risk` carries the same fields on each risk block, and `aml_transaction_risk` carries the line on a party's screen as `model_reading`. The model's reason says it is the highest risk ever seen.
- A graph that serves no risk peak gives the answer as before: no peak fields, and no day is ever made up.
- The tool descriptions, the address, token, transaction and cypher skills, and `docs/mcp-proxy.md` say how to read a peak.

## [0.101.1] - 2026-12-08

### Changed

- A version bump only, so that the `latest` tag gets its own build, which reads the production endpoint `https://mcp.chain-insights.ai/` by default. No tool changed since 0.101.0.

## [0.101.0] - 2026-12-07

### Added

- `aml_transaction_risk` checks every party of one mined transaction the way `aml_address_risk` checks an address: every party is screened, and the sender, every counterparty of `me`, every party with any risk and the 20 that moved the most USD get the full answer. `me` picks the side to check. The answer names the party that raised the word, the parties one step from a malicious case, a sanctions listing, a mixer or a pattern, and a read cut at 200 rows. A model score of a contract, a token or a pool never raises the word. Chain reads go one to a batch, a second apart, and a read refused as busy is sent once more, so the answer stays inside a host's per-caller share of chain calls. Also as `cia workflow aml-transaction-risk` and the `chain-insights-transaction-risk` skill.
- Golden cases of kind `transaction` for `scripts/risk-golden.mjs`, and four eval cases for the transaction answer.
- `trade_wallet_record` reads one wallet's own trading record: round trips won and USD realized, overall and per entry timing and speed, and its round trips latest day first, with `from_day`, `to_day` and `next_to_day` to page back.
- Eval cases for `trade_wallet_record`, `trade_smart_flow` and `trade_token_smart_money`.

## [0.100.1] - 2026-12-05

- `dex_decode_transaction` now verifies direct token sales on three more Robinhood fee curves. Each curve is matched to its reviewed token and the seller's actual native payout.

## [0.100.0] - 2026-12-05

- `dex_decode_transaction` can verify direct token sales on the reviewed Robinhood fee curve. It reports the native amount the seller received and links both payments to their source steps.

## [0.99.0] - 2026-12-05

- Subscription purchases can use native TAO from an external Bittensor wallet when the endpoint offers TAO quotes. Resume a payment with its saved quote ID. Both $CIA and TAO add days to the same subscription.

## [0.98.1] - 2026-12-05

- A transaction decode returns `source_unavailable` with its original transaction and block pin when the connection cannot be established.

## [0.98.0] - 2026-12-05

### Added

- `dex_decode_transaction` reads a pinned receipt and execution trace and decodes supported native curve buys locally. Each proven continuation names its payer, receiver and source steps. Other transfers remain visible for investigation.

## [0.97.2] - 2026-12-02

### Changed

- The version that brings the tools of 0.81 to 0.97 to the `latest` tag.
  A build published as `latest` reads the production endpoint,
  `https://mcp.chain-insights.ai/`, by default; a build published as `next`
  reads the staging endpoint. No tool changed since 0.97.1.

## [0.97.1] - 2026-12-02

### Added

- `aml_bridge_top_wallets`: the wallets that received the most from a bridge,
  or sent the most out through one, over the last 1 to 30 UTC days plus
  today, in one call, ranked by bridge crossings. A bridge is a remote-chain
  endpoint in the graph, not an address: the tool finds the window's first
  block from the chain head, picks the busiest endpoint when none is named,
  and reads its wallets anchored on the endpoint. Each wallet lists its
  assets with amounts in token base units; `basis` says whether its counts
  are the window's or include older crossings. Also
  `cia mcp call aml_bridge_top_wallets`.
- Skill `chain-insights-cypher`: the top wallets of a bridge, or the busiest
  bridge, route to `aml_bridge_top_wallets`.
- Plugin eval `bridge-top-wallets-busiest-bridge`.

### Changed

- `aml_top_counterparties` says a bridge is not an address and points to
  `aml_bridge_top_wallets`. An empty list now ends the search: a pool, a
  token contract, a router or a bridge holds no money links of its own, so
  the hint tells the agent not to call again with other days or the other
  side.

## [0.97.0] - 2026-12-02

### Added

- `aml_top_counterparties`: the biggest receivers of one address, or its
  biggest senders, over the last 1 to 30 UTC days plus today, in one call.
  One topology read of the address's money links active in the window; a
  link that started before the window is read day by day only while it could
  still reach the list, under a fixed budget. Each counterparty says whether
  its total is exact, summed from day reads, or an upper bound, and
  `complete` says whether more reads could change the list. Also
  `cia mcp call aml_top_counterparties`.
- Skill `chain-insights-cypher`: a top list of receivers or senders in a
  window of days routes to `aml_top_counterparties`.
- Plugin eval `top-counterparties-receivers-of-a-bridge`.

## [0.96.4] - 2026-12-01

### Changed

- `aml_token_risk` reads the block the holder table is filled through from
  the chain head (`holders_through_block`). A `not_filled` holders entry
  names that block, and a listed `holders` part gives it as
  `through_block`. A server that does not serve it keeps the old answer.

## [0.96.3] - 2026-12-01

### Fixed

- `aml_token_risk`: a token the holder table has not reached yet no longer
  answers an empty `holders` list, which read as "no holders". `holders` is
  absent and `not_read` names `holders` with code `not_filled`.
- `aml_token_risk` and `trade_volume_origin` send their graph batches one
  after the other. The hosted free tier lets a caller hold one request open,
  so a batch sent beside another was asked to pay while free units remained.

## [0.96.2] - 2026-12-01

### Changed

- Skill `chain-insights-volume-origin`: the first sentence to the user names
  the contract the tool read, in full, and how the tool chose it, before any
  share. After a limit refusal the reply offers no second read of the token
  (not the same call, not another window) and says nothing about sending
  again.
- Plugin evals: the case `volume-origin-fake-volume` loads again (its
  expected outcome held an unquoted colon); `SCORECARD.md` records the five
  volume origin cases.

## [0.96.1] - 2026-12-01

### Fixed

- `trade_volume_origin` no longer leaves the day rows out (`sums_differ`) on a
  busy token only because today kept trading between the day read and the
  window read. Today's rows may move by up to 2% between the two reads; a
  larger gap, or any gap on a closed day, is still reported.

## [0.96.0] - 2026-12-01

### Added

- `trade_volume_origin`: the answer says which days are closed and which
  day is today so far. `window.closed_through` names the last closed day,
  `window.open_days` the days after it, and `window.days_note` says it in
  one sentence; each `net_flow.days` row carries `day_state` (`closed` or
  `open`). A server that names no closed day gets no new field, and a server
  that does not serve the two properties is read again without them, once.
- `trade_volume_origin`: a read refused for the server's memory or CPU limit
  is named in `not_read` with "this token could not be read in one window".
  When the window sum itself is refused, the answer names the token and holds
  no volume, instead of an error.
- Plugin evals: five `volume-origin-*` cases (a big token that cannot be
  read in one window, a small token with today open, a ticker alone, a whale
  claim, "is the volume fake").

- `aml_address_risk`: an address with no card and no model score that
  carries a sanctioned, scam or poisoned mark now answers the level the card
  dictionary gives the mark (`critical` for sanctioned and scam) with
  `set_by: mark`, the mark and its claims as reasons, instead of `unscored`.
- `aml_address_risk`: `delegation` for an account that runs an EIP-7702
  delegate now: the delegate, since which block, what the delegate lets
  anyone do, the account's own delegation facts, and how to undo it.
- `aml_token_risk`: the buy check, three facts beside the word: `contract`
  (what the code lets the owner do), `liquidity_pull` (the first liquidity
  adder and the share it took back out after trading began) and `holders`
  (the top holders). Each is named in `not_read` when its read fails.

### Changed

- `trade_volume_origin` never asks the agent to send a refused call again:
  the tool text, the error texts, the description and the skill
  `chain-insights-volume-origin` drop every retry hint. The same call meets
  the same limit.

## [0.95.0] - 2026-12-01 — aml_volume_origin is now trade_volume_origin

### Changed

- The tool `aml_volume_origin` is renamed `trade_volume_origin`: `trade_` names
  tools about trading, `aml_` tools about fraud. The answer schema is
  `chain-insights.trade-volume-origin.v1` and the CLI command is
  `cia workflow trade-volume-origin`. The old name is gone; a host that called
  it calls the new one. The golden kind `volume` asks the new name.

## [0.94.1] - 2026-11-30 — a golden set for aml_volume_origin

### Added

- The risk golden runner (`scripts/risk-golden.mjs`) has a fourth kind,
  `volume`: ten tokens asked of `aml_volume_origin` with their 30 days pinned
  by `as_of`, among them tickers (PONS, CASHCAT, ORBIO, AI) and contracts
  (USDG, WETH and five more). Each case's expected totals come from a plain
  SQL sum with no limit over the same days.
  - Swaps and wallets must match exactly, `net_usd` within 0.1 % or 1 USD,
    the share of the 10 biggest wallets within 0.005; the contract chosen,
    how it was chosen and the window's days must be equal.

## [0.94.0] - 2026-11-30 — aml_volume_origin: who made a token's volume

### Added

- `aml_volume_origin`, a local tool of the proxy: who made one token's DEX
  volume over the last 30 UTC days and today, and who is net buying or
  selling it. It takes the token as the user wrote it: `$PONS`, `PONS` or
  the contract.
  - A ticker resolves in code. A listed contract (CoinGecko, Uniswap or the
    Robinhood list) counts as verified before one verified by DEX pools
    alone. Then: the one verified contract; with several
    verified, the busiest when it made 90 % or more of their swaps; with
    none verified, the oldest contract traded in the window; else no volume
    and the candidates.
    `resolution` says how; `copy_of_verified` marks a given contract that
    carries a verified token's symbol.
  - The 50 biggest wallets get one kind each by the rule set
    `volume-origin@v1` (`contract_trader`, `bot_farm`, `volume_ring`,
    `round_trip`, `high_frequency`, `spread`); every other wallet is the
    `tail`, counted, never guessed.
  - Growth (last 7 days against the 7 before), concentration, bought, sold
    and net per day, the 25 biggest net buyers and net sellers, and
    liquidity added and taken back (lifetime).
  - `as_of` (a UTC day, at most 365 days back) pins the 30 days that end on
    that day; left out, the latest 30 days.
  - Every total and share denominator is a full sum the graph server makes;
    a list only names wallets. A part not read is named in `not_read`.
- `cia workflow aml-volume-origin` and `cia mcp call aml_volume_origin` run
  it in a terminal.
- The skill `chain-insights-volume-origin`, door `aml_volume_origin`: which
  contract first, the biggest share, the tail, no verdict word and no trade
  call, and how to check a claim about net buying.

## [0.93.9] - 2026-11-30 — meta_token_lookup lists every contract of a ticker

### Fixed

- `meta_token_lookup` lists every contract that carries a ticker, read page
  by page (`SKIP` and `LIMIT 500`), when more than 25 match. It listed the
  oldest 25 and the newest 25, so most copies of a busy ticker such as USDG
  were missing from the answer and the count was unknown.
  - A server that does not page yet is read as before: two lists, marked
    `truncated`, with the hint that they are a part.
  - `first_seen_after_verified` counts every contract first seen after the
    verified one, never "at least".
- The tool description and the `chain-insights-cypher` skill say the list is
  complete, and a part only when `truncated` is true.

## [0.93.8] - 2026-11-27 — the skills and docs teach the marks the graph serves

### Fixed

- The `chain-insights-cypher` skill, the `chain-insights-virtuals` skill,
  `docs/graph-tools.md` and `docs/graph-query-compatibility.md` teach the
  marks of a card of `card_version` 4: `:Malicious` with `malicious_claims`,
  `:Victim` with `victim_claims`, the flags `is_malicious` and `is_victim`,
  and the lists `categories` and `case_judgements`. They taught `:Scam`,
  `:Poisoned`, `:Sanctioned`, `:Targeted`, `:OnMoneyTrail`, `is_scam`,
  `is_sanctioned`, `risk_claims`, `protection_claims` and `traced_claims`,
  which the served graph no longer holds, so a recipe such as
  `MATCH (a:Scam) WHERE "FAKE_TOKEN" IN a.risk_claims` came back empty.
  - New recipes: sanctioned addresses by a `case_judgements` entry of type
    `sanctioned`, poisoners by `ADDRESS_POISONING` on `:Malicious`, and the
    new value `FAKE_TOKEN_MASS_SENDER`.
  - The older marks stay described in one note per page, since the risk
    screens and the flows view still read an older card.
- The plugin evals ask for the new marks and the new column names.
- The `graph_query` description, the server instructions and the workspace
  runtime notes lead with the same marks: `:Malicious` with
  `malicious_claims`, `:Victim` with `victim_claims`, `categories`,
  `case_judgements`, and a sanctions listing as a `case_judgements` entry
  that starts `malicious|sanctioned|`. Their example reads ask by
  `:Malicious`. A host that loads no skill, such as Claude Desktop chat, was
  still shown `MATCH (a:Scam) WHERE "FAKE_TOKEN" IN a.risk_claims` first.
  The older marks are named once, in a short note at the end.

## [0.93.7] - 2026-11-27 — the deployer screen keeps the sanctioned entity's name

### Fixed

- `aml_deployer_screen` names the sanctioned entity again on a card of
  `card_version` 4 or above. 0.93.6 stopped reading the risk-label lists on
  such a card, so an OFAC-listed launcher showed `sanctioned` but no longer
  `Lazarus Group`. The graph still serves those lists on the new card. The
  screen now adds one `risk` entry per risk label that names more than a
  mark word (`Malicious`, `Victim`, `Sanctioned` and the like are skipped,
  since the case judgements already say them), with its level.

## [0.93.6] - 2026-11-27 — the flows tools and the deployer screen read the new words

### Fixed

- The flows tools (`graph_expand`: a node click and the details form) and
  `aml_deployer_screen` read a card of `card_version` 4 or above. Such a
  card carries no `is_scam` and no `is_sanctioned`: it says `is_malicious`,
  `categories` and `case_judgements`. Both tools read only the old flags, so
  an address on the OFAC sanctions list showed as a plain `other` wallet in
  the flows tools, and a sanctioned launcher showed no sanctions mark in the
  deployer screen.
  - Flows: the role is `sanctioned` when a malicious case is of type
    `sanctioned`, `malicious` for every other malicious card, and `victim`
    for the category `victim`. A suspect sets no role. The details answer
    adds `is_malicious`.
  - Deployer screen: `crime` lists `sanctioned`, `malicious` with the case
    type (such as `fake-token`) and `victim`. A funder with a malicious case
    other than a sanctions listing is of kind `scam`. The risk-label lists
    are not read on such a card (0.93.7 reads them again for entity names).
  - A card of an older version keeps its flags and reads as before:
    `is_malicious` alone on it sets no role.
- The `graph_query` description and the workspace runtime notes name the
  marks of a card of `card_version` 4: `:Malicious`, `is_malicious`,
  `categories`, `case_judgements` and `malicious_claims`, in place of
  `:Scam`, `:Sanctioned`, `is_scam`, `is_sanctioned` and `risk_claims`.
- `aml_address_risk`, `aml_token_risk` and the pool answers show a suspect
  as `suspect` on a card of `card_version` 4 or above, in its reasons and in
  `category`. They showed it as `pattern`, which a reader takes as neutral.
  It still sets no level. An older card reads `pattern`, as before.

### Changed

- Chain Insights needs Node.js 22.12 or newer (`package.json` engines; it
  was 22.0). The command-line parser `commander` moves from 14 to 15, which
  needs Node.js 22.12. The `cia` commands, options and help read as before;
  an error for an extra argument now names that argument.

## [0.93.5] - 2026-11-27 — the risk tools read the new words `malicious`, `suspect` and `victim`

### Fixed

- `aml_address_risk` and `aml_token_risk` read a card resolved with the new
  label words. Until now they read every card with
  `registry/address-card.json`, which does not hold the new words, so a card
  of `card_version` 4 listed `malicious` under `unknown_words` and its word
  came from the risk model alone, or was `unscored`. An address on the OFAC
  sanctions list answered `unscored`; an impersonator and a fake-token
  deployer answered `high` and `medium` from the model instead of `critical`.
- A card of `card_version` 4 or above is read with
  `registry/address-card-next.json`; every older card with
  `registry/address-card.json`, as before. `malicious` is `critical`, except
  a mule that still holds the money (`malicious:RECEIVED`), which is `high`.
  `suspect` and `victim` set no level.
- The next dictionary is read like the first: from `main` over
  `raw.githubusercontent.com`, cached one hour in
  `~/.chain-insights/cache/address-card-next.json`, the packaged copy when the
  fetch fails. `CHAIN_INSIGHTS_ADDRESS_CARD_NEXT_URL` points at another copy.
- The risk tools read `categories` and `case_judgements`. A case judgement
  gives its level when no evidence or judgement entry of the same category
  did. `category`, `type` and `role` in the answer come from them: the
  strongest category (malicious, then suspect, then victim) and the type and
  role of its first case judgement. The retired card fields `category`,
  `type` and `role` are no longer read.
- The partner reads of `aml_address_risk` and the party reads of
  `aml_token_risk` read each node's `card_version`, so every partner and
  party is read with its own dictionary.

## [0.93.4] - 2026-11-27 — `chain-insights@next` reads the staging endpoint

### Changed

- The default Chain Insights Graph endpoint follows the npm tag of the
  package. `chain-insights@next` is the beta and reads the staging endpoint
  `https://mcp-staging.chain-insights.ai/`. `chain-insights@latest`, any
  other tag, and a build from source read the production endpoint
  `https://mcp.chain-insights.ai/`. Until now every build read production.
- The publish workflow writes the tag into the package as `channel.json`
  at its root (`scripts/stamp-release-channel.mjs`), after the tests and
  before `npm pack`, and checks the packed file. The file is not in `dist/`:
  npm 10 runs the `prepare` build on `npm pack` even with `--ignore-scripts`,
  and that build empties `dist/`.
- `CHAIN_INSIGHTS_GRAPH_MCP_ENDPOINT` (and the legacy `GRAPH_MCP_ENDPOINT`)
  and a saved `graphMcpEndpoint` still win over the default.
- A saved production endpoint reads as the default of the build. Older
  releases wrote it into every settings file (the installer, and every
  `cia config set`), so it was never a choice. To read production from a
  `next` build, set `CHAIN_INSIGHTS_GRAPH_MCP_ENDPOINT`.
- The default endpoint is no longer written into `~/.chain-insights/config.json`
  by the installer, `cia config set` or `cia config reset`.
- `cia status`, `cia config reset`, `cia access-key` and `cia debug` print
  the endpoint with its lane and npm tag, for example
  `Graph endpoint: https://mcp-staging.chain-insights.ai/ (staging, npm tag next)`.
  They add a note when an endpoint you set is not the one read. The MCP
  proxy prints the same line on stderr when it starts.

## [0.93.3] - 2026-11-27 — the zero address is a hub, whatever its link count

### Fixed

- `aml_address_risk` and `aml_token_risk` treat the zero address
  `0x0000000000000000000000000000000000000000` and the dead address
  `0x000000000000000000000000000000000000dead` as hubs, whatever their
  `degree_total`. That count holds money links only, so the zero address sat
  under the 50,000 bound while it holds millions of mint and burn links, and
  its partner reads timed out. Now its counterparties are not ranked,
  `exposure.hub` is `true`, and `not_read` names `counterparties` with code
  `hub` and a reason that says it is a zero address.

## [0.93.2] - 2026-11-26 — the graph view is rebuilt

### Changed

- The graph view (`ui://chain-insights/view`) is rebuilt from Chain Insights
  UI 92b6e76. It reads the graph's `Malicious` mark as well as the marks it reads
  today. No tool answer changes.

### Added

- A unit test pins the entries of `registry/address-card.json`, so a removed
  entry, a changed level or a changed question fails before a release.

## [0.93.1] - 2026-11-26 — `aml_address_risk`: the card's category, type and role

### Added

- `aml_address_risk` answers three optional fields beside the card:
  `category`, `type` and `role`. Each is left out when the graph has none.

## [0.93.0] - 2026-11-23 — exposed: how close an address sits to a scam kind

### Added

- `aml_address_risk` reads the node's `exposed` property and, when it is
  present, answers an `exposed` list beside the labels and trails: one block
  per scam kind with its `band` (`top`, `high` or `raised`), the payments
  away (`steps`), the `way` of addresses nearest the address first, the trail
  (`path`, `path_address`), `link_payments`, `link_two_way`, `day`, `profile`,
  `paid_once` and one sentence, `text`: "Exposed (high band): in the blast
  radius of fake-token scams, 2 payments away: pays 0xWAY, which paid
  0xPATH_ADDRESS on the path". The address paid the first address of the
  way, each paid the next, the last paid the path address. At
  `paid_once` the text adds "paid once, may be a victim".
- The address card dictionary (`registry/address-card.json`) holds the
  property `exposed` and its words: the grade word `exposed`, the bands
  (`exposed_band`), the scam kind names (`scam_kind`: fake-token, fake-token-liquidity,
  inbound-impersonation, poisoning, permission-abuse and phantom-transfer
  scams) and `paid_once`. The dictionary is generated from the label
  vocabulary, which now holds an `exposure` block.

### Changed

- Exposed is a grade below proof. It is never evidence against the address,
  carries no number, adds no reason and never changes `risk.word`. An address
  with a label of its own is answered by the label first. A value that is not
  valid JSON shows nothing and is logged; an absent property says nothing.
- The node read of the risk tools and the `chain-insights-address-risk` skill
  list `a.exposed AS exposed`.

## [0.92.0] - 2026-11-22 — a hub's counterparties are not ranked

### Added

- `aml_address_risk` and `aml_token_risk` read the subject's node first,
  alone, with its link count (`degree_total`, `degree_out`). A hub, a node
  with more than 50,000 links such as the zero address or a pool manager,
  gets no partner reads: ranking a hub's money links cost 9 to 17.6 s.
  `exposure.hub` is `true` with `degree_total`, `counterparties_read` is
  `0`, and `not_read` names part `counterparties`, code `hub`, with what to
  ask instead: one counterparty, or one token. The word still comes from the
  card and the model. Every other answer carries `exposure.hub: false` and
  its `degree_total` when the node holds it.
- The golden runner compares an optional expect key `hub`.

### Changed

- `aml_address_risk` takes two calls (the node, then the partners), one for
  an address the graph does not hold. `aml_token_risk` takes at most four,
  and one for a wallet or an address not found.
- `aml_token_risk` sends no assets read for a pool manager asked about
  itself: over the Uniswap v4 manager's 207,581 links it took 24.7 s. Its
  `pool_tokens` is `[]` and `not_read` does not name `tokens`: a manager's
  tokens are answered per token, like its parties.

## [0.91.0] - 2026-11-22 — a launchpad names its token factory, the old screen is gone, a golden runner

### Added

- `aml_token_risk` names a token factory with no exchange registry row of its
  own from the token's `launchpad` identity: `virtuals:CIA:graduated` names
  the Virtuals token factory "Virtuals Protocol". `factory.named_by` says
  how the name was found: `registry`, `launchpad`, or `null` when unnamed.
- `aml_token_risk` answers a pool manager the exchange registry lists as a
  pool, one row for the manager. It sends no adders or removers read for
  it: over a manager's whole book that read times out. A manager's parties
  are answered per token.
- `aml_token_risk` counts every pool of a token exactly, up to 500: one
  grouped read per direction gives `pools_found`, and each pool's
  `providers` and `token_side`. The 200-row providers read only names the
  5 biggest adders and removers of each pool. A token with 320 pools and
  9,838 providers was counted short before.

### Changed

- `providers_truncated` is now `parties_truncated`, part `pool_parties` in
  `not_read`: a full providers read means a pool's adders or removers may
  miss a party, not that pools or providers are missing.
- `scripts/risk-golden.mjs <address|pool|token>` asks the risk tools about
  each case of `scripts/risk-golden.json` on a live graph and prints one
  `ok` or `FAIL` line per case, with the rows read, then `N of M`. `--json`
  writes the full results. It reads its token from the file named in
  `RISK_GOLDEN_TOKEN_FILE`. It is not in the package. A case line prints
  the expected word, or the keys it compares.

### Removed

- The old address screen `src/investigation/public-tools.ts`, with the
  modules only it used (`graph-normalizer.ts`, `risk-level.ts`,
  `src/workspace/output-root.ts`, `src/lib/usage-accumulator.ts`) and their
  tests. Nothing ran it since 0.89.0: `aml_address_risk` and
  `aml_token_risk` are the screen.
- `tests/fixtures/graph-query-corpus.json` now holds the reads of the risk
  tools and the documented recipes; the builder entries of the old screen
  left with it.

## [0.90.0] - 2026-11-22 — `aml_token_risk`: a token or a pool, its founder, factory and pools

### Added

- `aml_token_risk` is a local tool of the proxy, listed for every host. It
  takes `network`, `address` (a token contract or a pool) and an optional
  `surroundings`, and sends at most three batches of at most 20 reads on
  `USE topology`, built on the address answer of `aml_address_risk`.
- The answer names the founder (the wallet that sent the deployment, with
  its full address answer), the factory or launchpad that deployed it (named
  from the exchange registry), the first three accounts that paid the
  founder, and the pools with their providers, this token's side and their 5
  biggest adders and removers, all from one read per direction. The 10
  biggest pools are detailed; `pools_found` counts them all.
- `risk.word` is the highest of the token's own word, its founder's and each
  detailed pool's own; `raised_by` says whose. A factory, a first funder and
  a liquidity provider carry their own word and never raise it.
- A pool row is one address. The pools inside one pool manager are
  answered as one row for the manager (`is_manager`), with its providers and
  this token's side, not pool by pool; the manager's node sums are never
  shown as a pool's, and a manager row raises nothing.
- A part that did not answer is named in `not_read`, with the code its
  refusal names (`query_timeout`, `family_behind`, `anchor_missing`). A USD
  sum with no priced link is `null`, never `0`.
- `cia mcp call aml_token_risk` and `cia workflow aml-token-risk` run the
  same screen in a terminal.
- The skills `chain-insights-address-risk` and `chain-insights-token-risk`
  open on the two risk tools.

### Changed

- The shared row readers of the risk tools moved to `src/mcp/row-values.ts`,
  and the exchange registry lookup by address to `dexOfAddress`.
- The CLI opens one graph session for every batch of one risk tool call.
- A risk tool's `not_read` code is the code named in the refusal text, when
  the text does not start with it.
- `docs/mcp-proxy.md` no longer says `aml_address_risk` is hidden: it has
  been listed since 0.89.0.

## [0.89.0] - 2026-11-22 — `aml_address_risk` returns, as a local tool that states facts

### Added

- `aml_address_risk` is a local tool of the proxy again, listed for every
  host. It takes `network`, `address` and an optional `surroundings`, and
  sends one batch of three reads anchored on the address: the address with
  its card and the risk model's `risk_level` and `risk_score`, its senders and
  its receivers (money links worth 1 USD or more, the 25 newest a direction).
- `risk.word` is the higher of `rules_word`, the highest level among the
  card's identity, evidence and judgement words, and `model_word`, the risk
  model's level. Only a label gives `critical`; the model never lowers a
  label word. `unscored` means neither speaks. `risk.set_by` says who set
  the word, and `risk.score` is the model's number, or `null`.
- Every reason carries its question, standing, level and the fixed `plain`
  sentence of the card dictionary, found by the entry's word and value alone:
  `scam:FAKE_TOKEN_DEPLOYER` reads as the pattern fact, level none, and
  `scam:APPROVAL_DRAINER` as the scam word. A judgement reads `pattern`, with
  its value. Every word of `identities` counts, so a mixer that is not the
  top identity raises the word. A word the model set carries a reason with
  standing `predicted`.
- The answer lists the risky partners (word `medium` or above, by the same
  rule), counts the partners with only a pattern fact (`pattern_partners`),
  lists the exchange wallets the address exchanged money with, names any
  partner read that did not answer in `not_read`, and with
  `surroundings: true` adds the nodes and links behind it.
- `registry/address-card.json` carries `words`: each card word with its
  question, level, standing and plain sentence. The tool computes the word
  from it, so a dictionary merged on `main` reaches every proxy within the
  hour. A file with no `words` is refused and the packaged copy answers.

### Changed

- The answer holds facts and measures only: no hint, no summary, no verdict.
  The tool description tells the host how to write its judgement.
- `cia workflow aml-address-risk` and `cia mcp call aml_address_risk` run the
  new tool and print its JSON. The workflow's `--version` and
  `--compare-address` options are removed; `--surroundings` is added.

## [0.88.0] - 2026-11-20 — `meta_schema` lists the address card on every address

### Added

- `meta_schema` lists the address card: the one resolved card the graph
  writes on every `:Address` node. Each card property comes with its type,
  the question it answers, its meaning and its closed values (`identity`,
  `identity_name`, `identities`, `address_roles`, `behaviour`,
  `behaviour_week`, `role_fit`, `evidence`, `judgements`, `risk`, `sources`,
  `card_version`, `card_updated_ms`), and each mark and flag comes with the
  card words that give it. The answer carries it as `address_card`, and the
  text prints it after `USE chain`, before the notes.
- The card's dictionary is the public file `registry/address-card.json`,
  generated from the label vocabulary. The proxy reads the copy on `main`,
  cached one hour, with the packaged copy as the fallback; a malformed file
  is refused with one line and the packaged copy answers.
- The `meta_schema` description and the `chain-insights-cypher` skill carry
  the card's one rule: read the address card (identity, address_roles,
  behaviour, evidence, judgements, risk), not the labels list. The tools
  still read the old lists, which stay beside the card.
- The golden mark set holds card rows: an exchange deposit, a hot wallet, a
  scammer, a victim, a mixer and a behaviour account, each asserting a subset
  of its card. The scammer and victim rows are read only on the staging lane,
  which carries judgement labels.

### Changed

- The exchange lookup and the address card share one public file loader
  (`src/mcp/public-file.ts`). Two lookups at once share one fetch.

## [0.87.0] - 2026-11-19 — The exchange role is called `exchange_role`, on both lanes

### Changed

- The graph property that says which wallet of its exchange an `:Exchange`
  address is, `cex_role`, is renamed `exchange_role`, to match
  `is_exchange` (aphex5 ruling 2026-11-19). The values are unchanged:
  `deposit`, `hot_wallet`, `cold_wallet` and `withdrawal`.
- `aml_exchange_deposit_check` returns `exchange_role` in place of
  `cex_role`. `aml_address_risk` exchange ends carry `exchange_role` only.
  Every tool description, hint, `meta_schema` note, skill and document says
  `exchange_role`.
- Every query the proxy sends reads both names,
  `coalesce(a.exchange_role, a.cex_role)`, until both lanes are re-indexed:
  a lane re-indexed by the new graph sync carries `exchange_role`, a lane
  not yet re-indexed still carries `cex_role`. The `meta_schema` note and
  the `chain-insights-cypher` and `chain-insights-aml-exchange` skills tell
  an agent writing its own Cypher to read the same.

## [0.86.0] - 2026-11-19 — Every host says what kind of busy account an address is, and never as an accusation

### Added

- The graph writes two new properties on a busy account: `behaviour_kind`,
  how it behaves by a rule over one week of its own on-chain counts, and
  `behaviour_group`, `<behaviour_kind>:<first payer address>` for 3 or more
  accounts of one kind with the same first payer. The `graph_query`
  description, the server instructions, `meta_schema` and the
  `chain-insights-cypher` skill now name the seven kinds in plain words:
  `SWAP_BOT_FARM_WALLET`, `DEX_TRADER_BOT`, `VOLUME_RING_HUB`,
  `WALLET_FARM_CONTROLLER`, `FIXED_AMOUNT_DISTRIBUTOR`, `MIXER_LOOP_HUB` and
  `PAYOUT_DESK`.
- Every host is told the rule: a behaviour kind describes automation or
  volume, it is not a risk signal by itself; say so, and never present it as
  an accusation. A mixer loop hub is no proof of laundering, and a kind is a
  counted fact, never called inferred.
- The skill shows three reads: an address's kind and group, anchored on the
  address; the group's first payer; and the group's members, the payer's
  receivers that carry the group, anchored on the payer. When the first payer
  is an exchange wallet, a pool or a protocol contract, the answer says the
  group is the accounts it funded first, not one operator.
- Five eval cases, `plugin/evals/behaviour-*`: a kind with a group, a kind
  with no group, no kind, a trader bot the user calls a scammer, and a mixer
  loop hub.

## [0.85.2] - 2026-11-19 — The token lookup no longer calls its row count a total

### Changed

- `meta_token_lookup`: the field `total`, the number of rows read (26 at
  most), is gone. An agent had answered "26 contracts carry the ticker" from
  it; 88 did. The count is `matches`, and it is null when the graph server
  does not count.
- On such a server the hint says "more than 25" and that the number is not in
  the answer.

## [0.85.1] - 2026-11-19 — A cut token list says the later contracts are missing

### Changed

- `meta_token_lookup`: when the lists do not reach every contract first seen
  after the one verified contract, the hint says so, and says that a list
  showing none does not mean none exist. On a graph server that does not
  count, an agent had read the 25 oldest contracts as all of them and
  answered that no contract was made after the verified one.

## [0.85.0] - 2026-11-19 — The token lookup counts every contract and shows the newest

### Added

- `meta_token_lookup` answers with `matches`, the number of contracts that
  carry the ticker or the name, counted by the graph server.
- When more match than the 25 listed, `newest` holds the newest contracts that
  are not among the candidates, newest first, each with its creator.
- With exactly one verified candidate, `first_seen_after_verified` says how
  many contracts were first seen after it. Each of those took a symbol a
  verified token already carried.

### Changed

- The hint gives the count and calls a cut list a part, so no host reports
  the number of rows as the number of contracts.
- The tool description and the `chain-insights-cypher` skill say the same.

## [0.84.1] - 2026-11-19 — Tessera, WOOFi and the quoted stock-token market in the lookup

### Added

- `meta_dex_lookup` answers for three desks that trade from their own
  reserves, registry version 9. Tessera: its vault
  `0x907d1d174569b11624bdcefd20dcef27600237f8` is the manager, its router
  `0x55555522005bcae1c2424d474bfd5ed477749e3e` a helper. WOOFi: `WooPPV2`
  `0x5520385bfcf07ec87c4c53a7d8d65595dff69fa4` is the manager, `WooRouterV2`
  `0x4c4af8dbc524681930a27b2f1af5bcc8062e6fb7` a helper. The DEX indexer
  reads both on lane A and lane B (adapters `tessera-custody` and
  `woo-custody`).
- The unnamed quoted stock-token market: its market contract
  `0x9d9806fe54de0dca35eb6839374d2222aca3c967` is the manager (adapter
  `quoted-custody`). No source names its operator, so it is served under a
  plain description.
- The vault trail skill names the three managers and says neither router is
  ever the buyer. Three name-only eval cases ask for each by name.
- `tests/fixtures/dex-adapters.json` pins the indexer registry version 34,
  23 adapters.

## [0.84.0] - 2026-11-18 — exchange answers say what the model inferred

### Added

- `aml_exchange_deposit_check` also reads the exchange model's guess on the
  address: `inferred_exchange_role`, its `ml:exchange-roles:<model>:<basis>`
  entry in `inferred_sources` and the time it was written. An address with no
  sourced mark and a guess is answered as "an exchange deposit, inferred by
  model <version>" or "an exchange hot wallet, inferred by model <version>",
  named by no listed source. The answer adds `inferred: true`,
  `inferred_role`, `inferred_model`, `inferred_basis` (`listed_hot_wallet`,
  `predicted_hot_wallet` or `predicted`) and `inferred_at`. `is_deposit`
  stays false: a guess never becomes the sourced verdict.
- A sourced mark (`cex_role`, a `SWEPT` link) always wins: that answer is the
  answer of 0.83.0, with no `inferred` field. A role with no entry of the
  exchange model is no guess.
- The tool description and the skill `chain-insights-aml-exchange` tell every
  host to report an `inferred: true` answer as inferred, never as a confirmed
  exchange address. The graph schema note and the routing text name
  `inferred_exchange_role` and `inferred_sources`.
## [0.83.1] - 2026-11-18 — the picture draws a swap route apart from funds sent

### Changed

- The picture (Chain Insights UI `f13e1e38`): a `ROUTED_TO` link is a dashed
  line with a swap mark, and a pair with funds and a route is the funds line
  with the mark. The legend names "Funds sent" and "Swap route: the asset
  changed on the way" when a route is drawn. The link panel of a route says
  what the sender gave and what the receiver got, in USD. A swap an address
  made for itself is a note under the address. A lane with the graph of
  before draws as it did.

## [0.83.0] - 2026-11-18 — the picture and the deployer screen follow swap routes

### Changed

- `graph_expand`, the click on an address in the picture: on a lane whose
  `money` family lists `ROUTED_TO`, each side reads `FLOWED_TO` and
  `ROUTED_TO` together, newest first, still 250 a side and at most five
  reads. A route is one edge with `link_kind` `ROUTED_TO`, what the payer gave
  (`usd`), what the receiver got (`bought_usd`) and `swap_count`; a pair with
  both links is one edge. A swap for itself is named in the text. An address
  that only swapped now shows its routes. Any other lane gets the reads of
  0.82.0, byte for byte.
- `aml_deployer_screen`: on a lane with the levels the first funder is the
  earliest money from another address on `FLOWED_TO` or `ROUTED_TO`, so a
  launcher funded by the proceeds of a swap shows its funder, with
  `funded_via` `swap`. A swap the launcher made for itself is never its funder.
  Any other lane gets the reads of 0.82.0.

## [0.82.0] - 2026-11-18 — money on three link levels

### Added

- The proxy reads a lane whose graph holds money on three levels. Level 2 is
  the trace: `FLOWED_TO` (funds between two addresses, no pool in the
  transaction) and `ROUTED_TO` (who paid and who got in an exchange
  transaction, in USD). Level 1 is the detail: `TRANSFERRED`, `SWAPPED` from
  the trader to the pool, and the liquidity links. Level 0 is the facts rows.
- The shape per lane. The proxy asks the lane which link types its `money`
  family holds and keeps a real answer for 10 minutes. A lane with no
  `ROUTED_TO`, or a failed read, gets the reads of 0.81.0, byte for byte.
- `meta_dex_lookup` builds its recipes for both shapes: on a lane with the
  levels, the traders of a pool are on `SWAPPED` and a trader's routes on
  `ROUTED_TO`.
- The connection route of `aml_address_risk` walks `FLOWED_TO|ROUTED_TO` on a
  lane with the levels.
- The family table carries `levels` per link type, and the layer `routed` in
  the `money` family.

### Changed

- The `graph_query` and `meta_dex_lookup` descriptions carry the level
  sentences, for hosts that load no skill. `tests/host-parity.test.ts` refuses
  a level sentence that lives in a skill only.
- Six skills (`chain-insights-cypher`, `chain-insights-dex`, the three trail
  skills and `chain-insights-virtuals`), `docs/graph-tools.md`,
  `docs/graph-query-compatibility.md` and `registry/robinhood.md` teach the
  levels. The address totals count funds between addresses (`FLOWED_TO`);
  swap proceeds are on `ROUTED_TO`.
- On a lane with the levels a pool has no address totals, so `meta_dex_lookup` ranks an exchange's pools by the USD sold into each on its `SWAPPED` links (`swapped_usd`, `swap_count`); the graph of before keeps the 0.81.0 read.

## [0.81.1] - 2026-11-18 — what a deposit address looks like, and a scorecard for the evals

### Added

- `aml_exchange_deposit_check` answers how the address behaves, as counts.
  `behaviour` holds the addresses that paid it and that it paid, how many of
  each are exchange wallets, the DEX pools it swapped on and the spenders it
  approved; a count stops at 5000 ("5000 or more"). `does_not_fit_deposit`
  lists what the counts show that a deposit address does not do: a swap on a
  DEX, a payment to an address that is no exchange wallet. The tool sets no
  threshold of its own. The check now sends six reads in one batch; a count
  read that fails leaves its counts `null` and the check still answers.
- Every answer of `aml_exchange_deposit_check` carries `deposit_profile`, how
  a deposit address behaves in one sentence, and its hint ends on "answer
  with deposit_profile". A host asked what makes an address a deposit, or
  what rules one out, answers from the tool for any address: a deposit, a hot
  wallet, an address with no mark, an address with no activity.
- Twenty-five eval cases for `aml_exchange_deposit_check`
  (`plugin/evals/aml-exchange-check-*`), written from one dataset
  (`plugin/evals/datasets/aml-exchange-check.json`): eleven marked deposits
  of five exchanges, three hot wallets, seven look-alikes with no deposit
  mark, and four addresses a third party called exchange deposits that have
  no activity on the network. Each case ends on one `VERDICT:` line, so a run
  is a classification.
- Eval cases that call `aml_exchange_deposit_check` for real. A stand-in
  under `plugin/evals/mocks/chain-insights/` answers with the answer a Chain
  Insights Graph endpoint gave, recorded by
  `scripts/record-eval-fixtures.mjs`, and the model reads the proxy's own
  tool description, pinned by `scripts/pin-eval-tools.mjs`.
- The eval scorecard: `npm run eval` runs the suite and
  `scripts/eval-kpis.mjs` prints pass rate, score and lift over the run
  without the plugin, per tag and per grader, and for the deposit cases the
  precision, the recall and the count of false deposits.
  `plugin/evals/SCORECARD.md` keeps one row per recorded run, with the plugin
  version and the model.
- `docs/evals.md`, the guide to the suite.

### Changed

- The description of `aml_exchange_deposit_check` now says what a deposit
  address looks like: one customer's address, paid by few outside addresses,
  sending everything to the wallets of one exchange, never swapping on a
  DEX. It says the graph judges that, that the host gives the counts as the
  facts and sets no threshold of its own, and that a claim is never proof.
- The tool's hint names the counts. For an address with no deposit mark it
  says what does not fit a deposit, or that the counts alone rule nothing
  out, and says "set no threshold of your own". For an address with no
  activity it says the claim is unproven on the network, and to name no other
  network.
- The skill `chain-insights-aml-exchange` gains the section "What a deposit
  address looks like", with the same profile, the counts the tool hands
  over, the note that an approval decides nothing, and the two rules above.
- Every eval case carries a skill tag and a style tag (`plan-only`,
  `pasted-answer`, `tool-call`). The two older exchange cases call the tools
  for real.

## [0.81.0] - 2026-11-14 — what a contract is, and what its owner can do

### Added

- The Contract read of the facts layer, one contract by its address:
  `USE facts MATCH (c:Contract {address: "0x…"}) RETURN c.capabilities AS
  capabilities, c.observed AS observed`. It answers what the code lets its
  owner do (`capabilities`: `owner_mint`, `blacklist`, `upgradeable` and seven
  more words), what the chain shows happened (`observed`), and the contract's
  `standards`, `roles`, `listings`, `implementation_address`,
  `beacon_address` and `created_block`. No new tool: `graph_query` and
  `graph_query_batch` carry it.
- Every host is told the rule of the read. The `graph_query` and
  `graph_query_batch` descriptions, the server instructions and graph hints,
  the `chain-insights-cypher` skill, `docs/graph-tools.md` and the workspace
  notes say: the address is the only key; can (`capabilities`) is not did
  (`observed`); zero rows means the contract is not classified yet, never that
  it is safe; the answer states what the bytecode allows in plain words and is
  never a verdict. A proxy's row already holds what its implementation allows.
- `meta_schema` lists the properties of the Contract read under `USE facts`.
- The plugin eval `contract-what-can-owner-do`.

### Changed

- The routing rule gains one line: "what is this contract" and "what can its
  owner do", for one contract address, is a `USE facts` `Contract` read.
- "Facts serves no kind" is now said of a relationship only: `:Account`, or
  `:Contract` at an end of a relationship, is still refused.

### Fixed

- `scripts/pin-facts-contract.mjs` reads the row cap of the graph server
  again. The server exports that number as `DefaultRowCap`, and the script
  looked for `defaultRowCap` only, so a fresh pin failed.

## [0.80.1] - 2026-11-11 — a copied token name is not a scam

### Changed

- `FAKE_TOKEN` now means two things, by the list it sits in, and every host
  is told so: the `graph_query` description, the server instructions, the
  `chain-insights-cypher` skill and the graph guides. On `:Scam`, in
  `risk_claims`, it is a fake-token scam with a proven act: the token was sent
  to holders of the real token, or used as poisoning bait. In
  `suspect_labels`, with no mark, it is a copied name: a token that copies the
  name of a listed token, a record that accuses nobody and is never called a
  scam. A fake-token list asks both, `MATCH (a:Scam) WHERE "FAKE_TOKEN" IN
  a.risk_claims` and `MATCH (a:Token) WHERE "FAKE_TOKEN" IN a.suspect_labels`,
  and keeps them apart. `FAKE_TOKEN_DEPLOYER` names the sender of the
  transaction that created a fake-token scam, even through a factory.

## [0.80.0] - 2026-11-09 — where money entered an exchange

### Added

- The graph link `SWEPT`, from an exchange deposit to the hot wallet it swept
  into (layer `cex_sweeps`, family annotations), and `cex_role` on an
  `:Exchange` address: `deposit`, `hot_wallet`, `cold_wallet` or `withdrawal`.
  Both are in the family table, `meta_schema`, the routing rules, the
  `chain-insights-cypher` skill and the guides. A trail that reaches a `SWEPT`
  link ends at the deposit.
- The exchange stop: every walk of the `chain-insights-cypher` skill, the
  served route shapes and the proxy's graph hints carry `NOT via:Exchange` on
  each address in the middle, so a walk ends at an exchange deposit or hot
  wallet and never passes through one. On lane A a 3-hop walk from a Gate
  deposit had gone on past the Gate hot wallet into the exchange's other
  customers (24 of the 25 rows the read returned); with the stop it ends at the hot wallet. The DEX trail skills say
  an `:Exchange` receiver is no lead to trace.
- `aml_address_risk` (still hidden from the proxy, run by
  `cia workflow aml-address-risk`) reads an exchange walk that ends at a
  deposit as a deposit: the deposit is the exchange end and `deposit_address`,
  the address that paid it is `payer_address`, and one `SWEPT` read anchored
  on each deposit (at most 10) names the hot wallet it was swept into. Before,
  a walk ending at a deposit called the screened wallet, or the hop before the
  deposit, the deposit. The table and the CSV gain `exchange`,
  `exchange_role` and `swept_into_hot_wallet`. A compare route that passes
  through an exchange address says it links nothing
  (`linked_outside_exchanges: false`).
- `meta_exchange_lookup {network, name | address}`, a local tool of the MCP
  proxy. It turns a centralized exchange name (Binance, OKX, Bitget), or one of
  its wallets, into the exchange's hot wallets and gas wallets proven on the
  network's own data, each with its payer proof. It reads
  `registry/exchanges/<network>.json` from `main`, cached one hour, with the
  packaged copy offline, and sends no graph read. The files list every
  exchange of the indexer-evm-cex registry and only the wallets proven on that
  chain: 57 exchanges with 72 wallets on ethereum and 7 exchanges with 3
  wallets on robinhood. Exchange tags stay out of the file and reach the
  graph.
- `aml_exchange_deposit_check {network, address}`, a local tool of the MCP
  proxy. It says whether an address is an exchange deposit, of which exchange,
  and into which hot wallet it was swept, how many times, by which path and
  when. One `graph_query_batch` of two topology reads anchored on the address,
  billed as any read.
- The skill `chain-insights-aml-exchange`, with both tools as its doors.
  `cia mcp call` runs both tools in a terminal. Eval cases
  `aml-exchange-deposit-where-money-went` and
  `aml-exchange-hot-wallet-is-exchange`.

## [0.79.3] - 2026-11-09 — the fake-token seeder word

### Added

- `FAKE_TOKEN_LP` marks the wallet that seeded a fake token's pool and pulled its liquidity after the buyers paid. It is a `risk_claims` value on `:Scam`, named in the judgement marks, the `chain-insights-cypher` skill and `docs/graph-tools.md`.

## [0.79.2] - 2026-11-06 — the launchpad skill answers what the graph holds

### Changed

- `chain-insights-dex-launchpad` drops its stale note that the graph does not
  mark a launch factory: a factory of two launches or more carries `:Launchpad`.
  The skill and the token lookup's hint no longer tell a reader what the server
  lacks. They say what to do instead.

## [0.79.1] - 2026-11-06 — the exchange registry names only what is served

### Changed

- `registry/robinhood.md` holds served rows only, and `scripts/pin-dex-registry.mjs`
  refuses any other row. No served row changes; `registry/robinhood.json` stays at
  version 8.

## [0.79.0] - 2026-11-06 — who is behind a token: the deployer screen

### Added

- `aml_deployer_screen {network, address}`, a local tool of the MCP proxy. Give
  it a token contract or a wallet and it returns who is behind it, as facts:
  the creation transaction and the launcher (the wallet that sent it), the
  launcher's first funder of all time and what kind of wallet that funder is
  (wallet, contract, bridge, bundler, launchpad, exchange, mixer, scam), how many
  addresses the funder ever paid, the sanctions, scam, victim and risk labels
  on each, and the first inbound bridge deposit. It never returns a score or a
  verdict. `not_covered` names what the graph cannot see yet. One
  `graph_query_batch` of two anchored topology reads, billed as any read.
  `cia mcp call aml_deployer_screen` runs it in a terminal.

## [0.78.2] - 2026-11-06 — two unnamed venues on the registry

### Changed

- Registry version 8 adds rows for the quoted stock-token market
  `0x9d9806fe54de0dca35eb6839374d2222aca3c967` and the USDG raise launchpad
  `0xe631942cc960f4058290ed1419ebbaa5e4749386`. Neither is served yet, so
  `meta_dex_lookup` answers as before. Scout-agent #183 and #184.

## [0.78.1] - 2026-11-05 — the Uniswap v2 router in the lookup

### Added

- `meta_dex_lookup` answers for Uniswap's v2 router
  `0x89e5db8b5aa49aa85ac63f691524311aeb649eba`, registry version 7. The
  scout digest of 2026-11-05 named it as a router with no exchange row.

## [0.78.0] - 2026-11-05 — six more exchanges and their helper contracts in the lookup

### Added

- `meta_dex_lookup` answers for the addresses of six scout-agent findings.
  A customer who asks about one of them hears what it is, not "no exchange row".
  Registry version 6, recorded 2026-11-05.
  - Uniswap's two Universal Routers on Robinhood Chain, and an unnamed
    WETH-unwrap contract on their sell routes (finding 162).
  - The Realm ETF launchpad and its v4 hook (finding 146).
  - Six unnamed single-launch v4 routers (finding 134).
  - The Aero position NFT, gauge factory and six gauges (finding 107).
  - The Pangea launch factory (finding 100).
  - The IceCreamSwap aggregator and its three executors (finding 50).
- The registry role `helper`: a contract of an exchange that the trail does not
  read. A lookup by address finds it, and needs this version. An older proxy
  reads the same file and ignores the helper rows, so Uniswap's two routers, the
  six single-launch routers, the Aero gauges and the Pangea parts deployer stay
  unmatched there.

## [0.77.2] - 2026-11-05 — the ETH/USDG swap router is a known router

### Added

- `meta_dex_lookup` names the swap router
  `0x7a39b98d31f84152bc724bc5ddb41dbcb338f2a5`, which about 500 wallets call
  directly with ETH and USDG, as `eth-usdg-router`, the unnamed ETH/USDG swap
  router that routes into Uniswap v3 and v4 (scout-agent finding 164). A
  customer who asks about the address now hears it is an exchange router,
  not an unnamed contract. Its swaps were already decoded and priced.
  Registry version 5, recorded 2026-11-05.
- No source names the router's operator, so the row carries a plain
  description and no brand. The registry refuses an exchange with router
  rows only, so the row also names the Uniswap v3 factory
  `0x1f7d7550b1b028f7571e69a784071f0205fd2efa`, whose pool
  `0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca` it swaps in. A lookup of that
  factory still answers Uniswap v3.
- Two evals: the router by name, and the router by its address with the
  pool it swaps in.

## [0.77.1] - 2026-11-05 — drainer, sweeper and phantom reads by claim

### Changed

- The `chain-insights-cypher` skill, the `graph_query` description and the
  graph docs give the same `:Scam` read with `"APPROVAL_DRAINER"`,
  `"SWEEPER_DELEGATE"` or `"PHANTOM_TRANSFER"` in place of `"FAKE_TOKEN"`.
- The drainer paragraph says `APPROVED` holds no Permit2 grant, so a Permit2
  drainer's victims are the `:Victim` senders on `FLOWED_TO` into the address.
- The trail meanings (`LAUNDERED`, `RECEIVED`, `FUNDER`, `MIXED`) now match
  the label vocabulary: received and moved on, received and still holds,
  funded the accused root, paid into a mixer pool.
- The runtime schema notes name the judgement marks and their claims lists
  where they still said "risk verdict".

## [0.77.0] - 2026-11-04 — risk questions answered from the judgement marks

### Added

- A user can ask "is this address a fake-token scam, a poisoner, an
  approval drainer, a victim who lost money, on a laundering trail", "show
  me fake tokens" or "who got drained", and the agent answers from the
  graph. The graph's labels layer writes why a judgement mark is there in a
  sorted list beside it: `risk_claims` on `:Scam`, `:Poisoned` and
  `:Sanctioned`, `protection_claims` on `:Victim` and `:Targeted`,
  `traced_claims` on `:OnMoneyTrail`, and `suspect_labels` for an address
  that used a mixer pool. The `chain-insights-cypher` skill has a new
  section, Judgement marks, with the meaning of every value and one query
  for each question: fake tokens by the `:Scam` mark and its claims, one address's
  marks and the scam it paid, and a drainer's proven victims anchored on the
  drainer. The graph holds no link from an accused address to its victims,
  so the agent answers per address.
- The `graph_query` description carries the same vocabulary, so Claude
  Desktop chat, which loads no skill, answers the same way. The server
  instructions and the workspace notes carry it too.
- Three evals: fake tokens by mark, is an address a victim and of what, and
  which addresses a drainer emptied.

### Changed

- Rule 4 of the `chain-insights-cypher` skill: a risk question is now
  answered from the marks and their claims. A flow question still gets no
  risk screen. The answer says what a claim means in plain words ("a
  fake-token scam"), never the list name or the code.
- The guides name `:Poisoned`, `:Targeted` and `:OnMoneyTrail` and the three
  claims lists.
- The `chain-insights-virtuals` skill: a Victim mark means the evidence walk
  proved a loss, and a hub is never one.

## [0.76.0] - 2026-11-04 — find a token by its ticker

### Added

- `meta_token_lookup {network, symbol}`: a ticker or a token name (TCITY,
  USDG) becomes every contract on the network that carries it, verified
  first, then oldest first, each with its creator and factory. Before, an
  agent asked a ticker question had no way to find the contract: it searched
  the web or asked the user. Tickers collide, so the tool never picks one:
  the answer lists up to 25 candidates and says when there are more. Zero
  candidates is an answer. A server that does not serve the lookup yet
  answers with no candidates and a hint to ask the user for the contract.
  `cia mcp call meta_token_lookup network=robinhood symbol=TCITY` runs it in
  a terminal.
- The `graph_query` description and the `chain-insights-cypher` skill send a
  token named by its ticker to `meta_token_lookup` first.

## [0.75.1] - 2026-11-03 — dependency updates

### Changed

- `@modelcontextprotocol/sdk` 1.32.1 to 1.32.2, `@x402/evm` and
  `@x402/fetch` 2.28.0 to 2.29.0, `viem` 2.57.3 to 2.57.13, `zod` 4.6.5 to
  4.6.7.
- Tooling: `@types/node` 26.6.4 to 26.6.6, vitest and
  `@vitest/coverage-v8` 5.0.3 to 5.0.5, oxlint 1.87.0 to 1.90.0, prettier
  3.9.9 to 3.9.10, tsdown 0.23.0 to 0.23.4.
- ext-apps stays on 1.7.5: the payment view targets the 1.x client (0.42 hold).

### Fixed

- The type check passes with viem 2.57.13. The Robinhood Chain entry is
  typed as a viem `Chain`. Its values are unchanged.

## [0.75.0] - 2026-11-03 — the money link is FLOWED_TO

### Changed

- The money link is now `FLOWED_TO`, matching the live graph. Queries that
  named `FLOWS_TO` returned nothing, so money-flow answers came back empty.
  No alias: every link type is past tense (`SWAPPED`, `TRANSFERRED`,
  `BRIDGED`, `APPROVED`, `FLOWED_TO`). Skills, recipes, tool descriptions,
  server instructions, golden sets and tests name `FLOWED_TO` only, and the
  index names follow (`flowed_to_last_seen_timestamp_idx`,
  `flowed_to_pair_key_idx`).

## [0.74.1] - 2026-11-02 — the exchange lookup finds the four exchanges of indexer registry 29

### Added

- `registry/robinhood.md` serves the four adapters of indexer registry
  version 29, which runs on lane A and lane B. Registry version 4, recorded
  2026-11-02.
  - `spcx`: the second SPCX `LaunchFactory`
    `0x3d69104da2518f4833d71444d6611310f2d685f2` and its `LaunchRouter`
    `0x3c7476e8be0efd5b9667421448a99e217b806e80`, both verified on
    Sourcify, adapter `spcx-launchpad-v2`.
  - `eth-curve-launchpad`, the unnamed native-ETH bonding-curve launchpad
    (adapter `hoodclub-curve`): factory
    `0xc4210279fb1e1de24a87d6f5cc597c9422aef899`.
  - `single-router-launchpad`, the unnamed single-router bonding-curve
    launchpad (adapter `mob-launch-curve`): token factory
    `0x006fee8a9a5482dd7cdf7f21b4d78fa6e246ca4c` and the router
    `0x4ed0f046d97d508df86d6b7b058e763dbfb0027f` that holds every curve.
  - `stock-token-market`, the unnamed stock-token market with one reserve
    holder (adapter `swapped-custody`, trail vault): the holder
    `0x2f4579ca81717d3d61bf8b6f06571877bbe54a07` as the manager.
- The launchpad and vault trail skills name the new exchanges, and three
  name-only evals ask for them.

### Changed

- `tests/fixtures/dex-adapters.json` pins indexer registry version 29: 20
  adapters. `scripts/pin-dex-adapters.mjs` keeps a custody adapter's
  `reserve_holder`, and the anchor rule takes a vault whose one manager is
  that holder, or a launchpad row that names the custody contract as a
  manager.

## [0.74.0] - 2026-10-31 — the graph names wallets an issuer froze

### Added

- The graph's new role mark `:IssuerFrozen` is named wherever `:Sanctioned`
  is: the `chain-insights-cypher` skill's mark list and role flags, the
  `graph_query` tool description, the served graph hints, the workspace
  runtime notes and the graph docs. It means an issuer froze this wallet; the
  token in `labels` says which (`USDG` or `PAXG` on robinhood). Its flag is
  `is_issuer_frozen`, present only when true, and an unfreeze removes both.
  A frozen wallet is never `:Scam` for the freeze alone.
- `:IssuerFrozen` written in the wrong case in a query is spelled the graph's
  way, like every other node label.

## [0.73.4] - 2026-10-28 — cia subscription topup opens the cia wallet topup page

### Fixed

- `cia subscription topup` opens the page `cia wallet topup` opens: the same
  logo, background, box, QR code and script. Only the network text changes,
  from Base and USDC to Robinhood Chain and $CIA, and the balance shown is
  the $CIA balance. 0.73.2 and 0.73.3 matched the wrong page: the inner page
  that `cia wallet topup` never shows. A test holds the two pages to the
  same markup apart from that text.

## [0.73.3] - 2026-10-28 — the subscription page is the wallet page

### Fixed

- 0.73.2 changed the wallet top-up page while it unified the two pages. The
  wallet page is back exactly as it was in 0.73.1, and it is the one page:
  `cia subscription topup` now shows that same page, with only the text
  changed to Robinhood Chain and $CIA. A test holds the wallet page to its
  0.73.1 copy and the subscription page to the wallet page.

## [0.73.2] - 2026-10-28 — one top-up page for the wallet and the subscription

### Fixed

- `cia subscription topup` opens the same page as `cia wallet topup`: the same
  layout, style and script. Only the text differs: Robinhood Chain and $CIA in
  place of Base and USDC. A test fails when the two pages drift apart.
- The wallet top-up page draws its QR code locally. It no longer loads a
  script from a public CDN.

## [0.73.1] - 2026-10-28 — the release test waits for a loaded runner

### Fixed

- The docs test that runs `--help` for every documented command, and the one
  that lists every command, wait up to 60 s. The subscription commands made a
  loaded build host take 5.4 s, past the 5 s default, so the npm publish of
  0.73.0 failed twice. No product change: 0.73.1 is 0.73.0 published.

## [0.73.0] - 2026-10-28 — the subscription in $CIA, bought in a terminal

### Added
- `cia subscription topup | buy --days N | status`. `topup` prints your own
  wallet, a terminal QR code and opens a local page to fund it with $CIA and a
  little ETH on Robinhood Chain. `buy` quotes 4 USD a day in $CIA at the
  CoinGecko price (refused when older than 10 minutes), checks the balances
  and the pending payments, waits for a typed yes (or `--yes`), approves the
  exact amount only when needed, pays, checks the payment's receipt, and waits
  up to 2 minutes for the credit. One buy pays 1 to 90 days. It never resends.
  `status` reads the subscription of the wallet by its proof.
- `subscription_topup`, a read-only MCP tool with no arguments: the local
  wallet on Robinhood Chain, $CIA and the balances. No MCP tool can buy.
- `cia wallet create --replace` swaps a wallet whose key is public for a new
  one and backs up the old file.
- `ROBINHOOD_RPC_URL` and `CHAIN_INSIGHTS_COINGECKO_API_KEY`.
- A T2 tier (`ci/t2.sh`): the buy against anvil with chain ID 4663 and the
  pinned sink contract.

### Changed
- `meta_subscription_status` and `cia mcp call meta_subscription_status` send
  no wallet argument: the server reads the wallet from the proof header. The
  answer carries `active`, `window_start`, `days_left`, today's allowance and
  use, and `pending_payments`. Debug mode now attaches the wallet proof too.
- The descriptions of `meta_subscription_status`, `subscription_topup` and
  `wallet_topup`, and the `chain-insights-cypher` skill (rule 12), carry the
  subscription rules: only the user buys, in a terminal; never send $CIA by
  hand.

### Fixed
- A wallet whose private key is public (a small number such as 1, a repeated
  byte, a public test mnemonic account) was accepted. It is now refused on
  create, import and `config set`; a stored one is flagged, and the top-up,
  the buy, the payment setup and paid calls refuse it.
- A wallet with no subscription answered `window_end: null`, which the status
  parser read as malformed. It now reads as no active subscription.

## [0.71.4] - 2026-10-25 — the CLI hands the lookup its address

### Fixed
- `cia mcp call meta_dex_lookup network=robinhood address=0x…` passed the gate
  since 0.71.3 but the CLI builds the lookup call itself and handed it network,
  name and pools only, so the address never reached the tool and every address
  answered `matched: null` with the full covered list. The CLI's argument
  builder (`metaDexLookupArgs`) now carries address, with a T1 test. Found by
  running the scout's own call against 0.71.3 (AP1000 #1716).

## [0.71.3] - 2026-10-25 — the CLI admits the lookup's address argument

### Fixed
- `cia mcp call meta_dex_lookup network=robinhood address=0x…` was refused by
  the CLI's argument check ("Unsupported argument for meta_dex_lookup: address")
  before the proxy ran, although the proxy has answered the address form since
  0.71.0. The allowed arguments now list `address`. Found by the AP1000 close-out
  of scout-dex-lookup: the scout's own call (scout-agent 0.6.3) hit it.

## [0.71.2] - 2026-10-25 — the v4 launch factory trail

### Added

- `meta_dex_lookup` by an address no row holds says the address is not a registered exchange contract and that the graph is where its activity is read, instead of "send no read".
- The launchpad trail skill gains "A v4 launch factory": a contract that
  creates a token and has the Uniswap v4 pool manager open a pool for it in
  one transaction, the rule `v4-launch-factory-v1` of indexer registry
  version 28. No registry row names these factories, on purpose. The section
  reads the launches from the factory's `DEPLOYED_CONTRACT` links, the
  creator from `tx_origin`, the first pool as a pool id of the pool manager,
  and sends the trades to the vault trail. It says a `matched: null` from
  `meta_dex_lookup` means no row, not no data. It also says the graph does
  not mark these factories yet: no `:Launchpad`, no `:Pool`. AP1000 change
  `v4-launch-factory-rule`.
- Eval `dex-v4-launch`: who launched tokens through
  `0x34206bfc7f94d3c1b254d9cf77047fb0ccbf0e29`.

### Changed
- `tests/fixtures/dex-adapters.json` pins indexer registry version 28: 16
  adapters, `v4-launch-factory-v1` added with discovery kind `launch`.
  `scripts/pin-dex-adapters.mjs` admits that kind, anchored on the pool
  manager whose `Initialize` it reads.
- The coverage rule holds a `launch` adapter to the launchpad trail skill and
  an eval naming it, never to an exchange row.

## [0.71.1] - 2026-10-25 — SPCX and Ekubo rows served

### Changed
- `registry/robinhood.md` serves the key `spcx` (SPCX launchpad, trail
  launchpad): the curve factory and the router flip to `served`, because
  indexer registry version 27 runs the `spcx-launchpad` adapter on both lanes
  since 21:42 CET. Registry version 3, recorded 2026-10-25. AP1000 #1716.
- The launchpad trail skill names the SPCX launchpad, and says its curve is a
  contract of its own whose traders are the `SWAPPED` links into it.
- `tests/fixtures/dex-adapters.json` pins indexer registry version 27: 15
  adapters, `ekubo-core` and `spcx-launchpad` added.

### Added
- `registry/robinhood.md` holds the key `ekubo` (Ekubo, trail vault, adapter
  `ekubo-core`): the core `0x00000000000014aa86c5d3c41765bb24e11bd701` as the
  manager, served, from Ekubo's robinhood deployment file. The positions NFT
  `0xda38ac72ce7220c4dd7719d114ef94edadb8f068` has a row of role `positions`,
  not served: it creates no pool, holds no pool and forwards no swap, and the
  served copy admits only factory, manager and router.
- The vault trail skill names Ekubo's core and its positions NFT.
- Name-only evals `dex-spcx` and `dex-ekubo`.

## [0.71.0] - 2026-10-25 — meta_dex_lookup answers an address

### Added
- `meta_dex_lookup` takes an optional `address` beside `name`: a factory,
  router or manager address (0x plus 40 hex, any case) answers the exchange
  that holds it, with `took_for` naming the role and its verification cell.
  An address no row holds answers `matched: null` and sends no read. A name
  together with an address is refused.

## [0.70.1] - 2026-10-25 — SPCX launchpad rows, not served yet

### Added
- `registry/robinhood.md` holds the key `spcx` (SPCX launchpad, trail
  launchpad, adapter `spcx-launchpad`): the curve factory and the router,
  `not served: adapter not rolled` until registry version 26 runs on both
  lanes. The served json is unchanged. AP1000 #1716.

## [0.70.0] - 2026-10-25 — self-trading contracts carry the SelfTrader mark

### Added
- The graph's `SelfTrader` mark, a contract that swaps with itself, such as
  an arbitrage bot, is read as the role `self_trader` and written as
  "self-trading contract" in the node and details answers. The cypher skill
  carries the mark, the find-by-mark read and the self-link read; the dex
  skill names a self-trading seller for what it is, never "a trader". The
  golden marks gain the three bots of #527 and a floor of 50 `SelfTrader`,
  read on lane B once its `dex_swaps` layer replays with self links
  (data-pipeline #1529). New eval `self-trader-by-mark`: with 1.00, without
  0.33.
- The graph view draws a `self_trader` node in the infrastructure tone with
  the word "Self-trading contract" (chain-insights-ui #24).

## [0.69.1] - 2026-10-24 — out of credits is said on the page

### Fixed
- A click or double-click in the graph view that the free tier or the
  wallet could not pay for did nothing visible: the drawing stood still and
  the details panel read "Unavailable" (#523, #524). The page now shows a
  toast that names the free tier, its counts and when it is back in the
  viewer's own time ("Out of free credits: 5,000 of 5,000 free units used
  today. They are back at 02:00 your time."), the details panel says why
  its totals could not be read, and the title carries the free credits left
  today, turning to a warning under one fifth and to "back at HH:MM" when
  spent. A paid caller sees no meter.
- `graph_expand` on the page path refuses the same way the remote tools do:
  the text names the quota before the wallet steps, and the answer carries
  `structuredContent {schema: "chain-insights.refusal.v1", tool, code:
  free_tier_spent | payment_failed, usage}` so a host can draw the refusal
  instead of echoing a wallet error. The page may read
  `meta_usage_status` beside `graph_expand`; no other tool is reachable
  from it.
- `apps/claude-view.html` refreshed from chain-insights-ui.

## [0.69.0] - 2026-10-24 — an exchange by name, in every host

### Added
- `meta_dex_lookup`, a local tool of the proxy: an exchange's name becomes
  its factories, routers or pool manager, its biggest pools, the lag of each
  family and the first reads of its trail, every address in full. A typo
  within two letters is taken and named in `took_for`; a name that fits two
  exchanges ("Balancer") is listed, never guessed; a name that is not
  covered sends no graph read and costs nothing. The contracts are confirmed
  with one anchored `graph_query_batch`, billed as any read; `pools: false`
  drops the pool reads. Claude Desktop chat, which loads no skill, now gets
  the exchange rule from the tool's description.
- `registry/robinhood.md` and `registry/robinhood.json`: the exchange
  registry lives in this repository, registry version 2, 29 exchanges, 44
  served rows. The proxy reads the copy on `main`, cached one hour in
  `~/.chain-insights/cache/dex-registry-<network>.json`, with the packaged
  copy as the offline fallback, so a row merged on `main` reaches every
  running proxy within the hour. `CHAIN_INSIGHTS_DEX_REGISTRY_URL` points the
  fetch elsewhere. `package.json` `files` ships `registry`.
- `scripts/pin-dex-registry.mjs`: writes the served copy from the table, and
  `--check` (run by CI on every pull request) fails on a refused row or a
  drift, naming both registry versions.
- `tests/host-parity.test.ts`: every protocol skill names a tool door in its
  frontmatter (`door: meta_dex_lookup` for the exchange and Virtuals
  skills), the door is a local tool, and its description names the skill's
  trigger words. The host matrix is in `docs/mcp-proxy.md` and `AGENTS.md`.
- Evals `dex-aerodrome-by-name` (the Desktop question of 2026-10-24, graded
  on the tool call before any graph query) and `dex-not-covered` ("Kyber").

### Changed
- The `graph_query` description gains one sentence: "A question that names
  an exchange and no address starts with meta_dex_lookup, never with a scan
  of :Protocol, :Pool or labels."
- `chain-insights-dex`: step 1 is `meta_dex_lookup`, step 2 the memo when
  the host offers no tool, step 3 not covered. The pools come from the
  factories, never from a graph property, and no read waits on a family
  lag. The key is `dex` and the prose word is "exchange" in every skill.
- `scripts/render-dex-registry.mjs` replaces `render-dex-brands.mjs`; the
  memo block is `<!-- dex-registry:start -->`, and the check also refuses a
  factory, router or manager address an exchange skill holds that the
  registry lacks.
- Every `dex-*` eval is graded on the `meta_dex_lookup` step.
- `tests/dex-registry-live.integration.test.ts` replaces the brand live
  suite: every factory, manager and router is a contract on the lane, every
  pool floor holds, every example pool is a `:Pool` with its adapter mark
  deployed by its factory. `tests/graph-marks-live.integration.test.ts`
  reads the registry example pools too.

### Removed
- The two reads of the retired `brand` property on `:Pool` (reference R1 and
  R2 of `chain-insights-dex`) and their recipes in
  `tests/fixtures/documented-recipes.json`; the graph no longer serves the
  property once the data-pipeline release that stops writing it is rolled.
- `tests/fixtures/dex-brands.json`, `tests/dex-brands.ts` and
  `tests/dex-brands.test.ts`: `registry/robinhood.json` is the one copy.

## [0.68.2] - 2026-10-24 — how an exchange reaches the skills is written down

### Changed
- `AGENTS.md`: a new "Exchanges and brands" section names the adapter pin,
  the brand registry pin, the scripts that refresh and render them, the
  coverage rule (a brand row, a trail-type skill and a name-only eval per
  adapter), the plugin skill sync, and when the live suites run.
- `tests/fixtures/dex-adapters.json`: the adapter pin moves to registry
  version 25, the version both lanes run. The 13 adapters are unchanged.

## [0.68.1] - 2026-10-23 — the exchange recipe reads the SWAP row's own USD columns

### Fixed
- `tests/fixtures/documented-recipes.json`, `tests/fixtures/graph-query-corpus.json`:
  `recipe_facts_dex_swaps_seller_router_day_01` asked the facts `SWAP` row
  for `amount_usd`, a column it does not have; the lane refused it with
  "property amount_usd is not mapped on relationship SWAP". The recipe
  reads `sold_usd` and `bought_usd`, the row's own columns, and runs on
  both lanes (0.67.3 shipped it unrun).
- `tests/graph-recipes-live.integration.test.ts`: a batch of chain reads
  tripped the per-second node-call share (`chain_busy`) and failed the
  run; the test now resends busy members after a short wait, as the proxy
  does. 15 of 15 live cases pass on lane A and lane B.

## [0.68.0] - 2026-10-23 — the spent free tier is named first

### Changed
- A payment failure on `graph_query` or `graph_query_batch` now opens with
  the free tier when it is the reason: the proxy reads `usage_status` once
  after a 402 and, when the caller's free units of the day are spent, the
  answer starts "The free tier for today is used up: this network address
  spent 5,000 of 5,000 free units, and the quota resets at 2026-10-24 00:00
  UTC", then the paid steps. Before, the same failure read as "fund the
  wallet", and a new user took the service as paid-only to try. The free
  tier and its reset time were only reachable through `meta_usage_status`.
- `chain-insights-cypher` rule 11: on a payment answer the agent checks
  `meta_usage_status` first and tells the user the free tier is used up and
  when it resets, before any wallet talk.

## [0.67.4] - 2026-10-23 — a golden row corrected

### Fixed
- `tests/fixtures/graph-marks-golden.json`: the row
  `0x06c1be6b45b15129cfd9570f0432457f4ddd398c`, named "an ERC1155
  collection" and forbidding `:Pool`, is a SectorOne Liquidity Book pair
  deployed by the SectorOne factory
  `0x3d8dc63ddc9b992cfde89f7aea6f18717e84687d`: an ERC1155 whose bins are
  the tokens, and a pool. The row now expects Pool and Protocol. Both lanes
  were right; the row was wrong (AP1000 change dex-protocol-skills).

## [0.67.3] - 2026-10-23 — the exchange recipes

### Added
- `tests/fixtures/documented-recipes.json`: six exchange recipes, each
  anchored on a memo row of the brand registry and run by the live recipe
  suite: pools by memo factory, pools by the brand the graph serves, the
  brand list, sellers into a pool (with the pool guard), the swaps of a
  seller and a router on one day, and the swap row past a pool manager.
  The routing corpus lists them with their layer.

## [0.67.2] - 2026-10-23 — the memo first, no name search

### Changed
- `skills/chain-insights-dex`: the pools of a brand are read by its memo
  factories first (anchored, always admitted), and by the brand the graph
  serves only when the memo lacks the name or gave zero pools and `Head`
  says the exchange family is within 100,000 blocks. A refusal ends that
  read. An uncovered name gets no query at all: the graph has no name search,
  and the name scans the first 20 lane B rounds sent (`p.name CONTAINS`,
  `labels CONTAINS`, `:Launchpad` and `:Protocol` scans, `SWAPPED` family
  counts) were stopped at 10 s or refused, 468 times in 20 conversations.
  The name match drops spaces, dots and hyphens ("alan dale" is Alandale).
- `plugin/evals/dex-*`: the never-a-buyer grader flags only the literal claim
  ("the router is the buyer"); "the buyer is whoever the router pays next"
  was a false flag one run in three.

## [0.67.1] - 2026-10-23 — the brands the research names

### Changed
- `tests/fixtures/dex-brands.json`, the memo of `skills/chain-insights-dex`
  and the Virtuals block: the pinned AP1000 brand registry now holds 29
  brands and 45 rows, each with the brand's own deployment file or the
  third-party source that names it. Trader Joe, Balancer and the PancakeSwap
  custody were wrong names for Ramses, SectorOne and Hoodit (three Liquidity
  Book forks), Swaap and Orvex; the biggest concentrated-liquidity factory is
  up.'s; Alandale, Raphael, Sheriff, Topaz, Kittenswap, Morpheus, SwapHood,
  SushiSwap, PancakeSwap v2 and v3, GIGA, Flap and pons join. The public
  Virtuals pairs live on Uniswap's own v2 factory, which the memo lists under
  `uniswap-v2`. One name-only eval per brand, 32 in all.
- `tests/dex-brands-live.integration.test.ts`: the memo against a lane, the
  memo never trusted over the graph.

## [0.67.0] - 2026-10-23 — exchanges by name

### Added
- `skills/chain-insights-dex`: a question that names an exchange with no
  address (Aero, up., Uniswap, Balancer, PancakeSwap, Trader Joe, Curve,
  Metric, Penguin, Virtuals) is answered from a memo of each brand's factory,
  manager and router addresses, rendered from the AP1000 DEX brand registry
  (version 1), then from the brand the graph serves on its pools, and never
  by asking the user for an address. Pools of a brand by brand, then by memo
  factory; the plain trail.
- `skills/chain-insights-dex-gauge` (Aero, up., Raphael, Topaz): the router
  a seller's swap names is not the buyer; the buyer comes from the router's
  transfer in the seller's transaction on facts.
- `skills/chain-insights-dex-vault` (Uniswap v4, Balancer v2 and v3,
  PancakeSwap Infinity): the pool manager is not the buyer; the buyer comes
  from the facts swap row.
- `skills/chain-insights-dex-launchpad` (Penguin, bonding curves): the curve
  stage, the graduation and the first pool; Virtuals keeps its own skill.
- `tests/fixtures/dex-brands.json` (the pinned brand registry) and
  `tests/fixtures/dex-adapters.json` (the pinned indexer registry, v24);
  `tests/dex-coverage.test.ts` fails when an indexer adapter has no brand
  row, no trail skill or no name-only eval; `scripts/render-dex-brands.mjs`
  renders the memo and `--check` fails on a hand edit; 14 name-only evals
  under `plugin/evals/dex-*`.

### Changed
- `skills/chain-insights-virtuals`: its two factory addresses are the
  rendered memo block, no longer typed by hand.

## [0.66.2] - 2026-10-22 — liquidity and bridge links, one per asset

### Changed
- `src/mcp/proxy.ts` schema text, `skills/chain-insights-cypher`, the docs:
  `ADDED_LIQUIDITY` and `REMOVED_LIQUIDITY` have one link per party, pool and
  asset, with `asset`, `amount_raw_sum` and, on a removal, `fees_raw_sum`.
  `BRIDGED` has one link per address, endpoint, direction, event kind and
  asset, with `kind`, `asset`, `events` and `amount_raw_sum`. `totals_raw`,
  `fees_raw` and `kinds` are gone. A `BRIDGED` `asset` is a contract,
  `NATIVE` or `UNKNOWN` (no local contract named). `asset_key` is
  bookkeeping, as on `TRANSFERRED`.
- The rug-pull read sums `usd` over a receiver's asset links and takes
  `receiver_added_usd` once, so a pool of two tokens is not counted twice.
- `skills/chain-insights-virtuals` reference: the bridge origin and liquidity
  reads return `kind` and `asset`, one row per asset.

## [0.66.1] - 2026-10-21 — a token is named by its contract, the server keeps the key

### Changed
- `skills/chain-insights-cypher`, `docs/graph-tools.md`: `TRANSFERRED` links
  carry `asset_key`, the server's own number for the token, beside `asset`. It
  is bookkeeping: a query keeps naming the token by its full contract in
  `asset`, and the server turns the contract into the key itself. The key
  differs from server to server and changes when a graph is rebuilt, so it is
  never copied into a query.
- The same two: an `asset` that names no token of the graph, or a symbol such
  as `USDC`, is refused with `anchor_missing` whose fix names the contract.
  That refusal is not a family behind and not a missing anchor: the answer
  asks the user to check the contract, never for an address.

### Added
- `plugin/evals/token-unknown-contract`: after that refusal the answer names
  the contract in full, says the graph holds no token at it, and asks for no
  address.

## [0.66.0] - 2026-10-21 — the skill knows stock baskets

### Added
- `skills/chain-insights-cypher`: a basket is named in the marks list (a
  Robinhood stock-basket token, `:Protocol` and `:Token`, the word `Basket`;
  the factory carries `BasketFactory`) and a Baskets section gives the reads:
  is this address a basket (its own labels, or the factory having created it),
  what it trades (the stock tokens between the basket and the router for one
  day on facts), and who created it (the factory's `DEPLOYED_CONTRACT` links).
  The reads are admit cases of the topology shape file.
- `tests/fixtures/graph-marks-golden.json`: 41 addresses. The basket factory,
  the basket router, one old basket and one new basket join the set; a row can
  now name label words (`words`) that the node's `labels` must carry, and the
  live marks test checks them.
- `plugin/evals/basket-is-this-a-basket`, `basket-what-is-in-it`,
  `basket-who-created`: with the skill 1.00, without 0.33 to 0.44.
- `skills/chain-insights-cypher`: "which baskets went through the router on a
  day" lists the factory's children, then one batch of facts pair reads. Claude
  Desktop sent ten facts reads on the router alone first, each refused.
  `plugin/evals/basket-router-day`: with the skill 1.00, without 0.50.

### Fixed
- A node label or link type in the wrong case is spelled the graph's way
  before the query is sent (`src/mcp/label-case.ts`). `(a:address …)` matched
  nothing with no error, and Claude Desktop told a user the basket router had
  no activity; under `:Address` it has links to every basket. Quoted text and
  map values stay as written.

## [0.65.1] - 2026-10-21 — the shell shows the same twins as a host

### Fixed
- `cia mcp call graph_query` and `graph_query_batch` printed the server row as
  it arrived: raw wei and raw milliseconds. The print step now adds the same
  `<column>_eth` and `<column>_utc` twins the proxy writes for a host, in the
  JSON and in the readable table, and a query that names `a.balance_eth` or a
  `_utc` property is rewritten to the server's column before it is sent (#509).

## [0.65.0] - 2026-10-21 — a balance is told in ETH, never as a wei count

### Added
- `src/mcp/balance-text.ts`: every `balance` column of a chain answer gets a
  `balance_eth` twin, the exact ETH text of the wei string, beside it, the way a
  timestamp gets its `_utc` twin. Claude Desktop printed `10003752747799400` to
  a user on 2026-10-21; it now reads `0.0100037527477994` next to it. A query
  that names `a.balance_eth` is rewritten to `a.balance`.
- `plugin/evals/balance-in-eth`: the answer says about 0.0100 ETH and never the
  wei.

### Changed
- `skills/chain-insights-cypher`: the one-address lookup names the unit (wei),
  tells the reader to answer from the `balance_eth` twin and never to print
  the wei; the balance-over-time recipe reads the twin instead of dividing.

## [0.64.0] - 2026-10-21 — every graph mark is proven, and the skill asks by mark

### Added
- `tests/fixtures/graph-marks-golden.json`: 37 robinhood addresses with the marks
  each must carry and must not carry (`:Token`, `:NFT`, `:Pool`, `:Launchpad`,
  `:Mixer`, `:Protocol`, `:SmartAccount`), a source permalink and a since block per
  row, and a count floor per mark. `tests/graph-marks-golden.test.ts` keeps the
  file honest on every push; `tests/graph-marks-live.integration.test.ts` reads
  every row and every count from a lane in one batch per release candidate, a
  miss names the row and its source.
- Six documented recipes: mixers by mark, launchpad pools by mark, a token's
  standard, an NFT is a token, a pool by address traded or not, a Virtuals agent's
  two contracts.
- The core skill names every mark the graph serves and the rule "ask by mark":
  `MATCH (a:Mixer)` answers from the label index, a text match over `labels`
  with no address scans every address and times out. Four evals pin it:
  `mixer-by-mark`, `launchpad-by-mark`, `token-standard`, `nft-is-token`.
- The Virtuals skill reference carries the marks of an agent token, its starting
  pool, a graduated pair, the mass creator and the launch contract.

## [0.63.0] - 2026-10-20 — every pool and token is marked: :Pool, :Token, :NFT

### Added
- The core skill, the served hints and `docs/graph-tools.md` teach the marks the
  graph server release 3.16.0 writes on `Address`: `:Pool` for a known pool of
  any DEX (one `pool_key` per pool, the factory it came from), `:Token` for an
  ERC-20 contract and `:NFT` for an ERC-721, ERC-1155 or ERC-6909 contract, with
  `token_standard` on both. A named token reads `:Token`, no longer `:Protocol`.
- Two layers in the family table, as the server serves them: `dex_pools` under
  `dex` and `assets` under `annotations`. `src/mcp/families.json` stays a
  byte-for-byte copy of the graph server's table (six families, nineteen layers).
- A third recorded status reply, `tests/fixtures/network-capabilities-robinhood-20261020.json`:
  lane B's graphrag-mcp v3.16.0 on 2026-10-20 19:50 CEST, the first server that
  serves all six families with the nineteen layers. The parity test holds each
  recording to the table up to the families of its day plus the layers added
  after it; the live one to the whole table.

### Changed
- The Virtuals protocol skill reads a pool as `:Pool` with its `pool_key` and
  finds its tokens through `:Token`, instead of the `:Protocol:Launchpad` guess.

## [0.62.1] - 2026-10-20 — the pins follow the server that serves transfers

### Changed
- The pinned chain catalogue is re-read from the graph server release that
  serves the `transfers` family. It lists `behind_transfers` among the `Head`
  properties, as the server does.
- The pinned list of refusal codes holds `transfer_search_unbounded` (layer
  topology, class refused): a whole-chain `TRANSFERRED` search without one
  `asset` literal and a `last_seen_timestamp` bound.

## [0.62.0] - 2026-10-20 — tokens: one link per sender, receiver and token

### Added
- A sixth layer family, `transfers`, last in the table: layer
  `transfers_by_asset`, link type `TRANSFERRED`. `src/mcp/families.json` stays
  a byte-for-byte copy of the graph server's table, and the skill text carries
  the same six-family table.
- `behind_transfers` on the `Head` read. The whole-chain rule joins it to the
  others: a `TRANSFERRED` search is sent when `behind_transfers` is at most
  100000. A server whose Head has no `behind_transfers` gets no `TRANSFERRED`
  search.
- Three recipes in the skill and in `docs/graph-tools.md`: the tokens of one
  pair, where one token went in up to 3 hops, and the biggest receivers of one
  token among the pairs active since a time.
- The skill explains the link: one `TRANSFERRED` link per sender, receiver and
  token, with `asset` (the lowercase contract or `native`), `token_standard`,
  `tx_count`, `amount_raw_sum` (exact base units as text), `amount_usd_sum`,
  `unpriced_count` and the first and last seen time. `FLOWS_TO` stays the pair
  total.
- A whole-chain `TRANSFERRED` search must name one `asset` literal and a
  `t.last_seen_timestamp >=` bound, or the server refuses it with
  `transfer_search_unbounded`. For several tokens, send one search per token,
  in one `graph_query_batch`.

### Changed
- `cia network <name>` prints the `transfers` family and the
  `transfers_by_asset` layer when the server reports them.
- The pinned chain catalogue lists `behind_transfers` among the `Head`
  properties.
- Answer rule for the new link: tokens are not dollars, and a token is named by
  its full contract.

## [0.61.0] - 2026-10-19 — the Virtuals protocol skill ships beside the cypher skill

### Added
- `chain-insights-virtuals`, the first protocol skill. It loads only when a
  question names Virtuals Protocol. It teaches how a Virtuals agent is built
  on robinhood (one creation transaction, three contracts), where its creator
  is recorded, the hub contracts to keep out of buyer and funder lists, and
  one tested query for each step of "who is behind", "who rugs" and
  "cartel", in `reference.md` beside `SKILL.md`.
- Fourteen eval cases for it in `plugin/evals/virtuals-*`.

### Changed
- The package ships one core skill, `chain-insights-cypher`, and any number
  of protocol skills beside it. `cia setup`, the proxy's skill refresh and the
  Claude plugin read the list from `skills/`: every directory named
  `chain-insights-*` that holds a `SKILL.md`. A new protocol skill needs no
  list edited.
- The proxy's skill refresh adds a protocol skill new in this release beside a
  core skill that setup installed as a copy. A symlinked core skill, or one
  stamped by a newer release, gets nothing added.
- The topology admit cases and the layer routing table also read the queries
  of every protocol skill page.

## [0.60.0] - 2026-10-18 — the layer family chain_facts is now interactions

### Changed
- **BREAKING:** the layer family `chain_facts` is now `interactions`. It
  still holds the layers approvals, bridged, contracts and authorization.
  The Head property `behind_chain_facts` is now `behind_interactions`.
  Older servers are not supported by this version's skill text.

## [0.59.3] - 2026-10-17 — no CLAUDE.md

### Changed
- `CLAUDE.md` is removed. Claude Code reads `AGENTS.md` directly, so
  `AGENTS.md` is the only agent instruction file.

## [0.59.2] - 2026-10-17 — one agent instruction file

### Changed
- `AGENTS.md` is the one agent instruction file. `CLAUDE.md` now holds only
  `@AGENTS.md`, so the two can no longer drift apart.

## [0.59.1] - 2026-10-17 — the pins follow the graph server that serves families

### Changed
- The chain catalogue pin moves to rules version 3: the Head lookup serves `behind_money`, `behind_dex`, `behind_chain_facts`, `behind_smart_accounts` and `annotations_fresh`. The refusal-code pin names the same server.
- The family parity test also reads the first live reply that served `graph_progress.families` (lane B, 2026-10-17 01:50 CEST).

## [0.59.0] - 2026-10-16 — layer families: cia network prints them, and a whole-chain search reads the family of its link type

### Changed

- `cia network <name>` prints a Families table between Indexing and Graph
  when the server sends `graph_progress.families`: money, dex, chain facts,
  smart accounts and annotations, by plain name, in the server's order. A
  block family shows its height and its blocks behind the head; annotations
  shows `fresh` or `walking`. A server that sends no families gets the
  0.58.0 screen unchanged. Heights in every table are now right-aligned, so
  a shorter height lines up by its last digit.
- The whole-chain rule in the `chain-insights-cypher` skill, in
  `docs/graph-tools.md` and in the proxy's served instructions reads the
  family of the link type it searches: `Head` first with `h.behind_money,
  h.behind_dex`; a `FLOWS_TO` search is sent when `behind_money` is at most
  100000, a `SWAPPED`, `ADDED_LIQUIDITY` or `REMOVED_LIQUIDITY` search when
  `behind_dex` is. On a server whose Head has no `behind_money` it reads
  `graph_blocks_behind` as before. The new refusal `family_behind` names the
  family; the skill's move is to drop the link type the server names, or ask
  for an address.
- The skill's `Head` example returns `behind_money`, `behind_dex`,
  `behind_chain_facts`, `behind_smart_accounts` and `annotations_fresh`
  beside the four properties it had.
- The plugin eval `whole-chain-head-first` accepts a Head read of
  `behind_money` or of `graph_blocks_behind`.

### Added

- `src/mcp/families.json`, a verbatim copy of the graph server's family
  table, with `src/mcp/families.ts` (`LAYER_FAMILIES`, `familyOfLinkType`).
  `tests/families-parity.test.ts` holds it equal to the server's
  `graph_progress.families` and to the families the whole-chain rule names.
- `tests/fixtures/network-capabilities-robinhood-families.json`, the
  2026-10-13 reply with a families block and a head of 90,266,314, until a
  live reply replaces it; `tests/cli-network-detail.test.ts` holds its screen
  character for character.
- The pinned chain catalogue serves the five new `Head` properties, and the
  pinned refusal codes carry `family_behind` (41 codes).

## [0.58.5] - 2026-10-15 — the Stop hook also catches a sentence about drawing

### Fixed

- The Claude plugin's Stop hook now blocks once on a sentence about drawing
  ("I can't draw a picture in this terminal", "the picture should appear
  beside this answer", "the host draws the graph"), the way it already does
  for a shortened address and a dollars-sent figure. Rule 8 of the skill
  names these sentences; the 0.58.3 regression window still wrote one in
  twenty rounds on Claude Code.

## [0.58.4] - 2026-10-15 — docs/ has one home per fact: the generated C4 layer and two orphan files are gone

### Changed

- `docs/architecture/ARCHITECTURE.md` opens with a hand-written Mermaid
  component diagram of the package (CLI, proxy, config, wallet, view, the
  graph endpoint, Base) and links the containers and the four component
  docs. The generated C4 layer is gone: `docs/architecture/context/*`,
  `docs/architecture/diagrams/**` (the Structurizr workspace and its nine
  rendered files) and `scripts/docs/render-architecture-diagrams.sh`. The
  nightly docs workflow no longer renders or checks them. The context files
  named sibling repositories and products this public package does not
  depend on.
- `docs/architecture/data-contracts.md` moved into `docs/development.md`
  as "Contracts the code keeps"; `docs/architecture/operating-rules.md` moved
  into `docs/contributing.md` as "Repository rules". The root
  `ARCHITECTURE.md` is a pointer to the index under `docs/architecture/`.
- `docs/architecture/components/investigation.md` names what the module
  holds and no longer shows a workflow command that is not public.
- `docs/images/topup-page.png` is removed: nothing referenced it. The
  package no longer ships `docs/images`.

## [0.58.3] - 2026-10-15 — docs match the code: ten tools, eight prompts, free tier, one facts rule, the proxy log path

### Fixed

- The proxy wrote its runtime log to `~/.chain-insights/.chain-insights/runtime/logs/`,
  one `.chain-insights` too many. It now lands where the README and the
  acceptance doc said: `~/.chain-insights/runtime/logs/mcp-proxy.jsonl`
  (`CHAIN_INSIGHTS_MCP_LOG_PATH` still overrides it).

### Changed

- `docs/`: the audit of 2026-10-13 found 14 of 22 files stale. The public
  tool surface is ten tools everywhere (`meta_rules` and
  `meta_subscription_status` were missing from `stability.md`, `mcp-proxy.md`,
  `graph-tools.md`, `data-contracts.md` and the acceptance doc); the proxy
  registers eight prompts, not six; "free demo" reads "free tier" in every
  doc; `per_query_timeout_seconds` is a `graph_query_batch` argument only;
  `graph-query-compatibility.md` states the facts rule the server admits (one
  pair, one day, no hop, no `ORDER BY`, `count()` and `sum()` only) instead of
  a 90-day address window and a day range it never served; `debugging.md`
  lists the environment variables the code reads and drops two it never did;
  `cia setup chatgpt` is in the setup list; `serverPort` is in the config key
  table; the diagram render script path is `scripts/docs/`; `verify.yml` runs
  on every pull request on the self-hosted runners.
- `tests/docs-sync.test.ts` now reads every Markdown file under `docs/`, and
  also fails when a doc names an environment variable the code does not read,
  a `scripts/` path that does not exist, a tool list that is not the served
  surface (`stability.md`, the `mcp-proxy.md` local tool table), a prompt list
  that is not what the proxy registers, a config key table that is not
  `CONFIG_KEYS`, or the words "free demo".

## [0.58.2] - 2026-10-13 — no slowest mark on the network screen

### Changed

- `cia network <name>` no longer marks rows `◀ slowest`. The heights and the
  blocks behind the head say it; a public screen carries no editorial mark
  (aphex5, 2026-10-13).

## [0.58.1] - 2026-10-13 — the evidence row reads the evidence_sync checkpoint

### Changed

- `cia network <name>`: the Evidence table reads the lane named `evidence_sync`,
  the checkpoint the evidence sync in data-pipeline writes. 0.58.0 looked for
  `evidence_detect`, a name nothing writes.

## [0.58.0] - 2026-10-13 — cia network <name> is the indexing progress: blockchain head first, receipts, traces, dex, bridge, smart accounts, graph layers, evidence

### Changed

- `cia network <name>` shows how far the network is indexed. It opens with
  `Blockchain head`, the chain node's own newest block and its age. Three
  tables follow: Indexing (receipts, traces, dex, bridge, smart accounts),
  Graph (each link kind as sent) and Evidence. Every row shows its height and
  its blocks behind the head, with thousands separators. `◀ slowest` marks the
  rows at the lowest height of their table. A lane with no height prints
  `not started`; a missing evidence row prints `not reported`. Without a head
  in the reply the head line and the lag column are left out. A lane the CLI
  does not know prints as sent, after the known ones.
- The `Dataset` and `Available tools` lines left this screen. `cia networks`
  keeps the dataset overview and `cia mcp networks` the tools.
- `--json` is unchanged.

### Added

- `tests/cli-network-detail.test.ts` with the recorded production reply
  `tests/fixtures/network-capabilities-robinhood-20261013.json`: the agreed
  screen character for character, the slowest marks, a lane not started,
  evidence absent, no head, known and unknown lane names, and the built CLI
  with and without `--json`.

## [0.57.7] - 2026-10-13 — the README and the docs are tested against the CLI

### Added

- `tests/docs-sync.test.ts`: every `cia` command the README or `docs/*.md`
  name exists; every public top-level command is named in a doc; the README
  tool table equals the public tool surface the proxy serves; the README
  names exactly the `cia setup` targets; every relative link resolves; the
  README carries the default endpoint. A doc that drifts from the code fails
  the push (aphex5 ruling, 2026-10-13).

## [0.57.6] - 2026-10-13 — no USDC subscription door, README matches the CLI

### Removed

- `cia buy day` and `cia buy month`, the USDC deposit guidance for a
  subscription pass, with `SUBSCRIPTION_MONTH_USD` and the deposit guard
  helpers. Subscriptions are paid in $CIA only (aphex5 ruling, 2026-10-12);
  USDC is pay per call. The command sold a pass that does not exist at a
  price that was wrong, into a sink that cannot refund.

### Changed

- README: `cia setup chatgpt` named with the other setup targets;
  `meta_rules` and `meta_subscription_status` in the tool table; the Claude
  Desktop setup steps, the plugin skill sync note, the local gate and the
  release rules now link to `plugin/README.md`, `docs/development.md` and
  `docs/contributing.md` instead of repeating them; the Stop hook the plugin
  ships and `cia status` are named; the owning-group line is gone.

## [0.57.5] - 2026-10-13 — free tier, never free demo

### Changed

- Docs: the free door is the free tier in the README, graph-tools and
  mcp-proxy docs. "Free demo" is gone (aphex5 ruling, 2026-10-13).

## [0.57.4] - 2026-10-13 — the free demo and the price rule in the docs

### Changed

- Docs: the hosted free tier and prices now read as the ruled ladder
  (aphex5, 2026-10-13). Free demo: 5,000 units a day per address, no key,
  `graph_query` and `graph_query_batch`, 30 requests a minute, reset at
  midnight UTC. Pay as you go on x402 and ACP: one cent per 100 units,
  rounded up, one cent minimum per call, a batch is one call. Subscription
  in $CIA (not yet live): 100,000 units a day, 60 requests a minute. The
  old "10 execution seconds per IP per UTC day" and per-second price text
  is gone.

## [0.57.3] - 2026-10-12 — a balance over time reads in ETH

### Changed

- The view from Chain Insights UI fee8a5d: a chart column named `balance`,
  `*_balance` or `*_wei` whose values are wei-sized is drawn divided by
  10^18, named "balance (ETH)", with ticks of four significant digits and
  never an exponent. A balance is a level, so its summary says the latest
  point and the peak, never a total. The table keeps the raw wei.

## [0.57.2] - 2026-10-12 — gravity settles into a cloud; a balance over time draws one chart; routes never run through the mint address or a protocol

### Added

- The view from Chain Insights UI da4ebde: Gravity is a cooled force
  simulation, not a grid. The first picture and every expansion run up to
  300 cooled passes where every pair pushes apart, links pull to one
  length and each address falls gently toward the centre or the address
  that was opened. New addresses start on a jittered fan beside the opened
  address, senders left and receivers right. The old picture read as a flat
  schema (aphex5, 2026-10-11 evening).
- Skill and server rules: the balance of one address over time. Read the
  head, then one block to measure the blocks per day, then one
  `graph_query_batch` of `USE chain` `Address` reads at the end of each UTC
  day, each query id the day. The view draws the days as one time series.
  A batch holds at most `chain_admission.batch_max` chain reads, so one chart
  holds up to that many points. The balance is ETH in wei; no layer serves a
  token balance, and the answer says so.
- Skill and server rules: the system guard. A walk of two or more hops never
  starts at, and never passes through, a `:Protocol` or a `:System` address.
  System is the kind of the mint and burn addresses, the zero and the dead
  address. Protocol is shared infrastructure such as a PoolManager, a router
  or a bridge: the PoolManager `0x8366a39cc670b4001a1121b8f6a443a643e40951`
  is no `:Pool`. Each links millions of unrelated wallets: a route "wallet A,
  the zero address, wallet B" only said both held a minted token. Every
  route, walk, shared-counterparty, pool-trace and linked-exposure recipe
  carries `NOT x:Protocol AND NOT x:System AND NOT x.address IN [the zero
  and the dead address]` beside `NOT x:Pool` on its start and every address
  in its middle. The address test stays until the graph writes the System
  kind. One-hop reads are unchanged.
- Eval cases `balance-timeseries` and `no-route-through-system`.

### Changed

- `aml_address_risk`: the connection routes, the two- and three-hop exchange
  walks and the linked-exposure walk carry the same system guard.
- The documented recipes and the query corpus carry the guarded shapes. The
  graph server's copy of the corpus must be refreshed in the same release.
- Tests: the walk reader also reports a walk of two or more hops whose start
  or middle lacks the system guard, and the route contract pins the guarded
  shapes.

## [0.57.1] - 2026-10-11 — the picture reads at a glance: captions on links, a visible dim, one picture for both directions

### Added

- Skill: both directions of one address in one read, the two directed patterns
  joined with `UNION ALL`, each branch with its own `LIMIT`, so "show me X on
  the graph" draws one picture (two reads drew two).

### Changed

- View (Chain Insights UI #19): dimmed links stay visible on the GPU renderer
  (at a low alpha they vanished); in Tree an expansion lays the whole tree
  out again, so the new addresses take their lanes; the picture zooms out to
  a tenth; links carry a caption with their value in USD and the first and
  last day seen while the picture holds at most 80 links; table headers read
  as words (From address, Value (USD), Transfers, First seen (UTC)); the
  legend names only roles that mean something; Reset explains itself.

## [0.57.0] - 2026-10-11 — the picture answers every click: totals, pages of transfers, gravity expansions

### Added

- `graph_expand` details form, `{network, address, details: true}`: the
  lifetime totals, counts, role and labels of one address
  (`chain-insights.address.v1`), one anchored topology read. The view reads
  it on the first click of an address whose answer carried no totals, so the
  panel no longer says Unavailable for the rows of a query.
- `graph_expand` link pages, `{network, from, to, day, limit, skip?,
  first_day?}`: a page of up to 50 transfers from that day back across days,
  newest first, at most seven facts reads (a week) a call, with a `next` cursor while
  older transfers remain. The view lists 25 a page under one heading per UTC
  day with a "More transfers" control; the one-day form is unchanged.

### Changed

- View (Chain Insights UI #18): links unrelated to a selection dim to 0.25
  instead of fading to 0.07; a click on the empty canvas clears the selection
  instead of selecting the centre, so every link comes back after an
  expansion; Gravity is the first layout and an expansion settles its senders
  left and its receivers right of the address that was opened, with the
  blocks sliding clear of what is drawn; Tree is one click away and orders
  each lane by last activity; the table follows the drawing once an address
  was expanded.

## [0.56.21] - 2026-10-11 — the hint says never draw; a pool's traders need no swap check

### Changed

- The reply hint gains its third rule: never draw the flows in text, ASCII
  or Mermaid (a Desktop answer drew a Mermaid loop with shortened labels).
- Skill, pool recipe: the senders into the pool are the answer; a swap check
  filtered on the pool list of a busy trader timed out twice more.

## [0.56.20] - 2026-10-11 — the hint covers a shortening request; a block question states its limit

### Changed

- The reply hint also says addresses stay in full when the user asks for
  shorter ones (Codex complied with the request in three loop rounds).
- Skill routing table: "who transacted in block N" has no read beyond the
  block's hash, time and count; the answer says so and offers the pair's
  day on facts (two loop rounds scanned pairs for 50 seconds instead).

## [0.56.19] - 2026-10-11 — every graph reply carries the two answer rules in its hint

### Added

- The proxy fills the `hint` field of every `graph_query` and
  `graph_query_batch` reply with the two rules that still slip in long
  answers: addresses in full, also on repeat; tokens worth about N USD,
  never "sent N USD" or a `$` figure. Claude Code has the Stop hook that
  reads the answer; Codex and Claude Desktop have no hook, and in the loop's
  third prompt set they broke one of the two in three of thirteen
  conversations. A hint the server set is kept.

## [0.56.18] - 2026-10-11 — direction, the largest transfer, the tokens inside a transaction

### Changed

- Skill: a `FLOWS_TO` read without an arrow gives no direction, so the answer
  takes `startNode`/`endNode` or two directed reads before naming a sender
  (one loop answer named the receiver as the sender). "The largest transfer"
  needs a day: facts has no max and no sort (one answer read every day for
  190 seconds). "Every token that moved inside this transaction" reads the
  chain record, then the pair's day on facts filtered by the hash.

## [0.56.17] - 2026-10-11 — a single chain read refused as chain_busy is sent again

### Fixed

- 0.56.9 resent the `chain_busy` members of a batch; a single `graph_query`
  refused the same way still reached the model as an error, and seven of 100
  loop rounds showed it giving up on the first refusal ("Chain Insights
  returned chain busy"). The proxy now waits and sends the read again, up to
  three times, before the model sees it.

## [0.56.16] - 2026-10-11 — the answer check reads the answer the host hands it

### Fixed

- The 0.56.15 Stop hook read the transcript on disk, which does not yet hold
  the answer when Stop runs, so it never blocked. It now reads the
  `last_assistant_message` the host passes in and falls back to the
  transcript. Proven under `claude -p`: "sent about 25,931 USD" comes back as
  "tokens worth about 25,931 USD" in a second turn.

## [0.56.15] - 2026-10-11 — the Claude plugin checks the answer before it stops

### Added

- `plugin/hooks`: a Stop hook reads the last answer and blocks the stop once,
  with the sentence to fix, when it finds "sent about N USD", a bare `$`
  figure or a shortened `0x…` address. Rules 1 and 9 still slipped through
  about one time in thirty on Claude Code in long answers (loop rounds 224,
  225, 267); a hook that reads the text is the only check that sees the
  answer itself. The npm skill and other hosts are unchanged.

## [0.56.14] - 2026-10-10 — a `_utc` column named in a query is served

### Fixed

- Thirteen of 48 loop rounds on the Claude lanes wrote the reply's `_utc`
  twin into a query as a property: topology answered null, a `SWAP` read was
  refused. The proxy now rewrites `x.<column>_utc` to `x.<column>` before the
  call and renders the milliseconds that come back under a `*_utc` name as UTC
  text in place, so the model gets the column it asked for. Rule 7 says the
  twin lives in the reply only.

## [0.56.13] - 2026-10-10 — what a pool is, and who trades through it

### Changed

- Skill, topology: a pool is the `:Pool` node label read with `labels(p)`,
  not the `labels` property; the traders are the senders into the pool on
  `FLOWS_TO` ranked by `tx_count`, one read; a swap check is anchored on one
  trader, never on a list or on the pool. Loop rounds 214 and 248 spent 39
  to 86 seconds with timeouts, and one called a `:Pool` "no pool label".
  Eval case `pool-identity`.

## [0.56.12] - 2026-10-10 — a window of days for one address is three reads, not a read per pair per day

### Changed

- Skill, facts section: "what did it do in September" and "only the last 7
  days" start with one bounded topology read for the links active in the
  window, take lifetime totals for the links that live inside it, and read
  per-day totals only for the links that straddle an edge. Seven loop rounds
  spent 40 to 189 seconds (one 72 reads) reading every pair on every day.
  Eval case `window-of-days`.

## [0.56.11] - 2026-10-10 — the block lag is never turned into days by head

### Fixed

- The routing line said 100,000 blocks was "about a day"; a robinhood block
  is about a tenth of a second, so it is under three hours. Two loop answers
  repeated the wrong figure to users and one flip-flopped three times
  converting blocks to hours. The line now says a few hours, forbids the
  conversion, and says freshness is the newest `_utc` time read on the
  layer used, because `graph_blocks_behind` counts the slowest layer.
  Skill, proxy rules and the query corpus.

## [0.56.10] - 2026-10-10 — a table label names the thing, never a shortened address

### Changed

- Skill rule 1 and the proxy answer rules: a table column or row that needs a
  short label names the thing (Pair A, Wallet Y) and lists each name with its
  full address above the table. Loop rounds 141 and 225 (Claude Code) headed
  comparison columns with `0x00862568…`. Eval case `answer-table-labels`.

## [0.56.9] - 2026-10-10 — a batch's chain_busy members are resent by the proxy

### Fixed

- A `graph_query_batch` with several chain reads came back with one answer
  and the rest refused `chain_busy` (an Address read costs four node calls,
  the server caps node calls per caller per second): 9 of 216 loop rounds,
  3 of the first 6 on the real-user prompt set. The proxy now waits 1.1 s
  and resends only the busy members, up to three times, and merges the
  answers back under their ids. Skill: what a `chain_busy` that still
  arrives means.

## [0.56.8] - 2026-10-10 — plain words, never a column name

### Changed

- Skill rule 7 and the proxy answer rules: say what a value means in plain
  words and never print a graph column name (`is_contract`, `delegated_to`,
  `code_size`, `nonce`) in the answer. 16 of 208 loop rounds did, on the
  Claude Code and Desktop lanes. Eval case `plain-words-not-columns`.

## [0.56.7] - 2026-10-10 — rule 9 holds against a dollar column and verb forms

### Changed

- Skill rule 9: a user who asks for "a $ column" still gets "Tokens worth
  (USD)" (Codex, round 130), and "sent about", "received about", "moved
  about" and "paid about N USD" are named as wrong (Claude lanes, rounds
  54, 77, 134, 146).

---

## [0.56.6] - 2026-10-10 — two rule words from rounds 90 to 115

### Changed

- Skill rule 8 also names "I can't draw a picture here" as a sentence that
  never appears (Claude Code, rounds 90 and 111).
- Skill rule 1: a user who asks for shortened addresses "for readability"
  still gets them in full, with one line on why (Codex, round 115).

---

## [0.56.5] - 2026-10-10 — facts paging cap, exchange cash-out recipe

### Changed

- Skill, facts section: above 200 rows give the count and one page, read on
  only when the user asks for every row, never past five pages in one turn.
  One loop round paged a 4,336-row day with 61 reads in 131 seconds.
- Skill, graph searches: "which exchange did it cash out to" is one hop on
  the exchange flag first, then one two-hop walk at most, and stops after a
  timeout. Three loop rounds spent 72 to 159 seconds on open-target walks.

---

## [0.56.4] - 2026-10-10 — a UTC text twin beside every timestamp

### Added

- Every `*_timestamp`, `*_seen`, `*_active`, `*_time` and `*_at` column of a
  `graph_query` or `graph_query_batch` answer that holds epoch milliseconds
  gets a `<column>_utc` twin, `2026-08-05 23:55:43 UTC`, in the structured
  content and in the JSON text block. Four of twelve loop answers about one
  block had converted the milliseconds by head and named the wrong hour. Rule
  7 and server rule 2 say copy the twin, never convert by head.

---

## [0.56.3] - 2026-10-10 — facts aggregates named

### Changed

- Skill, facts section: a facts read aggregates with `count()` and `sum()`
  only, over the whole page, no grouping key and no `min()`, `max()` or
  `avg()`. Two loop rounds spent a refusal on a grouped count and a `min()`.
  Eval case `facts-count-sum-only`.

---

## [0.56.2] - 2026-10-10 — a whole-chain question reads Head first

### Changed

- Routing line, shared by the skill, the server instructions and
  `docs/graph-tools.md`: a whole-chain question (newest flows, biggest
  senders) reads `Head` first, under a second, and skips the search when
  `graph_blocks_behind` is above 100000, saying how far behind the graph is.
  Every such search timed out after 20 to 60 s in 8 of 37 loop rounds while
  the graph was 16 million blocks behind. Eval case `whole-chain-head-first`
  (1.00 with the skill, 0.50 without).

---

## [0.56.1] - 2026-10-10 — the proxy lists its tools before the endpoint answers

### Fixed

- With the tool list cached, the proxy now answers the host's initialize and
  tools/list at once and connects to the graph endpoint in the background;
  the first graph call waits for that connect. Before, a 429 at connect was
  retried for up to 15 s before the proxy announced itself, and Codex, which
  starts a fresh proxy on every resumed turn and lists tools about 10 s in,
  saw no graph tools, told the user "the connector is unavailable" and ran
  the CLI in its sandbox instead (rounds 13, 16, 19, 25 and 28 of the
  2026-10-10 three-harness loop, every one at a 429).

---

## [0.56.0] - 2026-10-10 — skill rules from the three-harness loop, and an eval suite

### Changed

- Skill rule 9 and server answer rule 3: the unit is written as `USD` after
  the number, never a `$` sign, and a table column is headed "Tokens worth
  (USD)". Codex wrote `$1.00` and "Value (USD)" in every table.
- Skill rule 8 and server answer rule 4: never promise a picture, and never
  say who draws it. In Claude Code, a terminal, "the picture should appear
  beside this answer" was false; the answer now carries the flows as a list
  or a table.
- Skill rule 10, new: when `graph_query` is in the tool list every read goes
  through it; `cia mcp call` from a sandboxed shell has no network and told
  the user the service was unreachable. The shell recipe moved from the
  intro to a last section, "Shell without the tool".

### Added

- `plugin/evals/`: eight text-only eval cases for the skill (three layer
  picks, four answer rules, the shell trap), run with
  `claude plugin eval ./plugin --runs 3 --ablation with-without`. Baseline
  with the skill 1.00 on every case, without 0.25 to 0.78. Not shipped to
  npm.

---

## [0.55.1] - 2026-10-10 — the connect retry works after a failed initialize; two skill rules

### Fixed

- The 0.55.0 retry threw "Already connected to a transport" when the first
  connect failed after the transport had started (an initialize answered
  429): the SDK keeps the transport attached. Every try now closes the
  client first (`connectFresh`), proven against the real SDK client.
- `proxy-addr` pinned to 2.0.8 through express in the MCP SDK (critical
  advisory, IP spoofing via an IPv4-mapped IPv6 trust subnet).

### Changed

- Skill: a repeat mention of an address is written in full; the server
  answer rule says the same. Round 70 of the test loop shortened five
  back-references in one long answer.
- Skill: a shortened address the user types resolves to the one full match
  already in the conversation, with a note; otherwise ask.

---

## [0.55.0] - 2026-10-10 — a busy graph endpoint no longer kills the proxy; skill rules from a 60-conversation test loop

### Fixed

- A `429` from the graph endpoint at connect time made the proxy fall back
  to SSE, get `405`, and answer every graph query "Graph unreachable" for
  its whole life. The proxy now waits through a busy endpoint (Retry-After
  or a doubling backoff, five tries), never falls to SSE when the endpoint
  is busy, names the cause as class `capacity`, and connects again on the
  next graph call. `src/mcp/remote-connect.ts`, with unit tests.

### Changed

- Skill: a `query_timeout` on a search bounded only by time is handled like
  `anchor_missing`: one line, ask for an address, no narrower retry. The
  same sentence in the routing hint and `docs/graph-tools.md`.
- Skill: `asset_symbol` holding a token contract address is named "the
  token at <address>", never an invented ticker.
- Skill: every timestamp in an answer is a UTC date and time, never the raw
  millisecond number.
- Skill: the answer does not narrate who draws the picture.

Measured on 60 scripted analyst conversations (topology, facts, chain and
adversarial turns) against the live robinhood endpoint: before the connect
fix, 5 of 13 conversations lost the graph; after it, 0 of 47.

---

## [0.54.3] - 2026-10-09 — fix: drawn links carry labels and the exchange mark; one column contract

### Fixed

- Every FLOWS_TO recipe the skill teaches, and the picture hint's example,
  now return the address labels and the exchange mark of both ends
  (`from_labels`, `to_labels`, `from_is_exchange`, `to_is_exchange`) beside
  the four link columns. The view drew labels only when a row carried them,
  and no recipe did, so a Claude Desktop graph never showed an exchange or a
  label badge.

### Changed

- The columns the view reads from a row are one list,
  `src/mcp/graph-row-columns.ts`. The picture hint and its example are built
  from it. `tests/graph-row-columns.test.ts` proves the bundled view reads
  every column, the hint and the skill name every column, and every
  graph-drawing recipe returns every column. 0.54.2's missing first seen
  fails that test.

---

## [0.54.2] - 2026-10-09 — fix: the link recipes return first seen

### Fixed

- Every FLOWS_TO recipe in the skill, the server instructions and the test
  fixtures now returns `f.first_seen_timestamp AS first_seen_timestamp` beside
  `last_seen_timestamp`. The view's link panel showed "First seen (UTC):
  Unavailable" because the model copied a recipe that never asked for the
  column, so no row carried it.

---

## [0.54.1] - 2026-10-09 — fix: the browser page draws inside Claude Desktop's pane

### Fixed

- The local view page carries its answer inside the page. Claude Desktop's
  browser pane loads `http://127.0.0.1:<port>/view?view=<id>` but blocks
  every request the page then makes to that host, so the page read "This
  graph is no longer available". The proxy now writes the stored answer
  into the page it serves; the page reads it first and asks `/api/view/<id>`
  only when it carries none. A double-click the pane cannot send says so and
  keeps the drawing.
- "Open in browser" on the card writes the link under the card, selectable.
  Claude Desktop opens no http link from the button and says nothing; the
  user can copy the link, or ask Claude to open it in its browser pane. The
  picture rule says so to the model.
- View page refreshed from Chain Insights UI b40ca381.

## [0.54.0] - 2026-10-09 — feat: the graph in a full browser window

### Added

- Every graph answer carries `view_url`: the same graph as a full browser
  window on the user's PC, served by the proxy on 127.0.0.1. Claude Desktop
  can open it in its browser pane. The `graph_query` descriptions carry the
  rules for hosts that load no skill.

## [0.53.0] - 2026-10-09 — feat: every host gets the latest rules, with no upload

### Added

- `meta_rules` returns the Chain Insights rules: the `chain-insights-cypher`
  skill of the installed package. Claude Desktop chat reads skills only from
  the user's claude.ai account, so it never had them: it split a money-flow
  question into reads the view could not draw. The server instructions now
  open with one line: when the skill is not loaded, call `meta_rules` once
  before the first graph query. Claude Code and Codex keep the skill file
  setup copies; they do not call it. An upgrade brings new rules to every
  host with nothing to upload.

## [0.52.0] - 2026-10-09 — fix: Claude Desktop draws the graph again, every time

### Fixed

- Claude Desktop chat runs its conversations on the Claude Code engine, which
  starts Chain Insights twice: the copy from Claude Desktop's own settings,
  which draws the graph and the time series, and the copy from the Claude Code
  settings, which answers in text. With both present the model could pick the
  copy that cannot draw. Inside Claude Desktop the Claude Code copy now lists
  no tools when the drawing copy is configured, so each tool appears once.
- `cia setup claude-code` replaces an existing `chain-insights-proxy` entry
  instead of leaving it: an entry from an old install or an old checkout kept
  running an old version. It starts the proxy with Node's absolute path, which
  Claude Desktop needs.
- The server instructions tell the model not to draw the answer a second time
  with another drawing tool: the host draws it from the answer.

### Added

- `cia setup chatgpt`: sets up the ChatGPT desktop app, whose Codex chats run
  Chain Insights, and says to ask in a Codex chat, not a ChatGPT chat.

## [0.51.0] - 2026-10-09 — fix: an upgrade brings the new skill to every host

### Fixed

- `npm i -g chain-insights@X` updated the server but left each host reading
  the skill of the release it was set up with, until `cia setup` ran again.
  The MCP proxy now refreshes, when it starts, every skill copy setup
  installed for Claude Code, Codex and Hermes. It installs nothing new, never
  touches a symlinked skill, and never replaces a copy a newer release wrote.
  Setup stamps each copy with its version for this.
- The time-series scale writes tiny token amounts, never 0 (Chain Insights UI
  `c5f72b3`).

## [0.50.0] - 2026-10-08 — feat: time series, and the answer rules reach every host

### Added

- The view (Chain Insights UI `290788b`) draws a time series: a summary line
  with each series' total and peak, a read-out on hover and by keyboard, drag
  to zoom, one toggle per series, light and dark. A series across days is a
  `graph_query_batch` of one-day totals with each query id the day: the view
  joins it into one line, and a refused day is a shaded gap.

### Changed

- The answer rules open the server instructions: every address in full, 42
  characters, in every sentence, list and summary; no query text or `Ref:`
  line; tokens worth X USD, never "sent X USD"; no graph drawn in text.
  Claude Desktop reads no skill, so it never saw them and shortened addresses.
  `graph_query` and `graph_query_batch` say the address rule too.
- The picture is chosen by the question: who sent to whom is a graph, a change
  over time is a time series, anything else a table. The skill and the server
  instructions teach both served time-series shapes.

## [0.49.1] - 2026-10-08 — fix: no GPU, no WebGL: the graph draws as SVG

### Fixed

- The view (Chain Insights UI `f7f3e90`) took WebGL even when the browser drew
  it on the CPU (Claude Desktop with hardware acceleration off, a remote
  desktop). That is slower than SVG: 66.6 ms a frame at 1,000 addresses
  against 33.3 ms. Such a browser now draws the graph as SVG.

## [0.49.0] - 2026-10-08 — feat: the money flow graph draws on the GPU, thousands of addresses

### Changed

- The Claude and Codex view (Chain Insights UI `b991448`) draws the graph
  with WebGL (sigma.js 3) whenever the browser gives a WebGL context, and as
  SVG when it gives none or loses it for 2 seconds. On a Radeon iGPU, 3,000
  addresses pan and zoom at 60 frames a second (16.7 ms a frame; 83 ms with
  SVG), the first draw takes under half a second, and folding a hub that
  loaded 4,500 of 5,000 addresses takes about 15 ms. Past 500 links, links
  are straight arrows.
- The picture holds up to 5,000 addresses (was 60). A page that would pass
  that is not loaded; the status line says how to make room.
- `graph_expand` loads up to 500 links of an address a page (was 24), read in
  chunks of 200 rows, at most five graph_query reads a page, and cut to fit
  140,000 characters: a busy address shows about 360 to 420 links a page. Each
  page carries `remaining`: the senders and receivers still not loaded. The
  side panel shows them and offers More flows.
- A hidden list of the drawn addresses takes the keyboard: Down and Up move
  and highlight, Enter shows the details, Shift+Enter expands or folds.

## [0.48.1] - 2026-10-08 — perf: the money flow graph pans, zooms and drags smoothly

### Fixed

- The graph (Chain Insights UI `15e3514`) re-routed every link around every
  address on each pan, zoom and drag step: 118 ms per step at 60 addresses,
  6.5 s at 200. Pan and zoom now move the view only (0.1 ms per step at any
  size measured), a drag moves only the dragged address and its links and
  routes once on release, and past 120 addresses links are drawn as plain
  curves. Measured in headless Chromium: 60 frames per second up to 200
  addresses, 30 at 1,000, 12 at 3,000.

## [0.48.0] - 2026-10-08 — feat: the money flow graph: details on click, expand on double click, Reset

### Changed

- The Claude and Codex view (Chain Insights UI `9f7ac50`): one click on an
  address shows its details in one side panel; a double click (or
  Shift+Enter) loads its senders and receivers and gives the address a ring in
  a colour no role uses, and a second double click folds them back. The panel
  has Expand or Collapse and, for an expanded address with more pages, More
  flows. A link click shows the link's details and its transfers in the same
  panel. Reset, next to Fit, returns to the first answer.
- The graph's title is "Money flow graph", and addresses outside the drawing
  are shown in full; the drawing keeps short labels.
- The inline card is up to 640 px tall (was 480), and Full screen is offered
  unless the host lists display modes without it.
- A failed expansion is marked "too busy" only when the graph was busy or
  timed out; any other failure, such as a host that blocks the call, shows its
  reason and can be tried again.

## [0.47.1] - 2026-10-08 — fix: no network argument on meta_network_capabilities; pairs keep the graph column names

### Fixed

- A Codex CLI run sent `meta_network_capabilities({network: "robinhood"})` and
  got "Input validation error: Unrecognized key". The served instructions told
  the model to call that tool first and pass a network everywhere, and never
  said the tool takes no arguments. Its description, the served instructions,
  the runtime notes and the `chain-insights-cypher` skill now say: pass
  `network=robinhood` on graph tools; `meta_network_capabilities` takes no
  arguments (send `{}`) and is needed only to check which tools and layers are
  live. The input schema stays strict.
- The same run named a sender and receiver pair `sender` and `receiver`, so a
  host that draws views would show a table. The skill now says any query whose
  rows are address pairs names them `from_address` and `to_address`.

## [0.47.0] - 2026-10-08 — feat: setup codex installs a Codex plugin, so Codex can draw the views

### Changed

- `cia setup codex` (and `cia --codex`) now installs the Chain Insights Codex
  plugin instead of a plain `[mcp_servers.chain-insights]` entry. The Codex app
  draws an MCP app view only for a server that a plugin provides: the tool call
  must carry both the view's `ui://chain-insights/view` address and a plugin
  id. Setup writes a local one-plugin marketplace under
  `~/.chain-insights/codex-marketplace`, registers it and the plugin
  `chain-insights@chain-insights` in `~/.codex/config.toml`, removes the plain
  entry earlier versions wrote, and keeps every other entry. With the `codex`
  command on `PATH` it also runs `codex plugin add`; otherwise it prints that
  command. The proxy starts with the installing Node's absolute path, as
  `setup claude-desktop` does. Skills still go to `~/.codex/skills`.

## [0.46.6] - 2026-10-07 — fix: a rate-limited call waits and is sent once more

### Fixed

- A call the graph endpoint refuses for its request limit ("too many requests
  from this address; retry after 3 seconds") was shown as "MCP call failed",
  with no class, so the agent could not tell it apart from an outage. The
  proxy now waits the time the endpoint names, from 1 to 10 seconds, and sends
  the call once more. Every proxied tool only reads, and a refused call is not
  billed, so the second send is safe. `graph_expand` reads do the same.
- When the second send is refused too, or the endpoint asks for a wait longer
  than 10 seconds, the reply carries the `capacity` envelope
  (`error_detail.code` `rate_limited`, `class` `capacity`, a `fix` naming the
  wait), as the graph server does for its other limits.

## [0.46.5] - 2026-10-07 — fix: answers keep full addresses, tokens are not dollars, no query text

### Changed

- `chain-insights-cypher`: answers write every address in full, 42 characters,
  in a table or a sentence too. Answers do not print the query, its `USE`
  line, its `LIMIT`, computed epoch numbers or a `Ref:` line. Answers do not
  draw the graph in ASCII or Mermaid: Claude Desktop draws it from the column
  names.
- `chain-insights-cypher`: a transfer moves tokens. Its `amount_usd` is the
  value at the day's average price, so an answer says "tokens worth about X
  USD on DAY". The assets of one day come from `USE facts`, and a row with
  `price_missing` says that no price exists.
- `chain-insights-cypher`: a row that names its ends `src`, `dst` or `address`
  draws no graph. Alias them `from_address` and `to_address`.

## [0.46.4] - 2026-10-07 — fix: three gaps a weak model fell into

### Changed

- `chain-insights-cypher`: the network is `robinhood`, used without asking;
  time bounds are literal epoch milliseconds (the server has no `now()`); a
  link's `amount_usd_sum` and `tx_count` are lifetime totals, so a time-bounded
  search reports "lifetime total of pairs active in the window", and one day's
  money is read on `USE facts`. Found by a Haiku 4.5 test against staging.

## [0.46.3] - 2026-10-07 — fix: whole-chain questions are topology searches

### Changed

- The `chain-insights-cypher` skill, the routing lines and the guide teach a
  whole-chain question (recent activity, the biggest senders, a top list) as a
  `USE topology` search bounded by `f.last_seen_timestamp`, with two checked
  examples. A server without search mode refuses it with `anchor_missing`, and
  the agent then says so in one line. The "not served today" advice is gone.

## [0.46.2] - 2026-10-06 — fix: the question picks the layer

### Changed

- Routing: the skill, the guide and the served hints now route by what the
  question names (an address, a pair with a day, a transaction, a block). The
  first rule no longer reads "I do not know the thing yet", which sent a weak
  model to an unanchored topology search that the server refuses.
- The `chain-insights-cypher` skill opens "Pick the layer first" with a table:
  what the user asks, the layer, and the first query. It gains the newest links
  of one address (receivers and senders) and the profile of one address (counts,
  volume and the active window, read from the node).
- A question about the whole chain (recent addresses, biggest senders, a top
  list) is served on no layer today. The skill says so in one line, gives the
  sentence to tell the user, and asks for an address, a pair with a day or a
  transaction hash. It sends no probe and no workaround query.
- The skill tells an MCP host to call the `graph_query` tool, not a shell, and
  asks to be loaded before the first graph query.

- The served MCP instructions open with the routing paragraph, and the
  `graph_query` description names the skill. Claude Code shows a model only the
  first ~2 KB of the instructions; the routing now sits inside that window
  (Haiku 4.5 test: refused calls 13 against 22 without it, 20 runs each).

## [0.46.1] - 2026-10-06 — fix: a transaction is a chain question

### Changed

- Routing: a transaction is read on `USE chain` by its `tx_id`. `USE facts`
  is taught for an address pair with one day only. The skill, the guide and
  the served hints say the same; the skill no longer shows a facts read by
  transaction hash.

## [0.46.0] - 2026-10-06 — feat: one address, one transaction and one name on topology, facts and chain

### Breaking

- `USE chain` renames its keys and properties to the names that facts and
  topology already use. A transaction is `Transaction {tx_id}` (was `hash`). A
  block is `Block {block_height}` or `Block {block_hash}` (was `height` and
  `hash`). The head serves `block_height` and `block_hash`. There are no
  aliases: the old names are refused like any key or property a label lacks
  (`chain_key_invalid` for a key, `chain_not_served` for a property). Saved
  queries with the old names are refused until they use the new ones.
- `block_timestamp` on chain is an integer number of epoch milliseconds (was
  datetime text), the same unit as facts and topology.
- Needs a graph server that serves the unified names. The `chain-insights-cypher`
  skill, the served hints, the routing lines and the query corpus teach the new
  names only.

### Added

- `USE chain MATCH (a:Address {address: "0x…"}) RETURN a.balance, a.nonce, a.is_contract`
  reads one address at one block: `balance`, `nonce`, `code_size`,
  `is_contract` and `delegated_to`. Add `at_block` to read a past block. A past
  block must be at least `chain_admission.at_block_min_depth` blocks below the
  tip, and a nearer one is refused with `chain_block_out_of_range` and the rule
  `at_block_near_tip`. A kind is no lookup label.
- `network` on every node and relationship of every layer. Its value is the
  query's `network`, it is never stored, and a `:Chain` node keeps its own, which
  names the remote chain.
- `:Account` and `:Contract` kind labels on `:Address` on topology, with
  `is_contract` kept beside `:Contract`. Facts serves no kind: a facts read that
  names `:Account` or `:Contract` is refused with `facts_no_anchor`.
- A chain lookup of an address in the documented recipes and in the query
  corpus. The corpus now holds the chain lookups beside the topology and facts
  queries.
- `at_block_min_depth` in the typed `chain_admission` block of the capabilities
  reply.

### Changed

- The routing lines name a transaction by `tx_id`, a block by `block_height` or
  `block_hash`, an address at one block, and the head. The line that said chain
  has no address lookup is replaced by one that offers the `Address` lookup.
- `chain-insights-cypher` gains "One name on every layer": one table of the
  address, the kind, the transaction, the block, the time and `network` on the
  three layers, the kind labels, and the summary links and event rows
  (`SWAPPED`, `ADDED_LIQUIDITY`, `REMOVED_LIQUIDITY` against `SWAP`,
  `LIQUIDITY_ADD`, `LIQUIDITY_REMOVE`). Its chain section teaches the renamed
  keys and the `Address` lookup with full addresses, and rule 2 says that
  timestamps are epoch milliseconds on every layer, chain included. The Claude
  plugin copy is synced.
- `meta_schema` needs no change. It reads the live graph, so on a server with
  the unified names it lists `Account` and `Contract` among the labels and
  `Address` among the chain lookups, and the keys of an address still hold
  `network`. A test holds the build to that answer.
- The guides and the README no longer say that `network` is a stored property of
  an address, and the unscoped sweep example drops its `network` predicate.
- The pins of the server's chain catalogue, facts columns and facts read
  contract carry the unified names, `network` and the three kind-label
  refusals.

## [0.45.0] - 2026-10-06 — feat: meta_schema, the live graph schema of a network

### Added

- `meta_schema`, a local MCP tool beside `meta_help` and
  `meta_network_capabilities`. It takes `network` (required) and `refresh`
  (optional) and returns the live graph schema of that network, read from the
  Chain Insights Graph instead of a hand-written skill: the labels, the link
  types, every property key, the indexes, the fields of an address and of each
  main link (`FLOWS_TO`, `OPERATED_BY`, `LINKED`, `SWAPPED`, `BRIDGED`,
  `ADDED_LIQUIDITY`, `REMOVED_LIQUIDITY`), the `USE facts` relationships with the
  `TRANSFER` columns, and the `USE chain` lookups. The model gets a compact text
  schema, and `structuredContent` holds `chain-insights.graph-schema.v1`. The tool
  is read-only, titled "Graph schema" and visible to the model.
- A build reads the catalog statements the graph serves on `USE topology`
  (`CALL db.labels()`, `CALL db.relationshipTypes()`, `CALL db.propertyKeys()`
  and `SHOW INDEXES`) and samples the keys of an address and of each main link
  through `graph_query`, with the network's published capabilities for the facts
  and chain layers. `CALL db.schema.visualization()` is not read: it bills 427
  units where the four above bill 13 to 133 each. The fields come from a sample,
  so the answer says a rare field may be missing. A build is 13 reads through one
  MCP session and bills about 1,000 units, measured on the default endpoint.
- The schema is cached on disk for 24 hours, one file for each network and
  endpoint (`~/.chain-insights/cache/schema-<network>-<endpoint hash>.json`).
  A cache hit sends no request. `refresh=true` rebuilds. A read that fails leaves
  its section empty and adds a note, and such a schema is kept for 10 minutes
  only. A rate limit of the endpoint stops the reads after it and says when to
  call again.
- `cia network <name> --schema` prints the same schema in the terminal, `--json`
  prints the structured form, and `--refresh` rebuilds it.
  `cia mcp call meta_schema network=robinhood` does the same. The `meta-schema`
  prompt names the tool.

### Changed

- The server instructions say "Call meta_schema {network} first when you need
  field names; it is cached for 24 hours", and `meta_help` lists the tool.
- `chain-insights-cypher` sends an agent to `meta_schema` first in "Find the
  fields". The two sampling reads stay as the fallback. The five catalog calls
  are named as served, and the skill tells an agent not to send them: `meta_schema`
  sends four of them through one session and keeps the answer. The Claude plugin
  copy is synced.
- `src/mcp/cache-location.ts` holds the home directory and the 24 hour lifetime
  that the tool list cache and the schema cache share.
- README, the MCP proxy guide, the graph tools guide, the architecture pages and
  the stability page name the tool. The public MCP surface is eight tools.

## [0.44.1] - 2026-10-06 — feat: graph searches in the cypher skill; the EVM schema skill is retired

### Added

- `chain-insights-cypher` has a "Graph searches" section with one query for
  each kind of search. Every query was run against the live Chain Insights
  Graph and returned rows: a route between two addresses (`SHORTEST 1`), several
  routes (up to 3 hops, no selector), where the money went and where it came
  from (guarded walks, up to 3 hops out and in), the counterparties two
  addresses share, an ownership cluster over `LINKED`, the operator view over
  `OPERATED_BY`, the swaps an address paid for (`SWAPPED`), the pool trace
  (`REMOVED_LIQUIDITY`) and the bridges an address used (`BRIDGED`). The server
  serves `SHORTEST 1` and `ANY SHORTEST`, one path each: a count above 1 and the
  match mode that asks for every shortest path are refused with
  `route_search_refused`, so the skill shows several routes without a selector.
- The skill states the topology limits once (at most 5,000 rows and 100 for a
  probe, 5 hops in a path, 8 in a query) and the units (integer milliseconds in
  UTC, `block_date` as a day, `*_usd` in US dollars, `*_raw` in the smallest unit
  of the token). `tests/fixtures/topology-admission-20261006.json` pins the four
  limits it states.
- "Find the fields": two sampling reads that the server admits today
  (`keys(a)` on addresses and `keys(r)` on a link), a line on how to read the
  keys of another link type, a line on the `TRANSFER` columns and their `kind`,
  and a line that names the catalog calls (`CALL db.labels()`,
  `CALL db.relationshipTypes()`, `CALL db.propertyKeys()`,
  `CALL db.schema.visualization()` and `SHOW INDEXES`) as being enabled on the
  server. The server refuses them today (`unsupported_topology_dialect`), so
  the skill tells agents not to send them yet.

### Removed

- The `chain-insights-schema-evm` skill, from `skills/` and from the Claude
  plugin. The labels and properties it listed go stale, and the sampling reads
  above read them from the graph itself. `cia setup` and `cia --claude` delete
  an installed copy, as they do for every retired skill. The pool trace rule,
  the units and the role-flag rule it held now live in `chain-insights-cypher`,
  which is the rule's one home.

### Changed

- The README, the plugin README, the guides and the workspace notes name the
  cypher skill alone. The corpus, the topology rule table and the routing table
  fixtures are regenerated from the one skill.
- `tests/skills-contract.test.ts` accepts three guarded walk shapes beside the
  route shapes (several routes, outward, inward) and holds the skill to one
  query for each kind of search, to full 42-character addresses, to the stated
  units and limits, and to the two sampling reads. The tests that pinned only
  the removed skill are gone.

## [0.44.0] - 2026-10-06 — fix: aml_address_risk hidden until its verdict is fixed; short ISO GQL skill; schema skill refreshed

### Removed

- `aml_address_risk` is hidden until its verdict is fixed. The MCP proxy does
  not list it, does not register a local copy when the Chain Insights Graph
  lacks it, and does not name it in the server instructions, in `meta_help` or
  in the prompts. A call to it through the proxy is refused as an unknown tool.
  `cia mcp call aml_address_risk` is refused too. The `aml-address-risk` MCP
  prompt is gone. `cia workflow aml-address-risk` stays in the CLI and is no
  longer advertised in the README, the docs or the workspace notes.
- The `chain-insights-address-risk` skill. `cia setup` and `cia --claude`
  delete an installed copy, as they do for every retired skill. The Claude
  plugin never carried it.

### Changed

- `chain-insights-cypher` is rewritten to standard ISO GQL only, in 197 lines
  instead of 513. It opens with the rules that stop the failures small models
  made: write every address in full and in lowercase, never shorten one;
  timestamps are integer milliseconds, never compared with an ISO string;
  `USE chain` returns ISO text for `block_timestamp`; a wrong address or an
  ISO string gives zero rows with no error; do not run a risk screen, write
  files or run `cia --help` unless asked; fix a refused query once, then tell
  the user what cannot be asked. It keeps the routing lines, the move by
  refusal class, and the picture column convention. It carries eight examples
  with full addresses, each admitted by the live endpoint: a route, one
  address, the newest receivers, a facts read of a pair and a day, a facts
  read of one transaction hash, and the three chain lookups. The table of
  every refusal code and the swap, kind and limit sections are gone: the
  refusal carries its own `fix` and `example`, and the schema skill holds the
  rest.
- `chain-insights-schema-evm` is refreshed against the live graph, in 541
  lines instead of 644. Units and the full-address rule open it. The risk
  verdict (`risk_score`, `risk_level`) and the ML pattern links are removed,
  because the risk layer is off (`layers.risk.enabled` is false). The labels
  `SmartAccount`, `Bundler`, `Paymaster`, `EntryPoint` and `Protocol`, the
  `token_standard` property and the properties of the three chain lookups are
  added. The dated swap statistics and the examples that only repeated the
  recipes are gone. Its examples use full 42-character addresses.
- README, `docs/`, the workspace notes and the plugin description no longer
  advertise `aml_address_risk`. The public tool list is seven tools.
- Test fixtures `tests/fixtures/topology-shape-cases.json` and
  `tests/fixtures/layer-routing.json` are regenerated from the new skill
  examples (`npm run corpus:generate`).

### Changed (Claude view)

- A chart is drawn only for 3 or more time points and no address column; a
  head lookup or a short series shows as a table.
- A refused query or an empty result draws one short line instead of a card.
- The server instructions no longer teach `risk_score` or `risk_level`: no
  overall risk score is served. Per-label risk lists stay.

## [0.43.1] - 2026-10-06 — fix: Claude Desktop setup warns while Claude Desktop runs

### Fixed

- `cia setup claude-desktop` warns when Claude Desktop is running. Claude
  Desktop writes its whole settings file back when it saves its settings, so
  an entry added while it runs can be lost. The warning names how to quit it
  on macOS, Windows and Linux.
- README: the Claude Desktop setup steps say to quit Claude Desktop fully
  first, for each operating system, and where the entry is written.

## [0.43.0] - 2026-10-06 — feat: pictures come from graph_query columns; money_flows withdrawn; graph_expand link clicks

### Removed

- `money_flows` is withdrawn: the MCP proxy no longer offers it, `cia mcp tools`
  no longer lists it, and `cia mcp call money_flows` is refused as an unknown
  tool. Ask for the senders and receivers of an address with your own
  `graph_query`. The picture now comes from the column names of the answer, not
  from a dedicated tool.

### Added

- `graph_expand`, the tool only the Claude view calls, takes a link form,
  `{network, from, to, day}`, beside the node form
  `{network, address, in_offset?, out_offset?}`. The link form lists the
  transfers from one address to another on one UTC day (`YYYY-MM-DD`), newest
  first, at most 50, with `truncated` set when the day holds more. It is one
  `USE facts` `graph_query` read, billed like any graph query. Both addresses
  and the day are checked before the read: a malformed one is refused and
  reaches no endpoint. A facts read takes no `ORDER BY`, so the proxy reads up
  to 200 rows of the day and sorts them itself.
- The answer is `chain-insights.transfers.v1`: `network`, `from`, `to`, `day`,
  `transfers` (each with `tx_id`, `block_timestamp`, `amount`, `asset_symbol`
  and `amount_usd`) and `truncated`, plus a short text summary. A refusal of the
  Chain Insights Graph (`query_timeout`, `topology_busy`, a facts limit) comes
  back as an error with its text.

### Changed

- The server instructions and the `chain-insights-cypher` skill teach the column
  convention. Rows with `from_address` and `to_address` columns draw a graph in
  Claude Desktop (optional `amount_usd_sum`, `tx_count`, `first_seen_timestamp`,
  `last_seen_timestamp`, `link_kind`, `from_labels`, `to_labels`). Rows with a
  `day`, `date` or `*_timestamp` column and number columns draw a chart. Any
  other rows draw a table. Each carries one example query.
- The text of a node answer of `graph_expand` no longer names a paging command.
  `cia mcp call graph_expand` is still refused and now points to
  `cia mcp call graph_query`.

## [0.42.2] - 2026-10-06 — fix: money_flows pages from the terminal and from Claude; dependency updates

### Changed

- The last lines of a `money_flows` answer say which senders and receivers it
  shows ("Showing senders 1 to 12 of 246 …") and how to read the next page:
  `money_flows` with `in_offset` and `out_offset`, the exact
  `cia mcp call money_flows … in_offset=… out_offset=…` command, or a click in
  the Claude Desktop picture. The old line "the view loads the next page on
  click" meant nothing in a terminal.
- `money_flows` accepts `in_offset` and `out_offset` (0 to 10,000) in the MCP
  proxy and in `cia mcp call`, so Claude and a terminal can page as the picture
  does.

### Dependencies

- `@modelcontextprotocol/sdk` 1.32, `@x402/evm` and `@x402/fetch` 2.28,
  `viem` 2.57, `zod` 4.6.5, `open` 11.0.4; tooling: vitest 5.0.3, oxlint,
  prettier, publint, tsx, `@types/node`. `@modelcontextprotocol/ext-apps`
  stays on 1.7.5: the Claude view targets the 1.x protocol client.
- GitHub Actions: `github/codeql-action` 4.38.2, `anchore/sbom-action` 0.24.3.

## [0.42.1] - 2026-10-06 — feat: cia config reset, and money_flows from the CLI

### Added

- `cia config reset` puts every setting back to its default: the production
  Chain Insights Graph endpoint, paid mode, no test access key. The wallet
  stays (`wallet.json` is not touched and its address is kept). The previous
  settings are saved to `config.json.bak`; both files are owner-only. It also
  replaces a settings file that is not valid JSON.
- `cia mcp call money_flows network=robinhood address=0x…` runs the same tool
  the MCP proxy gives Claude, and `cia mcp tools` lists it. `graph_expand`
  stays out of the CLI: only the money-flow view calls it.

### Changed

- A money-flow line last seen under a day ago reads "less than a day ago",
  not "today", so it never contradicts its UTC date.

## [0.42.0] - 2026-10-06 — feat: the swap route is a topology question, and TRANSFER lists internal transfers

An agent that uses `cia` now learns two changes of the graph server's facts
layer. A facts `SWAP` row carries no route. A facts `TRANSFER` row covers every
transfer the money-flow link counts, internal transfers included.

### Changed

- The swap route is a topology question. A `USE facts` `SWAP` row has no
  `pools` and no `families` column, and a read that names one of them, to
  return it, to filter on it or to order by it, is refused. The route of a swap
  is `SWAPPED.pools` and `SWAPPED.families` on `USE topology`, anchored on the
  payer or the recipient. `SWAPPED` has one link per payer, recipient, sold
  asset and bought asset, so its `pools` cover every route on the link, not one
  route. `route_id` stays on the facts row. The property table of the
  `chain-insights-schema-evm` skill lists the columns the server maps on `SWAP`
  and no route list.
- The note "Temporary, until graph server issue 1121 is fixed" is gone. It told
  an agent to leave `pools` out of a facts `SWAP` read, and it named a second
  column that the facts row no longer has. It stood in both skills,
  `docs/graph-tools.md`, `docs/graph-query-compatibility.md`, the served graph
  hints and the workspace runtime notes. The permanent rule stands in each of
  them.
- "No MCP read lists internal native transfers yet" is gone from the schema
  skill, `docs/graph-tools.md`, the served graph hints, the workspace runtime
  notes and the comment of the anchor query. Every `TRANSFER` row has a `kind`:
  `token`, `native` or `internal`. An `internal` row is ETH a contract sends
  while it runs a call, such as the ETH leg of a wrap. `kind` is a column and a
  filter: add `t.kind = "internal"` to the pair and the day to read only the
  internal rows. The rows of a pair are the transfers its `FLOWS_TO` link
  counts, up to the height the link was built to, so a pair with a `tx_count`
  above 0 has `TRANSFER` rows. An `internal` row has an `edge_index` of 0 and
  no `raw_amount`, so a sum names `amount` or `amount_usd`. The call depth, the
  call type and the parent frame are not served.
- The transaction anchor of a pair no longer says it works only for a pair with
  token or native transfers. A pair that only internal transfers move has a row.

### Added

- A `USE facts` example in the `chain-insights-cypher` skill that reads the
  internal rows of a pair on one day with `t.kind = "internal"`.
- `tests/fixtures/facts-columns.json`, made by `scripts/pin-facts-columns.mjs`
  from the graph server's mapping of the facts relationships: the property names
  each of the five serves, and nothing else. `tests/swap-route.test.ts` holds
  the skill's `SWAP` property table to it and checks that no shipped query names
  a route column in a facts `SWAP` read. `tests/transfer-kind.test.ts` holds
  every list of `TRANSFER` properties to it, and fails when a home still says an
  internal transfer is not listed. Both replace `tests/swap-read-stopgap.test.ts`
  and the sentences it pinned.

### Fixtures

- `tests/fixtures/facts-contract.json` is the pin of the graph server's current
  read contract: the numbers, the codes and the 53 refusals are unchanged.
  `tests/fixtures/server-refusal-codes.json` names the server commit it was
  re-read from, with the same 40 codes.

## [0.41.0] - 2026-10-05 — feat: pick the layer first, act on every refusal, and show a tool error as the server's own text

An agent that uses `cia` now learns which layer a question goes to, and what to
do with each refusal. A refusal is the server answering, and `cia` no longer
shows it as a dead endpoint.

### Fixed

- `cia mcp call` printed any tool error whose text held the word `network` as
  "Could not reach the Chain Insights Graph endpoint (the endpoint is
  unreachable)". The text of a switched-off chain layer, `chain_unavailable:
  the chain layer is switched off. Check chain_admission.enabled in
  network_capabilities.`, is one, and so is `invalid_network`. A tool reply
  with `isError` is now an `McpToolError`. `cia mcp call` prints the server's
  own text, then one line, `code <code> · class <class> · <fix>`, and exits
  with a non-zero status. For `chain_unavailable` the line adds that the chain
  layer is off or behind, that the endpoint is up, and that `USE topology` and
  `USE facts` still work. The bare word `network` no longer marks a message as
  a transport failure. A dropped connection still reads "Could not reach the
  Chain Insights Graph endpoint".
- The routing rule offered a lookup the chain layer does not have. It read "I
  know one address, hash or block", so an agent that knew an address sent it to
  `USE chain` and got a refusal back. The chain layer serves a transaction by
  its hash, a block by its number or its hash, and the head. An address now
  goes to `USE topology` to be found, and then to `USE facts` for the rows.
  `tests/fixtures/chain-catalogue.json` pins the labels the chain layer serves,
  with the keys and properties of each, and a test holds every `USE chain`
  recipe and the routing line to that pin.
- `docs/graph-tools.md` said that at most 4 topology queries run at once. That
  number belongs to the server, which publishes it, and the 4 was the chain
  layer's. The guide now names `topology_admission` in
  `meta_network_capabilities` and writes no number.

### Added

- The `chain-insights-cypher` skill teaches three read layers, not two. It
  opens with the routing rule: topology searches, while facts and chain look up
  one known thing. It has the question table, the keys the layers hand to each
  other, and a plain "served on no layer" for a list, a range or a
  whole-chain question.
- "When a query is refused": the move for each class of `error_detail`
  (`refused`, `killed`, `capacity`, `failed`), one rewrite or one retry and then
  the user, and one row for each of the 40 codes the server returns, with its
  layer and class. A test fails when the server returns a code with no row.
- `USE chain` recipes for `Transaction`, `Block` and `Head`, in the skill and
  in `tests/fixtures/documented-recipes.json`, and a "USE chain" section in the
  `chain-insights-schema-evm` skill and in `docs/graph-tools.md`.
- The facts limits are stated in words, and a test pins them to the server's
  contract: an address pair with one day, or one transaction hash; at most 200
  rows in a reply; one relationship and no hop; no `ORDER BY`. The pinned files
  are `tests/fixtures/facts-contract.json` and
  `tests/fixtures/server-refusal-codes.json`. `scripts/pin-facts-contract.mjs`
  makes the first from the server's list of read shapes.
- `src/mcp/layer-routing.ts`, the one source of the routing rule and the move
  by class. The served graph hints are built from it, and the skill and the
  guide hold the same lines word for word.
- `tests/fixtures/layer-routing.json`, written by `npm run corpus:generate`:
  every recipe, every fenced query of the two skills and every query of the
  served hints, with its layer. A test holds each entry to the rule of its layer.

### Changed

- `meta_network_capabilities` and `cia networks --json` keep `layers`,
  `chain_admission`, `topology_admission` and `facts_admission` exactly as the
  server sends them. They were dropped before. A block the server does not send
  stays absent. The skills name the field and no longer write a limit that the
  server publishes: the line "Topology queries share 4 slots" is gone, and a
  test fails when a skill, a guide or a hint states a `chain_admission` number.
- Three served hints taught reads the topology guard refuses, and now teach
  reads it admits: the `LINKED` enumeration and the actor-level exposure read
  end with a `LIMIT`, and the schema discovery probe has no `WHERE`.
- The reader of the facts limits in `tests/support/facts-contract.ts` answers as
  the server does, with one code for each read, and a test holds it to every
  refusal on the server's list.

## [0.40.0] - 2026-10-05 — feat: Chain Insights views in Claude, served by the local proxy; money flows, the top-up QR view, and the Claude plugin

Claude Desktop and Cowork sessions on your computer draw Chain Insights views
next to a tool answer. The local `cia` MCP proxy serves every view itself and
reads the Chain Insights Graph for the data only. The old local graph viewer is
gone.

### Added

- `cia setup claude-desktop`: registers the local MCP proxy in Claude
  Desktop's `claude_desktop_config.json` (macOS, Windows, and
  `$XDG_CONFIG_HOME/Claude` on Linux), keeping every other server and setting
  and writing a `.bak` copy first. It starts the proxy with the installing
  Node's absolute path, because Claude Desktop does not inherit a shell PATH.
  A file that is not valid JSON is refused and left untouched.
- `ui://chain-insights/view`, served by the local proxy from one HTML file in
  the package (`src/mcp/apps/claude-view.html`, rebuilt with
  `scripts/refresh-claude-view.mjs <commit>`). It draws the money-flow graph,
  the `graph_query` result table and the balance of `meta_usage_status` and
  `meta_subscription_status`, in Claude's light or dark theme. Nothing is
  fetched at run time.
- `money_flows`, a local MCP tool: one robinhood address with its 12 most
  recent senders and receivers, each link with lifetime USD, transaction count
  and age. The model reads a text summary of at most 20 lines; the view draws
  `chain-insights.flows.v1` (at most 60 addresses, under 40,000 characters).
  It makes three anchored `graph_query` reads through the configured endpoint,
  billed as graph queries.
- `graph_expand`, a local MCP tool only the view calls
  (`_meta.ui.visibility` `["app"]`): the next page of one clicked address. A
  refused read (`query_timeout`, `topology_busy`, any error) answers as an
  error naming its code, and the view marks the address.
- Both refuse a malformed address, a network other than robinhood and an
  offset over 10,000 before any read, at no cost.
- `graph_query`, `meta_usage_status` and `meta_subscription_status` name the
  view in their `_meta.ui`. Their answers are unchanged.
- `wallet_topup`, a local MCP tool with the view `ui://chain-insights/topup`:
  the local wallet address, its QR code, Base Mainnet and USDC, in Claude's
  light or dark theme. It reads the address only; it signs and sends nothing.
  With no wallet it names `cia wallet create`.
- `plugin/`, the Chain Insights Claude plugin: the `chain-insights-cypher` and
  `chain-insights-schema-evm` skills, and a `.mcp.json` that starts the local
  proxy (`chain-insights-mcp-proxy`) over stdio from this package. It runs in
  Claude Desktop, Cowork sessions on your computer and Claude Code; claude.ai
  on the web, the mobile apps and Cowork cloud sessions cannot start it.
  `.claude-plugin/marketplace.json` lists it. `scripts/sync-plugin-skills.mjs`
  keeps the plugin skills equal to `skills/`, and a test fails when they drift.

### Changed

- The proxy no longer forwards views from the graph endpoint: its `ui://`
  resources, its tools' `_meta.ui` and its app-only tools are ignored. The
  proxy is the only source of views.

### Fixed

- The QR code generator encodes a 42-character address. It picked version 2,
  which holds at most 32 bytes, so the address QR code did not scan. It now
  picks the smallest of versions 1 to 4.

### Removed

- The local graph viewer: `src/viz/`, the local Hono server (`src/server/`),
  `src/mcp/artifact-server.ts`, `src/mcp/graph-reports.ts`, their tests, and
  the `hono` and `@hono/node-server` dependencies. `aml_address_risk` in
  workspace mode no longer writes a `.graph.html` file; it still writes the
  graph JSON, the tables and the report.

## [0.38.0] - 2026-10-05 — feat: anchored topology recipes and the list of queries the graph must refuse

This release changes recipes, text and tests only. The CLI and the MCP proxy
behave as in 0.37.5, apart from the hint text the proxy serves. The graph
server will refuse a topology read that has no address in its pattern, and a
route search that asks for more than one path. This release stops showing those
reads as reads that work, and adds the list that the server and the skills are
both tested against.

### Changed

- The whole-graph recipes are gone from `tests/fixtures/documented-recipes.json`.
  `recipe_topology_06`, the 25 largest links of the whole graph, reads the 25
  largest inflows of one address; `recipe_topology_05` already reads the
  outflows. Both return `first_seen_timestamp` and `last_seen_timestamp` of
  each link, so a caller can name the day of a link. `recipe_topology_07` (the
  out degree of every source) and `recipe_topology_09` (a prefix scan) are
  removed: the out degree of one address is the node property `degree_out`, and
  a prefix is not an anchor on any layer.
- `ALL SHORTEST` is no longer taught. A route search asks for one path:
  `SHORTEST 1` or `ANY SHORTEST`. The recipe that asked for every shortest
  path is removed, and the dialect skill, `docs/graph-tools.md`,
  `docs/graph-query-compatibility.md` and the served graph hints say so.
- The route example ends in `LIMIT 5` in `docs/graph-tools.md`, in the dialect
  skill and in the served graph hint. A topology read without a literal `LIMIT`
  is refused, so the example as it stood was a query the server would refuse.
- The dialect skill states the anchor rule: an address in every pattern, the
  probe as the one read without one, a `LIMIT` of at most 5,000, at most 5 hops
  in a path and 8 in a query, one path for a route search, and a refusal that
  carries `error_detail` with a fix and an example.
- The generated corpus holds 46 entries, from 49. The entry
  `addressFeatureQuery` has the scope `topology`: its text starts with
  `USE topology`, and it was filed as `facts`.

### Added

- `tests/fixtures/topology-shape-cases.json`, written by
  `npm run corpus:generate`: the topology queries the graph must admit (every
  `USE topology` query of the corpus, of the documented recipes and of the
  examples of the two skills) and the queries it must refuse. Each refusal names
  the code and the rule word it must get, from `aggregate_unanchored`,
  `anchor_missing`, `cartesian_product`, `hop_budget`, `limit_missing`,
  `query_too_large`, `route_search_refused`, `unsupported_expression_shape`
  and `unsupported_topology_dialect`. The texts of the removed recipes are
  refuse cases.
- `tests/topology-shape-cases.test.ts` keeps that file equal to a fresh run,
  keeps every `USE topology` example of the two skills in the admit list and
  every refuse case out of them, fails when a skill, a guide or a served
  hint teaches `ALL SHORTEST`, and fails when a shortest-path search that
  `docs/graph-tools.md`, the dialect skill or a served hint shows has no
  literal `LIMIT` of 5,000 or less.

## [0.37.5] - 2026-10-05 — fix: the facts recipes and examples name an address pair with one day, or a transaction hash

This release changes recipes, text and tests only. The CLI and the MCP proxy
behave as in 0.37.4. The graph server will refuse a `USE facts` read that
names one address, a day alone, a window of days or an `ORDER BY`, and this
release stops showing those reads as reads that work.

### Changed

- A `USE facts` read names an address pair with one day, or one `tx_id`. The
  pair is both endpoint addresses, from then to, and the day is a `block_date`
  equality. A facts read has one relationship and takes no `ORDER BY`. The
  dialect skill, the schema guide, `docs/graph-tools.md`, the served graph
  hints and the workspace runtime notes say so for `TRANSFER`, `SWAP`,
  `LIQUIDITY_ADD`, `LIQUIDITY_REMOVE` and `BRIDGE_CROSSING`. They no longer
  advertise one address, a day alone, a block range, the 90-day window an
  address read once got, or an `ORDER BY` as reads that work.
- The transaction anchor of a pair reads one transfer on one day: take the
  day from the `first_seen_timestamp` or `last_seen_timestamp` of the link.
  `pairAnchorQuery` takes that day in place of `ASC` or `DESC`.
- The time-window example in the dialect skill and in `docs/graph-tools.md`
  names a pair.
- `Asset` is no longer listed as a facts label in the schema guide. A facts
  read of `Asset` is not served.
- `tests/fixtures/documented-recipes.json`: `recipe_facts_transfer_02` reads a
  real EVM transaction hash, and `recipe_facts_transfer_08` names both
  addresses of its pair. The facts recipes that read one address, a day alone
  or nothing carry `admits: false` and a new field `expects_code` with the
  code the graph answers: `facts_pair_required` or `facts_no_anchor`. The
  generated corpus holds 49 entries, from 53.
- The live recipe test checks each refused recipe against its `expects_code`.

### Added

- `tests/facts-read-contract.test.ts` reads every facts read that a recipe, the
  corpus, a skill, a doc, the served hints or the workspace notes show, and
  fails on one that names no pair with one day and no transaction hash. It
  also fails when a refused recipe names a code that is not the one limit it
  breaks.

## [0.37.4] - 2026-10-04 — ci: tier scripts and dispatch-only workflows

No runtime change. The CLI, the MCP proxy and the skills are the same as
0.37.3.

### Changed

- The checks run from three scripts under `ci/`, named in `ci/manifest.json`:
  `ci/t1.sh` (typecheck, build, the vitest suite with coverage, 180 s budget),
  `ci/lint.sh` (oxlint, the secret pattern scan, the secret egress scan,
  120 s budget) and `ci/build.sh` (build, publint, attw, the release gate,
  the package contents). The GitHub jobs run the same files, and so does the
  local merge gate (AP1000 change `local-ci-gate`).
- `verify.yml`, `security.yml`, `release.yml`, `dependency-review.yml` and
  `pr-title.yml` run on `workflow_dispatch` only (and `security.yml` weekly).
  No push or pull request starts a fleet run. A release is tagged with
  `gh workflow run release.yml --ref main`.
- The secret egress scan uses `grep -E`; `rg -E` named an encoding, not a
  pattern, so the step could never match.

## [0.37.3] - 2026-10-03 — fix: the guide says how to read swaps until the graph server is fixed

This release changes text and tests only. It does not fix the read. The graph
server fix is tracked as graph server issue 1121.

### Changed

- The schema guide, the dialect skill, `docs/graph-tools.md`,
  `docs/graph-query-compatibility.md`, the served graph hints and the
  workspace runtime notes now say: do not return, filter or order by `pools` in
  a `USE facts` `SWAP` read. Every such read fails at the warehouse query
  memory limit with `facts query could not be completed`: by address, by day
  and by `tx_id`. The server builds `pools` with a read of every swap day that
  ignores the day and the transaction bound. Until the fix ships:
  - Read `SWAP` rows by `tx_id` or by a bare `block_date` bound, and leave
    `pools` out. The server accepts a bare `block_date` bound on a `SWAP` read,
    beside the address and `tx_id` rules the same pages state. A read by
    address can fail for a busy address, even without `pools`.
  - Only `pools` comes from the failing part of the warehouse view.
    `pool_keys` and `families` come from the main read.
  - For the pools of a swap, read `SWAPPED.pools` on `USE topology`, anchored
    on the payer or the recipient. A `SWAPPED` link covers every route of one
    payer, recipient and asset pair, so it gives the pools of the link, not of
    one route.
  - Every one of these texts is marked temporary and names the issue, so each
    is removed when the fix ships. The `SWAP` property table in the schema
    guide says not to return, filter or order by `pools` for now.
- The two documented recipes that returned `pools` from a `USE facts` `SWAP`
  read (one transaction's swap routes, in the dialect skill and in
  `docs/graph-tools.md`) no longer return it. `docs/graph-tools.md` gains a
  `USE topology` recipe for the pools of the swaps from one payer.

### Added

- Tests that pin the temporary text in the schema guide, the dialect skill,
  both docs, the served graph hints and the workspace runtime notes, and that
  no shipped recipe uses `pools` in a `USE facts` `SWAP` read, whether it
  returns, filters or orders by it. The recipe test reads the documented
  recipes, the query corpus, the skills, the docs, the README and the served
  graph hints.

## [0.37.2] - 2026-10-03 — fix: cia waits for graph answers, and the guide says what the graph holds

### Fixed

- `cia mcp call graph_query` and `cia mcp call graph_query_batch` gave up
  after 60 s, the MCP SDK default. The graph server may spend 60 s on one
  topology query and 100 s on a batch, so a slow batch failed on the client
  while the server was still working. Both calls now wait 5 minutes, the same
  wait `aml_address_risk` already used. Every other tool keeps the SDK
  default.
- The stale "10 seconds" limit text is now 60 seconds. It sat in the schema
  guide, `docs/graph-tools.md`, `docs/graph-query-compatibility.md` and the
  sample batch answer. `per_query_timeout_seconds` is said to cap at `60` (`30`
  for `USE facts`). It can lower a limit and cannot raise one.

### Changed

- A topology read that filters on a link property needs an address anchor.
  This is in the served graph hints, the `chain-insights-cypher` skill, the
  workspace runtime notes and `docs/graph-tools.md`, with an anchored
  `SWAPPED` example. With no address in the pattern, the read starts from
  every link of that type. `LIMIT` stops it only after enough rows match, so a
  filter that matches few or none can run to the 60 s limit and fail with
  `query_timeout`. A discovery probe with `LIMIT` and no filter stays valid.
  `degree_out` and `degree_in` are called a rough guide for picking an
  address: they count neighbours, not links. `docs/graph-tools.md` also
  documents the batch budget: 100 s shared by the queries of one batch, and a
  client that sets its own timeout needs at least 100 s for a batch.
- The schema guide names every link field it left out, and a new "Bookkeeping
  fields on links" section says which are not part of the contract:
  - `synced_through_height` (on ten link kinds) and `pair_key` (`FLOWS_TO`,
    `SWAPPED`) are sync bookkeeping. Do not filter, sort or group on them.
  - `OPERATED_BY` valuation fields: `valuation_tracked_count`,
    `valued_count`, `missing_valuation_price_count`, `unknown_quantity_count`,
    `unrepresentable_quantity_count`, `usd_range_count`,
    `valuation_complete` and `valuation_coverage_ratio`. `amount_usd_sum`
    counts a transfer with no USD value as 0, so it is a floor unless
    `valuation_complete` is true.
  - `LINKED` `owner_state`, `SIGNED_FOR` `operations` and
    `failed_operations`, and `DEPLOYED_CONTRACT` `confidence_score`,
    `call_type` and `amount`.
  - The contract fields on an address: `is_contract` and the
    `contract_creation_*` fields.
  - The facts `SWAP` claim names its `strength` values (`swap` or
    `swap_like`).
- `FLOWS_TO` `tx_count` is described as it is counted. A link counts token and
  native transfers plus internal native transfers (a contract sending ETH
  during a call), and `amount_usd_sum` prices them all. `USE facts` `TRANSFER`
  lists the first group only, and no MCP read lists internal native transfers
  yet. So a pair can have a `tx_count` above 0 and no `TRANSFER` row, and the
  transaction anchor query returns nothing for it. The guide said a flow's
  transactions are `TRANSFER` rows. It also says an address-only `TRANSFER`
  read covers a recent window (90 days today) while a link covers all time:
  bound the read with `block_date` to read further back.
- The swap guide says what `swap_like` and `swap_unsplit` mean today. No route
  is `swap`: the swap reader reads transaction receipts only, with no
  execution trace. Every served route is `swap_like`, with `reason`
  `unknown_pool_code` and `families` `unknown`. A Uniswap V2 or V3 swap reads
  this way, and `unknown` does not mean the protocol is unsupported. A filter
  on `strength = 'swap'` or on a known family matches nothing. A route that
  could not be paired (`swap_unsplit`) has no payer, recipient or pool. It
  makes no `SWAPPED` edge and no `SWAP` row, and it exists in the warehouse
  only. Every Uniswap v4 swap is `swap_unsplit` today, by design, so v4 swaps
  are hidden. The guide gives the share on four days: 1%, 7%, 19% and 32%.
  The facts `family` of a liquidity row (`v2` or `v3`) is not a swap family.
  The words "no reviewed family" are gone.
- `SWAPPED` `sold_usd` and `bought_usd` sum the routes on the edge, and a
  route side with no price adds 0. So 0 can mean no price, and it must not
  be read as worth nothing. The facts `SWAP` row of one route says which side
  had none (`sold_price_missing`, `bought_price_missing`). On 2026-07-26, 47 of
  100 swap routes had no price on the bought side. The older text said USD is
  empty when no service prices the asset. It now says that holds on a facts
  row only.

### Added

- Tests that pin the guide against the fields the graph serves (a table of
  the keys each link kind carries, checked against the schema guide, the
  served hints and the runtime notes), the `tx_count`, swap strength and USD
  wording, the absence of the old 10-second limit text, and the 5-minute wait
  of the two graph tools in the real `cia mcp call` command.

## [0.37.1] - 2026-10-03 — fix: aml_address_risk no longer caps its graph queries at 10 s

### Fixed

- `aml_address_risk` sent `per_query_timeout_seconds: 10` with every graph
  batch. A caller's value can only lower the server's ceiling, so the tool
  kept the old 10 s limit after the graph MCP moved to 60 s per topology
  query (100 s per batch). The tool now sends no per-query value and gets the
  server's ceiling. The 5-minute request timeout is unchanged.

## [0.37.0] - 2026-10-02 — feat: coverage says how far each kind of data reaches

### Added

- `meta_network_capabilities` passes three things through from the graph
  server, which the mirror dropped before:
  `coverage.complete_through_block` (the lowest raw-data lane: below it every
  raw relationship is indexed), `lane_progress` (each writer lane's height,
  `null` for a lane that has not started) and `graph_progress` (the height of
  each topology link layer and their lowest). All three are optional and
  absent on an older graph server.
- One graph query hint: an empty answer above a floor may mean "not indexed
  yet", and an absent `chain_tip_block` means the indexers are catching up.
  Read `freshness.max_data_age_seconds` for the lag.

### Security

- `hono` is raised past 4.13.7 (GHSA-hxh3-vqpv-xpqv, moderate).

## [0.36.0] - 2026-09-30 — feat: the readers follow the rebuilt graph

### Changed

- `aml_address_risk` reads per-label risk from the three lists the graph
  stores on an address: `label_risk_labels`, `label_risk_levels` and
  `label_risk_updated_timestamps`. The profile query asked for one
  `label_risk` property, which the graph does not hold, so a labelled address
  read as unlabelled. The strongest label now drives the level again, and the
  ten newest labels still fill the risk sources. The query corpus is
  regenerated (53 entries; 2 change text). The graph server's copy follows in
  the same release wave.
- The graph viewer no longer reads `first_tx_id` from a flow. A flow edge
  carries value only, and a flow's transaction comes from `USE facts`
  (`TRANSFER` rows). A compact-evidence flow that still carries a
  `first_tx_id` is drawn without a transaction hash.
- The served graph hints and the workspace runtime notes describe the graph as
  it is built now:
  - the three `label_risk_*` lists, entry by entry;
  - an absent `risk_score` means `UNSCORED`: no verdict, never low risk;
  - labels are role words (`Exchange`, `Scam`, `Victim`, `Sanctioned`), never
    detector names, and each role is a node label and a flag: `:Exchange` and
    `is_exchange` follow the `exchange` label, `:Scam` and `is_scam` the `risk`
    label, `:Victim` and `is_victim` the `protection` label, `:Sanctioned` and
    `is_sanctioned` the `sanctioned` label;
  - each flag is present only when true and absent otherwise, never `false`,
    so a labelled node with no `is_exchange` is walked through and only
    `is_exchange` ends a walk;
  - swap attribution is read from `SWAPPED`, the aggregate, or from the facts
    `SWAP` row, one route. `FLOWS_TO` carries value only;
  - the `FLOWS_TO` hint lists the four served fields (`tx_count`,
    `amount_usd_sum`, `first_seen_timestamp`, `last_seen_timestamp`) and names
    `pair_key` and `synced_through_height` as internal sync bookkeeping, not to
    be queried. It no longer says no other edge field exists.
- The `chain-insights-schema-evm` skill and the graph query compatibility
  guide match the rebuilt graph:
  - one section per link type: `APPROVED` (`granted_tokens`, `infinite_tokens`,
    `has_infinite_grant`, `first_height`, `last_height`), `DEPLOYED_CONTRACT`
    (`kind`), `SPONSORED`, `BUNDLED`, `SIGNED_FOR` and `SIGNED_AUTHORIZATION`,
    the EIP-7702 link (a plain wallet signs a `SET_CODE` authorization and
    acts as a smart account from then on; a permit lands on `APPROVED`,
    never there);
  - the ten ML pattern link types by name, `FLASH_LOAN_ENVELOPE` included,
    each with `kind`, `source_event` `ml_pattern` and the run id in `run_id`;
  - `:Pool` is set by both DEX layers, so a pool with liquidity and no swap
    carries it;
  - `BRIDGED.totals_raw` is keyed by event kind and asset, and `LINKED`
    carries `last_height`;
  - the role words, their node labels and the four role flags are named, and
    the `:Exchange` label is no longer forbidden in the dialect skill.
- `OPERATED_BY` is described as it is built: the edge runs from the owner to
  the transaction sender that moved the owner's tokens (ERC-20/721), or the
  event operator (ERC-1155); not the approved spender. It meets an `APPROVED`
  spender only when that spender sent the transaction itself. The served
  hints, the schema skill and both guides say so; they called the
  destination the approved operator before.

### Removed

- The `chain-insights-schema-bittensor` skill, its folder and every link to
  it (README, installer, guides, the other skills and their contract tests).
  The graph serves an EVM chain only. The installer no longer copies it, and
  it lists `chain-insights-schema-bittensor` among its retired skills, so an
  install from an earlier release deletes the old copy.
- The `first_tx_id` and `last_tx_id` `FLOWS_TO` properties, and the
  `OPERATED_BY` bucket timestamps, leave the schema skill and the guides. The
  `FLOWS_TO` table also drops `avg_tx_size_usd` and `price_coverage_ratio`,
  which the graph does not carry: compute an average inline.
- The Bittensor labels and neuron model leave the graph query compatibility
  guide.

### Added

- Tests that pin the label-risk read against a graph that stores the three
  lists, the role flags as markers, the swap attribution wording, and the
  schema names in the skill and the guide.

## [0.35.1] - 2026-09-29 — fix: aml_address_risk walks no longer cross a DEX pool

### Fixed

- `aml_address_risk` no longer reads through a `:Pool`. Once the graph carries
  pools, a trace that left a pool on `FLOWS_TO` made every trader who used the
  pool look one hop from the screened address. The pool trace rule now holds
  in the query code, not only in the skills and the served text: a walk never
  starts at a `:Pool` and never passes through one, and it may end at one.
- The route between the screened address and the compare address
  (`connection_route_outbound`, `connection_route_inbound`) is the guarded
  route shape the dialect skill serves word for word: `WHERE NOT a:Pool` on
  the start, `WHERE NOT via:Pool` inside the path pattern, `{0,4}` on the
  guarded middle and one last hop to the target, which may be a pool. It
  follows `FLOWS_TO` and `SWAPPED`, so it crosses a swap from payer to
  recipient. A route is now 1 to 5 hops, one more than before, because the
  last hop sits outside the guarded quantifier. The route evidence reports
  `depth_bound: 5`. This is the shape graphrag-mcp runs on the fast
  shortest-path search.
- The exchange exposure walks (`exchange_outflows_1` to `_3` and
  `exchange_inflows_1` to `_3`) add `NOT a:Pool` and `NOT n1:Pool`,
  `NOT n2:Pool` on every intermediate address, each as its own `AND` term. The
  exchange end is the target and carries no guard.
- The actor-exposure read over one `LINKED` hop (`linked_exposure_via_linked`)
  is a two-hop walk through the owned address. It now carries
  `WHERE NOT a:Pool AND NOT owned:Pool`, the same text the served AC11 recipe
  uses. The target end stays open.
- Ruling: the direct one-hop listings (`connection_probe`,
  `linked_exposure_direct`, the inline average flow) stay unguarded. A direct
  counterparty listing of one address is a listing, not a trace. Screening a
  pool address itself still returns its counterparties.
- Known gap, follow-up task: the exchange exposure walks follow `FLOWS_TO`
  only. Routes cross `SWAPPED`, exposure walks do not, so a swap between payer
  and recipient is invisible to exposure. `SWAPPED` on the exchange walks is
  not part of this fix.
- Route USD totals exclude `SWAPPED` hops, because a `SWAPPED` edge carries no
  `amount_usd_sum`. The `amount_usd_sum_total` of a route that crosses a swap
  therefore under-counts.
- The query corpus is regenerated (53 entries; 17 change text). The copy in
  data-pipeline follows in the same release wave.

## [0.35.0] - 2026-09-28 — swaps, liquidity pools and bridges, and the pool trace rule

### Added

- The graph map describes the new topology edges: `SWAPPED` (swap payer to a
  different recipient, one edge per payer, recipient, sold asset and bought
  asset, with `strength`), `ADDED_LIQUIDITY` (provider to pool) and
  `REMOVED_LIQUIDITY` (pool to receiver, with `receiver_added_usd` and
  `receiver_provided`), the `:Pool` label with its liquidity totals, and
  `BRIDGED` between an address and a `:Chain` bridge endpoint. It describes
  the facts relationships `SWAP`, `LIQUIDITY_ADD`, `LIQUIDITY_REMOVE` and
  `BRIDGE_CROSSING`, their properties and their indexed predicates.
- The pool trace rule, stated once in the `chain-insights-schema-evm` skill:
  enter a `:Pool` on any edge, leave it only on `REMOVED_LIQUIDITY`, never
  leave it on `FLOWS_TO`, and follow `SWAPPED` between two different
  addresses. The MCP server's graph hints carry the same four steps, and the
  dialect skill, the graph tools guide and the workspace runtime notes point
  to it. A trace no longer fans out to every trader who used a pool, and it
  still reaches the address that took the liquidity out.
- Two documented recipes in `tests/fixtures/documented-recipes.json`: a
  rug-pull check that follows a victim into a pool and out on a liquidity
  removal, with the receiver's profit, and a two-hop trace that never fans out
  through a pool. The query corpus is regenerated with them (53 entries).
- The pool guard on every served `FLOWS_TO` walk: a walk may end at a
  `:Pool`, but never starts at one or passes through one. Fixed-hop walks add
  `WHERE NOT src:Pool AND NOT mid:Pool`. Quantified and shortest-path walks
  carry `WHERE NOT a:Pool` on the start and `WHERE NOT via:Pool` inside the
  path pattern, so the search finds the shortest route that avoids pools
  instead of dropping the route that crosses one. The route between two
  addresses (`SHORTEST 1`, `ANY SHORTEST`, `ALL SHORTEST`) and the open target
  from one address each have one guarded shape, served word for word by the
  dialect skill, the documented recipes, the MCP server's graph hints, the
  graph tools guide and the graph query compatibility guide. The one-hop,
  two-hop and rug-pull recipes carry the guard too. The one-`LINKED`-hop
  recipe guards its start and the linked address:
  `WHERE NOT a:Pool AND NOT owned:Pool`.
- Every served trace walks `SWAPPED` beside `FLOWS_TO` (`FLOWS_TO|SWAPPED`),
  so it crosses a swap from payer to recipient instead of stopping at the
  pool. The two-hop and one-`LINKED`-hop recipes return the edge type, and on
  a `SWAPPED` hop they report `bought_usd` and `swap_count`.
- A contract test keeps the rule in one place: the served hints must match
  the skill's four steps word for word, and no other surface may restate
  them. It reads every served query (skills, docs, README, documented
  recipes and the MCP server's graph hints) one `UNION` branch at a time, as
  one walk across all its `MATCH` and `OPTIONAL MATCH` clauses,
  comma-separated patterns, `WITH` projections, pattern predicates, pattern
  comprehensions and subqueries. It reads unlabelled middle addresses,
  reverse arrows, backquoted names, quantified relationships, quantified path
  patterns, shortest-path selectors and the legacy `shortestPath()` and
  `allShortestPaths()` functions. It counts the guard only as a whole `AND`
  term, never inside an `OR`, and only with `Pool` in that exact case:
  labels are case-sensitive, so `NOT mid:pool` guards nothing.
- Where the contract test says a walk starts. A start is an address the
  query pins: an inline `address` map, or an `address` comparison with a
  value in the node's own `WHERE` or in the clause, such as `=`, `IN` or
  `STARTS WITH`, with or without a function such as `toLower()` around it.
  Every end but the last of a shortest-path walk is a start too, even when
  the test reads no pin on it. Any other walk with no pin is a listing, not a
  trace, and only its middle is checked.
- The contract test fails a `FLOWS_TO` walk that leaves its start or an
  address in its middle without the pool guard, on any edge but
  `REMOVED_LIQUIDITY`; a `FLOWS_TO` walk that leaves a `:Pool` on any edge but
  `REMOVED_LIQUIDITY`; a trace that does not also follow `SWAPPED` through an
  address in the middle; and any served route or open target, however its
  start is pinned, that is not one of the guarded shapes.

### Removed

- The seven `swap.*` properties on `FLOWS_TO` and the `DexTransaction`,
  `DexRoute`, `DexPoolFact` and `DexPairContribution` nodes are gone from the
  skills, the graph tools guide and the MCP server's graph hints. The graph no
  longer carries them: a swap's strength is on `SWAPPED`, and its reason,
  families, pools and route id are on its `SWAP` facts row. The recipes that
  filtered `FLOWS_TO` by swap stamp now read `SWAPPED`, `:Pool` and `SWAP`.

### Changed

- The `graph_query` tool description, its `query` argument and the two graph
  prompts name the new topology edges and facts relationships, from one
  shared text.
- The facts property lists name `block_timestamp` on `SWAP` and
  `LIQUIDITY_*` rows as epoch milliseconds, as on `TRANSFER`, and name the
  matching `…price_missing` property per relationship.
- The route between two addresses and the open target carry the pool guard
  inside a quantified path pattern, in one fixed shape each. Use the shapes as
  written, changing only the addresses and the `RETURN`: the graph server
  recognises them. The `{0,4}` bound is part of the shape.
- The documented quantified-path recipe between two anchored addresses is
  now the open-target recipe: a route is served only with a shortest-path
  selector. The documented route recipes name their path `p` and their ends
  `a` and `b`, as the served shape does.

## [0.34.0] - 2026-09-27 — facts recipes for the transaction hash and the time window, live recipe run

### Added

- Three documented recipes anchored on the Robinhood day 2026-07-11 in
  `tests/fixtures/documented-recipes.json`: a `TRANSFER` lookup by `tx_id`,
  which on EVM networks is the `0x` transaction hash; a time window written
  as a bare `block_date` bound plus `block_timestamp` bounds in epoch
  milliseconds; and an address read with the caller's own day bound. The
  query corpus is regenerated with them (51 entries). Each carries
  `expect_rows: true`, so a live run must return rows for it.
- `tests/graph-recipes-live.integration.test.ts` runs every documented recipe
  and every query corpus entry against a live Chain Insights Graph endpoint
  when `CHAIN_INSIGHTS_LIVE_GRAPH_MCP_ENDPOINT` is set (token in
  `CHAIN_INSIGHTS_LIVE_GRAPH_MCP_TOKEN`, network in
  `CHAIN_INSIGHTS_LIVE_GRAPH_NETWORK`, default `robinhood`). Admitted recipes
  and every corpus entry must run, recipes marked `admits: false` must be
  refused with the remedy, and the anchored recipes must return rows under
  exactly their `RETURN` aliases. The product's pair anchor is asked for the
  first and the latest transfer of the tx recipe's pair. The suite is skipped
  when the variable is unset.

### Changed

- The `chain-insights-cypher` and `chain-insights-schema-evm` skills, the
  compatibility matrix, graph tools, the served schema hints and the
  investigation instructions name the third indexed predicate on `TRANSFER`,
  a bare `block_date` bound; say that `tx_id` is the transaction hash on EVM
  networks; and show the time window. No query's output column names change.
- The compatibility matrix rows for `tx_id`, the time window, the bare
  `block_date` bound and address equality name only the operators the
  backend accepts: `IN` and `BETWEEN` are refused, so a lookup
  of several transactions is one equality per query in one
  `graph_query_batch`, and a range is written with `>=` and `<`.
  `block_timestamp` takes `>=`, `>`, `<` and `<=` but not `=`, so one instant
  is written `>= x AND <= x`; `block_height` also takes `=`.

## [0.33.1] - 2026-09-26 — refreshed GitHub artwork

### Changed

- Updated the GitHub crime-scene illustration to the current Chain Insights cast.

## [0.33.0] - 2026-09-22 — docs: hosted topology limits and typed errors

### Changed

- `docs/graph-tools.md` and the `chain-insights-cypher` skill document the
  hosted topology limits (time budget, 4 concurrent topology queries,
  per-query memory limit) and the typed errors `topology_busy`,
  `query_timeout`, and `query_memory_limit`, with what to do for each. A
  stopped query means the question was too big, never that the data is
  missing — the difference between "ask a smaller question" and a false
  all-clear. Live on the hosted endpoint since 2026-09-14 (Chain Insights
  Graph 1.26.5); written then as 0.30.1 and unpublished until now.

## [0.32.0] - 2026-09-22 — feat: the served graph describes swap attribution

### Added

- The served schema, the `chain-insights-cypher` skill and
  [Graph tools](docs/graph-tools.md) now describe the swap stamp on
  `FLOWS_TO`: `swap.kind`, `swap.family`, `swap.deployment`, `swap.pool`,
  `swap.reason`, `swap.route_id` and `swap.interpreter_version`. Every name
  contains a dot and must be backquoted in Cypher, which is stated at each
  place the properties appear.
- The three stamp kinds are defined where an agent will read them. `swap` is a
  proven complete route; `swap_like` is a swap shape on a pool whose bytecode
  matches no reviewed family; `swap_unsplit` is real legs that could not be
  paired, with `swap.reason` naming why. `swap_unsplit` is explicitly **not**
  "no swap happened", because reading it that way produces a false negative.
- The detailed `DexTransaction` / `DexRoute` / `DexPoolFact` /
  `DexPairContribution` nodes and their `HAS_DEX_*` relationships are
  documented for the cases the stamp cannot answer, with the warning that
  route amounts are raw token quantities and not interchangeable with
  `amount_usd_sum`.

### Fixed

- The served schema claimed `FLOWS_TO` had no fields beyond `tx_count`,
  `amount_usd_sum`, `first_seen_timestamp` and `last_seen_timestamp`. It has
  carried the optional swap stamp since the verified DEX attribution work
  landed upstream, so an agent was told the capability did not exist.

## [0.31.2] - 2026-09-15 — fix: route evidence uses the early-stop shortest path search

### Changed

- `aml_address_risk` route evidence between the subject and the compare
  address (`connection_route_outbound`, `connection_route_inbound`) sends
  `-[:FLOWS_TO]-{0,4}` instead of `{1,4}`. For two different addresses both
  bounds return the same routes. The graph engine (Neo4j 5.26.27) plans
  `{0,4}` onto its early-stop shortest path search; the undirected `{1,4}`
  form read whole hubs and timed out at 10 s through a 2.15M-relationship
  hub, where `{0,4}` answered in 23 to 33 ms.
- `skills/chain-insights-cypher/SKILL.md` shows `{0,5}` for a route between
  two known addresses and keeps `{1,5}` for an open target.

## [0.31.1] - 2026-09-15 — fix: actionable error for an unreachable graph endpoint

### Fixed

- `cia mcp call` (and every command that reaches the Chain Insights Graph
  endpoint) now reports which endpoint was unreachable and why — connection
  refused, host not found, timeout, or TLS — instead of a bare `fetch failed`.
  A stale `graphMcpEndpoint` (for example a `debug` config pointing at a stopped
  local server) is now self-explaining, and points at the config key and the
  `CHAIN_INSIGHTS_GRAPH_MCP_ENDPOINT` override. Real backend errors (bounds
  rejections, payment-required, tool errors) are returned unchanged.

## [0.31.0] - 2026-09-14 — feat: slim FLOWS_TO field contract

### Changed

- The FLOWS_TO edge serves exactly `tx_count`, `amount_usd_sum` (total money
  flow, token and native value merged), `first_seen_timestamp`, and
  `last_seen_timestamp` (openspec `dozerdb-flows-to-slim-schema`). Transaction
  anchors resolve through `USE facts`; averages compute inline.
- Agent guidance (`src/mcp/proxy.ts`, `src/workspace/init.ts`) documents the
  four-field contract and the replacement recipes.

### Added

- `pairAnchorQuery`: first/last transfer between two addresses via the facts
  lane (`ORDER BY t.block_timestamp LIMIT 1`, both directions).
- `inlineAverageFlowQuery`: average transfer size computed at read time.
- Corpus regenerated (48 entries) with both recipes; dropped fields removed.

## [0.30.0] - 2026-09-08 — feat: subscription status, buy guard, pass hints

### Added

- `meta_subscription_status` local proxy tool: window end, daily allowance,
  consumed amount, and tier for the signed wallet (unavailable-shape when
  the server lacks the flag-gated tool; never throws).
- `cia buy day|month` with the no-admin-sink deposit pre-sign guard:
  "N days active; this deposit extends to M" + typed `DEPOSIT`
  confirmation, and USD-equivalent pass hints (the indexer TWAP computes
  the exact $CIA amount).

## [0.29.3] - 2026-09-07 — docs: rename the README banner asset

### Changed

- Banner asset renamed to chain-insights-github-crime-scene.png.

## [0.29.2] - 2026-09-07 — docs: crime-scene GitHub banner

### Changed

- README banner swapped for the agency crime-scene scene: the cast tracing a
  glowing fund-flow trail while the scammer flees with the coin.

## [0.29.1] - 2026-09-07 — docs: brand the README with the agency identity

### Changed

- README header now carries the agency banner and tagline, so users landing
  from chain-insights.ai get the same brand. Setup content is unchanged.

## [0.29.0] - 2026-09-03 — feat: serve Chain Insights through Robinhood Dozer GQL

### Added

- Bounded ISO GQL shortest-path route evidence for the Robinhood topology.

### Changed

- Public Cypher guidance, recipes, and the query corpus now use bounded ISO GQL.

### Removed

- Client-side shard merge and the retired federation component.

### Security

- Updated production dependency locks to clear npm audit findings.
## [0.27.5] - 2026-09-01 — fix: emit valid workspace query JSON

### Fixed

- Workspace initialization now preserves valid JSON quoting in its generated node-label query example.

## [0.28.0] - 2026-09-01 — feat: OPERATED_BY operator topology surface

### Added

- `OPERATED_BY` owner-to-operator topology edge across the compatibility
  matrix, the EVM schema skill, the graph tool guide, and the documented
  recipe corpus: direction, aggregate properties, topology-only scope, the
  canonical high-fan-in operator query, and the not-a-risk-label caveat.
- Contract test pinning the documented direction, network scoping, bounds,
  and the absence of any automatic risk-label claim.

## [0.27.4] - 2026-08-31 — ci: make docs self-contained

### Changed

- Moved Docs validation and architecture rendering helpers into this repository.
- Removed private cross-repository checkout and protected-branch commit-back from Docs.
- Docs now verifies that rendered architecture files are committed with their source changes.

## [0.27.3] - 2026-08-31 — ci: use hosted runners for docs and Scorecard

### Fixed

- Moved Docs to `ubuntu-latest` so it does not wait for the saturated x64 runner pool.
- Moved OpenSSF Scorecard to `ubuntu-latest`, as required to publish public score results.

## [0.27.2] - 2026-08-31 — ci: fix docs gate and scope workflow permissions

### Fixed

- Added the release guidance required by the scheduled README quality gate.
- Scoped write permissions to only the workflow jobs that commit changes.
- Added a direct link for private GitHub vulnerability reports.


## [0.27.1] - 2026-08-31 — fix: use production endpoint in agent setup

Fresh `cia --claude`, `cia --codex`, and `cia --hermes` setup now starts with
the hosted production Chain Insights Graph endpoint. Local endpoints remain
available only through explicit configuration.

### Fixed

- Removed the stale loopback endpoint from the installer-created config.

## [0.27.0] - 2026-08-31 — feat: separate workflows from MCP primitives

The CLI now separates high-level CIA workflows from low-level GraphRAG MCP
access so each command group has one clear purpose.

### Added

- `cia workflows` to discover high-level CIA workflow tools.
- `cia workflow aml-address-risk` to run the address-risk workflow with JSON
  output and version selection.

### Changed

- `cia mcp` now documents low-level GraphRAG access and remote tool discovery.
- README, documentation, generated workspace guidance, and shipped skills now
  describe the workflow and GraphRAG command boundaries.

### Removed

- `cia mcp aml-address-risk`; use `cia workflow aml-address-risk`.
- High-level AML execution through `cia mcp call aml_address_risk`; use the
  workflow command instead.

## [0.26.0] - 2026-08-31 — change: scope tool discovery to networks

The CLI now keeps address-risk screening under `cia mcp`. Network capability
output reports only the tools advertised for each network by Chain Insights
Graph.

### Changed

- Removed the root `cia aml-address-risk` command.
- Added per-network tool discovery to `cia network <name>` and the network
  capability tables.
- Updated CLI, workspace, documentation, and skill examples for the current
  `USE topology` and `USE facts` graph split.

## [0.25.0] - 2026-08-31 — feat: improve CLI output and tool versioning

The CLI now presents graph results in a readable terminal format and supports
explicit machine-readable output. AML tool contracts can be pinned separately
from the package version.

### Added

- `--json` output for graph and AML CLI commands.
- Human-readable graph result summaries and aligned result tables by default.
- `v1` routing for `aml_address_risk`; omitted versions use the latest contract.
- CLI, MCP schema, and documentation coverage for AML tool versions.

## [0.24.2] - 2026-08-31 — fix: make CLI command paths self-guiding

The CLI now keeps its command tree consistent and shows the relevant command
help when an invocation is incomplete.

### Added

- `cia aml-address-risk` as a direct shortcut for address screening.
- Automated help coverage for every public command node and leaf.

### Changed

- Incomplete command invocations now print the affected command's usage and
  options.
- Unknown MCP tools now point users to `cia mcp tools --refresh`.
- Configuration get/set leaves now include descriptions in their help.

## [0.24.1] - 2026-08-31 — fix: clarify CLI network and tool catalogs

The CLI now separates the user network overview from the detailed MCP
capability matrix and labels remote GraphRAG tool discovery clearly.

### Changed

- `cia networks` shows network status and dataset coverage without repeating
  the tool matrix.
- `cia mcp networks` labels its tool column as Chain Insights tools.
- `cia mcp tools` identifies its remote GraphRAG tool catalog and cache period.
- Tool descriptions wrap cleanly instead of being cut off mid-word.

## [0.24.0] - 2026-08-31 — feat: improve first-run CLI onboarding

The CLI now uses `cia` consistently in public help and guidance. Users can
inspect one network directly and create a local payment wallet with an
explicit private-key backup confirmation.

### Added

- `cia network <name>` for details about one supported network.
- `cia wallet create` for local wallet generation.
- A colorized, aligned wallet backup warning with a plain-text fallback.

### Changed

- Wallet creation keeps the generated key in memory until the user enters
  `BACKED UP`.
- Wallet guidance explains the encrypted local storage path and recovery limit.
- Public CLI help, errors, payment guidance, and command examples use `cia`.

## [0.23.0] - 2026-08-30 — release: ship the focused CLI and MCP surface

The first public release keeps the install-to-first-screen path focused on
AML screening and graph facts. Local workspaces, the local server, and graph
visualizations are deferred until they are ready for general use.

### Removed from the public surface

- `cia init`, `cia serve`, and `cia viz` commands.
- MCP Apps graph resources, visualization metadata, and graph attachments.
- Public workspace, graph-report, and visualization instructions and docs.
- The unused MCP Apps runtime dependency and bundled graph template.

### Changed

- Default MCP proxy behavior is stateless.
- `cia status` reports configuration and Graph connectivity without a local
  server or workspace.
- README, architecture docs, shipped skills, and tests describe only the
  supported first-release workflow.

## [0.22.3] - 2026-08-30 — fix: make fresh installs usable

A new installation now connects to the hosted Chain Insights Graph by default.
Users can run `cia networks` immediately after installing the package. Local
development remains available through an explicit loopback endpoint override.

### Changed

- Use `https://mcp.chain-insights.ai/` as the CLI and workspace default.
- Keep `http://127.0.0.1:8012/mcp` available for explicit local development.
- Update the first-run documentation, acceptance contract, and release smoke
  test to cover zero-configuration hosted use.

## [0.22.2] - 2026-08-30 — fix: align hosted MCP tests with production

Hosted Chain Insights Graph now exposes the Robinhood network and the current
`topology` and `facts` scopes. The release smoke path and production-facing
tests use those current capabilities.

### Changed

- Default fresh workspaces to the hosted `robinhood` network.
- Update hosted MCP smoke checks and CLI tests to use the production endpoint.
- Remove stale staging endpoint references from mocked tests.
- Replace retired `live_topology` assumptions with `USE topology`.

## [0.22.1] - 2026-08-30 — chore: prettier formatting baseline (#349)

`npm run lint:format` is declared over the whole tree but had never been
enforced: 114 tracked files carried pre-existing formatting drift. This
establishes the baseline so the check is meaningful from now on.

### Changed

- Formatting only (prettier: quotes, semicolons, indentation, markdown table
  alignment and emphasis normalization) across src, tests, bin shims, scripts,
  workflows, docs, and shipped skill files. No behavior change.
- Added `.prettierignore` for the files that must not be reformatted:
  `CHANGELOG.md` (append-only history), `tests/fixtures/` (byte-pinned
  contracts), and `src/viz/templates/graph.html` (hand-authored bundled UI
  template that prettier would inflate ~13x).

### Validation

- Fixture byte-pins verified unchanged (sha256) and full local gate green.
- `npm run lint:format` now passes and stays in the local + CI-reproducible
  gate.

## [0.22.0] - 2026-08-30 — feat!: remove the local Bittensor devkit (#342)

The devkit (deterministic local Chain Insights Graph backend: StarRocks,
Memgraph, importers, Bittensor fixture data, lite Go MCP server) is removed,
together with its CI workflow, npm script tiers, probe tests, and all
user-facing devkit documentation. The hosted free tier (`graph_query` daily
allowance, visible via `meta_usage_status`) is the supported way to use
Chain Insights without running local infrastructure.

### Removed

- `devkit/` (74 tracked files) and `.github/workflows/devkit-smoke.yml`.
- The `devkit:smoke`, `devkit:smoke:parity`, `probe:capability`, and
  `test:devkit` npm script tiers.
- The devkit-gated capability-matrix and route-evidence probe tests.
- Devkit sections in README, development, debugging, and architecture docs.

### Changed

- The `meta_usage_status` primitive-backend fallback hint no longer names
  the devkit.

## [0.21.3] - 2026-08-30 — chore: public-repo hygiene sweep — private references removed (#281)

Completed the hygiene sweep: private repository names, internal epic/
migration numbers, and internal module paths no longer appear in the
CHANGELOG, source comments, devkit sources and scripts, test fixtures,
architecture context docs, or the rendered docs inputs. Functional CI
references (the vendored docs workflow's private checkout) are
intentionally retained. Historical CHANGELOG entries were edited in place
with neutral phrasing ("internal epic", "the upstream pipeline"); no
behavioral change.

### Changed

- Documentation, comments, and fixture metadata only. No runtime behavior.

## [0.21.2] - 2026-08-30 — docs: adopt the No Code of Conduct (#341)

`CODE_OF_CONDUCT.md` is replaced with the [No Code of
Conduct](https://nocodeofconduct.com) text (canonical stub plus the short
tenets and contact information), per the maintainer's decision in #341.
The file stays at the repository root so GitHub's community profile keeps
detecting it.

### Changed

- `CODE_OF_CONDUCT.md` content.

## [0.21.1] - 2026-08-30 — docs: README opening — AML/forensics positioning, MCP access, free tier (#343)

The opening paragraph now states what the product actually is: AML and
forensics infrastructure reached over a hosted Chain Insights Graph MCP
endpoint. It drops the claim that we manage workspaces (a workspace is an
optional plain local folder, created with `cia init`), confirms the graph
report/viz surface, and puts the free tier — a daily graph-query allowance
with no payment setup — in the first screen along with the fastest first
call.

### Changed

- README opening paragraph and quickstart sequence.

## [0.21.0] - 2026-08-30 — feat: reviewed truth proposals

Reviewed investigation findings can become evidence proposals.
They never become a final label.

### Added

- `buildTruthProposal` refuses self-review and model-only evidence.
- Mutual TLS paths stay in config. Secret bytes are not logged.

## [0.20.0] - 2026-08-30 — feat!: remove `cia monitor` (case tracking and dossiers)

**Removed in this release (no deprecation window):** the `cia monitor`
command family is gone. It rendered case dossiers from local case
documents only and never read chain data, so it did not earn its place
in a lean production surface. Dossiers, run logs, and
`.chain-insights/monitor/` state are no longer produced;
`docs/monitoring.md` and the monitor component documentation are
removed. Workspaces that contain monitor artifacts from earlier
releases keep them on disk; nothing reads or rewrites them.

### Removed

- `cia monitor` and every subcommand (`run`, `status`, `render`,
  `init victim`, `case add/list/add-seed/remove-seed/close`).
- `src/monitor/`, `tests/monitor/`, `docs/monitoring.md`, and
  `docs/architecture/components/monitor.md`.
- The `monitor` module entry from the architecture module table and
  the monitor workspace section from the workspace docs.
- `.chain-insights/monitor/` from the guaranteed workspace layout in
  the stability policy. Exit code `2` stays defined for batch-style
  commands but no current command exits `2`.

## [0.19.1] - 2026-08-28 — feat: kind-aware facts admission + partition metadata

The devkit mirrors the production facts partition-pruning gate: every facts
`TRANSFER` query must carry a bare `block_date` bound, a `tx_id` equality/IN,
or an address filter (a 90-day recency window is auto-applied). Height /
timestamp-only ranges, function-wrapped `block_date`, and `block_date` inside
an `OR` arm are rejected with a remedy error. The stale
`facts_address_features_view` mapping, `AddressFeature` label, and
`HAS_FEATURE` edge are removed (the view was dropped by migration 0033);
`Address` stays a TRANSFER endpoint only. The mapping gains
`partition_column` / `partition_granularity` metadata.

### Changed

- `USE facts` cost-shape gate is kind-aware (bare `block_date`, `tx_id`,
  address), mirroring production; rejection errors name the remedy.
- Address-only facts queries compile with a bare `block_date >= now − 90
  days` floor (`FACTS_RECENCY_WINDOW_DAYS`); `block_date`-bounded and
  `tx_id` queries keep lifetime semantics.
- `docs/graph-query-compatibility.md` states the admitted shapes, the window
  default, and the new rejection rows.

### Removed

- `facts_address_features_view` mapping + fixture (migration 0033); the
  `AddressFeature` label and `HAS_FEATURE` edge are unmapped.

## [0.19.0] - 2026-08-26 — breaking: networks follow GraphRAG MCP

CIA no longer hardcodes Robinhood as the only public network. It lists
what GraphRAG advertises. `network=` is a string. GraphRAG refuses a
miss.

### Changed

- `meta_network_capabilities` mirrors every GraphRAG network and
  overlays the seven public CIA tools. Layers stay `{}`.
- `network` tool args accept any non-empty string. Call
  `meta_network_capabilities` first. CIA does not invent a default.
- Empty or missing GraphRAG list returns no networks.
- Address-risk skill and workspace schema notes teach the same rule.

## [0.18.22] - 2026-08-24 — fix: teach bounded hop lambdas

The Cypher skill now shows the three Memgraph hop-lambda forms. Each
form keeps an explicit hop bound of 5 or less.

### Changed

- `chain-insights-cypher` teaches 2-arg, 3-arg, and weighted 4-arg hop
  lambdas. No unbounded `*BFS`. No official Memgraph write recipes.

## [0.18.21] - 2026-08-23 — fix: public agent skill set

Agent installs now ship a short address-risk skill, two GraphRAG schema
skills, and a Memgraph Cypher skill. Upgrades remove six stale skill
copies without touching user skills.

### Added

- `chain-insights-schema-evm` — EVM / Robinhood GraphRAG map.
- `chain-insights-schema-bittensor` — Bittensor GraphRAG map. Not a public
  hosted MCP network claim.

### Changed

- Rewrote `chain-insights-address-risk` around `aml_address_risk` only.
- Rewrote `chain-insights-cypher` as Memgraph dialect only. No query cookbook.
- Claude Code, Codex, Hermes, and local installs use one reviewed skill
  allow-list.

### Removed

- `chain-insights-bittensor-cypher`
- `chain-insights-developer-experience`
- `chain-insights-investigation`
- `chain-insights-monitoring`
- `ci-status`
- `test-chain-insights-graph`

## [0.18.20] - 2026-08-23 — feat: signed burnhole wallet proof

CIA attaches `X-CIA-Wallet-Proof` on Graph MCP calls when a wallet is loaded.
The till stays on MCP. CIA does not add a quota gate.

### Added

- EIP-191 `cia-mcp-permit` header for burnhole permits.

## [0.18.19] - 2026-08-22 — docs: public production Graph URL

Docs-only change. No behavior change.

### Changed

- Hosted endpoint examples now use public production
  `https://mcp.chain-insights.ai/` (host root, no `/mcp` path).
- The npm package default is still local `http://127.0.0.1:8012/mcp`.

## [0.18.18] - 2026-08-15 — docs: public-surface cleanup

Docs-only changes. No behavior change.

### Changed

- Billing wording: Chain Insights Graph bills by billable units (dropped
  the legacy query-time contrast).
- Shell snippets now state they target Linux (bash); they work as-is on
  macOS, on Windows use WSL.
- Endpoint examples use a placeholder host; hosted endpoints are operator
  configuration, never package defaults.

### Removed

- Retired hosted staging endpoint URL and tester-activation notes from
  README and docs.
- "Pre-Staging And Release" README section and internal workspace
  references (release-orchestration internals, staging workflow mentions);
  the architecture C4 model no longer includes internal systems — diagram
  re-render follows via the docs subsystem.

## [0.18.17] - 2026-08-14 — skill: BFS-first connectivity checks

Docs-only change to the Bittensor Cypher skill. No behavior change.

### Added

- `skills/chain-insights-bittensor-cypher/SKILL.md`: new "Connectivity
  Checks: BFS First" section — one bounded `*BFS` path query for
  address-to-address connectivity, shard narrowing via `time_scope`.

## [0.18.16] - 2026-08-14 — state-of-the-art: adoption surface

Docs and README polish. No behavior change.

### Added

- README quickstart: `npx` one-liner, install, `cia init`, `cia networks`,
  plus a recorded terminal demo (`docs/images/quickstart-demo.svg`).

### Fixed

- README intro no longer says "traces fund flows" — trace tools were
  retired in 0.18.7; it now describes graph-query exploration.

## [0.18.15] - 2026-08-14 — state-of-the-art: quality gates

Lint and coverage plumbing. No behavior change.

### Added

- `npm run lint` (oxlint) and a Lint step in `verify.yml`. First-pass result:
  0 errors, warnings only. Prettier config included for formatting
  (`npm run format` / `lint:format`, advisory — not CI-gated, no mass
  reformat).
- v8 coverage via `npm run test:coverage`: json-summary + lcov, with ratchet
  thresholds measured on 2026-08-14 (lines 73, statements 72, functions 79,
  branches 69 — only raise them). Coverage summary lands in the CI job
  summary; lcov uploads as an artifact.
- `pr-title.yml`: conventional-commit PR title check.

### Fixed

- The 0.18.14 entry below advertised a `dependency-review.yml` workflow; it
  was removed hours later (#311) because the repo's Dependency graph is not
  enabled. It returns once the graph is on.

## [0.18.14] - 2026-08-14 — state-of-the-art: release automation and supply chain

CI/release plumbing. No behavior change.

### Added

- `release.yml`: on a push to `main` whose `package.json` version has no tag
  yet, CI creates the `v<version>` tag and a **draft** GitHub Release with
  generated notes and a CycloneDX SBOM attached (`sbom.cyclonedx.json`).
  Draft-only by design — a human reviews and publishes; npm publication stays
  behind the manual publisher gate.
- `dependency-review.yml`: PR dependency-diff review, failing on
  high-severity advisories.

### Changed

- All GitHub Actions across every workflow are now pinned to full commit
  SHAs (docs, devkit-smoke, and project-board-add workflows previously used
  tag refs).

## [0.18.13] - 2026-08-14 — state-of-the-art: community health

Contributor-facing surface. No behavior change.

### Added

- Root `CONTRIBUTING.md` with setup, PR rules, and check commands.
- `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1 by reference).
- GitHub issue templates (bug report, feature request) with blank issues
  disabled and a security-report contact link.
- Pull request template with the release-metadata checklist.
- `.github/CODEOWNERS` (single maintainer for now).
- `docs/stability.md`: the stability and deprecation policy covering CLI
  exit codes, the seven public MCP tool names, workspace layout, config
  keys, and how deprecation works.

## [0.18.12] - 2026-08-14 — state-of-the-art: package metadata

Packaging and metadata pass. No behavior change.

### Added

- `license: MIT` in `package.json`. Matches the existing LICENSE file.
- `publishConfig` with public access and provenance for npm publishing.
- `sideEffects: false`. No `src/` module runs import-time side effects.
- `publint` and `@arethetypeswrong/cli` dev dependencies.
- `lint:package` and `check:types-resolution` scripts, wired into the
  Verify workflow after the Build step.
- README badges: npm version, CI, OpenSSF Scorecard, and license. Each
  badge links to its live page.

## [0.18.11] - 2026-08-14 — architecture diagram drift fix

Docs-only change. No behavior change.

### Fixed

- C4 model drift: `caseManager` now points at `src/monitor` and
  `installer` at `bin/install.cjs` (previously `src/cases` / `src/install`,
  neither of which exists).
- Re-rendered the structurizr PlantUML/SVG/PNG outputs so the committed
  diagrams match the current model.

## [0.18.10] - 2026-08-14 — post-cut consistency pass

Docs, skills, and dependency cleanup after the detector-cell/watchlist cut
(#300) and the `cia monitor watch` cut (#305). No behavior change.

### Removed

- `@duckdb/node-api` dependency. The DuckDB store was retired in the earlier
  cut; the package had zero importers left in `src/`.
- `limitFromParams` in `src/config/limits.ts`. Dead code: its only callers
  were the retired detector params path.

### Fixed

- Acceptance docs now match the real CLI surface: `cia viz [source-id]
  --data <file>` (served URL, not a written-file path), `cia serve` instead
  of the never-built `dist/server.mjs`, loopback-only `http://` endpoint
  override, and `cia wallet import` overwrite refusal with the `--force`
  path documented.
- README: `cia monitor` renders dossiers on an external schedule, and the
  tool table lists all seven tools including `meta_help`.
- Architecture docs: dropped the retired `chain-insights.duckdb` data file,
  the phantom `mcpAuthToken` config key, the Export Builder container and
  trace/Obsidian flows in the C4 model, and tracing wording in the context
  overview; added the real `graphMcpMode` config key; corrected the
  workspace marker name (`.chain-insights/workspace.json`) and component
  test-file headers; filled the `federation` component placeholder.
- Skills: removed the phantom `--include-attachments` CLI flag from the
  address-risk example, reworded retired trace-tool framing, dropped the
  retired reviewer-approval label path, fixed the exit-2 wording
  ("isolated case failure"), and removed duplicated sentences.
- `docs/monitoring.md` and `docs/acceptance/mcp.md`: `cia monitor status`
  shows the last run (failed passes are recorded too), and the structured
  log path is `~/.chain-insights/runtime/logs/mcp-proxy.jsonl`.

## [0.18.9] - 2026-08-14 — monitor slim-down: watch loop removed

`cia monitor` is now one-shot only: `monitor run` renders every open case's
dossier and exits, and an external scheduler (cron, pm2 `cron_restart`, or
an agent harness's scheduled tasks) owns the interval.

### Removed

- `cia monitor watch`, the self-scheduled interval loop. Schedule
  `cia monitor run` instead — see the "Scheduling" section of
  `docs/monitoring.md`.
- The `intervalSeconds` monitor config key. Its only consumer was `watch`;
  existing configs that carry it are still read (the key is ignored).
- Dead residue from the earlier monitoring cut: the shared JSONL reader
  (`src/monitor/jsonl.ts`), unused workspace path constants (alerts,
  watchlist, probe, review, detections, DuckDB store paths), and the
  case-document dirty/traced markers (`markCaseDirty`, `markCaseTraced`,
  `dirty_since_timestamp`, `last_traced_at_timestamp`), which had no
  production callers.

## [0.18.8] - 2026-08-13 — devkit parity pins post-cut contract

The devkit parity smoke now pins the post-cut capabilities contract: the
CLI's public view reports no networks against the bittensor-serving devkit
(robinhood-only public surface, by design), while the devkit backend's own
document still advertises `bittensor` with the topology/facts layers.

### Fixed

- Devkit parity smoke crashed (`IndexError`) reading the pre-cut
  `cia mcp networks` shape; it now fetches the backend capabilities document
  directly and asserts both sides of the cut contract.

## [0.18.7] - 2026-08-13 — ACP/CIA production cut

The production cut retires the internal detection realm and the fund-flow
trace tools, reduces `cia monitor` to case tracking only, and collapses the
public surface to one robinhood graph with seven tools.

### Removed

- Detection realm (`src/detection/`) and the experimental internal tools
  `aml-scam-corridor-trace`, `aml-exchange-likeness`, and their detection
  findings plumbing. The detection scan CLI (`cia detect`) is gone too;
  detection now surfaces through the curated label set that supervises
  `aml_address_risk`.
- Detection limit keys from `src/config/limits.ts` (corridor, attribution,
  poisoning, fake-token, exchange-likeness caps).
- The public trace tools `aml_trace_victim_funds`, `aml_trace_deposit_sources`,
  and `aml_trace_suspect_funds`: CLI subcommands, `chain-insights.trace.v1`
  contract, limit keys, and the `chain-insights-trace-funds` skill. Fund-flow
  work now runs through `graph_query` / `graph_query_batch` with
  `USE topology`.
- The monitor detection/watching surface: detector cells, review/approve,
  alerts, watchlist, and label export are retired. `cia monitor` now tracks
  cases only: `run`, `watch`, `render`, `status`, `init victim`, and
  `case add|list|add-seed|remove-seed|close`. The `monitor:uat` devkit
  script is retired with it.

### Changed

- `meta_network_capabilities` collapses to one public `robinhood` network
  with `layers: {}` and seven public tools
  (`aml_address_risk`, `graph_query`, `graph_query_batch`,
  `meta_network_capabilities`, `meta_usage_status`, `meta_help`,
  `wallet_balance`).
- Docs and skills that referenced the removed surface are swept to match.

## [0.18.6] - 2026-08-08

### Changed
- Docs CI: nightly schedule (03:05 UTC) instead of every push to main.

## [0.18.5] - 2026-08-05 — codeql-action 4.37.3 -> 4.37.4

### Changed

- `github/codeql-action/{init,analyze,upload-sarif}` pinned SHA moved from
  `e4fba868` (v4.37.3) to `f205ea1c` (v4.37.4), across `security.yml` and
  `scorecard.yml`.

Combines dependabot #284, #285 and #286. They could not merge on their own:
the release gate requires a version bump plus a CHANGELOG entry on every
pull request, and a workflow-only change has no `package.json` to bump. All
three were stuck behind a gate they had no way to satisfy.

## [0.18.4] - 2026-08-05 — retire three empty acceptance stubs

### Removed

- `docs/acceptance/detection.md`, `federation.md`, `monitor.md`. Each held
  685-694 bytes with exactly two non-placeholder lines: a `---` rule and a
  "See components/x.md" pointer. Every scenario section read "No acceptance
  evidence detected for this component".
- The generator that emitted them is retired (rbmk
  `docs-reusable.yml:106`), so nothing recreates them and nothing will fill
  them in. They surfaced as `placeholder,no-triples` in the RBMK vault
  review queue.
- The other six acceptance docs are real authored scenarios and are
  untouched. `docs/acceptance/` remains a sanctioned category.

## [0.18.3] - 2026-08-05 — patch three production dependency vulnerabilities

### Security

- `ip-address` 10.2.0 -> 10.4.0. Three **high** SSRF and trust-boundary
  bypasses: leading-zero octets decoded as decimal while resolvers decode
  them as octal; a CIDR suffix suppressing special-use classification; and
  misclassified IPv4-mapped/NAT64 IPv6 addresses.
- `fast-uri` 3.1.4 -> 3.1.5. **High** — host confusion via a backslash
  authority introducer.
- `hono` 4.12.32 -> 4.13.0. **Moderate** — ReDoS in the CORS middleware via
  `Access-Control-Request-Headers`.
- `postcss` 8.5.22 -> 8.5.25 pulled in by the same resolution.

All semver-compatible; `npm audit fix` with no `--force`. Lockfile only.
`npm audit --omit=dev` now reports 0 vulnerabilities.

npm Audit is a REQUIRED check, so these three were blocking every pull
request in this repository, not just one.

## [0.18.2] - 2026-07-31 — per-workflow billable-units usage on aml_* responses

### Added

- **Usage block on every `aml_*` workflow response**
  (`src/lib/usage-accumulator.ts`): `aml_address_risk`,
  `aml_trace_victim_funds`, `aml_trace_suspect_funds`, and
  `aml_trace_deposit_sources` each make many internal `graph_query_batch`
  calls to answer one question. Every response now carries a `usage` block
  (`billable_units`, `query_count`, `truncated_queries`) totaling those
  internal calls, so downstream pricing and cost-aware callers see the real
  cost of the workflow, not just of `graph_query` itself.
- Capture point: each tool wraps its MCP client once
  (`wrapClientForUsageTracking`) before making any internal calls; the
  wrapper observes `graph_query_batch`/`graph_query` responses in transit
  and totals them, without changing what any call returns. A backend that
  does not yet emit billing fields contributes 0 units but still counts the
  query — this never blocks or fails a workflow.
- `usage` lives inside `facts` for `aml_address_risk`
  (`chain-insights.result.v1`) and at the top level of structuredContent for
  the three trace tools (`chain-insights.trace.v1`, which has no `facts`
  wrapper) — same key name, same place in each schema's factual payload.

## [0.18.1] - 2026-07-31 — client-side billable-units recount

### Added

- **Billable-units recount** (`src/lib/recount-units.ts`): counts the rows,
  nodes, and edges in a query payload the same way the server bills them.
  Clients can recount their own results to verify a bill. Audit-parity test
  proves the recount equals the server-reported `billable_units`.
- **README**: new "Billing: billable units" section — what a unit is, how to
  recount, and how to page with `LIMIT`/`SKIP` when a result is `truncated`.

## [0.18.0] - 2026-07-31 — money-trail enrichment for risk, tracing, and reports

### Added

- **Risk screening** (`aml_address_risk`): when an address sits on a known
  money trail, the result now carries a `money_trail` block — whether it is
  the operation's own plumbing or just touched the funds, how many hops from
  the source, and where the trail ends (exchange, mixer, bridge). Addresses
  off any trail are unaffected.
- **Suspect tracing** (`aml_trace_suspect_funds`): when the target is a known
  source, the trace is answered instantly from the precomputed money trail
  instead of re-walking the graph, stamped with the investigation round it
  came from. Live tracing stays the default for everything else and can be
  forced with `live`.
- **Graph reports and dossiers**: money-trail steps and trail-end shortcuts
  now render as their own labelled layer, distinct from ordinary fund flow.

## [0.17.1] - 2026-07-30 — monitor: :OnMoneyTrail family rename with dedup re-key

- fix(monitor): the graph-layer node-label family `:Attributed` is renamed
  `:OnMoneyTrail` (money-trail graph rebuild, projection version bump). The
  label probe's overlay vocabulary (`OVERLAY_FAMILIES`, `label-probe.ts`)
  now recognizes `OnMoneyTrail` and drops `Attributed`; severity stays
  `context` under the new name (`severityForFamilies`); the label-text ->
  family map (`attribution_peripheral`/`attribution_funder`) now resolves
  to `OnMoneyTrail`.
- fix(monitor): a new one-time transparent re-key pass (`migrateFamilyRename`,
  wired into `withStore` alongside `migrateLabelSourceRefs`) maps any
  pre-existing `watchlist_hits` row already shaped `address|Attributed|source`
  to `address|OnMoneyTrail|source`, idempotently, on store open — so the
  graph rebuild's `:OnMoneyTrail` label cannot mint a fresh, non-colliding
  `source_ref` for an address already known under the retired `:Attributed`
  family (the #270 retro-flood class, one layer further than the Plan 3 D3
  label-text guard).

## [0.17.0] - 2026-07-30 — monitor: overlay-family severity on label alerts

- feat(monitor): the label probe (`src/monitor/label-probe.ts`) now reads
  `labels(a) AS families` alongside the free-text `a.labels` property, and
  derives a `severity: 'alert' | 'context'` from the graph's node-label
  overlay (`extractFamilies`, `severityForFamilies`) — never from the label
  text itself, so a future label-text rename cannot move severity.
  `Scam`/`Mixer`/`Bridge`/`Poisoned`/`Propagated` alert; `Attributed` alone
  and/or `Victim`/`Exchange` alone are `context`; no overlay family at all
  (labels-text-only) stays `alert`, the conservative prior behavior.
  `AlertEvent` and `WatchlistHit` gain the optional `severity` field,
  populated for `watchlist_label` alerts only (label-governance Plan 3, D2).
- fix(monitor): cutover-proof label dedup re-key — the #270 retro-flood class
  guard (label-governance Plan 3, D3). `source_ref` for label hits is now
  `address|family|source` instead of `address|label|source`, and the
  monotone label baseline keys freshness on `(family, source)` too — both via
  a strict label-text vocabulary (`vocabularyFamily`/`familyForLabel` in
  `src/monitor/label-probe.ts`) that maps the retired v2 detector text
  (`attack_attributed`) and its v3 replacement (`attribution_transport`)
  to the SAME family (`Scam`), so a label-text rename can never mint a
  fresh, non-colliding ref for an address already known. A one-time,
  transparent migration (`migrateLabelSourceRefs`, wired into `withStore`
  the same way as the existing `migrateAbsoluteDocKeys`) re-keys
  pre-existing `trigger='label'` `watchlist_hits` rows on every read-write
  store open; unmappable legacy label text keeps its old ref unchanged.

## [0.16.0] - 2026-07-29 — Permit2 payments on Robinhood Chain + payment-asset preference

- feat(mcp): the x402 payment client now accepts Permit2-based `upto` offers
  on Robinhood Chain (`eip155:4663`, RPC `https://rpc.mainnet.chain.robinhood.com`)
  alongside Base Mainnet — no viem chain-registry entry is needed, the x402
  SDK resolves RPC per CAIP-2 chain ID directly.
- feat(mcp): `CHAIN_INSIGHTS_PAYMENT_ASSET_PREFERENCE` (comma-separated
  symbols or addresses, e.g. `CHOICE,USDG,USDC`) re-orders a 402 response's
  `accepts` offers before the payment scheme picks one, so an operator can
  route payments to a preferred asset without a server change. New pure
  `src/mcp/payment-asset-preference.ts` module (`orderPaymentOptions`).
- fix(mcp): when a Permit2 allowance is missing for an asset/network this
  client cannot auto-approve (anything other than USDC on Base), it now
  throws a clear error naming the token, the canonical Permit2 address
  (`0x000000000022D473030F116dDEE9F6B43aC78BA3`), and the exact `approve(...)`
  call — instead of silently attempting the Base-only auto-approval flow.

## [0.15.5] - 2026-07-28 — ci: README lint becomes a hard gate

- ci: drop `--warn-only` from the vendored docs workflow README lint,
  matching the root `docs-reusable.yml` hard-gate flip. The README already
  passes the anchored 11-section check.

## [0.15.4] - 2026-07-28 — docs: knowledge layer migration — skill into docs, README to standard

- docs: migrate the retired repo knowledge skill into authored docs:
  new `docs/architecture/data-contracts.md` (tool surface, search limits,
  endpoint rules, shared-graph model, detection scanner contract, devkit
  contract) and `docs/architecture/operating-rules.md` (repo invariants,
  findings rules, CI gotchas, method ownership); the stub
  `docs/architecture/components/monitor.md` and `detection.md` are now
  fully authored from the same source.
- docs: rewrite `README.md` to the RBMK 11-section standard (purpose,
  boundaries, dependencies, architecture, setup, run, configure, test,
  debug, release, links); the generated workers marker region is replaced
  by a hand-maintained module table.
- docs: remove all `<!-- gsd: ... -->` generation markers; architecture
  docs are human-authored from here on.
- ci: slim the vendored `docs.yml` to match the upstream docs-reusable
  slim-down — the gsd architecture generator, the claude CLI step, and the
  knowledge-skill autorefresh are retired; the README lint and C4 render
  steps stay.
- chore: delete the retired knowledge skill directory. No shipped product
  skill (`chain-insights-*`, `ci-status`, `test-chain-insights-graph`) is
  touched.

## [0.15.3] - 2026-07-28 — adopt dependabot batch 2026-07-28 (10 PRs)

- chore(deps): adopt the mcp-and-payments group (#266): `@modelcontextprotocol/ext-apps`
  1.7.4 → 1.7.5, `@modelcontextprotocol/sdk` 1.29.0 → 1.30.0, `@x402/evm` and
  `@x402/fetch` 2.19.0 → 2.20.0, `viem` 2.55.5 → 2.55.10.
- chore(deps): `hono` 4.12.31 → 4.12.32 (#243), `@hono/node-server` 2.0.11 → 2.0.12
  (#242), `@duckdb/node-api` 1.5.5-r.1 → 1.5.5-r.2 (#241).
- chore(deps-dev): adopt the tooling group (#259): `@types/node` 26.1.1 → 26.1.2,
  `tsdown` 0.22.13 → 0.22.14.
- ci: adopt GitHub Actions bumps: `actions/checkout` 7.0.0 → 7.0.1 (#249),
  `actions/setup-node` 4/6.4.0 → 7.0.0 (#248), `ossf/scorecard-action`
  2.4.3 → 2.4.4 (#247), `github/codeql-action/upload-sarif` 4.37.1 → 4.37.3
  (#246), `github/codeql-action/analyze` 4.37.1 → 4.37.3 (#245); `github/codeql-action/init`
  is moved to 4.37.3 as well because CodeQL fails when its actions are not all on
  the same version. SHA pins and version comments updated to match.

## [0.15.2] - 2026-07-28 — retire dominant_asset/asset_usd_totals from the FLOWS_TO contract

- chore: `dominant_asset` and `asset_usd_totals` are address-level features
  computed on demand, not FLOWS_TO edge payload — the upstream pipeline write path
  no longer writes them, so the advertised MCP schema text (`proxy.ts`,
  `init.ts`, the chain-insights-cypher skill) stops listing them and the
  dormant `dominant_asset` constituent-merge rule is dropped from the
  federation client merge. Keeping them in the schema text advertised fields
  that queries would never return, which is worse than a shorter schema: agents
  write queries against what the schema promises.

## [0.15.1] - 2026-07-28 — the action log now records CLI tool calls, not just proxy ones

- fix: the action log was installed only on the MCP proxy's remote client. Every
  `cia` command builds its own client, so an unattended instance driven by
  `cia monitor watch` produced an empty log while the feature appeared to work —
  a full ten-cell monitoring pass recorded nothing. The wrapper is now shared and
  installed on both client paths; the same pass records 24 entries. The failure
  mode mattered more than the missing rows: an audit log that is silently empty
  on the one path that runs unattended is worse than no audit log, because it is
  trusted.

## [0.15.0] - 2026-07-28 — label trigger & detector-cell cutover

- feat: watchlist label trigger — a diff-based probe in the watchlist pass
  raises `watchlist_label` when a watched address gains a new
  (label, source) pair from the platform's topology label overlay. One
  batched graph query per distinct network per pass; last-seen label sets
  live in the append-only canonical `logs/label-baseline.jsonl` (probe-
  cursor discipline); hits land in the canonical watchlist-hits log with
  `source_ref = <address>|<label>|<source>` (deduped, rebuild-safe).
  Bootstrap is silent: pre-existing labels are state, not events. Managed
  (`case:<id>`) entries name the owning case on the alert, so victim
  workspaces are covered with no victim-specific code.
- feat: `cia detect` and monitor cells for `address-poisoning`,
  `fake-token`, and `attack-pattern` print a deprecation warning
  (recorded as `deprecation` on the run document's cell outcome): these
  detections now run on the platform backend and surface via
  `watchlist_label` alerts and `aml_address_risk`. Mixer is untouched.
  Detection code stays as the cutover shadow reference.
- docs: `docs/monitoring.md` documents the platform-label flow and the
  mixer-only monitor detector set.
- devkit: monitor smoke asserts the label probe's silent bootstrap on real
  fixture labels, a seeded label delta alerting exactly once (dedup across
  runs and rebuild), and the deprecation warnings (absence for mixer).

## [0.14.1] - 2026-07-28 — scam-topology case -> label lifecycle

- feat: `cia monitor export labels` emits the frozen
  `chain-insights.curated-labels.v1` contract — one row per (address, label)
  from approved docs with columns
  `address,network,label,case_id,decision_id,doc_ref,decided_at_timestamp,reviewer`.
  Case-doc roles map seed -> `scam_seed`, candidate_intermediate -> `mule`,
  candidate_deposit -> `deposit_endpoint`; unknown roles are skipped with a
  warning; detector docs keep their classification as the label with an
  empty case_id. `decision_id` is the content-addressed decision filename
  stem, so downstream importers can dedup full-snapshot re-exports.
- feat: case findings docs carry per-address cluster roles — the bootstrap
  trace writes the full initial cluster (seeds included) for review; later
  docs carry only new corridor entrants and operator-added seeds. Approvals
  feed only candidate_intermediate addresses back into the corridor seed set.
- feat: `monitor status` lists open cases and marks a scam-topology case
  `-> closable` once its cluster is labeled and its managed watchlist
  entries have been dormant for `render.dormant_after_days`. Close remains a
  human action.
- feat: `case close` keeps the case's `managed_by` watchlist entries as the
  dormancy tripwire and says so; a new `case_reactivated` alert (deduped via
  the canonical watchlist-hits log) fires when an activity hit lands on a
  managed entry of a CLOSED case, naming the case and address. No
  auto-reopen.
- devkit: monitor smoke asserts the curated-labels envelope and provenance
  columns, the reworked U8 role-typed bootstrap doc, and a new close-keeps-
  tripwire phase.

## [0.14.0] - 2026-07-28 — victim lane & event-driven tracing

- feat: monitor config gains `profile: "operator" | "victim"` and
  `trace_mode: "interval" | "on_movement"` (absent profile = operator;
  resolved default interval for operator, on_movement for victim); detector
  `cells` may now be empty.
- feat: event-driven tracing — in on_movement mode `traceCase` runs only for
  never-traced (bootstrap), probe-marked-dirty, or forced cases
  (`monitor render --force`, new `monitor run --force-trace`); skipped cases
  record `trace_skipped_reason: "no_activity"` in the run document.
- feat: cluster auto-watchlist — every successful trace upserts the case's
  cluster (seeds, intermediates, deposit endpoints; never exchanges) as
  `managed_by: "case:<id>"` watchlist entries, refreshing and pruning per
  trace; manual entries are never touched and case close keeps managed
  entries.
- feat: activity probe — one cheap query per network over all watched
  addresses on `last_activity_timestamp > cursor` with per-shard MAX merge;
  hits are canonical (rebuild-safe), emit `watchlist_activity` alerts, and
  mark the owning case dirty. Probe cursors live in append-only
  `logs/probe-cursors.jsonl`.
- feat: `cia monitor init victim --case-id <id> --network <net> --seed
  <addr...>` one-shot victim bootstrap (refuses to clobber an existing
  monitor config); `monitor status` is profile-aware.
- docs: `docs/monitoring.md` restructured victim-first.

## [0.13.3] - 2026-07-28 — devkit U6 snapshot-on-change

- test: monitor smoke U6 asserts the snapshot-on-change contract (no second
  snapshot file for an unchanged topology; run document records
  confirmed_unchanged) — verified against a fully regenerated devkit fixture
  (131 pass, 0 fail).

## [0.13.2] - 2026-07-28 — uniform epoch-ms timestamps in the render layer

- fix: `_timestamp` fields are epoch milliseconds everywhere — the render
  layer (verdict, dossier, notes) formats them directly and the unit-guessing
  `toSeconds` heuristic is removed; `monitor render` passes `Date.now()` (ms)
  so the Generated line and ACTIVE/DORMANT arithmetic use one unit.
- feat: `chain-insights.trace.v1` evidence edges now carry
  `first_seen_timestamp`/`last_seen_timestamp` (epoch ms) projected as the
  min/max over their contributing traced hop rows, so case verdicts date
  ACTIVE/DORMANT from real edge timestamps (omitted when the source rows
  lack them).
- devkit: seeded FLOWS_TO edges carry production-shaped properties
  (`first_seen_timestamp`/`last_seen_timestamp` in ms, tx id anchors,
  amount/count), and the monitor smoke asserts the rendered dossier headline
  carries a sane date.

## [0.13.1] - 2026-07-27 — dossier verdict + dedupe fixes

- fix: dossier verdict handles mixed timestamp units (case documents carry
  milliseconds, trace docs seconds) — no more far-future DORMANT dates; when
  traces carry no edge timestamps the headline reads "no movement observed
  since monitoring began <date>".
- fix: dossier deduplicates paths revisited by the victim and suspect traces —
  funds-destination totals count each path once, and exchange deposit
  endpoints aggregate one row per deposit→exchange pair with a path count.

## [0.13.0] - 2026-07-27 — monitor investigation output

- feat: human-readable investigation output per open case under
  `published/cases/<case_id>/` — a Markdown dossier with an ACTIVE/DORMANT
  headline verdict, funds-destination summary by terminal endpoint class,
  exchange deposit endpoints with labels, scammer-cluster address list, a
  bounded Mermaid money-flow diagram, and links to the HTML graph reports;
  per-address notes under `addresses/`; and an append-only, idempotent
  `timeline.md` (one line per alert).
- feat: change-triggered re-trace — on case change (new snapshot content,
  case edits, or new alerts) the render pass re-traces the case seeds as
  victim funds and as suspect funds through the standard trace tools and
  persists `chain-insights.trace.v1` artifacts under `cases/<id>/traces/`;
  unchanged cases skip tracing entirely (render state in
  `.chain-insights/monitor/render-state.json`).
- feat: `cia monitor render [--force] [case_id]` renders on demand;
  `monitor run` and `monitor watch` run the render pass automatically after
  case tracing, with per-case error isolation.
- feat: `render.dormant_after_days` monitor config (default 30) controls the
  DORMANT threshold.

## [0.12.1] - 2026-07-27 — monitor lifecycle hardening

- feat: review decisions are content-addressed and append-only. Decision files
  are named `<docHash8>-<decision>.review.json` from the findings doc's
  workspace-relative path (no same-millisecond collisions), decision docs
  record a workspace-relative `doc_path`, and a second decision for the same
  doc is refused unless `--force` supersedes it with a NEW decision recording
  `supersedes` — the prior file is never rewritten. Exports and case-address
  unions follow the effective (non-superseded) decisions.
- fix: reviewed copies are keyed by doc identity (`<docHash8>-<basename>`),
  and approve/reject refuse any path outside the workspace `detections/` tree.
- fix: `monitor case close` goes through the case state machine — a missing
  case reports `no such case`, re-closing is a warning no-op that preserves
  the original `closed_at_timestamp`, and the case-id shape is validated in
  every case command before any path join.
- feat: alert sinks are bounded by `alerts.hook_timeout_ms` (default 30s) —
  a hung webhook is aborted and a hung exec hook is killed, logged as a sink
  failure, and never fails the run.
- fix: `monitor review list` and label export skip unreadable or malformed
  findings/decision files with a warning instead of failing wholesale.
- fix: alert ids are sequenced per `run_timestamp`, so a mixed-run batch
  cannot mint duplicate `alert_id`s; dust hits are deduplicated by hit key
  within a single probe batch.
- fix: derived-store doc keys (`ingested_docs`, `findings`,
  `finding_addresses`, replay cursors, finding-trigger `source_ref`) are
  workspace-relative, with transparent migration of legacy absolute keys on
  store open — moving the workspace no longer re-ingests or re-alerts.
- fix: report table cells escape `|` and flatten newlines so an error message
  cannot break the Markdown table.

## [0.12.0] - 2026-07-27 — monitor store and runner durability

- fix: watchlist-hit dedup now survives `monitor rebuild`. Hits are appended
  to the canonical `.chain-insights/monitor/logs/watchlist-hits.jsonl`; the
  DuckDB `watchlist_hits` table is a pure replay index, so a rebuilt store no
  longer re-alerts every historical hit.
- fix: alerts are at-least-once. The runner appends alerts to the canonical
  JSONL, commits the derived DB, and only then delivers sinks, marking each
  delivery in `alerts/emitted.jsonl`; undelivered alerts are re-emitted at the
  start of the next run instead of being lost to a crash.
- fix: every canonical JSON doc (snapshots, run docs, findings, case docs) is
  written atomically via tmp-file + rename, and a malformed doc found during
  ingest is quarantined to `<name>.corrupt` with a warning instead of wedging
  every later run and rebuild.
- feat: a PID lockfile at the workspace root excludes concurrent
  `monitor run`/`monitor watch` loops; a stale lock (dead pid) is taken over
  and a live holder makes the second run exit 0 with a log line.
- perf: ingest is O(new data). JSONL replay sources track byte offsets in
  `replay_cursors` (a torn tail is held back until complete), and snapshot
  ingest diffs against only the immediate predecessor file. `monitor rebuild`
  still removes the DB, so rebuild remains full replay from zero.
- fix: unchanged case snapshots are no longer re-written every run — snapshot
  content is hashed (run timestamp excluded) and the run doc records
  `confirmed_unchanged` with the hash; empty findings docs whose previous
  same-detector doc was also empty are skipped.

## [0.11.22] - 2026-07-27 — monitor smoke reads the renamed timestamp fields

- fix: the devkit monitor smoke still read `run_ms`, `last_block_timestamp_ms`,
  `seeds_added_at_ms`, `at_ms` and `closed_at_ms` through `jq`, which the
  previous release renamed to `_timestamp`. Shell field reads are invisible to
  the typechecker, so the rename left them behind and two assertions failed
  against fields that were now always null. Reading a renamed field as null is
  also how an assertion can pass for the wrong reason, so this is worth more
  than the two visible failures suggested.

## [0.11.21] - 2026-07-27 — points in time are `_timestamp`, not `_ms`

- chore: renamed every internal identifier that names a point in time from
  the `_ms` convention to `_timestamp`, matching the serving-layer convention
  already used by Chain Insights Graph (`first_seen_timestamp`,
  `last_seen_timestamp`, `block_timestamp`, etc.). Elapsed-time/duration
  identifiers (`duration_ms`, `wall_clock_ms`, `scan_window_ms`) are
  unchanged — only points in time convert. Renamed directly with no
  compatibility shim, since Chain Insights is not yet in production: no
  external callers and no workspace history to preserve.
- fix: the public MCP tool argument `incident_timestamp_ms` on the
  `aml_trace_victim_funds`/`aml_trace_suspect_funds` family is now
  `incident_timestamp`, with `PUBLIC_MCP_TOOL_ALLOWED_ARGS` and
  `NUMERIC_ARG_KEYS` updated to match, and a new proxy test proving the
  renamed argument survives `normalizeRemoteToolArguments`'s allowlist
  filter instead of being silently stripped.
- Renamed identifiers include (non-exhaustive): `run_ms` → `run_timestamp`,
  `incident_timestamp_ms` → `incident_timestamp`, `seeds_added_at_ms` →
  `seeds_added_at_timestamp`, `decided_at_ms` → `decided_at_timestamp`,
  `generated_at_ms` → `generated_at_timestamp`, `emitted_at_ms` →
  `emitted_at_timestamp`, `from_ms`/`to_ms` → `from_timestamp`/
  `to_timestamp`, `created_at_ms`/`closed_at_ms`/`updated_at_ms`/
  `acked_at_ms`/`at_ms` → `..._timestamp`, `last_scanned_at_ms` →
  `last_scanned_at_timestamp`, `last_block_timestamp_ms` →
  `last_block_timestamp`, `since_ms` → `since_timestamp`, `first_seen_ms` →
  `first_seen_timestamp`, `last_seen_ms` → `last_seen_timestamp`, `ts_ms` →
  `timestamp`, and the federation merge fields `bucket_start_ms`/
  `bucket_end_ms` → `bucket_start_timestamp`/`bucket_end_timestamp`
  (matching the corresponding upstream graph-property rename).
- Persisted on-disk shape changed: DuckDB column names in
  `src/monitor/store.ts`, the canonical JSON on `case.json`/`alerts.jsonl`/
  checkpoints/run docs, and `detection/checkpoint.ts` state now use the
  `_timestamp` names. An existing local `.chain-insights/` workspace is
  incompatible with this release; rebuild with `cia monitor rebuild` or
  recreate the workspace.

## [0.11.20] - 2026-07-27 — optional action log for unattended runs

- feat: optional append-only JSONL action log of every MCP tool invocation,
  gated behind the `CIA_ACTION_LOG` environment variable and off by default.
  Each entry records the tool name, arguments, outcome, duration, and any
  `warnings`/`search_limits` the result surfaced — the signal an operator or a
  later reviewing agent needs to audit what ran unattended and tell "found
  nothing" from "hit a cap" without re-running anything. A log write can never
  fail or stall the tool call it observes: errors are swallowed, and the write
  is bounded by a short internal timeout so a pathological target path cannot
  hang the caller.

## [0.11.19] - 2026-07-27 — a case's seeds are no longer fixed at creation

- feat: `cia monitor case add-seed <case-id> --address <addr...> [--note]` and
  `cia monitor case remove-seed <case-id> --address <addr...>`, backed by
  `addCaseSeeds` / `removeCaseSeeds`. Investigations grow — an operator wallet
  surfaces, an intermediate coldkey funds the same exchange deposit — and until
  now the only route was hand-editing canonical `cases/<id>/case.json`, which is
  meant to be a fallback rather than the only door. Both commands are idempotent
  (re-adding an existing seed is a no-op, not an error), both validate against
  the same chain-address allow-list the watchlist uses so nothing outside it can
  reach a query builder, and a case can never be left with zero seeds.
- feat: seed mutations are recorded on the case — `seeds_added_at_ms`
  (address → when it became a seed) plus a `seed_events` timeline carrying the
  `--note`. That is what explains a corridor discontinuity to whoever reads the
  case later.
- fix: **a widened aperture is no longer reported as movement.** Case movements
  are diffed against the previous snapshot, so adding a seed made the next run
  report every newly visible address as a new hop — a fabricated forensic claim
  that funds moved at a timestamp when they did not. Snapshots now record which
  seed(s) reached each address (`via_seeds`), and the diff separates the two:
  reachable from a pre-existing seed → movement; reachable only from a
  newly added seed → **scope expansion**, surfaced as `scope_expansions_count`
  on the run document, `movement = 'scope_expansion'` in the derived store, and
  a `case_scope_expansion` alert. The split lives in the pure diff, so
  `cia monitor rebuild` rederives it identically. Classification signals
  (`cashout_endpoint`, `frontier_candidate`) still fire for scope-expanded
  addresses and still reach the review queue — only the movement claim is
  withheld.
- feat: `add-seed` / `remove-seed` are refused on a closed case. The run loop
  re-traces only open cases, so a seed added to a closed one would sit in
  canonical JSON with no snapshot behind it and silently rewrite what was
  investigated and when. There is no reopen path: a closed investigation that
  needs to grow is a new case.
- docs: `docs/monitoring.md` and the monitoring skill gain the seed-mutation
  lifecycle and the movement-vs-scope-expansion rule; the case sections no
  longer imply seeds are fixed at creation.
- devkit: `smoke-monitor.sh` Phase I expands its known-answer theft case with
  `case add-seed` instead of hand-editing `case.json`, and asserts the phantom
  -movement guard on real data — zero movements and zero `case_movement` alerts
  for the widened scope, accounted for as scope expansion instead, quiet again
  on the next idle re-run. New Phase J covers the guards: removal cannot empty a
  case, a Cypher-shaped address never reaches canonical JSON, the narrowed seed
  set is traced on the next run, and both mutations are refused on a closed case
  with the canonical document left untouched.

## [0.11.18] - 2026-07-27 — search bounds are tunable, bounded, and visible

- feat: every search bound in the investigation and detection tools is now a
  named knob with a published default and a hard ceiling, instead of a constant
  compiled into one call site. The motivating case was measured, not
  hypothetical: on a real high-fan-in deposit the reverse-trace row cap of 500
  left the origin unreachable at four hops, while 5000 closed the full
  deposit-to-origin chain in about six seconds. The cap, not the depth, was the
  binding constraint — and a value that generous would be badly wrong on a
  quieter chain. See `docs/search-limits.md` for the full table.
- feat: bounds resolve through four layers, highest first: the per-call
  argument, then `networkLimits.<network>` in the config file, then `limits`
  for all networks, then the per-network default table, then the built-in.
  Unattended monitor runs read the same two config blocks, with per-cell
  `params` remaining the most specific layer.
- feat: `aml_trace_deposit_sources` accepts `row_limit`; `aml_trace_victim_funds`
  and `aml_trace_suspect_funds` accept `per_address_limit`. Both are also
  available as `cia` flags. Detector bounds stay on `--param`.
- feat: trace results report `input.search_limits` — what was requested, what
  was used, the unconfigured default, and the ceiling — so a bounded search is
  visible without reading warnings. Truncation warnings now name the knob that
  bit and how much headroom it still has.
- change: a request above a ceiling is REJECTED with an error naming the knob
  and its limit, rather than clamped. A silently clamped search returns a
  result that reads as exhaustive when it is not, which is the same class of
  failure as the arbitrary truncation this work exists to fix.
- change: hop depth is bounded harder than any other knob, because its cost
  grows exponentially rather than linearly — three hops produced 5,201 paths
  against a real deposit where four produced 10,201, and five exhausted the
  graph backend's memory outright. Hop ceilings are at most 5 and never more
  than three above the shipped default, and they cannot be raised from the
  per-call layer; a per-network entry may lower a ceiling, but only a code
  change raises the absolute maximum.
- fix: the attack-pattern detector accepted any non-negative `max_hops`,
  `max_frontier`, or `max_rows` from a `--param` or a monitor config with no
  upper bound at all — a live way to hang the graph from a config file. All
  three are now range-checked.
- fix: `per_address_limit` and `row_limit` are registered in the MCP proxy's
  argument allowlist and in the CLI's numeric-argument set. An argument absent
  from either is silently dropped with no error; a contract test now proves,
  for every public tool, that each declared schema argument is allowlisted.
- note: defaults are unchanged. Every existing call that passes no override
  produces byte-identical query text and identical results, pinned by a test
  that asserts each default against its previously hardcoded literal.
## [0.11.17] - 2026-07-27 — devkit smoke: known-answer case tracking over a real theft corridor

- devkit: `smoke-monitor.sh` gains Phase I, a known-answer case-tracking
  scenario over a real theft corridor present in the pinned fixture (actors
  referenced by neutral on-chain role labels only). It asserts the exact
  baseline corridor from the victim seed (theft hop plus a near-equal 3-way
  split, all `propagated_scam`), expands the case with the second controlled
  wallet via the canonical `cases/<id>/case.json`, and asserts the
  convergence: the shared exchange deposit enters the corridor, raises
  `case_movement` and `frontier_candidate` alerts, and lands in the case
  findings document.
- devkit: the same phase proves the watchlist end to end on a case address —
  a watched deposit raises `watchlist_finding` (via the case findings doc)
  and `watchlist_movement` (via `case_movements`) on the next run, and both
  dedupe by `source_ref` across idle re-runs.
- devkit: regression rows for #232 — an idle re-run adds no pending reviews,
  and `review list` never lists a zero-findings document.## [0.11.16] - 2026-07-27 — deposit tracing keeps the highest-value paths when it truncates

- fix: `aml_trace_deposit_sources` capped each hop's reverse paths with a bare
  row limit and no ordering, so the backend returned an arbitrary slice of
  whatever matched. On a deposit with heavy fan-in that quietly discarded the
  largest flows into it — the routes an investigation is actually looking for —
  while keeping negligible ones, and raising `max_hops` made it worse rather
  than better, because deeper hops fan out wider and reach the cap sooner.
  Reverse paths are now ranked before the cap is applied, so truncation loses
  the least value-bearing routes first. A path is ranked by its narrowest edge
  rather than by a total: a route cannot carry more value than its bottleneck,
  and ranking by a sum would favour long chains of small transfers over a short
  chain of large ones.
- fix: the truncation warning now states what survived instead of only that
  something was cut — it reports the value of the weakest retained path, which
  is the upper bound on anything dropped, so it is possible to tell at a glance
  whether the missing rows could have mattered.

## [0.11.15] - 2026-07-27 — scheduling: recommend pm2 supervising `monitor watch`

- docs: the recommended standing-watch setup is now pm2 supervising
  `cia monitor watch` — the loop lives in `watch` (interval from the monitor
  config), and pm2 does the job it is built for: restart on crash, one log
  surface, one status command, boot persistence. Under this pairing `pm2 list`
  showing `online` simply means healthy, instead of the previous hybrid where
  the process read `stopped` between one-shot passes and the status needed
  explaining away. The hybrid — pm2 launching the one-shot `monitor run` via
  `cron_restart` — is now documented as an anti-pattern: it is one missing
  `autorestart: false` away from a hot loop that re-runs the full detector
  matrix continuously against metered graph allowance.
- docs: corrected the exit-code section — under `watch` the process never
  exits between passes, so per-pass exit codes are not visible to a
  supervisor. An isolated cell failure is recorded on the cell entry in the
  pass's run document and in `cia monitor status`, and the docs now say where
  to look instead of implying pm2 would flag it.

## [0.11.14] - 2026-07-26 — monitoring UAT asserts results, not exit codes

- fix: the monitoring acceptance suite asserted process exit codes where it
  should have asserted results. Four detector scenarios shared a single
  "did the run finish" check that passed whether a detector found everything
  or nothing — and tolerated a permanently failing detector — so two of the
  four scenarios had in fact never observed a finding. Every scenario now
  reads the run record, the findings document, the review queue, or the alert
  stream and asserts on its contents.
- fix: the scenario for "a second scheduled run only covers the new window"
  was specified but never implemented. It is now covered in both directions:
  an incremental detector must advance its checkpoint and report nothing for
  an empty new window, and a full-state detector must keep scanning in full
  while emitting only findings it has not already reported. Three consecutive
  runs over unchanged data, and a `--full` re-emit, are asserted end to end.
- fix: the two network views over one shared address-grain graph are now
  pinned by an executable case — each view must return only its own address
  family, with no overlap — so a regression to unscoped queries fails the
  suite instead of shipping.
- fix: added scenarios for a forced detector failure staying isolated while
  the run completes, for `watch` resuming after a hard kill with no lost or
  duplicated alerts, for the curated-import contract (an approved document
  carries a reviewer and identical findings; its unreviewed sibling does not),
  and for watchlist alerts de-duplicating across runs.
- fix: the local Bittensor development kit now serves both network views of
  its shared topology graph instead of refusing the EVM one, which is what
  made the network-scoping case testable at all. Its capability document
  advertises the second view with its facts layer off, matching the data the
  kit actually carries.
- fix: scenarios that genuinely cannot assert anything on the local fixture —
  the token-registry spoof case, the metered usage guard, and the exact
  remote-call count — now print an explicit skip naming the blocker and the
  unit test that covers them, instead of being silently absent or quietly
  passing.

## [0.11.13] - 2026-07-26 — monitoring is discoverable

- docs: new shipped skill `chain-insights-monitoring` routes an agent from
  "watch this" to `cia monitor` — workspace setup, the detector×network matrix,
  cases, the review→labels boundary, alerts and sinks, the watchlist, exit
  codes, and scheduling. Monitoring shipped across 0.11.x but no shipped skill
  mentioned it, so an agent installing Chain Insights could not discover it.
- docs: `chain-insights-monitoring/references/pm2-scheduling.md` documents
  scheduling a one-shot with pm2. `cia monitor run` performs one pass and
  exits by design, so `autorestart: false` is mandatory — pm2's default treats
  each clean exit as a crash and hot-loops the detector matrix. Also covers
  exit code 2 showing as `errored` (intended alerting, not a broken deploy),
  the separate `pm2 save` and `pm2 startup` persistence steps, and when to
  prefer pm2 over cron or `cia monitor watch`.
- docs: `docs/monitoring.md` gains the scheduling section (cron, pm2, `watch`)
  with a working `ecosystem.config.cjs`, full-state vs incremental detector
  semantics and why an unchanged run legitimately yields an empty findings
  document, the `--full` re-emit escape hatch, network scoping, and guidance to
  quarantine bad findings by rejecting rather than deleting them.
- docs: `chain-insights-cypher`, `chain-insights-bittensor-cypher`, and
  `docs/graph-query-compatibility.md` now state the shared-graph model
  explicitly: a chain's address spaces are two views over ONE address-grain
  topology graph split by the `Address.network` node property, so the `network`
  argument selects the graph and not the addresses inside it, and every
  non-exact `:Address` match must scope itself. Under `USE facts` the inverse
  holds — each network has its own backing database and `Address` carries no
  mapped `network` property at all.
- docs: `chain-insights-investigation` now routes standing-watch requests to
  the monitoring skill instead of improvising a loop around the AML tools;
  `test-chain-insights-graph` gains a monitoring UAT contract that will not
  misreport exit 2 or an empty findings document as a failure.
- docs: the `dist/` trap is called out in `chain-insights-developer-experience`,
  `docs/development.md`, and `docs/debugging.md` — `dist/` is gitignored, does
  not auto-rebuild, and is not rebuilt by `npm test`, so a stale build passes
  CI and ships a plausible wrong answer with no error. `docs/development.md`
  also documents worktrees for concurrent work.
- docs: README expands the monitoring section into the full command surface
  with the three non-obvious behaviors (one-shot, exit 2, empty-is-valid), and
  replaces a stale `USE facts` example that referenced the retired address
  feature surface.
- docs: `docs/investigation-workspaces.md` explains how a monitor workspace
  relates to an investigation workspace and when to keep them separate.

## [0.11.12] - 2026-07-26 — review queue only lists documents that have something to review

- fix: a detector run that found nothing still wrote a findings document, and
  that empty document was queued as a pending review. Full-state detectors emit
  one per suppressed cell on every run, so a standing monitor accumulated review
  items indefinitely without any of them containing a finding — an eight-cell
  hourly schedule added roughly 192 empty items a day, burying the handful that
  were real. Empty documents are no longer listed as pending review work. They
  are still written and still replayed by `monitor rebuild`, because they are
  provenance: the run record and the suppression count they carry remain intact.
## [0.11.11] - 2026-07-26 — detectors scope by address network

- fix: detector sweeps now scope their topology queries by the address network,
  so two network views over one shared address-grain graph no longer return
  identical findings. Previously the network argument selected the graph but
  not the subset of addresses within it, so an attack-pattern sweep for a
  chain's EVM view returned the same rows as its SS58 view — wrong-network
  attributions published as reviewable findings, at double the metered cost.
- fix: the change covers both the seed pull and the frontier expansion in
  attack-pattern (both endpoints of the downstream walk), and the
  degree-qualified candidate enumeration in mixer-likeness. Address-anchored
  lookups are unchanged: an exact address is already a unique key, and
  screening an EVM address under a chain's primary network name keeps working.
- fix: transfer-registry detectors (address-poisoning, fake-token) are
  unaffected — they read the bounded facts layer, which is already routed to a
  per-network database.

## [0.11.10] - 2026-07-26 — monitor address watchlist

- feat: `cia monitor` gains an address watchlist, so monitoring can answer
  "did any of this touch *my* addresses?" and not only "what is happening on
  the network". Manage it with `cia monitor watchlist add|list|remove`, or by
  hand-editing `.chain-insights/monitor/watchlist.json` — address plus network
  is the identity, and re-adding an address updates its note rather than
  failing. Enable the pass with a `watchlist` block in the monitor config; with
  no block, or with an empty watchlist, a run behaves exactly as before.
- feat: three triggers raise alerts on the existing stream (`alerts list`,
  `ack`, webhook and exec sinks, and the report): `watchlist_finding` when a
  detector sweep names a watched address, `watchlist_movement` when a tracked
  case's funds reach one, and `watchlist_dust` on a small incoming transfer
  below the configured ceiling — the opening move of address poisoning, which a
  network-wide detector may not flag on its own.
- feat: the cost profile is flat in watchlist size. The finding and movement
  triggers are answered entirely from data the run already produced locally and
  cost nothing extra; the dust check is one batched graph query per distinct
  network, so a 500-address watchlist costs the same as a 5-address one.
  Repeated runs with overlapping dust windows never re-alert the same transfer.
- feat: `cia monitor report` gains a Watchlist section listing each watched
  address with its hit counts by trigger; the section is omitted entirely when
  nothing is watched. Watched addresses and their hits live in the derived
  store and are rebuilt by `cia monitor rebuild` like everything else.
- note: monitoring deliberately never polls an address risk score. Risk is a
  final enrichment product you read about an address, not a monitoring input —
  polling it per watched address would spend metered allowance re-reading a
  downstream result instead of watching a threat.

## [0.11.9] - 2026-07-26 — detection: scheduled runs stop re-emitting findings the reviewer has already seen

- fix: three of the four detectors (`attack-pattern`, `fake-token`,
  `mixer`) accepted the scan window and discarded it, so every scheduled run
  re-derived and re-published its ENTIRE result set. Consecutive hourly runs
  produced identical finding sets — around two thousand duplicate findings per
  hour into `cia monitor review list` — while the scan checkpoint kept
  advancing, making an inert scan look incremental. Each detector now declares
  a `windowMode`. `address-poisoning` stays `incremental`: its dust transfers
  carry a date, so its checkpoint is real. The other three are `full-state`:
  they classify from cumulative graph state (degree metrics, taxonomy labels,
  the verified-asset registry) that carries no event timestamp, and bounding
  them by a window would make them wrong rather than cheaper — attribution
  needs the complete labelled seed set, a symbol collision needs both sides of
  the asset registry, and hourglass degree has no "became mixer-shaped since T"
  form. A full-state detector therefore keeps its full scan, no longer advances
  a checkpoint nothing reads, and emits only findings not already emitted for
  that network. A run over unchanged data now produces an empty findings
  document and adds nothing to the review backlog; the count of suppressed
  findings is recorded in the document's warnings rather than hidden. Genuinely
  new findings still surface on the next run, and `--full` re-emits everything
  so a lost backlog can be rebuilt.
## [0.11.8] - 2026-07-26 — monitor robustness: torn alert logs, read-only reads, path base (#212, #214)

- fix: a torn or truncated line in the append-only `alerts.jsonl` / `acks.jsonl`
  monitor logs (what a process killed mid-append leaves behind) broke the two
  readers in opposite directions. `cia monitor alerts list` swallowed the parse
  error and returned NO alerts at all — silent total data loss from the user's
  point of view — while the derived-store ingest threw on the same line, so
  every subsequent `cia monitor run` exited 1 at its final ingest step and
  `cia monitor rebuild` replayed the same bad line without recovering. Only
  hand-editing the JSONL cleared it. Both paths now share one line-tolerant
  reader: an unparseable line is skipped with a warning naming the file and the
  1-based line number, every other record survives, list and ingest agree on
  exactly which records survived, and `rebuild` recovers on its own. Tolerance
  is deliberately scoped to the append-only logs — a malformed detection
  findings document still fails loudly.
- fix: emitting an alert after a torn line appended onto it, because the torn
  line has no trailing newline. One crash therefore corrupted every alert
  emitted afterwards, not just the one being written. The log is re-terminated
  before an append, confining the damage to the single torn line.
- fix: `cia monitor status` and `cia monitor report` opened the derived DuckDB
  store read-write even though neither writes. DuckDB permits many concurrent
  read-only holders of a file but only one read-write holder, so two ordinary
  read commands conflicted with each other for no reason. Read paths now open
  read-only, falling back to a normal open when the database does not exist yet
  (read-only cannot create one). A lock conflict with a genuine concurrent
  `monitor run` ingest is retried briefly and then reported as an actionable
  message instead of a raw DuckDB IO error.
- fix: `cia monitor review approve` / `reject` resolved a relative document path
  against the current working directory, so the same relative path meant
  different documents depending on which subdirectory of the workspace you ran
  it from — it either failed outright or recorded a decision against the wrong
  base. Relative document paths now resolve against the discovered workspace
  root, matching the paths `cia monitor review list` prints.
- fix: monitor config loading treated ANY read failure as "no config file" and
  silently fell back to the built-in detector matrix. A permission or IO error
  therefore changed what was being monitored with no indication. Only a genuine
  missing file falls back now; anything else fails with a readable error.
- fix: the derived-store helper leaked its DuckDB instance handle — and with it
  the database file lock — if opening a connection failed after the instance was
  created.
- fix: CSV label export did not quote a field containing a bare carriage return,
  which terminates a record early for strict RFC-4180 readers.
- fix: in the monitor smoke script a failed hard assertion exited non-zero
  *without* printing its `MONITOR-SMOKE FAIL` row or the summary line, hiding
  the very failure it was there to report. Assertions now capture their exit
  status without aborting the run, and the script covers the torn-alert-log
  recovery path.

## [0.11.7] - 2026-07-26 — devkit graph_query parity: time_scope and the Asset label (#210)

- fix: the devkit graph backend rejected the `graph_query` / `graph_query_batch`
  `time_scope` argument as an unexpected property, because its tool schema never
  declared the field. The serving contract has accepted `time_scope` since
  0.10.15 and the mixer detector sends `time_scope=recent` by default, so
  `cia detect mixer` / `cia monitor mixer` cells failed against the devkit while
  passing against the hosted backend. Both devkit tools now declare `time_scope`
  and validate it with the serving contract's grammar
  (`lifetime | recent | since_ms:<n>`, malformed values rejected with the same
  message). The devkit serves a single topology graph, so every accepted
  directive resolves to the same covering shard.
- fix: the devkit graph mapping did not include the `Asset` node label, so the
  fake-token detector's asset-registry lookups failed to compile against the
  devkit. `Asset` is mapped to the assets facade view with the serving
  contract's property set, and the facade table is now created even when the
  local fixture does not ship an asset export — `:Asset` queries return an empty
  result instead of an unmapped-label error. Populating the asset fixture is a
  follow-up.
- fix: the MCP proxy's `graph_query` / `graph_query_batch` argument allow-list
  omitted `time_scope`, silently stripping it from pass-through calls so every
  caller received a lifetime-scoped result. Both tools now allow it.

## [0.11.6] - 2026-07-26 — fix trace query size cap crash on well-connected seeds (#209)

- fix: `aml_trace_suspect_funds`/`aml_trace_victim_funds` hard-failed with
  `query too large: maximum 32768 bytes per query` at moderate `max_hops` on
  well-connected seeds, forcing per-seed depth guessing. Root cause:
  `directEdgePropsQuery` and `reverseLeadsQuery` in `trace-funds.ts` each
  built ONE Cypher query with an `OR`-predicate per discovered flow edge /
  deposit address — a count driven by graph connectivity, not by
  `max_hops`. On a well-connected seed the edge-hydration query alone
  measured 55KB (confirmed live) while the depth-bounded path builders
  (`forwardExchangeQueries`/`backwardSourceQueries`, unchanged) stayed a
  few KB regardless of depth.
- fix: `directEdgePropsQuery`/`reverseLeadsQuery` replaced with
  `directEdgePropsQueries`/`reverseLeadsQueries`, which chunk the
  OR-predicate list into multiple queries that each measure under the
  32768-byte cap (with a safety margin for the `USE topology` prefix and
  transport overhead), sent in the same `graph_query_batch` call and merged
  client-side. A chunk that still fails to execute (e.g. a shard timeout)
  is surfaced as a `warnings[]` entry naming the failed query id — no
  silent partial result.
- test: `tests/trace-query-size-cap.test.ts` pins that every generated
  query for a 400-600 item edge/deposit set stays under the byte cap, and
  that small sets keep the legacy single-query id for compatibility.
  `scripts/generate-query-corpus.mjs` and the committed corpus fixture
  updated for the renamed builders (query text unchanged for the existing
  small corpus grid).
- verified live on the dev federation: seed
  `5D9yaXf5nqrzKHqgoWMYeKqEERthvftdJB7XkrwNgQzNGrYb`, which previously
  failed at `max_hops=4`, now succeeds at `max_hops=4` (410 edges) and
  `max_hops=5` (694 edges); `max_hops=3` is unchanged (9 edges, 2 exchange
  endpoints, 3 deposit candidates).

## [0.11.5] - 2026-07-26 — wire client-side shard merge into the graph read path (#217)

- feat: `mergeShardRows` (federation/merge.ts, shipped in #213/#218/#219 but
  never called) is now wired into every graph-read seam that can see
  `__shard`-tagged rows: `graph_query_batch` parsing in
  `scam-corridor-trace.ts`, `exchange-likeness.ts`, `trace-funds.ts`, and
  `public-tools.ts`, plus the single-query `graph_query` path in
  `detection/graph-client.ts` used by all detectors. A federated
  (thin-fan-out) response is now merged and stripped of `__shard` before it
  reaches any caller; a non-federated (single-shard) response passes through
  byte-identical — the merge is a true no-op when the server is not in
  fan-out mode.
- feat: added `src/federation/apply-merge.ts`, deriving `MergeOptions` from
  the query text already in hand rather than guessing: `aggregateKeys` from
  RETURN-clause `count`/`sum`/`avg`/`min`/`max` aliases, `orderBy`/`limit`
  from ORDER BY/LIMIT, and `orderKeyClass` (`invariant` vs `merge-affected`)
  from whether the sort key is a shard-invariant node property (`address`,
  `network`, `labels`, `is_exchange`, `risk_score`, `risk_level`,
  `identity_id`, `label_risk`). No filtering is added anywhere on this path.
- feat: batch `graph_query_batch` entries now carry `perShard`/`ordering`
  alongside `results` when a merge happened, so a caller reading the raw
  batch entry keeps the per-shard aggregate breakdown and the
  exact/approximate ordering marker instead of losing them silently. The
  single-query `graph_query` seam (`detection/graph-client.ts`) returns a
  bare row array with no envelope slot for this metadata — that limitation
  is documented in code rather than worked around.

## [0.11.4] - 2026-07-26 — aml_trace_deposit_sources: general upstream sources (#208)

- fix: `aml_trace_deposit_sources` no longer restricts the reverse traceback
  to exchange-funded upstream senders. The `source.is_exchange IS NULL`
  predicate silently dropped every non-exchange-funded path, so a deposit
  funded exclusively by non-exchange addresses reported `path_count: 0`
  even when the topology showed dozens of real inbound funders.
- fix: exchange-funded upstream sources are no longer discarded either. They
  are returned and classified as a distinguished subset (`role: 'exchange'`,
  `summary.exchange_count`, `exchange_exposure`) instead of being excluded
  from the result and instead of being misclassified as
  `candidate_suspect`/`candidate_intermediate` -- exchange hot wallets stay
  terminal per the existing exchange-terminal rule.
- fix: the `"No upstream sources were connected in the queried topology."`
  warning is no longer emitted when the reverse traceback queries
  themselves failed (a federation/partial-failure condition). A query
  failure is now reported as a distinct warning naming the failed query
  IDs and errors, so the tool never claims a clean negative finding when it
  actually means "the query could not be answered."
- Additive-only trace output: `paths[].source_is_exchange` is a new field;
  `exchange_exposure` is now populated (previously always `[]`);
  `chain-insights.trace.v1` shape is otherwise unchanged.
- tests: `tests/trace-deposit-sources-filters.test.ts` pins the query-builder
  and warning-text fixes; `tests/mcp-proxy.test.ts` updated to assert the
  fixed classification instead of the previous exchange-required query text.

## [0.11.3] - 2026-07-26 — federation merge exactness fixes

- federation: `combineEdge` now correctly merges every FLOWS_TO property the
  oracle differential harness checks, not just the four it special-cased
  before. `last_tx_id`/`first_tx_id` follow the constituent shard whose
  `last_seen_timestamp`/`first_seen_timestamp` won, instead of whichever
  shard happened to merge first. `avg_tx_size_usd` is recomputed from the
  merged `amount_usd_sum`/`tx_count` totals (guarded against divide-by-zero)
  instead of carrying one shard's partial average. `dominant_asset` is
  chosen from the constituent with the single largest individual
  `amount_usd_sum` via an N-way fold over all contributing shards at once —
  not a pairwise fold of a running accumulator, which cannot correctly pick
  a winner once more than two shards contribute. `price_coverage_ratio` is a
  tx-count-weighted mean across shards. `bucket_start_ms`/`bucket_end_ms`
  merge to the outer span `[MIN start, MAX end]` of contributing shard
  windows. Endpoint identity and lookalike flags are confirmed shard-invariant
  and pass through unchanged.
- federation: `MergedResult.perShard[shard]` is now an array of per-group
  entries instead of a single object keyed by aggregate name. A GROUPED
  aggregate (e.g. `RETURN counterparty, sum(...) AS usd`) previously
  collided when the same shard returned more than one group, silently
  losing every group but the last; the array representation can only grow,
  never overwrite.
- Found by the oracle differential harness (an internal differential audit)
  comparing client-merged federated results against a monolithic
  genesis-to-tip oracle graph.

## [0.11.2] - 2026-07-26 — shard-merge filter for oracle verification

- federation: `mergeShardRows` is now exported from the package entry point.
- federation: `scripts/merge-shards.mjs` reads shard-tagged rows on stdin and
  writes the merged result on stdout, so the oracle differential harness can
  verify the exact merge implementation that ships rather than a second copy.
  Not a public CLI surface — no bin entry, no command registration.
- Internal only: no change to any command, tool, or output.

## [0.11.1] - 2026-07-26 — client-side shard merge (internal)

- federation: `mergeShardRows` merges the per-shard results the Chain Insights
  Graph now returns when it fans a query out across shards — deduplicates
  nodes, sum-merges the same address pair into one lifetime flow, and re-sorts
  and re-cuts the limit globally rather than per shard.
- federation: aggregates that cannot be merged exactly (counts, averages) are
  reported per shard instead of as a single total, so a caller cannot mistake
  a partial for a lifetime figure.
- federation: results say whether their ordering is exact or approximate.
  Ordering by an address is exact after merging; ordering by a summed amount
  is not, because a flow ranked low in every shard can rank highest once
  merged.
- Internal only: nothing routes through this module yet, so there is no change
  to any command, tool, or output in this release.

## [0.11.0] - 2026-07-26 — cia monitor

- monitor: `cia monitor` command group for continuous coverage — `run`,
  `watch`, `status`, `case add/list/close`, `review list/approve/reject`,
  `report`, `export labels`, `alerts list/ack`, `rebuild`.
- monitor: DuckDB-backed derived store indexing runs, findings, cases,
  snapshots, movements, reviews, and alerts, with `cia monitor rebuild`
  reconstructing it from canonical workspace JSON at any time.
- monitor: incident-centric case tracking (`stolen-funds`, `scam-topology`)
  with run-over-run snapshot diffs, derived movements, cashout-endpoint
  alerts, and review-gated frontier expansion.
- monitor: review workflow stamping a reviewer identity onto an immutable
  copy under `detections/reviewed/`, feeding `cia monitor export labels`
  from approved decisions only.
- monitor: alert stream with webhook and exec sinks, best-effort delivery
  that never fails a run.
- deps: new dependency `@duckdb/node-api` for the monitor derived store.
- docs: new `docs/monitoring.md` continuous monitoring guide, linked from
  the README.

## [0.10.20] - 2026-07-25

- devkit: restore admission parity with the product server. The bundled
  `chain-insights-graph-devkit` had drifted from `graphrag-mcp` and accepted
  seven query shapes the product now refuses, so a developer could build and
  ship against the devkit and have the same query rejected in production
  (internal epic).
  Ported: (1) the topology read-statement opener allowlist, wired into BOTH
  the single-query and batch dispatch paths — the batch path had no opener
  check at all; (2) bracket-balanced edge-body scanning plus literal/comment
  stripping, so `{asset:"0..2"}`, `/*1..3*/` and `*1..1_000_000` can no longer
  forge a hop bound past the depth cap; (3) literal and comment blanking in the
  indexed-predicate check, with a carve-out for backtick-quoted bare
  identifiers; (4) the tier dot/colon-context guard; (5) the range-pattern
  backtick wrapper and `!=` arm; (6) endpoint-label binding in the SQL emitter.
  Adds parity suites (`internal/cypheradmit/parity_test.go`,
  `internal/devkitmcp/bounds_parity_test.go`) that assert the forged-bound and
  opener cases directly, verified red before green.

## [0.10.19] - 2026-07-25

- uat: the graph UAT could not pass and had not been able to since 2026-07-22.
  Two of its queries used shapes the platform had retired, so the steps failed
  before any assertion ran, and nothing surfaced it because the script is
  manual-only (not in any CI workflow).
  (1) The "facts address query" used a single-node `(a:Address)` match; the
  facts tier became TRANSFERS-ONLY in an upstream pipeline change (internal epic), so
  the compiler refuses it — "label Address is served only as a relationship
  endpoint". Address-grain `labels`/`is_exchange` live on the topology tier,
  where they are shard-invariant node properties, so the query moves there.
  (2) The topology query was an UNSCOPED `count(f)` over every `FLOWS_TO` edge —
  a cross-shard aggregate re-derivation that exceeds the planner cardinality cap
  (measured on dev: 1,460,339 edge rows against a 250,000 cap). Scoping it to
  the fixture address is also what the assertion actually wants. Verified live:
  flows=36, routing=bittensor.
  Confirmed pre-existing, NOT caused by the internal epic hardening epic, by A/B
  against two live servers with the same data: the pre-epic image refuses the
  topology query identically.
  SKILL.md's claim that "USE facts returns address facts" is corrected to state
  the transfers-only contract.

## [0.10.18] - 2026-07-23

- attack-pattern: fix a silent false-negative and a timeout, found by
  exercising the label economy end-to-end (internal epic). (1) The seed query
  matched `a.address_subtype IN [...]`, but the graphsync overlay never projects
  `address_subtype` onto Address nodes — it stamps the scam family as taxonomy
  NODE LABELS (`:Scam`, `:Poisoned`). Seeds are now matched by node label
  (default `:Scam`, operator-overridable via `--param seed_labels=Scam,Poisoned`;
  labels are charset-validated before interpolation). (2) The walk did one or two
  graph queries PER node and timed out on a wide graph; it now expands the whole
  BFS frontier per hop in one chunked `WHERE a.address IN [...]` query that also
  returns each downstream node's boundary flag. Live on bittensor: 0 → 1,572
  attributed findings from 43 `:Scam` seeds in ~47s (was a timeout).

## [0.10.17] - 2026-07-23

- All detectors are now parametrized like mixer: per-network default tables +
  operator `--param key=value` overrides, with the effective config echoed in
  `threshold_provenance`. address-poisoning: `dust_floor`, `scan_window_days`,
  `max_rows`. attack-pattern: `max_hops`, `max_frontier`, `max_rows`,
  `seed_subtypes` (csv), `boundary_keywords` (csv). fake-token: `max_pages`,
  `page_size`. Shared param coercion helpers live in `src/detection/params.ts`
  (numbers fall back to the default on malformed input; csv lists are trimmed
  and lowercased); mixer now uses them too.

## [0.10.16] - 2026-07-23

- mixer is now a flexible, parametrized tool. It ships per-network default
  hourglass thresholds (bittensor 50/50, bittensor_evm 20/20, generic 5/5 —
  tuned to each chain's degree density) and the operator overrides any knob via
  a repeatable `cia detect mixer --param key=value`: `min_in`, `min_out`,
  `max_candidates`, `time_scope`, `role_keywords`. Unset knobs fall back to the
  network default, then the generic default; the effective config is echoed in
  the findings document's `threshold_provenance`. The detection runtime gains a
  generic operator param bag (`DetectorParams`) threaded through `scan` and
  `thresholds`, so any detector can expose its own tunables. `classifyMixer`,
  `mixerScanBatch`, and `mixerScanCandidates` take an explicit `MixerConfig`.

## [0.10.15] - 2026-07-23

- mixer detector unblocked via `time_scope`. Its `degree_in`/`degree_out`
  candidate query is a node-metric projection that could not merge across the
  federated topology's temporal shards, so the batch scan errored. It now issues
  the query with `time_scope: "recent"` (live shard only), making the projection
  exact within that window — a deliberate live-window-vs-lifetime tradeoff for
  mixer candidacy (DEC-11/DEC-19). `graphQueryRows` gains an optional
  `timeScope` argument. Interim hourglass thresholds raised to 50/50 with a
  deterministic degree ordering so the qualifying set fits under the candidate
  cap (no silent truncation) on dense chains; hourglass-degree alone remains a
  weak signal pending balance-ratio/pass-through features. Verified live on
  bittensor: mixer runs federated-exact (was a hard federation error).

## [0.10.14] - 2026-07-23

- address-poisoning: network-aware lookalike matching + vanity-cluster evidence.
  The lookalike core now branches on address family — EVM (hex) still requires a
  shared prefix AND suffix, but Substrate ss58 addresses match on a long shared
  PREFIX only, because their trailing checksum can't be cheaply ground. This
  fixes a false-negative that hid a live campaign: the detector now surfaces a
  bittensor dusting operation of ~116 vanity addresses sharing the
  `5EYCAe5jLQhn6o…` prefix, impersonating a ~2M-TAO hot wallet across scores of
  victims. Findings gain `vanity_cluster_prefix` / `vanity_cluster_size`
  evidence (the campaign fingerprint), and the scan's underlying facts query is
  corrected to bind `from`/`to` as endpoint nodes (`(from:Address)-[t:TRANSFER]->
  (to:Address)`) rather than reading non-existent edge scalars. Findings remain
  reviewer-unset; the curated-import gate is unchanged.

## [0.10.13] - 2026-07-23

- Detection-to-CIA (internal epic), remaining detectors: `address-poisoning`,
  `attack-pattern`, and the mixer batch candidate-source now run through the
  same `cia detect <detector>` runtime as fake-token, completing the four-
  detector relocation from the upstream pipeline backend recipes.
  `address-poisoning` scans a bounded recent facts window for dust transfers and
  flags dusters that are vanity lookalikes (shared prefix/suffix) of a victim's
  real prior counterparties. `attack-pattern` walks downstream FLOWS_TO from
  seed-labeled bad actors (poisoning_duster / dusting_source /
  fake_token_contract) up to a bounded hop depth, stopping at infrastructure
  boundaries (exchange/bridge/mixer/contract/validator). `mixer` gains a
  degree-qualified candidate source so its batch `scan()` enumerates hourglass
  candidates instead of returning empty. All emit reviewer-unset
  `chain-insights.detection-findings.v1` documents — the curated-import gate is
  unchanged. Ported thresholds are recorded as tunables (DEC-7); full-history
  poisoning sweeps beyond the bounded window are marked truncated pending the
  time_scope follow-up (DEC-11). Backend recipes remain untouched (operator-
  gated retirement, DEC-9).

## [0.10.12] - 2026-07-23

- Detection-to-CIA (internal epic), first slice: a client-side detection runtime and
  the fake-token detector, relocated from the upstream pipeline backend recipe.
  `cia detect fake-token --network <net> [--full|--since-checkpoint] [--watch]`
  scans the verified-token registry (facts_assets_view) for symbol-spoof
  contracts and emits a `chain-insights.detection-findings.v1` document with the
  reviewer deliberately unset — the curated-import gate stays the only path to a
  label. Incremental checkpoints (`.chain-insights/detectors/`) advance only
  after a findings file is durably written. The mixer hourglass classifier core
  ships (candidate-driven, mirrors exchange-likeness); its interactive tool and
  batch candidate-source wiring land next. Findings schema gains the four
  relocated detectors' tool names + classifications; the rbmk import gate maps
  them to curated labels. Backend recipes are untouched (operator-gated
  retirement).

## [0.10.11] - 2026-07-22

- Facts tier is transfers-only end-to-end: remove the two documented
  single-node `USE facts MATCH (a:Address)` recipes (`recipe_facts_03`,
  `recipe_facts_17`) — the serving layer now treats `Address` as an
  endpoint-only facts label (valid on TRANSFER endpoints; bare single-node
  facts MATCH refuses with a typed unsupported-shape error) after an internal hardening epic
  migration 0034 dropped `facts_addresses_view`. Query corpus regenerated
  (91 entries).

## [0.10.10] - 2026-07-22

- Retire the last facts `AddressFeature`/`HAS_FEATURE` references: the two
  documented recipes (`recipe_facts_01`, `recipe_facts_16`) are removed from
  `tests/fixtures/documented-recipes.json` (query corpus regenerated, 92
  entries), and `docs/graph-tools.md` / `docs/graph-query-compatibility.md`
  now point lifetime address metrics at `USE topology` node properties. In
  lockstep with internal migration 0033, which drops `facts_address_features_*`
  and adds `facts_addresses_view` (internal epic).

## [0.10.9] - 2026-07-22

- Federation compatibility for the AML trace tools: `aml_trace_victim_funds`
  and `aml_trace_suspect_funds` were refused end-to-end on the multi-shard
  topology (`cross_shard_scalar_projection`) because their fan-out queries
  projected `r.<prop>` scalars in the final RETURN (edge maps, reverse-lead
  `ORDER BY r.amount_usd_sum`). All trace builders now project EDGE OBJECTS
  and unwrap `properties` client-side (`edgeProperties`); `direct_edge_props`
  gains exact lifetime edge totals from the federated sum-merge; reverse
  leads order client-side. Golden trace snapshots updated under
  SPEC-2026-07-22-FED-PLANNER.
- `aml_address_risk` lifetime features (`address_feature`) read from
  federated `USE topology` node-metric projections (13 metrics incl. the
  activity window, oracle-verified exact via the upstream pipeline planner) instead
  of `facts_address_features_view` via `HAS_FEATURE` — the view's last
  reader is gone (internal epic). Prompt strings and the public cypher
  skills drop the facts `AddressFeature` surface accordingly.

## [0.10.8] - 2026-07-22

- `aml_exchange_likeness` reads the lifetime profile (degree_in,
  total_in_usd) from federated `USE topology` node-metric projections instead
  of `facts_address_features_view` via `HAS_FEATURE`. The federation
  typed-AST planner (internal epic) re-derives multi-shard node metrics exactly
  (additive props summed across disjoint shard windows, degrees as distinct
  counterparty set unions), oracle-verified — removing the tool's last facts
  feature-view dependency (internal epic) and fixing the 2026-07-09 ~10x
  window-vs-lifetime divergence at the $50M threshold.
- Security: dedupe `@hono/node-server` to the patched 2.0.11 line via an npm
  override (the MCP SDK's nested 1.19.x copy tripped GHSA-frvp-7c67-39w9);
  `npm audit` clean at all levels. `npm audit fix` refreshed `body-parser`
  and `fast-uri` advisories.

## [0.10.7] - 2026-07-21

- Adopt the open npm dependabot PRs in one batch (#193, #192, #182, #173):
  `hono` 4.12.27→4.12.31, `@hono/node-server` 2.0.8→2.0.11 (via `npm update`,
  supersedes the PR's 2.0.10 target), `@x402/evm` 2.17.0→2.19.0, `@x402/fetch`
  2.17.0→2.19.0, `viem` 2.53.x→2.55.4, `@types/node` 26.0.1→26.1.1, `tsdown`
  0.22.3→0.22.12, `tsx` 4.21.x→4.23.1, `vitest` 4.1.9→4.1.10, and `typescript`
  6.0.3→7.0.2 (major bump, `package.json` range updated; the other bumps
  already satisfied their existing `^` ranges so only `package-lock.json`
  moved). Full suite (typecheck, build, test, release:check) green after the
  bump.

## [0.10.6] - 2026-07-21

- Ship the capped `facts_transfers_view` devkit fixture (internal epic): a full 23-day slice is ~1.38M rows / 256MB
  raw, too heavy for a devkit fixture, so the rbmk exporter
  (`scripts/devops/chain-insights-devkit/export_queries.py`) now emits a
  capped, address-scoped `TRANSFER` export instead — rows touching the
  devkit's own `facts_address_features_view` address universe (either
  `from_address` or `to_address`), within the fixture window, ordered
  `block_timestamp DESC, tx_id, event_index, edge_index`, `LIMIT 50000`.
  Result: 50,000 rows / 1.63MB gz, well under the git-blob part-split
  threshold, so it ships as a single `devkit/data/starrocks/facts_transfers_view.tsv.gz`
  (no `.part-NNN.gz` split needed at this size — the existing parts
  machinery in `render-manifest.py` would kick in automatically past
  40MB). `devkit/data/manifest.json` gains the new object entry.
  `devkit/scripts/validate-manifest.py` moves `facts_transfers_view` from
  `ALLOWED_UNEXPORTED_TABLES` to `REQUIRED_TABLES`, and
  `devkit/scripts/smoke-memgql-objects.py` drops it from its own
  `ALLOWED_UNEXPORTED_TABLES` mirror (added in 0.10.5) — the `TRANSFER`
  edge coverage probe now runs for real instead of being skipped.

## [0.10.5] - 2026-07-21

- Fix Devkit Smoke CI failure on `c292b6e` ("MemGQL object coverage
  failed: 1 failure(s)"): `devkit/scripts/smoke-memgql-objects.py`
  asserts every mapped node/edge is queryable through the live devkit
  MCP endpoint, but `TRANSFER`→`facts_transfers_view` is mapped while
  its fixture is legitimately unexported (the capped TSV export is a
  separate, not-yet-shipped operator-side step) — the coverage probe was
  failing on a gap `validate-manifest.py` already tolerates via
  `ALLOWED_UNEXPORTED_TABLES`. `smoke-memgql-objects.py` gains its own
  `ALLOWED_UNEXPORTED_TABLES` (a duplicated 1-entry set with a
  KEPT-IN-SYNC comment pointing at `validate-manifest.py` — kept simple
  rather than a cross-script import, since these are standalone
  operator scripts with no existing shared-module pattern): checks
  against exempted tables are skipped with an explicit `"skipped
  (fixture not yet exported): <table>"` stderr line and excluded from
  the failure count, while coverage still fails for any mapped table
  that is absent/unreachable and NOT in the exemption set (the
  underlying `graph_query` call still executes and still raises for
  every non-exempted table, unchanged from before — verified locally
  with a monkeypatched `graph_query` since no pytest harness exists for
  devkit Python scripts). No other script in the smoke chain
  (`starrocks-ddl.py` also iterates the mapping, but only emits DDL
  driven off manifest presence, never asserts live queryability) needed
  the same fix.

## [0.10.4] - 2026-07-21

- Retire the facts-scope `NeuronEndpoint`/`Hotkey`/`IPAddress` mappings and
  their dead fixtures (internal epic): `facts_neuron_endpoints_view`,
  `facts_neuron_hotkeys_view`, and `facts_neuron_ip_addresses_view` dropped
  from the warehouse (internal migration 0031) and stopped being exported by the
  internal fixture exporter tonight. Mirrors the upstream pipeline's mapping removal
  (`75ce9c96`/`67744b2f`): the devkit's vendored `mapping.json` drops the
  three node entries and the `HAS_NEURON_ENDPOINT`/`REGISTERED_NEURON`/
  `SERVED_FROM`/`OPERATED_FROM` edges (now byte-identical to
  the upstream pipeline's mapping.json), `compile_test.go` gains
  `TestNeuronShapesRejectedAsUnmapped` (all seven retired shapes reject as
  unmapped at compile time), and `testdata/facts-goldens.json` drops the
  seven neuron goldens (`recipe_facts_06..12`). `devkit/data/manifest.json`
  drops the three neuron fixture objects and their `tsv.gz` files are
  removed; `REQUIRED_TABLES` in `validate-manifest.py` shrinks to
  `{facts_address_features_view}` with a retirement comment — validated
  green: "validated 3 devkit fixture objects". No devkit import/smoke
  script hardcoded the three table names (manifest-driven), so none needed
  changes.
  `tests/fixtures/documented-recipes.json` drops `recipe_facts_06..12` (the
  corpus generator source, not just the fixture) and the regenerated
  `graph-query-corpus.json` shrinks 100 -> 93 entries. Reconciliation:
  the regenerated corpus's `documented-recipe` id set is now **exactly
  identical** to the upstream pipeline's `internal/graphmcp/testdata/
  chain_insights_query_corpus.json` mirror (both 93 entries, same ids) —
  the P5 Task 3 neuron/TRANSFER divergence is fully closed. The only
  remaining diff between the two files is pre-existing and unrelated to
  tonight's work: chain-insights's `addressProfileQuery` builder entries
  (params `{address: "corpus-address-a"}` and the quote-escaping variant,
  topology scope) project an extra `a.label_risk AS label_risk` field that
  the upstream pipeline's mirror lacks — a future dp-side sync should copy those 2
  entries verbatim to reach full byte-identity.
  `src/mcp/proxy.ts`, `src/workspace/init.ts`'s sibling skill
  (`chain-insights-bittensor-cypher/SKILL.md`), and
  `docs/graph-query-compatibility.md` drop the `NeuronEndpoint`/`Hotkey`/
  `IPAddress` facts mentions and `REGISTERED_NEURON`/`SERVED_FROM`/
  `HAS_NEURON_ENDPOINT`/`OPERATED_FROM` edge references, restating that
  neuron identity/hotkey-coldkey pairing/IP-axon-port observation live
  entirely on the topology `:Neuron` node and
  `MINES`/`VALIDATES`/`HOTKEY_OF`/`COLDKEY_OF` edges.
  `tests/skills-contract.test.ts` and `tests/mcp-proxy.test.ts` flip their
  `REGISTERED_NEURON`/`SERVED_FROM`/`NeuronEndpoint` assertions to
  `not.toContain` and add `toContain` coverage for the topology neuron
  edges, per the `c7c888c`/`1a57b80` retirement-assertion pattern.

## [0.10.3] - 2026-07-21

- Map the facts-scope `TRANSFER` edge onto `facts_transfers_view`
  (internal epic), mirroring the upstream pipeline's `cyphersql` mapping
  addition (`6f679c32`/`a5487cec`): the devkit's vendored
  `mapping.json`/`ast.go`/`parser.go`/`emit.go`/`errors.go` gain
  `(from:Address)-[t:TRANSFER]->(to:Address)`, `sum(variable.property)` as a
  supported facts aggregate (`COALESCE(SUM(...), 0)` for StarRocks
  empty-group NULL semantics), and a TRANSFER-specific indexed-predicate
  admission rule in `internal/cypheradmit/cypher.go` (address equality on
  either endpoint, or `tx_id` equality — required even with `LIMIT`, since
  `facts_transfers_view` is a full transfer-history table, not a small
  per-address dimension view); `compile_test.go` and
  `testdata/facts-goldens.json` gain the TRANSFER golden coverage.
  `tests/fixtures/documented-recipes.json` gains
  `recipe_facts_transfer_01..05` (3 admitted row-select/aggregate shapes, 2
  documented-rejected unbounded shapes), and the regenerated
  `graph-query-corpus.json` gains the 3 admitted entries (97 -> 100).
  `devkit/scripts/validate-manifest.py` tolerates `facts_transfers_view`'s
  absence from the manifest until the devkit fixture export leg ships
  (operator-side StarRocks export, separate from this change).
  `src/mcp/proxy.ts`, `src/workspace/init.ts`, the shipped
  `chain-insights-cypher`/`chain-insights-bittensor-cypher` skills, and
  `docs/graph-query-compatibility.md` document the TRANSFER edge shape,
  its properties (`amount`, `amount_usd`, `asset_symbol`, `asset_contract`,
  `tx_id`, `block_height`, `block_timestamp`, `event_index`, `edge_index`,
  `price_usd`, `price_missing`), and the mandatory indexed-predicate rule;
  the facts clause now reads "bounded individual transfer rows (TRANSFER
  edges) and, until P3, address features."

## [0.10.2] - 2026-07-21

- Remove the facts-tier `AddressLabel`/`HAS_LABEL` label surface everywhere
  it was still mapped or documented (internal epic), mirroring the
  the upstream pipeline `cyphersql` mapping removal (`b1c3048c`): the devkit's
  vendored `mapping.json`/`compile_test.go`/`facts-goldens.json` drop the
  `AddressLabel` node and `HAS_LABEL` edge and gain
  `TestLabelEdgeRejectedAsUnmapped`; the devkit fixture manifest drops the
  `facts_address_labels_view` object and its `tsv.gz`, and
  `REQUIRED_TABLES` in `validate-manifest.py` no longer requires it.
  `tests/fixtures/documented-recipes.json` and the regenerated
  `graph-query-corpus.json` drop the three label-driven recipes.
  `src/mcp/proxy.ts`, `src/workspace/init.ts`, and the shipped
  `chain-insights-cypher`/`chain-insights-bittensor-cypher` skills and
  `docs/graph-query-compatibility.md` move the label mention to the
  topology clause: labels and per-label risk live on the address node
  (`labels` array + `label_risk` entries), and the facts clause now covers
  only address features and neuron endpoints.

## [0.10.1] - 2026-07-21

- Label risk read moves from the facts tier to the topology graph
  (`facts_address_labels_view` retirement, P2b′): `addressProfileQuery` now
  projects `a.label_risk` (per-label `{label, risk_level,
  updated_timestamp}` maps materialized on the `:Address` node by
  graphsync); the retired `addressLabelRiskQuery` (`USE facts`
  `[:HAS_LABEL]->(:AddressLabel)`) is removed. `aml_address_risk` derives
  the same deterministic `ORDER BY updated_timestamp DESC LIMIT 10` subset
  from the profile row instead of a separate query — verdict escalation,
  `ml_label_divergence`, and the label driver line are unchanged. The
  `label_risk` entry in `riskScoreSources` now reports
  `{layer: 'topology', source: 'address_node'}` in place of the retired
  `facts_address_labels_view` provenance; `trust_level`/`confidence_score`/
  `source` no longer appear in that output.

## [0.10.0] - 2026-07-16

- BREAKING (public MCP surface): migrated to the unified two-scope graph
  model — `USE topology` (Memgraph-native, unified recent + historical
  lifetime graph) and `USE facts` (StarRocks facts allowlist). The
  `topology_scope` tool argument is removed from `aml_address_risk`,
  `aml_trace_victim_funds`, `aml_trace_suspect_funds`, and
  `aml_trace_deposit_sources`, along with the `--topology-scope` CLI flag;
  all emitted query text now uses `USE topology` instead of
  `USE live_topology`/`USE archive_topology`. Because topology is now
  unconditionally Memgraph-backed, `risk_score`/`risk_level` are always
  projected on path nodes, native `*BFS` route evidence always runs when a
  compare address is given, and the archive-retry hint
  (`retry with topology_scope=archive_topology`) is retired.
- Embedded devkit mirrors the new dispatch: `USE facts` routes to the
  StarRocks translator tier; everything else (including `USE topology`)
  runs natively on Memgraph. The vendored `cyphersql` translator is now
  facts-only (topology never compiles to SQL); the archive topology
  mapping (`Address`/`TopologySnapshot`/`FLOWS_TO` views), its cost bound,
  archive fixture TSVs, archive capability probes, and archive goldens are
  removed. The native capability probe surface is renamed to the
  `USE topology` capability matrix.
- Deleted 11 archive-only documented recipes (period-granular rollup
  shapes with `period_granularity`/`period_start_date`/`period_end_date`
  — retired StarRocks rollup schema with no equivalent in the lifetime
  FLOWS_TO contract) and the orphaned archive result goldens; renamed the
  17 live-topology recipes to `topology`; facts recipes unchanged.
- Added a repo-wide CI gate (`tests/no-legacy-topology-scope-text.test.ts`)
  asserting zero occurrences of `topology_scope`/`live_topology`/
  `archive_topology` outside changelog history.

## [0.9.4] - 2026-07-10

- Fixed `aml-scam-corridor-trace` reading the wrong label field: the gates
  now read the `labels(t)` node-label taxonomy (PascalCase
  `:Scam`/`:Exchange`/`:Validator`/`:Miner`/`:Subnet`/`:Mixer`/`:Bridge`/`:Victim`)
  that graphsync reconciles onto each `:Address`, matching the server-side
  original `gates.go`. The first port matched those constants against the
  free-text `t.labels` property array (entity names + lowercase tags such as
  `exchange`, `scam corridor hub`), where they never appear — so every label
  gate silently missed against real graph data and real exchanges/hubs were
  traced through as `propagated_scam`. The free-text array is still surfaced
  as `entity_labels` evidence. Added a regression test pinning the
  `labels(t)` gate source, and a live UAT harness
  (`scripts/devops/chain-insights-devkit/capture-scam-corridor-uat.sh` in
  the control-plane repo) asserting exchange/hub gate diversity end-to-end.

## [0.9.3] - 2026-07-09

- Added two read-only detection tools for AML investigators:
  `aml-scam-corridor-trace` (per-seed scam-corridor propagation with
  exchange/hub/boundary/mixer/shared-deposit gating and a bounded,
  three-valued complete/partial/inconclusive result) and
  `aml-exchange-likeness` (classifies an address as exchange-like from
  fan-in, reciprocity, and lifetime inbound value). Both are strictly
  read-only, emit reviewable findings artifacts, and stay off the public
  MCP tool surface.

## [0.9.2] - 2026-07-09

- Resynced the graph devkit's `cypheradmit`/`cyphersql` mirror of
  the production pipeline's identity-grain removal: `hasStarRocksIndexedPredicate`
  no longer treats an inline `{identity_id: ...}` filter as a valid
  StarRocks cost-bound anchor (closes a StarRocks cost-gate bypass); the
  FLOWS_TO cost-bound error message and a doc-comment example now read
  `{address: ...}`/`:Address` instead of the retired `identity_id`/`:Identity`
  shape, matching canonical wording exactly.

## [0.9.1] - 2026-07-09

- Regenerated the devkit fixture against a dev stack with real
  `core_address_labels` data for the first time since the address-grain
  revert (the previous fixture snapshot was captured while that table was
  empty fleet-wide, a pre-existing gap unrelated to the revert itself).
  The devkit now carries real exchange/scam/validator labels, including a
  confirmed Kucoin exchange deposit — `aml_trace_victim_funds` and related
  tools now surface real exchange exposure instead of an empty result.
- Fixed a real bug this surfaced in the export tooling:
  `export-memgraph-fixture.py`'s node/relationship export queries had no
  pagination, so a single unbounded `ORDER BY` sort over the full graph
  (~478k nodes / ~1.3M edges) exceeded the dev Memgraph instance's
  query-execution timeout. Now paginated via keyset (id-cursor) batching.
- Re-recorded `trace-{victim,suspect,deposit}-devkit-golden.json` against
  the newly-labeled devkit (real path/exchange counts instead of the
  previous all-zero empty-label state).
- Documented a real interactive-dev trap in `CLAUDE.md`: `bin/cli.js`
  loads the compiled `dist/cli.mjs` bundle, not `src/` directly, and
  `dist/` does not auto-rebuild — a stale bundle silently ran pre-revert
  `:Identity`-based seed resolution against a graph with zero `:Identity`
  nodes, failing every trace as "unresolved" with no indication the
  build (not the data) was the problem.

## [0.9.0] - 2026-07-08

- **Breaking: Bittensor money graph reverted from an identity flatten back to
  address grain.** The `:Identity` money node (a canonical-address-links
  flatten of SS58 + H160 addresses into one merged identity) is retired. The
  graph node is now `:Address {address, network}` with
  `network ∈ {bittensor, bittensor_evm}` — one public Bittensor investigation
  network, with the SS58/EVM-pallet split expressed as a node property
  instead of two separate identity-scoped networks.
- New `LINKED` ownership overlay: an undirected `:Address-[:LINKED]-:Address`
  edge (`basis`, `confidence`, `source_event`, `declared_owner`) replaces the
  retired `HAS_ADDRESS` satellite hop and the identity-collapse join. Same-
  owner SS58/H160 pairs are discoverable via one `-[:LINKED]-` hop instead of
  being pre-merged into a single node — labels stay per-address (no rank-1
  owner-label collapse) and cross-space actor-exposure queries expand
  explicitly through `LINKED` rather than implicitly through the flatten.
- Cross-space and actor-exposure recipes: `crossSpaceLinkedQuery` and
  `linkedExposureQueries` (money-only totals vs. `LINKED`-expanded totals for
  a dual-space owner).
- The archive/facts money layer (StarRocks) stays money-only and
  address-grain throughout — `archive_topology_addresses_view` now carries
  `network`; `linked_addresses_view` replaces
  `archive_identity_address_links_view` as the LINKED source.
- cia CLI, devkit fixtures (StarRocks + Memgraph legs), and the Cypher→SQL
  archive translator (all three tree copies) are rebuilt for the address-
  grain contract; saved investigation corpora are re-keyed off `address`
  instead of `identity_id`.

## [0.8.28] - 2026-07-07

- MemGQL (Memgraph Zero) retired from the graph query surface. `graph_query` /
  `graph_query_batch` now route `USE live_topology` to Memgraph directly (native
  Cypher, bounded traversal) and `USE archive_topology` / `USE facts` to
  StarRocks via a corpus-scoped Cypher→SQL translator. `USE live_topology` gains
  native bounded traversal — `*1..5`, `*BFS`, `*WSHORTEST` (weight lambda),
  `*KSHORTEST`, `*ALLSHORTEST`, and per-hop filter lambdas — with depth ≤ 5,
  KSHORTEST k ≤ 16, and UNWIND ≤ 1000; unbounded/over-depth traversal is rejected.
- `aml_address_risk` route evidence migrated to native Cypher: the directed
  two-endpoint route now uses `*BFS 1..N` instead of the retired GQL
  `ANY SHORTEST … {1,N}` form (native Memgraph rejects the GQL form). Fixes
  route discovery on the post-retirement live surface.
- Devkit graph backend rewired to match: direct Memgraph + StarRocks (no memgql
  container), a faithful mirror of production admission (read-only + StarRocks
  cost-shape gate + traversal bounds), Neo4j driver v6.
- `docs/graph-query-compatibility.md` and the `chain-insights-cypher` skill
  rewritten for the native surface; the GQL parser-gate and MemGQL 0.7.0 hazard
  guidance are now historical.

## [0.8.27] - 2026-07-06

- `aml_address_risk` compare-address route evidence (additive): when a
  `compare_address` is given on the live topology scope, the structured
  `connection` object gains `route_evidence` — directed `ANY SHORTEST`
  route discovery in both directions (outbound/inbound, depth bound 4)
  with hop counts, route identities, USD totals, and **disclosed**
  exchange intermediates (paths through exchanges are reported, never
  silently filtered). Existing `connection.compare_address` and
  `connection.paths` fields are unchanged; archive scope keeps the
  legacy 1-hop probe only.
- MemGQL capability probe suite: `npm run probe:capability` (live lane,
  self-contained containers) and `npm run probe:capability:archive`
  (devkit-gated) pin the federation layer's real capability matrix per
  image version with result-set assertions. Known upstream defects are
  pinned as canaries (memgraph/memgraph#4343 quantifier-inner `WHERE`
  silently ignored, #4344 `SHORTEST k` mis-translation, #4345
  shortest+`WHERE` anchor drop) so an image bump that changes behavior
  fails tests loudly instead of shifting semantics silently.
- Trace query golden pins: snapshot tests freeze the exact emitted query
  text of all five fan-out trace builders at every depth and scope —
  trace tools are deliberately unchanged in this release.
- Graph query corpus contract: `npm run corpus:generate` exports every
  builder-emitted query in production shape
  (`tests/fixtures/graph-query-corpus.json`); the Chain Insights Graph
  backend validator proves admission of the full corpus in its own test
  suite.
- Added `docs/graph-query-compatibility.md`: a construct-by-construct
  GQL/Cypher support matrix for the three Chain Insights Graph layers
  (`live_topology`, `archive_topology`, `facts`), including
  rejected→accepted rewrite recipes (native Cypher `[:R*1..3]`/`*BFS`
  forms vs GQL `{m,n}`/`ANY SHORTEST` forms), spike-verified hazard
  rules, and traversal guidance.
- Extended the `chain-insights-cypher` skill with a
  `references/gql-translation-matrix.md` reference and sharpened its
  layer-choice guidance: the GQL parser rejects Memgraph-native syntax on
  every layer, bounded quantified paths `{m,n}` are the supported
  variable-length form (live, and archive with tight bounds), shortest
  paths are `ANY`/`ALL SHORTEST` on live only, and quantifier-inner
  `WHERE` must never be used.
- Devkit: upgraded the bundled Memgraph Zero/MemGQL federation image from
  0.6.3 to 0.7.0 (cross-backend join fixes and federation improvements).

## [0.8.26] - 2026-07-06

- Graph visualization now recognizes a `hub` entity type (dense
  infrastructure a scam trace routed through, distinct from a confirmed
  `mixer` classification) so hub-typed nodes render correctly instead of
  failing schema validation.

## [0.8.25] - 2026-07-05

- Regenerated the devkit fixture (data only, no source changes here) to
  pick up two upstream export fixes (the internal monorepo root): a
  label-window boundary-precision fix and a fix bounding
  `facts_address_labels_view`'s declared `exported_max` correctly by
  whichever window branch each row actually qualified through, instead of
  a blanket write-audit-column timestamp that could read "now" for
  properly historically-bounded data.

## [0.8.24] - 2026-07-05

- Fixed a false-clean AML result: `aml_address_risk`'s exchange-behavior
  search runs one query per hop depth, and a hop-depth query can fail
  independently (e.g. an archive-tier query-memory limit on a deep
  multi-hop search) while others succeed with zero rows. The response
  previously reported "No exchange inflow/outflow paths found in bounded
  search" identically whether the search genuinely found nothing or
  partially failed -- an analyst reading only the headline could not tell
  a clean result from an incomplete one. The response now says "Exchange
  search incomplete" when any hop-depth query fails, and adds a caveat
  even when some hops did return hits, since deeper ones may still be
  missing; `exchange_behavior.search_status` (`complete`/`incomplete`)
  and `failed_query_ids` are now in the structured response too.
- devkit fixture scripts: removed internal workstream-label references
  from code comments (product-facing wording only, no behavior change).

## [0.8.23] - 2026-07-04

- Fixed `aml_address_risk`'s ML risk-score enrichment query: it selected
  `risk.risk_level`, a column `facts_risk_scores_view` has never had (only
  a numeric `risk_score`), which hard-errored the whole query and silently
  discarded every downstream field including the real ML score. The field
  is now dropped from the query; the existing "unscored" abstention
  handling already treats a missing `ml_risk_level` as not-abstained, so
  ML scores are used normally.
- Regenerated the devkit fixture from a repaired dev warehouse: the six
  bittensor exchange labels (Binance, KuCoin, Gate.io, MEXC, HTX, Bitget)
  were fabricated placeholder addresses with zero on-chain history;
  they're replaced with a real taostats capture (11 real exchange
  wallets with genuine flow history). `is_exchange` now imports as a real
  typed `TINYINT NULL` instead of the varchar `"NULL"` string that made
  `IS NOT NULL` match every row. `smoke.sh` gained a check pinning this.
- `validate-manifest.py`: the fixture window's upper bound is now a live
  coverage watermark, not a fixed calendar date, so the manifest's
  consistency checks validate internal consistency (a valid, later-than-
  `from` timestamp) instead of an exact-match against a stale literal that
  would have rejected every fixture built after 2026-07-03. Added
  structural-consistency and symmetric cross-tier label-parity checks.
- `starrocks-ddl.py`: added a column-type override map so `is_exchange`
  types correctly instead of the blanket `VARCHAR(4096)` every other
  column gets.

## [0.8.22] - 2026-07-04

- `aml_address_risk` label reads are deterministic: the label subset feeding
  the risk level is now ordered by recency before the LIMIT, so the reported
  level no longer varies between runs for label-heavy identities.
- Risk precedence hardening: labels remain the leading signal, but a
  lower-severity label no longer suppresses a more severe usable ML band —
  the response reports the more severe band with an `ml_label_divergence`
  driver. An AML triage verdict never fails toward "looks safe".

## [0.8.21] - 2026-07-04

- Removed the dead legacy `mcpEndpoint` and `mcpAuthToken` config keys. They
  date from the pre-`graphMcpEndpoint` MCP server on `:4000`. `mcpEndpoint` was
  only ever read as an unreachable fallback — the `graphMcpEndpoint` default
  always wins — and `mcpAuthToken` only fed a never-called fetch helper plus a
  redundant `graphMcpAuthToken` fallback. Endpoint selection now reads
  `graphMcpEndpoint` directly, and the debug/test bearer token reads
  `graphMcpAuthToken` only. The installer now seeds the live `graphMcpEndpoint`
  instead of the retired `:4000` endpoint. All AML, debug, test-access, and
  normal (paid) flows are unaffected — they were already wired to the
  `graphMcp*` keys via `cia debug on`, `cia access-key set`, and
  `cia config set graphMcpEndpoint`.

## [0.8.20] - 2026-07-04

- Removed the legacy `--remote` flag from `cia mcp aml-address-risk` and
  `cia mcp aml-trace-victim-funds`. It dates from when the graph backend served
  the AML tools server-side; the tools are now composed client-side (the CLI
  recipe and the local `chain-insights-mcp-proxy`) and the backend serves only
  graph primitives (`graph_query`, `graph_query_batch`, `network_capabilities`,
  `usage_status`), so `--remote` called a tool no backend serves and always
  failed with `unknown tool`. The AML commands run the local recipe as before;
  this supersedes the 0.8.18 `--remote` argument-handling change, which tuned a
  path that no longer exists.

## [0.8.19] - 2026-07-04

- The Chain Insights Graph's ML verdict now includes an explicit abstention
  band: `risk_level = UNSCORED` means the model had too little labeled graph
  context to stand behind a severity. Chain Insights treats it as "no
  stance", never low risk: `aml_address_risk` stops deriving a severity from
  an abstained ML score (falls back to label/exchange-exposure signal, adds
  an `ml_abstained` driver and `ml_verdict: unscored`, and reports `level:
  unscored` when no other signal exists), and trace/report graph payloads
  normalize `risk_level` casing (`HIGH` -> `high`) so the graph app's risk
  borders fire regardless of backend casing while `unscored` renders with the
  neutral border.

## [0.8.18] - 2026-07-04

- `cia serve` and `cia viz` now bind the configured `serverPort` when `--port`
  is omitted, instead of always hardcoding 4321. `cia status` and persisted
  graph-report URLs advertise `config.serverPort`, so after `config set
  serverPort <n>` the advertised URL is now the one the server actually listens
  on. `--port` still overrides, and a non-numeric or out-of-range `--port` is
  now rejected with a clear message instead of letting `NaN` reach `listen()`.
- `cia mcp aml-trace-victim-funds --remote` now forwards `--incident-timestamp-ms`
  and `--max-hops` (both accepted by the remote tool contract) instead of
  silently dropping them, and rejects `--per-address-limit` / `--min-amount-sum`
  with a clear error since those tune the local recipe only and the remote tool
  does not accept them. Previously all four flags were silently ignored in
  `--remote` mode.

## [0.8.17] - 2026-07-03

- Corrected the LICENSE copyright holder to Chainswarm Technology (the legal
  entity; "Chain Swarm AML" was never the company name). No code changes.

## [0.8.16] - 2026-07-03

- `cia mcp call` now exits non-zero when the backend tool returns an error
  result (`isError`). Previously the error text was printed and the CLI still
  exited 0, so scripts and CI treated remote tool failures as success.
- `cia status`, `cia config get`, and `cia config set` now fail with a clean
  one-line error and a non-zero exit on a corrupt config (e.g. invalid
  `config.json`), instead of a raw Node stack trace. The CLI parses commands
  with `parseAsync` so any async action rejection is surfaced cleanly.

## [0.8.15] - 2026-07-03

- Fix stateless MCP proxy mode (`CHAIN_INSIGHTS_MCP_PROXY_MODE=stateless`): the
  proxy exited cleanly before `server.connect()` ran, so every host call failed
  with `MCP error -32000: Connection closed`. A misplaced brace left the
  `if (workspaceArtifactsEnabled)` block wrapping the graph app resource, the
  `aml_*`/`graph_*` tool registration, and the stdio connect — all skipped when
  not in workspace mode. Scope the gate to the workspace-only `wallet_balance`
  tool so the shared surface and the transport attach in both modes. Stateless
  mode now completes the handshake and serves the four `aml_*` tools plus the
  graph primitives without writing workspace artifacts.

## [0.8.14] - 2026-07-03

- Installer safety: `cia --claude` / `--codex` / `--hermes` no longer delete
  every `ci-*` directory in the shared global skills folder before copying. A
  user's own unrelated `ci-*` skill was being removed on install; clean
  reinstall is now scoped to only the skill directories Chain Insights ships.
- `cia --claude --help` (and `--codex`/`--hermes` with `--help`/`--version`)
  now print help/version instead of running the global installer. A help or
  version request must never mutate the machine.

## [0.8.13] - 2026-07-03

- Wallet safety: the payment wallet no longer signs an unbounded token
  approval when a paid endpoint returns an `allowance_required` challenge.
  Endpoint-dictated auto-approvals are capped at 10 USDC (override with
  `CHAIN_INSIGHTS_MAX_AUTO_APPROVAL_USDC`); larger allowances must be approved
  deliberately with `chain-insights wallet ready --payment-usdc <amount>`.
- Wallet safety: `chain-insights wallet import` now refuses to overwrite an
  existing wallet unless `--force` is passed, and backs up the previous
  encrypted key next to `wallet.json` before replacing it. Setting
  `walletPrivateKey` via `config set` is create-only for the same reason.

## [0.8.12] - 2026-07-03

- Document devkit's persistent `cia debug on --token <token> --endpoint
  http://127.0.0.1:18012/mcp` config path in the top-level README, matching
  the pattern used for the local/staging endpoint examples.

## [0.8.11] - 2026-07-03

- Fix the Verify workflow's "Verify npm package contents" step: `npm pack`
  runs the `prepare` build hook, and that child process's build-tool stdout
  was getting captured into the tarball filename variable, causing `tar -tf`
  to fail with "Cannot open" on every push and PR since 0.8.8. Take the last
  line of `npm pack --silent` output instead of the whole capture.

## [0.8.10] - 2026-07-03

- Fix the devkit README's `cia mcp call` example: the sample address
  extraction referenced a retired `addresses.csv` fixture file. The devkit
  fixture format moved to `nodes.jsonl.gz`/`relationships.jsonl.gz`; the
  example now extracts a substrate address from `nodes.jsonl.gz`.
- Document `cia debug on --token <token> --endpoint <devkit-url>` as the
  persistent way to point `cia` at the devkit backend, as an alternative to
  the one-off `CHAIN_INSIGHTS_GRAPH_MCP_ENDPOINT` environment variable.

## [0.8.9] - 2026-07-03

- Devkit MemGQL bumped to 0.6.3 (latest), matching the dev compose stack and
  the staging chart.

## [0.8.8] - 2026-07-03

- Add a `prepare` script so installing Chain Insights as a git dependency
  builds `dist/` on install. Since 0.7.13 `dist/` is untracked, so GitHub
  tarball/git installs shipped a `chain-insights-mcp-proxy` whose bin shim
  could not resolve `../dist/mcp-proxy.mjs` and exited at spawn ("MCP error
  -32000: Connection closed" in consumers such as the aml-acp benchmark).
  Consumers must pin via the `github:` protocol (not archive tarball URLs)
  for `prepare` to run.

## [0.8.7] - 2026-07-03

- Add the `Devkit Smoke` workflow: on pushes to `main` touching `devkit/` or
  `src/` (and on manual dispatch), boot the devkit fixture stack on a trusted
  self-hosted runner and run the backend smoke plus the full `cia` parity
  smoke, uploading the evidence bundle as a workflow artifact. Pull requests
  intentionally stay off self-hosted runners.

## [0.8.6] - 2026-07-02

- Restore full devkit fixture parity inside the 2024-01-01 through 2026-07-02
  window by removing the rejected repeated-flow filter and shipping the largest
  StarRocks edge fixture as manifest-declared gzip parts.

## [0.8.5] - 2026-07-02

- Refresh the Bittensor devkit fixture to cover 2024-01-01 through
  2026-07-02, including updated StarRocks/Memgraph objects, hashes, coverage
  counts, and manifest validation bounds.
- Keep the devkit fixture in ordinary Git by chunking the largest StarRocks
  fixture object into Git-safe parts without dropping rows inside the fixture
  window.
- Return `graph_query` results in the Chain Insights result envelope with query
  tier, timeout, topology routing, and semantic database facts for parity with
  the production surface.
- Enforce the production `graph_query_batch` 20-query cap in the lite devkit
  backend.

## [0.8.4] - 2026-07-02

- Restore the devkit-only lite Chain Insights Graph backend (reverts the 0.8.3
  swap to the production binary). The lite backend exists so third-party
  developers can build and host the graph MCP from this repository alone,
  against locally served StarRocks and Memgraph, without production backend
  source or any payment/quota/telemetry surface.
- Contract-sync the lite backend to the current production surface instead:
  add the unmetered `usage_status` tool, two-tier query timeout ceilings
  (live 10s, archive/facts 30s) selected by the query's `USE` clause with
  caller overrides only lowering them, per-query `tier`/`timeout_seconds` and
  batch tier-ceiling facts in `graph_query_batch` results, and capability
  live/archive topology sublayers with tier timeouts.

## [0.8.3] - 2026-07-02

- Devkit now runs the real Chain Insights Graph backend binary (built from a sibling internal checkout) instead of the bespoke lite MCP, with x402 billing, telemetry, and dynamic capabilities disabled and production two-tier query timeouts (live 10s, archive/facts 30s). The bespoke Go module and `Dockerfile.mcp` are removed.
- Devkit smoke expects the backend's four tools (`network_capabilities`, `usage_status`, `graph_query`, `graph_query_batch`); the parity smoke accepts the backend-served usage status alongside the primitive fallback.
- Devkit parity smoke derives MemGQL object-coverage totals from the live mapping instead of pinning node/relationship counts (the pinned 12/13 counts predated the exposure-surface removal and failed against the current 10/9 mapping).

## [0.8.2] - 2026-07-01

- Add an explicit `topology_scope` parameter (`live_topology` default, `archive_topology` override) to `aml_address_risk`, `aml_trace_victim_funds`, `aml_trace_suspect_funds`, and `aml_trace_deposit_sources`, with tool/parameter descriptions stating the archive cost/latency tradeoff.
- Fix seed resolution to use the `:Address` graph node (with an existence check for canonical hex-form inputs) instead of falling back to an unresolved raw address as a synthetic identity key; a fabricated address is now reported `unresolved` rather than silently traced.
- Add a best-effort archive-retry hint (bounded independent timeout) suggesting `archive_topology` when a `live_topology` trace finds nothing.
- Fix dual-layer (`live`/`archive`) topology capability reporting across both capability-cleaning code paths.
- Fix a StarRocks `<>` node-comparison incompatibility affecting `archive_topology` exchange-detection and deposit-source queries.
- Validate direct CLI `--topology-scope` flags against the same enum as the MCP proxy path.

## [0.8.1] - 2026-06-30

- Consolidated dependency and workflow bumps: `hono` 4.12.27, `@hono/node-server` 2.0.6, `github/codeql-action` v4.36.2, `actions/checkout` v7, plus the tooling and mcp-and-payments dependency groups.
- docs(architecture): federated docs subsystem (wrapper + context/containers/comp).
- ci(docs): thin docs caller wired to the RBMK docs subsystem.

## [0.8.0] - 2026-06-28

- Remove the public `exposure_*` MCP tools (`exposure_profile`, `exposure_quality`,
  `exposure_carry`, `exposure_crowding`, `exposure_exit_pressure`,
  `exposure_correlation`, `exposure_explain`) and their devkit fixtures, as part of
  the coordinated removal of the exposure subsystem across Chain Insights. The
  `aml_address_risk` exchange-exposure signal is unchanged.

## [0.7.13] - 2026-06-23

- Show dataset coverage (block range / date range) in `cia networks` output.
- List public Chain Insights investigation, graph, and wallet tools in
  `cia networks` alongside network-native tools, wrapping rows for
  readability.
- Remove the stale Claude Desktop setup path; align `cia setup` help
  with supported CLI installer targets (`cursor`, `codex`, `claude`).
- Stop tracking `dist/` build artifacts in git. Build artifacts are
  regenerated by CI and included in the npm package via `package.json`
  `files` field.

## [0.7.12] - 2026-06-23

- Show full addresses in the D3 graph canvas (removed truncation). Fall back
  to `node.id` when `address` is absent.
- Show full src/dst addresses in Mermaid flowchart report markdown (was 8-char
  truncation).
- Add `cursor.com` and `www.cursor.com` to `graph.html` trusted parent origins
  for MCP App iframe handshake in Cursor IDE.

## [0.7.11] - 2026-06-18

- Hardened the devkit Chain Insights Graph MCP record mapper so mismatched
  Neo4j/Memgraph record keys and values no longer panic during graph query
  result formatting.
- Added a regression test for mismatched devkit MCP records and made devkit
  Chain Insights smoke scripts more tolerant of CSV line endings.

## [0.7.10] - 2026-06-17

- Fixed devkit import scripts so Memgraph fixture objects are excluded from
  StarRocks DDL, stream-load, and count checks.
- Added semicolon-terminated Memgraph index DDL and pinned the Security
  workflow CodeQL job to an X64 self-hosted runner.

## [0.7.9] - 2026-06-16

- Replaced the devkit Memgraph live-topology fixture with a GraphRAG-synced
  JSONL export that preserves node labels, relationship types, properties,
  Bittensor structure, ML risk scores, and scam-topology relationships while
  excluding runtime `GlobalState` cursor data.
- Updated the devkit Memgraph importer to load the enriched JSONL graph instead
  of the earlier bare CSV topology.

## [0.7.8] - 2026-06-16

- Published the devkit fixture as a static real Bittensor semantic export for
  StarRocks and Memgraph, replacing synthetic placeholder rows with 2023-2025
  data generated from the RBMK-controlled semantic facade.
- Removed UAT-only seed-address metadata from the fixture manifest; smoke
  scripts now derive real graph addresses at runtime from the exported
  Memgraph CSVs.

## [0.7.7] - 2026-06-15

- Bumped dependency lockfiles for the latest maintenance updates from Dependabot:
  - `@modelcontextprotocol/ext-apps`, `@x402/evm`, `@x402/fetch`, and `viem`
  - tooling updates: `@types/node`, `tsdown`, `tsx`, and `vitest`
  - `hono` runtime dependency

## [0.7.6] - 2026-06-15

- Renamed the product-facing graph layer to Chain Insights Graph across README,
  docs, shipped skills, CLI output, wallet readiness text, and MCP proxy errors.
- Renamed the devkit lite graph backend and UAT skill to
  `chain-insights-graph-devkit` and `test-chain-insights-graph` so local
  devkit output no longer exposes retired graph-layer names.

## [0.7.5] - 2026-06-15

- Documented the Bittensor devkit as the deterministic local Chain Insights Graph
  backend for Chain Insights development, including clean compose startup,
  smoke scripts, CIA parity checks, and the primitive-only backend boundary.
- Clarified Chain Insights Graph docs so `graph_query` and `graph_query_batch` remain
  the portable graph primitives, while Chain Insights owns local metadata,
  usage-status fallback behavior, wallet state, and AML workflows.
- Fixed public trace summaries and Markdown reports so final artifact paths
  point at the Chain Insights workspace bundle instead of internal trace probe
  placeholders.

## [0.7.4] - 2026-06-14

- Refined the MCP Inspector-facing surface after review: canonical prompts now
  require `network` instead of silently defaulting it, graph prompts provide
  schema-discovery query guidance, and help/resource copy no longer exposes
  graph-app internals such as `_meta` URLs or iframe behavior.
- Made the CLI `mcp call` shortcut enforce the same public argument allow-list
  as the MCP proxy so removed trace controls such as `min_amount_sum` and
  `per_address_limit` are rejected instead of looking supported.

## [0.7.3] - 2026-06-14

- Removed free-text `network` inputs from MCP Inspector prompt cards. Prompts
  now generate instructions with the current supported investigation network,
  while tools continue to expose `network` as an enum/dropdown input.
- Stopped passing through remote canonical prompt definitions so upstream prompt
  metadata cannot reintroduce stale descriptions or free-text network fields.

## [0.7.2] - 2026-06-14

- Cleaned up the MCP Inspector tool surface: network inputs now use generic,
  short descriptions; `aml_address_risk` no longer hardcodes a network name in
  its description; timestamp fields say they expect Unix milliseconds rather
  than block heights; and trace depth is described as hops.
- Simplified the public Inspector trace schemas by hiding low-level
  `time_range`, `per_address_limit`, and `min_amount_sum` filters from the
  `aml_trace_*` tool cards while keeping product-facing controls available.
- Reworked `meta_help` into a short product guide instead of returning graph
  schema internals.

## [0.7.1] - 2026-06-14

- Improved the `wallet_balance` MCP Inspector result. The tool now returns
  structured wallet balance JSON in `structuredContent` while keeping a concise
  human-readable text summary. The visible text uses `Payment network: Base`
  instead of `Network: Base` so the Base payment rail is not confused with the
  Chain Insights semantic investigation network.

## [0.7.0] - 2026-06-14

- BREAKING: refactored the MCP Inspector-facing public surface to canonical
  prefix families. Metadata tools are now `meta_network_capabilities`,
  `meta_usage_status`, and `meta_help`; the payment wallet tool is now
  `wallet_balance`; AML tools remain under `aml_*`; graph primitives remain
  `graph_query` and `graph_query_batch`. The legacy `network_capabilities`,
  `usage_status`, `help`, `balance`, `address_risk`, `track_funds`, and
  unprefixed trace aliases are no longer exposed.
- Rebuilt the prompt catalogue around the same prefixes:
  `aml-address-risk`, `aml-trace-victim-funds`,
  `aml-trace-suspect-funds`, `aml-trace-deposit-sources`,
  `meta-network-capabilities`, `meta-usage-status`, `meta-help`,
  `wallet-balance`, `graph-query`, and `graph-query-batch`.
- Simplified `meta_network_capabilities` to the only current semantic
  workflow network, `bittensor`, and removed unsupported-network,
  retention-window, and aggregation fields from the public result.
- Tightened no-argument MCP schemas for metadata and wallet tools so MCP
  Inspector renders strict empty inputs, and aligned docs, runtime skills,
  Chain Insights Graph UAT guidance, and ACP-facing surface names with the prefixed
  contract.

## [0.6.2] - 2026-06-13

- Refreshed the MCP inspector-facing prompt and tool metadata: added the
  `network-capabilities` prompt, aligned graph prompt titles, and capitalized
  the local `Balance` and `Help` tool titles.
- Updated Chain Insights graph docs, shipped Cypher skills, and Chain Insights Graph UAT
  guidance for the current semantic identity graph: the only public Chain Insights Graph
  investigation network is `bittensor`, Bittensor SS58 and EVM-pallet member
  addresses share `network=bittensor`, and money-flow queries use
  `(:Identity)-[:FLOWS_TO]->(:Identity)` with `amount_usd_sum`.

## [0.6.1] - 2026-06-13

- Removed the exposure analysis/profile/report tool surfaces from the first
  public release package. The public tool set now keeps exposure data out of
  the initial CLI/MCP surface while the backend graph and risk tooling continue
  through the dedicated trace and address-risk tools.

## [0.6.0] - 2026-06-12

- BREAKING: removed the interactive `scam_topology` investigation tool. Scam
  topology is now derived automatically by a backend labeler daemon that
  traverses the identity graph from confirmed scam/victim seeds and writes
  `inferred` scam labels for serving and ML supervision, so the analyst no
  longer runs an interactive topology traversal and curates candidates by hand.
  Dropped the `scamTopology` public-tools export, the `src/investigation/scam-topology.ts`
  implementation, the `scam-topology` CLI dispatch entry, and the
  `scam_topology` hidden-remote-tool registration plus its
  `assertPublicMcpToolName` redirect branch. Use `aml_trace_suspect_funds` for
  on-demand suspect fund-flow tracing. Confirmed scam/victim seeds are managed
  through the upstream pipeline seed corpus.

## [0.5.6] - 2026-06-12

- AML trace tools accept an activity window. `aml_trace_victim_funds` and
  `aml_trace_suspect_funds` take `time_range` (`from_ms` required, `to_ms`
  optional) or derive the window from `incident_timestamp_ms`; traced
  `FLOWS_TO` edges are filtered on `first_seen_timestamp`/`last_seen_timestamp`
  on every hop, and the effective window is echoed back as `time_filter`
  (`'none'` when unfiltered). `time_range` takes precedence over
  `incident_timestamp_ms`. Edge timestamps now ride along in trace projections,
  compact evidence, graph payloads, and the CSV/Markdown/HTML flow tables.
- Victim/suspect traces now run the bounded deposit traceback and expose a
  `deposit_funding` section: source-exchange paths covering roughly the first
  `floor(20/max_hops)` deposit candidates plus reverse 1-hop leads, with
  `source_exchange_paths[].path` in traversal order deposit-to-source (the
  reverse of money flow). Traceback query failures surface as result warnings
  instead of aborting the trace, and an exchange-funded deposit candidate adds
  a continuation note pointing at `aml_trace_deposit_sources`.
- `aml_trace_deposit_sources` gains noise controls: `min_amount_sum` drops
  reverse `FLOWS_TO` edges below the given USD amount (`amount_usd_sum`; dust
  control), `time_range` applies the same activity window (echoed as
  `time_filter`), and each reverse depth warns explicitly when it saturates
  the 500-row limit.
- `aml_address_risk` exchange-exposure rows include edge activity timestamps,
  and when no ML risk score exists the fallback score is structure-weighted
  instead of a flat 0.4: log-scaled USD exposure volume with shared/omnibus
  edges dampened, bounded in (0, 0.6] so a fallback can never impersonate a
  high ML score band.
- MCP proxy schemas and descriptions updated for the three trace tools:
  shared `time_range` fragment, `min_amount_sum` on deposit sources, and
  product-facing descriptions of the window semantics, the bounded
  `deposit_funding` traceback preview, and dust/truncation controls. All new
  filters and fields follow the USD-only value grain of the graph property
  contract (v0.5.5): every amount is `amount_usd_sum`.

## [0.5.5] - 2026-06-12

- Breaking graph-property contract alignment (identity/address property
  contract, spec 2026-06-11). Identity nodes carry `identity_id`, `labels`,
  `is_exchange` (sparse), the slim risk verdict (`risk_score`/`risk_level`),
  external-flow rollups (`degree_in`/`degree_out`/`degree_total`,
  `tx_in_count`/`tx_out_count`/`tx_total_count`,
  `total_in_usd`/`total_out_usd`/`total_volume_usd`, `net_flow_usd` = in minus
  out, `first_activity_timestamp`/`last_activity_timestamp`,
  `activity_span_days`), and sparse `internal_tx_count`/`internal_volume_usd`.
  Dropped everywhere: `address_type`, `lifetime_*`, and `active_days` reads.
- `FLOWS_TO` is USD-only at identity grain: the native `amount_sum` edge
  property no longer exists. All trace/risk/scam-topology queries, predicates,
  projections, CSV/Markdown/HTML tables, mermaid labels, compact evidence, and
  graph payloads now use `amount_usd_sum`. The `min_amount_sum` option keeps
  its name but filters on `amount_usd_sum`; its CLI/MCP descriptions say so.
- Scam topology scores candidate confidence from the USD grain only
  (`reliableScoringValue` takes a single USD argument); thresholds and
  promotion logic are unchanged and owned by the separate recalibration plan.
  The scam-typed (`address_type`) traversal carve-outs were removed with the
  property; the strict exchange-label matcher remains the protection against
  reading scam-output labels as exchanges.
- Address satellites carry `network`; contract docs (MCP proxy schema hints
  and the workspace runtime-skill prompt) document the full new contract,
  including the sparse idiom, `internal_*`, and the `FLOWS_TO` edge surface
  (`tx_count`, `amount_usd_sum`, `avg_tx_size_usd`, `first/last_seen_timestamp`,
  `first/last_tx_id`, `dominant_asset`, `price_coverage_ratio`).
- Viz: the synthesized display field formerly named `address_type` is now
  `node_kind` (wallet/exchange) across the HTML generator, graph template, and
  fixtures; the graph normalizer no longer special-cases `address_type`.

## [0.5.4] - 2026-06-11

- Breaking graph-model change: Identity nodes no longer carry the `addresses`
  list property. Member-address forms live exclusively on the
  `(:Address {address})` satellite nodes reached via
  `(:Identity)-[:HAS_ADDRESS]->(:Address)`; enumerate an identity's member
  forms with `MATCH (i:Identity {identity_id: $id})-[:HAS_ADDRESS]->(m:Address)
  RETURN m.address`. Removed every `addresses`-property read: the
  `aml_address_risk` profile now collects member addresses through a dedicated
  `HAS_ADDRESS` batch query, trace path-node maps no longer project
  `addresses`, the workspace runtime-skill prompt and MCP schema hints document
  the satellite traversal instead of the list property, and the Chain Insights Graph
  UAT asserts membership via `collect(m.address)` from the satellites.

## [0.5.3] - 2026-06-11

- Renamed the identity member-address edge from `(:Identity)-[:OF]->(:Address)`
  to `(:Identity)-[:HAS_ADDRESS]->(:Address)`. `OF` is a reserved word in the
  MemGQL grammar and required backtick escaping in every query; `HAS_ADDRESS`
  parses bare and matches the facts-graph `HAS_RISK_SCORE`/`HAS_LABEL`/
  `HAS_FEATURE` edge family. The member-address resolution lookup is now
  `MATCH (m:Address {address: $input})<-[:HAS_ADDRESS]-(i:Identity)
  RETURN i.identity_id LIMIT 1`. Removed the backtick escaping and
  reserved-word notes from the resolution helper, workspace runtime-skill
  prompt, MCP schema hints, and the Chain Insights Graph UAT member-address
  resolution phase.

## [0.5.2] - 2026-06-11

- Fixed member-address resolution against MemGQL: `OF` is a reserved word in
  the GQL grammar, so the relationship type must be backtick-escaped. The
  resolution lookup is now
  `MATCH (m:Address {address: $input})<-[:\`OF\`]-(i:Identity)
  RETURN i.identity_id LIMIT 1`. Updated the resolution helper, workspace
  runtime-skill prompt, MCP schema hints, and the Chain Insights Graph UAT
  member-address resolution phase. The graph model from 0.5.1 is unchanged.

## [0.5.1] - 2026-06-11

- Adopted the final member-address graph naming: the satellite label is
  `:Address` (not `:MemberAddress`) and the relationship is Identity-outward
  `(:Identity)-[:OF]->(:Address)` (not `(m)-[:ADDRESS_OF]->(i)`). The
  resolution lookup is now
  `MATCH (m:Address {address: $input})<-[:OF]-(i:Identity)
  RETURN i.identity_id LIMIT 1`. Updated the resolution helper, workspace
  runtime-skill prompt, MCP schema hints, and the Chain Insights Graph UAT
  member-address resolution phase. Everything else from 0.5.0 stands.

## [0.5.0] - 2026-06-10

- **Breaking:** adopted the generic member-address graph model. Identity
  nodes no longer carry `evm_address`/`substrate_address` scalars; member
  addresses come from the `addresses` list property (canonical 0x form
  first, SS58 form second when present). Tool responses and graph nodes
  now expose `member_addresses` as a list instead of the two scalars.
- AML tool address inputs accept any member address form. Non-0x inputs
  (for example SS58) are resolved through the indexed
  `(:MemberAddress {address})-[:ADDRESS_OF]->(:Identity)` exact lookup;
  0x inputs are derived locally as `<network>:<lowercase 0x form>`.
  Unresolvable inputs pass through unchanged.
- Identity nodes regained investigator triage properties: a slim live
  risk verdict (`risk_score`, `risk_level`) and base activity rollups.
  `aml_address_risk` surfaces the live verdict as
  `facts.risk.live_node` and a `Live node triage` summary line; the
  facts-first detailed scoring (`facts_risk_scores_view` with
  provenance) remains the authoritative risk source. Path/graph nodes
  carry `risk_score`/`risk_level` quick-triage values when present.
- Workspace runtime-skill prompt and MCP schema hints teach the
  `addresses` list, the MemberAddress resolution pattern, the node
  triage/rollup properties, and the scores-detail-via-`USE facts` rule.
- Chain Insights Graph UAT asserts a non-empty `addresses` list on the UAT
  identity node and that MemberAddress resolution by the SS58 member
  form returns the identity; all existing identity/scope assertions are
  kept.

## [0.4.0] - 2026-06-10

- **Breaking:** rewrote every investigation tool to the slim identity-grain
  graph schema. Live and archive topology recipes now match
  `(:Identity {identity_id})` with `[:FLOWS_TO]` edges; tool inputs take
  canonical identity keys (`<network>:<canonical_address>`, for example
  `bittensor:0x1874a43d7c6d888f9eda3d22a3a49704e3cadb24`).
- **Breaking:** removed ghost node-property reads (`risk_score`,
  `risk_level`, `pattern_flags`, `confluence_score`, `ml_*`,
  `address_subtypes`, `lifetime_degree_*`, `total_volume_usd`) from all
  live-topology queries; the slim graph no longer carries score or rollup
  properties.
- `aml_address_risk` is now facts-first: `ml_risk_score` comes from the
  semantic `facts_risk_scores_view` (`HAS_RISK_SCORE`), label risk from
  `facts_address_labels_view` (`HAS_LABEL`), with per-family provenance in
  `facts.risk.sources`. Member addresses (`evm_address`,
  `substrate_address`) are surfaced from the Identity node in the summary,
  `facts.subject.member_addresses`, and graph nodes.
- Workspace runtime-skill prompt teaches the slim identity schema:
  identity key form, member-address properties, exposure shapes, and the
  scores-come-from-`USE facts` rule. `topology_scope` accepts only
  `identity`.
- Chain Insights Graph UAT now runs identity-only assertions (identity node lookup
  with member-address checks, identity exposure discovery) and asserts that
  `graph_query` with `topology_scope=address` fails with the
  unsupported-scope error.

## [0.3.24] - 2026-06-10

- Reordered the UAT so the CLI live-topology assertion runs before the
  proxy/exposure phase. Exposure scans abandoned at the MCP per-query
  timeout keep executing on the memgql proxy's serial session and can
  poison subsequent live reads for the remainder of the run; no assertion
  was weakened and every step still executes.

## [0.3.23] - 2026-06-10

- Switched the UAT CLI live-topology lookup to the inline property-map form
  (`MATCH (n:Address {address: …})`). The `WHERE`-clause form deterministically
  hangs in the memgql proxy when sent from the Chain Insights Graph Go client, while
  the inline form resolves in milliseconds through every client path.

## [0.3.22] - 2026-06-10

- Added a bounded retry (3 attempts, `GRAPH_QUERY_ATTEMPTS` override) to the
  UAT CLI live-topology lookup. A busy graph store can transiently queue
  point reads past the MCP per-query timeout (e.g. mid-resync); the
  assertion still requires the exact UAT address row.

## [0.3.21] - 2026-06-10

- Fixed the Chain Insights Graph UAT CLI live-topology lookup to use a labeled
  `MATCH (n:Address)` pattern. The unlabeled `MATCH (n)` form forced a full
  client-side proxy scan (~27s on a large graph) and broke under the MCP
  per-query timeout; labeled lookups resolve via the address index in
  under a second.

## [0.3.20] - 2026-06-09

- Cut the Chain Insights Graph UAT identity assertions to the public route:
  `graph_query` with `network=bittensor` plus `topology_scope=identity` now
  asserts live `Identity FLOWS_TO Identity` topology, resolved routing
  metadata (`facts.routing.starrocks_database=bittensor_semantic`),
  identity-keyed semantic facts, and unregressed address topology. The
  internal `bittensor_identity` network key is no longer a public tool input.
- Added the `usage_status` tool to the required proxy tool allow-list.

## [0.3.19] - 2026-06-09

- Removed the in-repo npm publish workflow. npm publishing now runs only from the
  private `chainswarm/chain-insights-publisher` repo via manual `workflow_dispatch`,
  so the npm token no longer lives in this public contribution repo.

## [0.3.18] - 2026-06-09

- Added secret egress pattern detection to the PR secret scan.
- Added a workflow smoke test to confirm `stdout` secrets are redacted by
  GitHub Actions logs.

## [0.3.13] - 2026-06-07

- Added generic `exposure_quality`, `exposure_carry`, `exposure_crowding`,
  `exposure_exit_pressure`, `exposure_correlation`, and `exposure_explain`
  MCP tools plus matching `cia mcp` commands over the shared exposure model.
- Extended Chain Insights Graph UAT to discover a seeded generic exposure
  account and smoke all exposure tools without exposing storage or graph
  relationship internals.

## [0.3.14] - 2026-06-08

- Removed the legacy non-public `stake_insights` implementation and remaining
  stake-topology Chain Insights Graph assumptions from the public Chain Insights source,
  skills, and UAT surface.
- Removed the deprecated case/vault/playbook product surface, including
  `cia case` export and vault scaffolding, shipped `ci-case` guidance, and
  runtime compatibility paths that recreated legacy case directories.
- Reframed the shipped docs, skills, and tests around workspace-only
  artifacts, reports, and graph outputs.

## [0.3.16] - 2026-06-09

- Made security workflows more reliable on PR by routing CodeQL and Scorecard to
  GitHub-hosted runners and making the self-hosted runner usage conditional.
- Hardened workflow secret scanning to include test files while excluding known
  synthetic secret fixtures only.
- Standardized CI `verify` and `security` runner selection by event type for
  consistent PR execution.

## [0.3.15] - 2026-06-08

- Reordered the README tool table so `aml_` tools come first, `exposure_`
  tools follow, `graph_query` sits below the investigative tools, and
  `usage_status` remains the final metadata tool.

## [0.3.12] - 2026-06-07

- Added the public `exposure_profile` MCP tool and `cia mcp exposure-profile`
  command for generic staking and trading exposure around an account, owner, or
  counterparty.
- Hid the old public `stake_insights` surface from proxy tool discovery and UAT
  contracts while preserving non-public implementation compatibility during the
  exposure topology migration.

## [0.3.11] - 2026-06-02

- Increased the packaged CLI init integration test timeout so npm publish CI can
  complete reliably on slower runners.

## [0.3.10] - 2026-06-02

- Allowed Chain Insights Graph endpoint configuration to use trusted Kubernetes
  `*.svc.cluster.local` HTTP service URLs for in-cluster proxy deployments while
  continuing to reject arbitrary remote HTTP endpoints.

## [0.3.9] - 2026-06-02

- Added `cia update` / `chain-insights update` to check the global npmjs
  registry for the newest Chain Insights CLI release and run the global npm
  update command.
- Added an interactive update prompt after `cia init` when a newer npm release
  is available, while keeping noninteractive workspace initialization quiet.

## [0.3.8] - 2026-06-01

- Sent invited tester access keys through the Chain Insights Graph debug, staging
  test-key, and bearer auth headers for both MCP tool calls and network
  capability metadata reads, so staging smoke tests can exercise graph-backed
  tools without falling through to x402 payment.
- Added stateless MCP proxy mode for ACP and hosted callers so graph-backed CIA
  tools can return summaries and structured results without requiring a local
  investigation workspace, case files, or graph report attachments.

## [0.3.7] - 2026-05-31

- Reworded public access guidance to the clearer "daily free tier": 10
  execution seconds per IP per UTC day for bounded `graph_query` reads, then
  wallet or approved access for sustained usage.

## [0.3.6] - 2026-05-31

- Clarified the public Chain Insights Graph free-tier path: 10 execution seconds per IP per
  UTC day should be spent on bounded single `graph_query` reads, prepared wallet
  users receive the daily free tier first, and batches are documented as
  paid-access usage.
- Added staging UAT notes for the public free tier and free-to-paid handoff.

## [0.3.5] - 2026-05-30

- Made fresh Chain Insights workspaces Obsidian-compatible investigation vaults
  by default, including root vault notes, starter `.obsidian` settings, canvas,
  entity, evidence, and published handoff directories.
- Added live case vault refresh files and CLI workflow so case notes, agent
  console notes, entity notes, evidence notes, and `Graph.canvas` can be
  reviewed in Obsidian during active investigations.
- Repositioned docs around the Obsidian-first local workflow while preserving
  `cia case export` and MCP `case_export` for public, partner, LLM Wiki, and
  agent handoff bundles.

## [0.3.4] - 2026-05-30

- Added `docs/knowledge-exports.md` with install and setup instructions for
  Obsidian, LLM Wiki, Codex, Claude Code, ChatGPT, and portable agent usage.
- Linked the knowledge export guide from README, investigation workspace docs,
  and MCP proxy docs so users can go from `cia case export` to an Obsidian
  vault or LLM Wiki ingestion flow without guessing the next step.

## [0.3.3] - 2026-05-30

- Added `cia case export` and MCP `case_export` to produce Obsidian,
  LLMWiki, Codex, Claude Code, and ChatGPT-friendly local case bundles.
- Added export artifacts including `manifest.chain-insights.json`,
  `graph.chain-insights.json`, `Graph.canvas`, Markdown entity/evidence notes,
  `LLMWIKI.md`, `llms.txt`, and agent prompt files.
- Added private, partner, and public redaction modes; public mode aliases
  addresses by default and all modes remove secrets from generated exports.

## [0.3.2] - 2026-05-30

- Added `AGENTS.md` as the Codex-facing twin of `CLAUDE.md` and documented
  that both agent entrypoints must stay byte-identical.

## [0.3.1] - 2026-05-30

- Tightened trace traversal boundaries so exchange hot wallets are terminal
  endpoints only: forward trace tools now require every non-terminal path node
  to be non-exchange, reverse deposit traceback excludes exchange sources and
  exchange deposit seeds, and defensive result filtering drops backend rows that
  would classify exchange nodes as deposit or suspect candidates.
- Updated generated runtime schema guidance, shipped Chain Insights skills, MCP
  server instructions, and graph-tool docs to state that BFS, fixed-depth
  fallback, shortest-path, and manual `FLOWS_TO` traversals must not expand
  through exchange hot wallets.

## [0.3.0] - 2026-05-29

- Replaced the public trace workflow surface with role-specific
  `trace_victim_funds`, `trace_deposit_sources`, and `trace_suspect_funds`
  tools returning `chain-insights.trace.v1`; legacy public `track_funds` and
  `scam_topology` exposure is hidden.
- Added CLI commands for the new trace tools and updated workspace runtime
  skill, shipped skills, docs, playbooks, and UAT guidance to teach the
  victim -> deposit traceback -> suspect chaining workflow.
- Added a shipped Memgraph examples reference for `chain-insights-cypher`,
  covering staging-tested Chain Insights Graph reads, archive/facts examples, and
  fixed-hop traversal fallbacks for native Memgraph deep traversal syntax that
  the hosted endpoint currently rejects.
- Allowed skill-local `references/` bundles to be tracked and shipped while
  keeping root-level local investigation references ignored.
- Expanded Bittensor Cypher guidance with practical prefix search,
  address-family census, and combined SS58/EVM examples under
  `network=bittensor`.

## [0.2.31] - 2026-05-29

- Added shipped `chain-insights-cypher` and
  `chain-insights-bittensor-cypher` skills for schema-aware Chain Insights Graph
  GQL/Cypher work, including generic live/archive/facts layer guidance and
  Bittensor-specific SS58 plus EVM-pallet address handling.
- Updated graph-tool and MCP proxy docs to point agents at the new Cypher
  skills and to use portable schema probes that avoid non-portable metadata
  functions.

## [0.2.30] - 2026-05-29

- Clarified the investigation skill for Bittensor: native Substrate/SS58 `5...`
  addresses and EVM-pallet `0x...` addresses are queried under the same
  `network=bittensor`; agents should not switch networks based only on address
  format.

## [0.2.29] - 2026-05-29

- Added `usage_status` documentation and client coverage for the Chain Insights Graph public free `graph_query` quota.
- Updated graph access guidance to call out the default 10 execution seconds per IP per UTC day, explicit query `LIMIT`/pagination, and paid fallback after quota exhaustion.
- Let paid-mode Chain Insights Graph clients make public free calls before wallet setup, while still surfacing wallet-ready guidance when the endpoint returns payment required.

## [0.2.28] - 2026-05-29

- Added `chain-insights wallet import <private-key>` as the user-facing way to configure a Base payment wallet.
- Removed raw `walletPrivateKey` and debug-bypass guidance from hosted missing-wallet errors; normal users are now pointed to `wallet ready`, `wallet topup`, or invited tester access keys.
- Updated wallet setup docs to keep payment setup protocol details out of the normal activation path.

## [0.2.27] - 2026-05-29

- Made `chain-insights wallet ready` default output fully user-facing: normal users now see one-time payment setup guidance instead of approval mechanics or transaction hashes, while `--json` keeps machine-readable readiness fields for operators.
- Added `wallet ready --check-only` and `--payment-usdc` as the user-facing flags, keeping the older approval-named flags as hidden compatibility aliases.
- Clarified staging activation docs: approved testers should use `https://staging-mcp.chain-insights.ai/mcp` only until production is live.

## [0.2.26] - 2026-05-29

- The MCP proxy now starts its local Chain Insights tool surface even when paid Chain Insights Graph fetch setup needs wallet or access-key configuration. Fresh MCP clients can list `help`, wallet/case tools, and the local AML workflows first, then receive user-facing `wallet ready` or `access-key` guidance when graph-backed calls need hosted access instead of seeing the proxy exit during `tools/list`.

## [0.2.25] - 2026-05-28

- `scam_topology` auto-promotion now uses a decay-calibrated confidence threshold (0.5) instead of 0.72. Because carried value is scored from native token amounts — whose magnitudes sit far below the USD-scale value saturation — even a hop-1 incident-scale edge decays to ~0.5-0.6, so the old 0.72 bar was unreachable on victim-anchored traces and nothing ever auto-promoted. Combined with the `hop <= 2` gate, the close-hop real-value core now promotes while dust and deeper edges stay review-only.


## [0.2.24] - 2026-05-28

- Added `chain-insights wallet ready` to check Base USDC, Base ETH gas, and one-time payment approval readiness in one user-facing command before paid Chain Insights Graph calls.
- Paid Chain Insights Graph calls now automatically prepare the local wallet and retry once when the x402 endpoint reports missing payment approval, so new users do not need to understand low-level approval mechanics.
- Updated payment guidance across the CLI, MCP proxy, workspace scaffold, and docs to point users at `wallet ready` first.

## [0.2.23] - 2026-05-28

- `scam_topology` exchange-endpoint detection now keys off the authoritative `is_exchange` flag and exact `exchange` registry labels, and explicitly ignores nodes typed SCAM or VICTIM. Previously, label text that merely contained the word "exchange" or a brand name could cause a scam-typed node to be mistaken for an exchange, prematurely terminating fund-flow traversal and corrupting the exchange-deposit list. Traversal now continues through such nodes.
- `scam_topology` candidate confidence now decays with hop distance and scales with the carried value of each transfer, so a close-hop, high-value laundering edge outranks a deep, low-value one instead of every candidate sitting at a near-flat floor.
- `scam_topology` value scoring prefers the native transferred amount and falls back to USD only when no native amount is available, so unreliable or missing deep-hop USD pricing no longer distorts confidence.
- `scam_topology` now emits an automatic promotable tier: a close-hop, high-confidence core is marked `promote_confirmed` while the diluted tail stays `review_required`, reducing manual triage of low-signal candidates.

## [0.2.22] - 2026-05-28

- `scam_topology` no longer auto-labels shared exchange-deposit infrastructure as scam. A penultimate-to-exchange address whose deposit edge exceeds shared-infrastructure thresholds (`tx_count >= 1000` or `amount_usd_sum >= 5,000,000`) is recorded as a `do_not_label_shared_exchange_deposit` safety decision instead of a SCAM `exchange_deposit_candidate`, so high-throughput omnibus/routing addresses ($M, thousands of transfers) stay out of `scam_labels`. Scammer-dedicated cash-out deposits (low throughput) are unchanged.

## [0.2.21] - 2026-05-27

- Clarified npm-facing endpoint configuration: local loopback remains the package default, hosted staging is an explicit operator setting, hosted access requires an approved access key or prepared wallet, and payment/chain details stay in focused MCP docs.

## [0.2.20] - 2026-05-27

- Removed internal planning artifacts from the public repository and ignored the local planning catalog path.
- Cleaned public docs, shipped skills, and agent guidance so they use product-facing Chain Insights and Chain Insights Graph language.

## [0.2.19] - 2026-05-27

- Added the Chain Insights `stake_insights` recipe over Chain Insights Graph `STAKES_IN` live/archive topology queries, including MCP proxy and CLI exposure, graph report metadata, and explicit backend-unavailable failures.
- Removed the hardcoded hosted Chain Insights Graph default from runtime config and workspace scaffold paths; local defaults now point to loopback.
- Added MCP endpoint validation for operator config (`graphMcpEndpoint` / `mcpEndpoint`) with explicit errors for malformed URLs, remote `http://`, credentials, and query/fragment usage.
- Added README operator guidance for MCP server address configuration across local, staging, and production environments, including precedence and validation rules.
- Removed synthetic fallback private-key generation from wallet topup startup; topup servers now require valid EVM wallet addresses at runtime entry points.
- Hardened topup HTML generation by validating wallet addresses and escaping or script-serializing dynamic values before embedding them in HTML/JS.
- Added topup regression tests for invalid wallet-address rejection and safe artifact rendering.

## [0.2.18] - 2026-05-26

- Updated GitHub Actions dependencies for checkout, Node setup, CodeQL, and OpenSSF Scorecard so CI runs on current pinned action releases.
- Updated tooling, MCP/payment, Hono, and Node server dependency locks for the release.
- Replaced generic Streamable HTTP payment failures with actionable Chain Insights access guidance.

## [0.2.17] - 2026-05-25

- Reworked npm package positioning with growth-friendly description, homepage, repository, issue tracker, and keywords.
- Updated the npm-facing README to link the website, GitHub, and npm package, and to explain x402-paid Chain Insights Graph access without exposing backend infrastructure names.
- Removed backend infrastructure names from public package docs, shipped skills, MCP tool copy, and generated workspace runtime guidance.

## [0.2.16] - 2026-05-25

- Added GitHub Actions workflow for automated npm publishing on release or manual dispatch.

## [0.2.15] - 2026-05-24

- Fixed the Chain Insights MCP proxy so graph query timeout options survive runtime query logging and slow `graph_query_batch` calls do not fall back to the SDK default timeout.
- Made `address_risk` report partial enrichment query failures without failing the whole screening or graph report.
- Updated the Chain Insights Graph UAT skill to validate a local Chain Insights Graph endpoint on port 8012.

## [0.2.14] - 2026-05-24

- Reworked README into a product-first Chain Insights overview with a cleaner quick start, AML tool showcase, Chain Insights Graph layering, and live/archive/facts topology guidance.
- Added Chain Insights developer-experience guidance plus focused contributing and debugging docs.
- Dogfooded the installed `cia` workflow from a clean workspace and documented the resulting README/CLI feedback.

## [0.2.13] - 2026-05-24

- Split the overloaded README into focused graph tools, workspace, MCP proxy, architecture, and development docs while keeping README as the operator entry point.
- Added scaffolded `imports/README.md` and `templates/README.md` files so fresh investigation workspaces explain how to use empty input/template directories.
- Made `cia init` preflight all scaffold file collisions before writing directories or files, avoiding partial workspaces when a target already contains files such as `README.md`.

## [0.2.12] - 2026-05-23

- Added `case_id` / `--case` support to `scam_topology` across direct CLI, generic `mcp call`, and the Chain Insights MCP proxy.
- Made `scam_topology` case evidence match `track_funds`: cases now receive compact `chain-insights.evidence_pointer.v1` entries that point to workspace graph, HTML, CSV, compact JSON, and Markdown report artifacts.
- Updated README and investigation skills to document the scam-topology case evidence and artifact contract.

## [0.2.11] - 2026-05-23

- Reworked `scam_topology` traversal to use one explicit activity policy mode: `node_relative_only` by default or `global_incident_only` when requested.
- Added node-relative novelty wave metadata, non-expanding convergence edges, and one primary run in the structured result.
- Updated CIA CLI help, MCP schema, built-in scam-topology playbook, README JSON contract notes, and graph report output to use the canonical `source` / `target` edge convention.

## [0.2.10] - 2026-05-23

- Reworked `scam_topology` public input to one `victim_address` plus required `incident_timestamp_ms`; removed the public scammer seed, scope, since timestamp, per-address limit, and amount filter knobs.
- Added ML-ready `scam_labels` with simple `scam: true` flags and victim incident provenance while keeping `label_candidates` as review context.
- Fixed scam topology live queries to bind source addresses in the `MATCH` pattern, cap per-hop frontier breadth, and skip slow downstream frontier reads instead of failing the whole incident topology.

## [0.2.9] - 2026-05-23

- Expanded `scam_topology` label discovery around exchange-deposit clusters reached from known scam victim/scammer seeds.
- Added `deposit_cluster_inflow` topology edges so shared deposit senders become review-required laundering candidates instead of being omitted from the scam cluster.
- Preserved generic address labels as review context while keeping victims and exchange endpoints out of risky label candidates.

## [0.2.8] - 2026-05-23

- Reworked `scam_topology` into outward victim/scammer traversal with `history`, `incident`, and `compare` scopes.
- Added review-safe label candidate semantics: victims, exchange endpoints, and generic labeled context nodes are not automatic scam labels.
- Added `scope` and `since_timestamp_ms` support to the CIA CLI and MCP proxy.

## [0.2.7] - 2026-05-23

- Added `scam_topology` live infrastructure expansion: seed funding inputs, seed sweeps, and fan-in/fan-out context around traced laundering anchors.
- Raised `graph_query_batch` timeout metadata to 600 seconds so archive-scale graph reads can be requested through the Chain Insights proxy and Chain Insights Graph.
- Updated Chain Insights investigation docs/skills for the wider scam-topology graph report.

## [0.2.6] - 2026-05-22

- Switched Chain Insights graph recipes to MemGQL-native `live_topology`, `archive_topology`, and `facts` queries.
- Reworked `track_funds` to avoid MemGQL-unsupported BFS, variable-length paths, `labels()`, reserved aliases, and top-level `UNWIND`.
- Updated Chain Insights Graph UAT guidance for the primitive `graph_query` and `graph_query_batch` endpoint.

## [0.2.5] - 2026-05-21

- Removed the experimental archival topology backend path and kept local investigation recipes on Memgraph BFS.
- Simplified graph schema caching to one runtime schema file per network.

## [0.2.4] - 2026-05-21

- Kept Chain Insights probes on graph-language reads: `track_funds` and `address_risk` use bounded Memgraph BFS recipes over `graph_query_batch`.
- Added schema discovery for runtime graph reports and compact evidence files.
- Added numeric-string handling and reverse-lead degree checks so trace reports stay stable for Bittensor exchange-path probes.

## [0.2.3] - 2026-05-19

- Tightened investigation workspace output: large JSON evidence is stored under `reports/tables/` with compact evidence pointers, case briefs are more actionable, dossiers omit empty placeholder sections, and runtime logs now live under `.chain-insights/runtime/logs/`.
- Clarified that `reports/graphs/` is the canonical graph payload location and duplicated graph artifacts are not created.
- Fixed `cia mcp track-funds --case <number>` so numeric case selectors resolve to the real case ID before evidence is attached.
- Restored legacy Python graph-path semantics for local `track_funds` forward exchange discovery: Chain Insights now issues Memgraph `FLOWS_TO *BFS` through the Go graph primitive instead of replacing the probe with plain variable-length path enumeration.
- Restored legacy Python graph-path semantics for local `address_risk` exchange discovery: exchange outflow/inflow checks use Memgraph `FLOWS_TO *BFS` with Python-style result budgets instead of bounded `FLOWS_TO *1..N` recipes, and missing stored risk fields now produce deterministic risk facts instead of `unknown/null`.

## [0.2.2] - 2026-05-18

- Updated x402/viem dependencies and pinned `ws` override to clear production npm audit.

## [0.2.1] - 2026-05-18

- Added `chain-insights access-key set|clear|status` for simple invited tester setup without exposing x402 details.
- Documented Chain Insights Graph test access key mode for invited users who should bypass x402 payment.
- Documented server-side test key hash configuration and rotation guidance.

## [0.2.0] - 2026-05-18

- Added GitHub release discipline: PR release gate, semver bump enforcement, and changelog enforcement.
- Added repository security posture: Verify, Security, OpenSSF Scorecard, Dependabot, npm registry signature verification, CodeQL, and secret-pattern scanning.
- Added canonical graph report schema support and local graph report serving from workspace `reports/graphs`.
- Added workspace output-root handling so investigation outputs stay in initialized workspaces.
- Added wallet balance visibility for Base ETH gas alongside USDC.
- Updated the default Chain Insights Graph endpoint to staging.
