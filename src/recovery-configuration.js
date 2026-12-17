import { createPublicKey } from "node:crypto";
import { isContractAccount } from "./wallet-auth.js";

const invariant = (condition, code) => { if (!condition) throw new Error(code); };
const exact = (value, fields) => value && Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).sort().join(",") === fields;

const canonical = (value, min, max) => {
  invariant(typeof value === "string" && value.length <= Math.ceil(max * 4 / 3) &&
    /^[A-Za-z0-9_-]+$/.test(value), "invalid_public_key_encoding");
  const decoded = Buffer.from(value, "base64url");
  invariant(decoded.length >= min && decoded.length <= max && decoded.toString("base64url") === value,
    "invalid_public_key_encoding");
  return value;
};

function publicKey(record) {
  // The initial profile supports P-256/ES256 passkey public keys only.
  invariant(exact(record, "algorithm,credentialId,x,y") && record.algorithm === "ES256",
    "unsupported_or_nonpublic_recovery_key");
  const credentialId = canonical(record.credentialId, 16, 256);
  const x = canonical(record.x, 32, 32), y = canonical(record.y, 32, 32);
  try { createPublicKey({ key: { kty: "EC", crv: "P-256", x, y }, format: "jwk" }); }
  catch { throw new Error("invalid_public_key_point"); }
  return { algorithm: "ES256", credentialId, x, y };
}

function distinct(keys, blocked = []) {
  const credentials = new Set(blocked.map(key => key.credentialId));
  const points = new Set(blocked.map(key => key.x + "." + key.y));
  for (const key of keys) {
    const point = key.x + "." + key.y;
    invariant(!credentials.has(key.credentialId) && !points.has(point), "duplicate_or_nonindependent_recovery_key");
    credentials.add(key.credentialId);
    points.add(point);
  }
}

const signature = keys => JSON.stringify(keys.map(key => [key.x, key.y, key.credentialId]).sort());

/**
 * Pure planning only. The caller supplies an independently verified, current,
 * wallet-specific snapshot; nothing in the draft can confer authorization.
 * The result is neither a grant, persistence request nor a transaction.
 */
export function previewRecoveryConfiguration(draft, trustedSnapshot, expected, now = Date.now()) {
  invariant(exact(draft, "expectedVersion,keys,threshold"), "invalid_recovery_draft");
  invariant(expected && ["testnet", "public"].includes(expected.network) &&
    isContractAccount(expected.account) && Number.isSafeInteger(expected.minimumLedger) &&
    expected.minimumLedger > 0, "invalid_wallet_context");
  const state = trustedSnapshot;
  invariant(state?.status === "verified" && state.account === expected.account &&
    state.network === expected.network && state.policyProfile === "es256-independent-recovery-v1" &&
    Number.isSafeInteger(state.ledger) && state.ledger >= expected.minimumLedger &&
    Number.isSafeInteger(now) && Number.isSafeInteger(state.observedAt) &&
    state.observedAt <= now && now - state.observedAt <= 60000 &&
    Number.isSafeInteger(state.version) && state.version > 0, "stale_or_unverified_wallet_policy");
  invariant(draft.expectedVersion === state.version, "policy_version_conflict");

  invariant(Array.isArray(state.activeKeys) && state.activeKeys.length >= 1 && state.activeKeys.length <= 8 &&
    Number.isSafeInteger(state.activeThreshold) && state.activeThreshold >= 1 &&
    state.activeThreshold <= state.activeKeys.length &&
    Array.isArray(state.recoveryKeys) && state.recoveryKeys.length <= 8 &&
    Number.isSafeInteger(state.recoveryThreshold) &&
    (state.recoveryKeys.length === 0 ? state.recoveryThreshold === 0 :
      state.recoveryThreshold >= 2 && state.recoveryThreshold < state.recoveryKeys.length), "unsafe_existing_policy");
  const active = state.activeKeys.map(publicKey), existing = state.recoveryKeys.map(publicKey);
  distinct(active);
  distinct(existing, active);
  invariant(Array.isArray(draft.keys) && draft.keys.length >= 3 && draft.keys.length <= 8 &&
    Number.isSafeInteger(draft.threshold) && draft.threshold >= 2 &&
    draft.threshold < draft.keys.length, "unreachable_or_fragile_recovery_threshold");
  const keys = draft.keys.map(publicKey);
  distinct(keys, active);
  invariant(draft.threshold !== state.recoveryThreshold || signature(keys) !== signature(existing),
    "unchanged_recovery_policy");

  return {
    status: "preview_only", applied: false, canSignIn: false, canSpend: false, network: expected.network, account: expected.account, ledger: state.ledger,
    expectedVersion: state.version, threshold: draft.threshold, keyCount: keys.length,
    missingPossessionProofCount: keys.length,
    requiresActivePolicyApproval: true,
    requiresExplicitThresholdReductionReview: draft.threshold < state.recoveryThreshold,
  };
}
