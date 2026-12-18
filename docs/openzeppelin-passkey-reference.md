# Offline smart-account reference probe

OpenZeppelin Stellar Contracts [v0.8.0](https://github.com/OpenZeppelin/stellar-contracts/releases/tag/v0.8.0),
commit `ddc327eb92d63709436da3a8455f641c2d5476c5`, is a **candidate** authority.
This fixture runs its smart-account authorization and WebAuthn verifier in the
native Soroban test host. It is not a deployed wallet, production custody
provider, SEP-45 implementation, or readiness switch.

The fixture configures one synthetic passkey signer for a single probe contract's
authorization context. Against the same invocation, it checks that the
configured P-256 assertion succeeds, an unlisted Ed25519 signer is denied, a
signature bound to a different network ID is denied, and removing the current
context rule denies the previously valid assertion. The rule models permission
for this invocation only, not a privileged role in a production wallet.

## Run offline

Obtain the official tagged source and cache its locked Cargo dependencies separately.
The probe checks the exact commit, copies its committed files to a temporary
directory, and runs Cargo offline. It does not modify the source checkout,
contact Stellar or submit transactions.

```sh
bash scripts/test-openzeppelin-passkeys.sh /path/to/stellar-contracts-v0.8.0
```

The reference verifier does not replace Pony Cash's independently required
origin, RP-ID hash, credential enrollment, and current account-policy checks.
Before wiring a live authority, select a deployment, pin the account and all
verifier/policy Wasm hashes, and establish that its actual sign-in rule requires
the approved owner passkey for the exact invocation. A generic simulation or a
StellarExpert response is not that proof.
