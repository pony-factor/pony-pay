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

## Verify the upstream wallet artifacts before planning a deployment

For new disposable Testnet wallets, the selected reference is the Smart Account
Kit account Wasm from OpenZeppelin v0.8.0 and the older WebAuthn verifier that
the kit continues to reference. The account is instantiated per wallet and
delegates verification for its `External(verifier, keyData)` signer. The verifier
address is part of the signer identity; don't substitute it on an existing wallet.

The byte counts and SHA-256 hashes in
[`config/testnet-wallet.json`](../config/testnet-wallet.json) come from the
[October account release manifest](https://github.com/stellar/smart-account-kit/blob/378d53d309494d26ae47520f7768430f6a7bf499/docs/deployments-stellar-accounts-0.8-2026-10-25.md)
and [July verifier manifest](https://github.com/stellar/smart-account-kit/blob/378d53d309494d26ae47520f7768430f6a7bf499/docs/deployments-protocol-27-2026-07-09.md).
These are upstream-reported binaries, not new Pony Cash deployments. Use those
manifests' exact source revisions, build flags, and toolchain versions when
obtaining local artifacts. The script does not download tools or artifacts.

```sh
node scripts/preflight-testnet-wallet.mjs testnet ACCOUNT.wasm VERIFIER.wasm
```

This verifies the two local files against the published pins. It cannot confirm
that executables still exist after a reset, the on-chain wallet configuration,
or that a passkey controls an account. It never calls RPC, signs, submits, or
funds anything. Before enabling enrollment, independently verify live code and
the required single-passkey rule on Testnet, rerun the native authorization
probe, and test the exact browser ceremony. Don't use the historical upstream
verifier address as a live fallback. No custom verifier or fee sponsor is
enabled by this check.
