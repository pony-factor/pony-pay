import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { preflight, verifyArtifact } from "../scripts/preflight-testnet-wallet.mjs";

test("the offline artifact verifier rejects changed bytes, invalid magic, and size changes", () => {
  const wasm = Buffer.from("0061736d01000000", "hex");
  const pin = { bytes: wasm.length, sha256: createHash("sha256").update(wasm).digest("hex") };
  assert.doesNotThrow(() => verifyArtifact(wasm, pin));
  assert.throws(() => verifyArtifact(Buffer.from("0061736d02000000", "hex"), pin));
  assert.throws(() => verifyArtifact(Buffer.concat([wasm, wasm]), pin));
  const invalidMagic = Buffer.alloc(wasm.length);
  assert.throws(() => verifyArtifact(invalidMagic, {
    ...pin, sha256: createHash("sha256").update(invalidMagic).digest("hex")
  }));
});

test("non-Testnet and extra flags fail before reading artifacts", async () => {
  for (const args of [
    ["mainnet", "missing", "missing"],
    ["testnet", "missing", "missing", "--submit"],
    ["testnet", "--rpc-url", "missing"]
  ]) {
    await assert.rejects(preflight(args), /usage/);
  }
});

test("CLI refuses fake Wasm and outputs no success record", () => {
  const directory = mkdtempSync(join(tmpdir(), "pony-wallet-test-"));
  try {
    const fake = join(directory, "wallet.wasm");
    const wasm = Buffer.alloc(48273);
    Buffer.from("0061736d01000000", "hex").copy(wasm);
    writeFileSync(fake, wasm);
    const result = spawnSync(process.execPath, [
      "scripts/preflight-testnet-wallet.mjs", "testnet", fake, fake
    ], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^artifact_does_not_match_pin\s*$/);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});


test("the CLI still rejects non-Testnet when its directory is reached through a symlink", () => {
  const directory = mkdtempSync(join(tmpdir(), "pony-wallet-alias-"));
  try {
    const alias = join(directory, "scripts");
    symlinkSync(resolve("scripts"), alias, "dir");
    const result = spawnSync(process.execPath, [
      join(alias, "preflight-testnet-wallet.mjs"), "mainnet", "missing", "missing"
    ], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^usage:/);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});
