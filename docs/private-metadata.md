# Private wallet metadata

Private metadata is separate from Stellar transaction memos and StellarExpert.
This service does not write to the ledger, publish labels, or persist passkey
proofs, cookies, session tokens, or user profiles. A label belongs to the
authenticated smart-wallet account on a single network. Public profile fields
would require a separate opt-in feature.

The loopback backend provides GET and PUT at `/api/v1/private/metadata` when
composed with trusted wallet authentication and an explicit metadata store.
Only the server's verified wallet session supplies the owner. PUT requires the
configured HTTPS Origin and a JSON body no larger than 1 KiB. Responses are not
cacheable. The body is `{ "expectedVersion": 0, "label": "Savings" }` for first
creation. Labels allow 1–96 UTF-8 bytes, without control characters or edge
whitespace. GET returns `{ "metadata": null }` when no record exists, or a label
and version. Use that version to replace the label; stale writes return 409
without modifying the winning record. Re-read before retrying after conflict or
timeout: a timed-out write might already have taken effect.

The stock server leaves the route unavailable. Setting AWS variables alone does
not enable it. First supply a production passkey and on-chain wallet-policy
verifier; then inject the configured store through the server-side
`privateMetadata` option. Never deploy the synthetic test verifier. The Vercel
static page and its separate health check do not expose this route.

For an eventual authorized deployment, set `AWS_REGION` and
`PONY_PAY_PRIVATE_METADATA_TABLE`. The table has one string partition key,
`owner`. Restrict the workload role to GetItem and PutItem on that table alone.
Use workload credentials, never credentials embedded in code or browser
storage. The application does not provision a table, fall back to another
storage location, or use a configured custom service endpoint. Missing config
and provider errors fail closed.

The adapter uses AWS SDK v3 [GetItem](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/client/dynamodb/command/GetItemCommand/)
and [conditional PutItem](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/client/dynamodb/command/PutItemCommand/).
Tests use an injected fake DynamoDB client and synthetic signed wallet fixtures.
