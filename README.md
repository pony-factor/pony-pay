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

The public account lookup uses only the [StellarExpert API](https://stellar.expert/api-docs).
Testnet needs no credentials; Mainnet account data is a paid provider endpoint
and will normally return `503 upstream_plan_required` from this anonymous
adapter. It never sends credentials or payment. Indexing can lag: an account
lookup is not proof of account ownership, authorization, or settlement.
Future signed operations must verify authorization independently of this
read-only index. No transactions, signing, seed phrases, or account creation
are implemented.
