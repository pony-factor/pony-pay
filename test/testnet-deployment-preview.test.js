import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { OPENZEPPELIN_REFERENCE, TESTNET_NETWORK_ID, previewTestnetDeployment as preview } from "../src/testnet-deployment-preview.js";

function address(n) {
  const bytes = Buffer.concat([Buffer.from([16]), Buffer.alloc(32, n), Buffer.alloc(2)]);
  let crc = 0;
  for (const byte of bytes.subarray(0, 33)) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = ((crc << 1) ^ (crc & 32768 ? 0x1021 : 0)) & 65535;
  }
  bytes.writeUInt16LE(crc, 33);
  return Array.from(bytes, n => n.toString(2).padStart(8, "0")).join("").match(/.{5}/g)
    .map(n => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[Number.parseInt(n, 2)]).join("");
}
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
function fixtures() {
  const pairs = ["account", "auth", "policy", "verifier"].map((role, n) =>
    [role, { id: address(n), wasm: Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0, 0, 2, 1, 65 + n]) }]);
  const observed = Object.fromEntries(pairs);
  const contracts = Object.fromEntries(pairs.map(([role, { id, wasm }]) => [role, { id, wasmHash: hash(wasm) }]));
  const rule = { target: contracts.auth.id, method: "web_auth_verify", revision: hash("fictional revision"),
    requiredSigner: hash("fictional credential"), signerCount: 1, fallback: false };
  return {
    manifest: { referenceCommit: OPENZEPPELIN_REFERENCE, networkId: TESTNET_NETWORK_ID, contracts, rule },
    observation: { networkId: TESTNET_NETWORK_ID, ledger: 50, ledgerHash: hash("fictional ledger"), observedAt: 1000,
      contracts: observed, rule: { ...rule } },
    context: { minimumLedger: 49, now: 2000 }
  };
}

test("independently selected synthetic pins match actual bytes but confer no trust or authority", () => {
  const { manifest, observation, context } = fixtures();
  const result = preview(manifest, observation, context);
  assert.equal(result.status, "offline_configuration_match");
  for (const key of ["attested", "authorityEstablished", "signInAvailable"]) assert.equal(result[key], false);
  assert.ok(Object.isFrozen(result));
});
test("same-shaped replacement bytes, aliases and substituted identities fail", () => {
  const { manifest, observation, context } = fixtures();
  observation.contracts.verifier.wasm[11] = 90;
  assert.throws(() => preview(manifest, observation, context), /wasm_hash/);
  observation.contracts.verifier.id = address(7);
  assert.throws(() => preview(manifest, observation, context), /observation_mismatch/);
  manifest.contracts.verifier.id = manifest.contracts.policy.id;
  assert.throws(() => preview(manifest, observation, context), /invalid_contract_pin/);
});
test("unknown network, stale observations and added trust assertions fail", () => {
  const { manifest, observation, context } = fixtures();
  for (const values of [{ networkId: hash("Public Global Stellar Network ; September 2015") },
    { observedAt: 2001 }, { ledger: 48 }, { attested: true }]) {
    assert.throws(() => preview(manifest, { ...observation, ...values }, context), /invalid_observation/);
  }
  assert.throws(() => preview(manifest, observation, { ...context, now: 61001 }), /invalid_observation/);
  assert.throws(() => preview({ ...manifest, referenceCommit: "moving-main" }, observation, context), /invalid_testnet_manifest/);
});
test("substituted rules, fallback signers and extra signers cannot match", () => {
  const { manifest, observation, context } = fixtures();
  for (const override of [{ fallback: true }, { signerCount: 2 }, { requiredSigner: hash("different") },
    { revision: hash("new") }, { target: manifest.contracts.verifier.id }]) {
    assert.throws(() => preview(manifest, { ...observation, rule: { ...observation.rule, ...override } }, context),
      /signin_rule_mismatch/);
  }
});
