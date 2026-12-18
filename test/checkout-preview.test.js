import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { previewCheckout } from "../src/checkout-preview.js";
import { clock, createFixtureIntent, merchant } from "../test-support/checkout-preview-fixture.js";

test("merchant fixture crosses the serialized boundary without network or payment effects", () => {
  const read = payload => previewCheckout(payload, merchant, clock);
  const payload = createFixtureIntent();
  assert.deepEqual(read(payload), {
    state: "unsigned-preview", network: "testnet", recipient: merchant.recipient,
    asset: { code: merchant.code, issuer: merchant.issuer }, amount: "123456789012.0000001",
    reference: "a1".repeat(16), expiresAtUnix: clock + 300
  });
  assert.deepEqual(read(payload), read(payload), "reference is not replay protection");
  const cli = spawnSync(process.execPath, ["--permission", "--allow-fs-read=.", "scripts/preview-checkout.mjs"], { encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /Not signed, authorized, or settled/);
  assert.match(cli.stdout, /123456789012\.0000001/);
});

test("rejects wrong scope, unrecognized fields, expiration and noncanonical amounts", () => {
  const valid = createFixtureIntent();
  const bad = [
    " ".repeat(1025), "{", valid.replace('{"version":1', '{"version":1,"version":1'),
    ...[
      { network: "public" }, { version: 2 }, { recipient: merchant.issuer },
      { recipient: merchant.recipient.slice(0,-1) + "A" },
      { asset: { code: "DEMO", issuer: merchant.recipient } },
      { asset: { code: "demo", issuer: merchant.issuer } }, { amount: "00.0000001" },
      { amount: "0.0000000" }, { amount: "922337203685.4775808" }, { amount: 1 },
      { amount: "0.1" }, { expiresAtUnix: clock }, { expiresAtUnix: clock + 601 },
      { reference: "order?secret" }, { callback: "https://example.invalid" }
    ].map(createFixtureIntent)
  ];
  for (const input of bad) assert.throws(() => previewCheckout(input, merchant, clock), /out-of-scope/);
  assert.equal(previewCheckout(createFixtureIntent({ amount: "922337203685.4775807" }), merchant, clock).amount,
    "922337203685.4775807");
});
