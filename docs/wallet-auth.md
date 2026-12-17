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
