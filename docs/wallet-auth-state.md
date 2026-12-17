# Durable wallet-auth state contract

`src/dynamo-wallet-auth-store.js` is an explicit server-side dependency for a
future live authorization assembly. Nothing in the Node app or Vercel creates a
DynamoDB client, provisions resources, or marks wallet sign-in ready by importing
this module. A state store cannot verify custody or approve a passkey.

## Dedicated table and access

Use one dedicated regional table with a single String partition key named `id`
and DynamoDB TTL on the numeric Unix-seconds attribute `ttl`. Do not share the
private metadata table or use asynchronously replicated multi-region reads.
A future setup should scope its runtime identity to this one table ARN and only
`dynamodb:PutItem`, `dynamodb:UpdateItem`, and `dynamodb:GetItem`. The adapter does
not need scans, queries, table administration, or credentials from a browser.
Configure the same exact HTTPS origin, Stellar network, rate budget, and
synchronized clocks for replicas. Pin the regional client and disable automatic
retries; a lost response is ambiguous and must not authorize or recreate state.

The key namespace binds origin and network. Only SHA-256 of a server-generated
browser token is used in stored keys. The short-lived challenge holds the
validated authority context, not the WebAuthn assertion, private key, or an
arbitrary provider payload. The session row holds only the authenticated smart
account and expiration; revocation removes the principal. There is no IP address,
email address, or private profile data. TTL deletes stale storage asynchronously;
the application always checks hard expiry before trusting a row.

## Required order for a future integration

- Admit a challenge through the shared fixed-minute quota before invoking the
  expensive authority. This is a global deployment ceiling, not per-client
  bot prevention; apply reviewed edge budgets and requester controls too.
- Bind a fresh secure browser token to the exact trusted challenge with
  `putChallenge`. Consume it before verification. One conditional update
  returns the old row while atomically stripping it to a short-lived tombstone.
  Missing, expired, or already used challenges cannot be replayed.
- Run the reviewed wallet policy/custody verifier separately. Only the trusted
  server may call `putSession` with a fresh, never-reused token after verifying
  the exact challenge. `getSession` reads strongly consistently.
  `revokeSession` updates an existing session to a tombstone and is a no-op for
  an unknown token; the old token cannot be reinserted while the tombstone lives.
- Before enabling authentication, integrate the exact origin/RP-ID checks,
  cancellation and logout fencing with the existing HTTP flow so a finish
  already in flight cannot start a new session after logout. Add atomic rotation
  where required, a reviewed network-pinned authority and passkey enrollment,
  then verify those behaviors through the real deployed entry point. This
  adapter does not claim to implement that orchestration.

See [DynamoDB conditional expressions](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Expressions.ConditionExpressions.html),
[read consistency](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/HowItWorks.ReadConsistency.html),
and [TTL behavior](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html).
