# Offline Testnet deployment preview

This optional checker is not imported by sign-in. It compares an independently
approved manifest with an observation supplied by an offline reviewer. Neither
input should originate from a login request. Equal inputs do **not** establish
chain provenance, code safety, current signer ownership, or readiness.

The manifest pins the Testnet network ID (SHA-256 of the official passphrase),
OpenZeppelin v0.8.0 native reference revision, four distinct contract IDs and
SHA-256 digests of the expected account, web-auth, policy and verifier Wasm.
The observation carries exact Wasm bytes, relevant contract IDs, one ledger
sequence/hash, observation time and a normalized representation of the
expected single-signer rule. Supply the minimum ledger independently.
Implied provenance, explicit fallback, extra signers, unpinned substitutions
and observations over one minute old fail closed.

The current fixture is strictly synthetic. There is no network fetch or
Wasm execution. A future trusted reader must independently establish that
all four executables, the rule and signer constraints came from the same
closed ledger of the selected Testnet network and correctly represent the
deployed contract semantics. The runtime will still need a reviewed wallet
control proof for the exact invocation, and separate deployment approval.
