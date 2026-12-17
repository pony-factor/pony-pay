import { generateKeyPairSync, randomBytes } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { previewRecoveryConfiguration as preview } from "../src/recovery-configuration.js";

const publicKey = () => {
  const jwk = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "jwk" });
  return { algorithm: "ES256", credentialId: randomBytes(20).toString("base64url"), x: jwk.x, y: jwk.y };
};
// Canonical C StrKey for a synthetic 32-byte ID (not a deployed wallet).
const account = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
const expected = { network: "testnet", account, minimumLedger: 11 };
const fixture = () => {
  const keys = Array.from({ length: 4 }, publicKey);
  return {
    draft: { expectedVersion: 3, threshold: 2, keys },
    state: { status: "verified", network: "testnet", account, policyProfile: "es256-independent-recovery-v1",
      version: 3, ledger: 11, observedAt: 1000, activeKeys: [publicKey()], activeThreshold: 1,
      recoveryKeys: [], recoveryThreshold: 0 }
  };
};
test("valid preview claims no persistence or received proofs", () => {
  const { draft, state } = fixture();
  const result = preview(draft, state, expected, 2000);
  assert.equal(result.status, "preview_only");
  assert.equal(result.missingPossessionProofCount, 4);
  assert.equal(result.requiresActivePolicyApproval, true);
});
test("denies reused coordinates, credential IDs, active key, and nonpublic fields", () => {
  const { draft, state } = fixture(), [a,b,c] = draft.keys;
  for (const bad of [{ ...a, credentialId: b.credentialId }, { ...b, x: a.x, y: a.y }, state.activeKeys[0]]) {
    assert.throws(() => preview({ ...draft, keys: [a,b,c,bad] }, state, expected, 2000), /duplicate/);
  }
  assert.throws(() => preview({ ...draft, keys: [a,b,c,{ ...publicKey(), d: "private" }] }, state, expected, 2000), /nonpublic/);
  assert.throws(() => preview({ ...draft, keys: [a,b,c,{ ...publicKey(), x: "A".repeat(43), y: "A".repeat(43) }] }, state, expected, 2000), /point/);
});
test("denies stale, wrong network/account/ledger/version and fragile quorum", () => {
  const { draft, state } = fixture();
  for (const override of [{network:"public"}, {account:"different"}, {observedAt:2100}, {ledger:10}, {status:"unknown"}]) {
    assert.throws(() => preview(draft, { ...state, ...override }, expected, 2000), /stale/);
  }
  assert.throws(() => preview(draft, state, expected, 62000), /stale/);
  assert.throws(() => preview({ ...draft, expectedVersion: 9 }, state, expected, 2000), /conflict/);
  for (const threshold of [0, 1, 4, 5]) assert.throws(() => preview({ ...draft, threshold }, state, expected, 2000), /fragile/);
});
test("recognizes no-op reordering, flags configured threshold decrease", () => {
  const { draft, state } = fixture();
  state.recoveryKeys = draft.keys;
  state.recoveryThreshold = 2;
  assert.throws(() => preview({ ...draft, keys: [...draft.keys].reverse() }, state, expected, 2000), /unchanged/);
  state.recoveryThreshold = 3;
  assert.equal(preview(draft, state, expected, 2000).requiresExplicitThresholdReductionReview, true);
});

test("a preview has no effect and cannot be reused after an authoritative revision change", () => {
  const { draft, state } = fixture();
  const snapshot = JSON.stringify(state);
  const first = preview(draft, state, expected, 2000);
  assert.deepEqual(preview(draft, state, expected, 2000), first);
  assert.equal(JSON.stringify(state), snapshot);
  assert.equal(first.applied, false);
  assert.equal(first.canSignIn, false);
  assert.equal(first.canSpend, false);
  assert.equal("keys" in first, false);
  assert.throws(() => preview(draft, { ...state, version: state.version + 1 }, expected, 2000), /conflict/);
});

test("independent public keys cannot opt themselves into spending or active authentication", () => {
  const { draft, state } = fixture();
  for (const role of ["owner", "spender", "recovery"]) {
    const keys = [{ ...draft.keys[0], role }, ...draft.keys.slice(1)];
    assert.throws(() => preview({ ...draft, keys }, state, expected, 2000), /nonpublic/);
  }
  assert.throws(() => preview({ ...draft, activeThreshold: 1 }, state, expected, 2000), /invalid_recovery_draft/);
  assert.throws(() => preview({ ...draft, keys: [{ ...draft.keys[0],
    credentialId: state.activeKeys[0].credentialId }, ...draft.keys.slice(1)] }, state, expected, 2000), /duplicate/);
  assert.throws(() => preview(draft, { ...state, recoveryKeys: [state.activeKeys[0], ...draft.keys.slice(1)],
    recoveryThreshold: 2 }, expected, 2000), /duplicate/);
});
