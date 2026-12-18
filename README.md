# Pony Cash

Fandom consideration service with the 3Cs. The public site is a prelaunch
concept, not a live wallet or payment service. The examples below run locally.

## Stellar read-only API

Requires Node.js 22+. Run `npm ci --ignore-scripts` and `npm test` for the
mocked-provider test suite. Run `npm start` to listen on loopback port 3000,
or set `PORT` to change the local port. The [private metadata adapter](docs/private-metadata.md)
is disabled by default.

- `GET /health` reports local process availability without calling StellarExpert.
- `GET /api/v1/stellar/{testnet|mainnet}/accounts/{address}` looks up a Stellar
  **public account address** with a valid G-address checksum. It returns the
  network, requested address, account creation time as Unix seconds, and source.
  It does not return balances, signers, or account metadata. A result may
  include a historical account that has since been merged.

Balance and activity reads also accept checksum-valid smart-wallet contract
addresses (C-addresses). Append these to the account route above:

- `/balances`: reports indexed holdings, with exact integer
  `amountBaseUnits` strings. Classic assets include their issuer, pool shares
  include their pool address, and contract tokens include their token address.
  Native and classic amounts use seven decimals; contract token precision is
  `null` because this provider response does not include it. Removed rows are
  excluded and no balance, conversion rate, or fiat value is invented. An
  empty contract response is `unknown_or_empty`, not proof of a zero balance.
- `/activity`: up to ten indexed ledger transactions, newest first, with
  exact string IDs, hashes, ledger numbers, and close times. Inclusion is not
  proof that a transaction succeeded. No memo, envelope, result, or effects
  are returned. If the page fills, use `?cursor=<nextCursor>` on the same account
  and network. A full final page may be followed by an empty page.

The [balance specification](https://api.stellar.expert/api-docs/balance-api.json)
and [transaction reference](https://stellar.expert/api-docs/tx-api/queryAllTransactions)
are the provider contracts. The backend reads only the [StellarExpert API](https://stellar.expert/api-docs).
Testnet needs no credentials; Mainnet account data is a paid provider endpoint
and will normally return `503 upstream_plan_required` from this anonymous
adapter. Rate limiting returns `503 upstream_rate_limited`; the service never sends credentials or payment. Indexing can lag: an account
lookup is not proof of account ownership, authorization, or settlement.
Future signed operations must verify authorization independently of this
read-only index. No transactions, signing, seed phrases, or account creation
are implemented.

## Browser extension (prelaunch)

The Chromium Manifest V3 popup is in `extension/`. It is a read-only viewer,
not a wallet. The prelaunch build has no host access and shows a labeled
offline demo: the current public site does not serve the Stellar read routes.
The extension does not sign, send, accept keys, request login, persist
addresses, or show personal profiles.

Create a disposable unpacked package with
`node scripts/build-extension.mjs prelaunch`. For development only,
start the Pony Cash Node API on its default loopback port and run
`node scripts/build-extension.mjs local`. The script prints the package
directory. Load that directory as an unpacked extension in a disposable
Chromium profile; do not distribute the local build. Its one host permission
is loopback, with a content-security policy and runtime limited to
`http://127.0.0.1:3000`. Do not run the popup against an untrusted process on
that port. No origin setting is exposed.

Submitting a checksum-valid public G-address or C-address in the local build
sends that address to Pony Cash, whose backend queries StellarExpert. Use
Testnet for testing. Mainnet can report that its provider plan is unavailable.
The popup never treats an unavailable response as a zero balance or a
transaction as proof of success. Clicking the demo does not submit anything.

### Public activity page

With the local Node server running, open `http://localhost:3000/activity/`.
Select the network and enter a public Stellar account or contract address.
The page uses the existing same-origin activity and balances APIs.
Balances are provider-reported holdings, not verified or spendable amounts.
Issued assets are identified by issuer, and tokens without reported decimal
precision are shown in base units. The page does not store
the address or request authority, and it does not send a transaction. The
lookup sends the public address to StellarExpert through the server. The
page is not included in the static Vercel build; the public proxy is not
enabled there.


## Private wallet label

The local `/signin/` page shows a private wallet label editor only after a
verified wallet session. It reads and updates the label for that wallet and
network; if another session changes the label first, reload the saved version
before editing again. Signing out clears the editor. The label is not a
public profile or a transaction memo.

This workflow needs a trusted wallet verifier and an explicitly injected
metadata store. Both remain unavailable in the stock deployment. See the
[private metadata guide](docs/private-metadata.md) for those requirements;
the offline tests use synthetic wallet sessions.

## Merchant checkout previews

Run `node scripts/preview-checkout.mjs` to validate and display one unsigned
synthetic Testnet checkout intent. To try the iframe example, run
`node examples/checkout-embed/server.mjs`, open the printed loopback URL,
and click **Show unsigned preview** once the frame loads.

The CLI and iframe are developer examples, not live checkout. They do not
connect a wallet, sign or send a payment, call a merchant back, or report
settlement. See the [unsigned checkout preview guide](docs/unsigned-checkout-preview.md)
for the input format and local browser checks.
