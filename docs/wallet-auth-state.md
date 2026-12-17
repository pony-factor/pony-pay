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

## Opt-in HTTP flow

- Admit a challenge through the shared fixed-minute quota before invoking the
  expensive authority. This is a global deployment ceiling, not per-client
  bot prevention; apply reviewed edge budgets and requester controls too.
- Bind a fresh secure browser token to the exact trusted challenge with
  `putChallenge`. Consume it before verification. One conditional update
  returns the old row while atomically stripping it to a short-lived tombstone.
  Missing, expired, or already used challenges cannot be replayed.
- Inject the reviewed wallet authority and state explicitly into the same-origin
  Node handler. It checks scope alignment, consumes the stored challenge before
  verification, and never promotes an opaque provider payload into durable
  verification. The authority still has to prove wallet control for this
  exact attempt; the store cannot do it.
- After verified custody, a DynamoDB transaction changes the consumed challenge
  into an active, session-specific fence and inserts the new session together.
  The transaction rejects expired, used or cancelled attempts. Session
  lookup checks both records strongly consistently. The browser receives a
  new session cookie only on confirmed success. Any ambiguous reply denies
  the attempt; it does not issue a cookie.
- Logout cancels the supplied challenge first, then revokes the supplied session.
  This also blocks an in-flight finish that has not yet returned its session
  cookie. If finish committed first, its linked session fails subsequent reads
  when logout updates the fence. This is scoped to the exact supplied cookie
  lineage, not every unrelated browser session for the same wallet. A lost
  cookie or provider outage cannot be reported as a confirmed successful logout.
- A rotation revokes the old presented session before issuing a new one. On
  failure it may sign out that old session, but it does not restore it. Review
  multi-tab/browser-wide cancellation and enrollment separately before enabling
  live sign-in. Production also needs a reviewed custody provider, an
  intentionally configured regional service, and edge abuse limits.

See [DynamoDB conditional expressions](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Expressions.ConditionExpressions.html),
[read consistency](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/HowItWorks.ReadConsistency.html),
[transaction permissions](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis-iam.html),
and [TTL behavior](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html).
