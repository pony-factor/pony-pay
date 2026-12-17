import { createHash } from "node:crypto";
import { isContractAccount } from "./wallet-auth.js";

const sha256 = value => createHash("sha256").update(value).digest("hex");
export const TESTNET_NETWORK_ID = sha256("Test SDF Network ; September 2015");
export const OPENZEPPELIN_REFERENCE = "ddc327eb92d63709436da3a8455f641c2d5476c5";
const roles = ["account", "auth", "policy", "verifier"];
const maxWasm = 2 * 1024 * 1024;
const wasmHeader = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
const digest = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const exact = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const reject = code => { throw new Error(code); };

function validRule(rule, contracts) {
  return exact(rule, ["target", "method", "revision", "requiredSigner", "signerCount", "fallback"]) &&
    rule.target === contracts.auth.id && rule.method === "web_auth_verify" && digest(rule.revision) &&
    digest(rule.requiredSigner) && rule.signerCount === 1 && rule.fallback === false;
}

// Both objects must come from trusted, separately selected offline inputs.
// This checks their agreement, not chain state, policy execution, or custody.
export function previewTestnetDeployment(manifest, observation, { minimumLedger, now = Date.now() } = {}) {
  if (!exact(manifest, ["networkId", "referenceCommit", "contracts", "rule"]) ||
      manifest.networkId !== TESTNET_NETWORK_ID || manifest.referenceCommit !== OPENZEPPELIN_REFERENCE ||
      !exact(manifest.contracts, roles)) reject("invalid_testnet_manifest");
  const ids = new Set();
  for (const role of roles) {
    const pin = manifest.contracts[role];
    if (!exact(pin, ["id", "wasmHash"]) || !isContractAccount(pin.id) ||
        !digest(pin.wasmHash) || ids.has(pin.id)) reject("invalid_contract_pin");
    ids.add(pin.id);
  }
  if (!validRule(manifest.rule, manifest.contracts)) reject("invalid_signin_rule");
  if (!exact(observation, ["networkId", "ledger", "ledgerHash", "observedAt", "contracts", "rule"]) ||
      observation.networkId !== TESTNET_NETWORK_ID || !positive(minimumLedger) ||
      !positive(observation.ledger) || observation.ledger < minimumLedger || !digest(observation.ledgerHash) ||
      !positive(now) || !positive(observation.observedAt) || observation.observedAt > now ||
      now - observation.observedAt > 60_000 || !exact(observation.contracts, roles)) reject("invalid_observation");
  for (const role of roles) {
    const actual = observation.contracts[role];
    const pin = manifest.contracts[role];
    if (!exact(actual, ["id", "wasm"]) || actual.id !== pin.id ||
        !(actual.wasm instanceof Uint8Array) || actual.wasm.length < wasmHeader.length ||
        actual.wasm.length > maxWasm) reject("contract_observation_mismatch");
    const bytes = Buffer.from(actual.wasm);
    if (!bytes.subarray(0, wasmHeader.length).equals(wasmHeader) || sha256(bytes) !== pin.wasmHash) {
      reject("wasm_hash_mismatch");
    }
  }
  if (!validRule(observation.rule, manifest.contracts) ||
      Object.keys(manifest.rule).some(key => manifest.rule[key] !== observation.rule[key])) reject("signin_rule_mismatch");
  return Object.freeze({ status: "offline_configuration_match", attested: false,
    authorityEstablished: false, signInAvailable: false, networkId: TESTNET_NETWORK_ID,
    ledger: observation.ledger, ledgerHash: observation.ledgerHash });
}
