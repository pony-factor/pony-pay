import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { readFile, rm } from "node:fs/promises";
import test from "node:test";
import { createLookup, isPublicAddress } from "../extension/lookup.js";
import { createApp } from "../src/server.js";
import { createStellarExpert } from "../src/stellar-expert.js";

const address = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const hash = "a".repeat(64);
const origin = "http://127.0.0.1:3000";

test("prelaunch MV3 is network-denied; local package only permits a fixed loopback origin", async t => {
  for (const mode of ["prelaunch", "local"]) {
    const dir = execFileSync(process.execPath, ["scripts/build-extension.mjs", mode], { encoding: "utf8" }).trim();
    t.after(() => rm(dir, { recursive: true, force: true }));
    const manifest = JSON.parse(await readFile(dir + "/manifest.json", "utf8"));
    assert.equal(manifest.manifest_version, 3);
    assert.equal(manifest.action.default_popup, "popup.html");
    for (const key of ["permissions", "optional_permissions", "optional_host_permissions", "content_scripts", "background", "externally_connectable"]) {
      assert.equal(manifest[key], undefined);
    }
    const csp = manifest.content_security_policy.extension_pages;
    assert.match(csp, /script-src 'self'; object-src 'none'/);
    assert.equal(manifest.host_permissions?.[0], mode === "local" ? "http://127.0.0.1/*" : undefined);
    assert.match(csp, mode === "local" ? /connect-src http:\/\/127\.0\.0\.1:3000;/ : /connect-src 'none';/);
  }
});

test("no network requests for incomplete/secret/invalid input or an unknown origin", async () => {
  const forbidden = () => assert.fail("unexpected network request");
  for (const value of [address.slice(0, -1) + "A", "S" + address.slice(1), address.toLowerCase(), "../"]) {
    assert.equal(isPublicAddress(value), false);
    await assert.rejects(createLookup(origin, forbidden)("testnet", value), /address/);
  }
  await assert.rejects(createLookup(origin, forbidden)("devnet", address), /address/);
  for (const unavailable of [null, "https://example.org", "http://127.0.0.1:4000"]) {
    await assert.rejects(createLookup(unavailable, forbidden)("testnet", address), /unavailable/);
  }
});

test("real Pony Pay routes with mocked StellarExpert return exact read-only holdings and activity", async t => {
  const requests = [];
  const server = createApp({ stellarExpert: createStellarExpert({ fetchImpl: url => {
    assert.equal(url.origin, "https://api.stellar.expert");
    if (url.pathname.endsWith("/balance")) return Response.json({
      address, balances: [{ asset: "XLM", balance: "90071992547409931" }]
    });
    assert.equal(url.searchParams.get("address"), address);
    return Response.json({ _embedded: { records: [
      { id: "42", paging_token: "42", hash, ts: 1712345678, ledger: 32 }
    ] } });
  } }) });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const fetchFixture = (url, options) => {
    requests.push([url, options]);
    return fetch(url.replace(origin, "http://127.0.0.1:" + server.address().port), options);
  };
  assert.deepEqual(await createLookup(origin, fetchFixture)("testnet", address), {
    balances: ["9007199254.7409931 XLM"],
    activity: ["Ledger 32 · 2024-04-05 · " + hash], unknown: false
  });
  assert.deepEqual(requests.map(([url]) => new URL(url).pathname.split("/").pop()).sort(), ["activity", "balances"]);
  for (const [, options] of requests) {
    assert.equal(options.method, "GET");
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    assert.equal(options.referrerPolicy, "no-referrer");
    assert.equal(options.cache, "no-store");
    assert.equal(options.body, undefined);
  }
});

test("invalid, stale-network and mismatched-account responses fail closed", async () => {
  for (const payload of [
    { network: "mainnet", address, source: "StellarExpert" },
    { network: "testnet", address: "different", source: "StellarExpert" },
    { network: "testnet", address, source: "StellarExpert", balances: [], transactions: [], status: "garbage" }
  ]) await assert.rejects(createLookup(origin, () => Response.json(payload))("testnet", address));
  await assert.rejects(createLookup(origin, () => Response.json({ error: "upstream_plan_required" }, { status: 503 }))("mainnet", address), /plan/);
});
