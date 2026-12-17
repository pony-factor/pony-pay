# Backup passkey policy preview

This offline planner accepts only canonical P-256 public points and public
credential identifiers. It previews a separate recovery-only quorum of at least
two out of three independent keys, with at least one spare. It rejects keys
or credential identifiers reused by active signers, unknown fields, malformed
points, stale snapshots, old policy versions, and no-op reordering.

Use only independently verified, current snapshots for the exact wallet and
network. The planner checks their consistency and scope; it does not establish
their provenance or validate wallet control. Results never contain keys or grant
sign-in, spending, or recovery. Repeating a preview is read-only; applying a
future approved policy needs its own atomic version check and replay protection.

Before any wallet changes, require fresh proof of possession for each proposed
key, active owner approval, and explicit review of a lowered threshold. An
actual implementation also needs a reviewed recovery-only contract policy,
delayed activation and safe revocation. No editor, key storage, enrollment,
authorization endpoint or deployment is enabled by this change.
