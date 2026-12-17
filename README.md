# pony-pay
Fandom consideration service with the 3Cs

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
