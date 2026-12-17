# Wallet authentication boundary

The stock server answers authentication routes with HTTP 503. It does not
configure a verifier from request input, an explorer response, or environment
variables. The synthetic test verifier only lives in the test suite.

The optional trusted in-process adapter receives the validated Stellar network
and contract StrKey, exact HTTPS origin and RP ID, a 90-second nonce, and an
expiry in prepare(). It must generate the exact account authorization challenge
and resolve the currently approved account-specific passkey policy. verify()
must validate that exact WebAuthn assertion and enforce the exact smart-account
authorization for this attempt, not simply verify that a platform passkey
signed a challenge. WebAuthn assertions require trusted origin, challenge,
RP ID hash, user presence and verification, allowed credential and algorithm,
and a valid signature. Do not infer authorization from a StellarExpert
response or accept policy, keys, or verification verdicts from clients.

For a future approved SEP-45 adapter, build the exact server-signed
web_auth_verify challenge, verify the account's active passkey authorization
policy against a trusted network-pinned enforcing simulation, and never submit
the simulated transaction. The SEP-45 draft permits contracts that authorize
without a signature, so a generic simulation result is insufficient to claim a
passkey was used. No live simulation, registration, enrollment, on-chain writes,
AWS storage, or PII handling is included here.

The three POST endpoints are /api/v1/auth/challenge, /finish and /session under
the same prefix. Pending challenges and verified sessions use separate host-only
Secure, HttpOnly, SameSite=Strict cookies. The browser-bound challenge is
consumed before awaiting verification. The current bounded in-memory maps are
for a single process; production replicas require a shared atomic TTL store,
rate controls, verifier timeouts, and security review.

## Opt-in authority contract

`createWalletAuthority` is a reusable, opt-in verifier for a reviewed policy source,
not a production configuration. Callers must inject both trusted callbacks:
`readPolicy(scope, { signal })` for an active, fresh owner credential bound to the
same account, network, origin and RP ID; and `authorizeAttempt(binding, { signal })`
for an independently checked, matching owner verdict for the exact nonce-derived
challenge, pinned key, policy revision and expiry. Callbacks must use trusted
providers, honor cancellation, and use `checkedAt` based on actual verification.
The adapter re-reads policy before issuing authorization and rejects missing,
stale, changed, withdrawn or mismatched decisions.

The Node verifier checks the WebAuthn assertion's challenge, origin, RP ID hash,
user presence and verification, and P-256/ES256 signature. It accepts the
extension-free assertion form. See the [WebAuthn assertion verification rules](https://www.w3.org/TR/webauthn-3/#sctn-verifying-assertion).
A valid platform signature without the independent owner verdict cannot create a
session. The current Pony Pay challenge is app-specific, **not** a
[SEP-45 challenge](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0045.md)
and must not be passed to that protocol. The local HTTP regression uses generated
keys and a synthetic policy/verdict, and does not simulate or submit a Stellar
transaction.

Before a production enablement, select and review a network-pinned smart account
implementation, credential policy source, and protocol-specific custody proof.
Use a reviewed SEP-45 adapter or an independently reviewed proof for the chosen
account contract; do not translate generic RPC success, StellarExpert responses,
or the test fixture into affirmative owner decisions. The production-serving
route, shared atomic challenge/session store, rate controls, and browser
credentials/enrollment flow must be linked and verified separately. The stock Node server and Vercel Functions intentionally do not configure live authentication.

## First-party browser entry point

Open `/signin/`. It checks the first-party readiness route before displaying
the passkey form; no sanctioned provider or unavailable route means no form.
When configured, it requests an assertion for the existing credential and
shows only the wallet account and network returned by the authenticated
session. The browser neither enrolls a credential nor asks for funds or keys.
The same-origin logout route expires both host-only cookies and removes the
current server-side session. Unconfirmed logout clears the visible account
without claiming the server session ended. There are no third-party requests.

## Vercel readiness

Vercel builds the static site into `dist` and serves the native
`api/v1/auth/` Functions from the same origin as `/signin/`. On an
unconfigured deployment, `GET /api/v1/auth/status` returns
`{"available":false}` with `Cache-Control: no-store`. The challenge, finish,
session and logout POSTs return HTTP 503. They never issue cookies, read
metadata, initiate WebAuthn, or accept a request header or environment flag
as authorization. `/api/health` only reports liveness, not wallet readiness.

Live sign-in still needs a reviewed, network-pinned wallet authority and a
shared durable store with atomic challenge creation/consumption, session
expiry/revocation and scoped rate limits across concurrent deployments. The
existing process-local maps and private metadata repository do not provide
that boundary. Browser enrollment and a real deployment verification are
separate. Do not switch readiness to true until all of those prerequisites
are tested together.

Never enable a synthetic policy outside a disposable test. To test
production-like user verification locally, serve with TLS, use a disposable
Chromium virtual authenticator, and inject only synthetic credential policy
and authorization adapters.
