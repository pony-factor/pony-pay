import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createApp } from "../src/server.js";
import { createStellarExpert } from "../src/stellar-expert.js";

const address = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const route = (network = "testnet", account = address) => `/api/v1/stellar/${network}/accounts/${account}`;

async function app(t, fetchImpl, options) {
  const server = createApp({ stellarExpert: createStellarExpert({ fetchImpl, ...options }) });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return (path, options) => fetch(origin + path, options);
}

test("health, unsupported methods, malformed routes and account checksums never call upstream", async t => {
  const call = await app(t, () => assert.fail("Unexpected upstream request"));
  assert.deepEqual(await (await call("/health")).json(), { status: "ok" });
  const denied = await call(route(), { method: "POST" });
  assert.equal(denied.status, 405);
  assert.equal(denied.headers.get("allow"), "GET");
  for (const path of [route("other"), route("testnet", address.slice(0, -1) + "A"), route("testnet", "%2Fetc")]) {
    assert.equal((await call(path)).status, 400);
  }
  assert.equal((await call(route() + "?upstream=https://example.org")).status, 404);
});

test("both networks map to fixed StellarExpert endpoints and disclose only the allowlist", async t => {
  const requests = [];
  const call = await app(t, (url, options) => {
    requests.push([url.href, options]);
    return Response.json({ address, created: 1712345678, creator: "fixture", signers: ["fixture"], assets: ["fixture"] });
  });
  for (const network of ["testnet", "mainnet"]) {
    const result = await call(route(network));
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("cache-control"), "no-store");
    assert.deepEqual(await result.json(), { network, address, createdAtUnix: 1712345678, source: "StellarExpert" });
  }
  assert.deepEqual(requests.map(([url]) => url), ["testnet", "public"].map(net => `https://api.stellar.expert/explorer/${net}/account/${address}`));
  for (const [, options] of requests) {
    assert.equal(options.redirect, "error");
    assert.equal(options.method, "GET");
    assert.deepEqual(options.headers, { accept: "application/json" });
  }
});

test("provider errors never reveal body, redirect, subscribe or make payment", async t => {
  let status;
  const call = await app(t, () => new Response("provider internal detail", { status }));
  for (const [provider, expected, error] of [
    [302, 502, "upstream_unavailable"], [402, 503, "upstream_plan_required"],
    [404, 404, "account_not_found"], [429, 503, "upstream_rate_limited"], [500, 502, "upstream_unavailable"]
  ]) {
    status = provider;
    const response = await call(route());
    assert.equal(response.status, expected);
    assert.deepEqual(await response.json(), { error });
  }
});

test("rejects malformed data, excess declared length, and oversized streamed data", async t => {
  let response;
  const call = await app(t, () => response, { maxBytes: 120 });
  for (const [fixture, error] of [
    [Response.json({ address, created: "invalid" }), "upstream_invalid_response"],
    [Response.json({ address: "different", created: 0 }), "upstream_invalid_response"],
    [new Response("not JSON"), "upstream_invalid_response"],
    [new Response("{}", { headers: { "content-length": "1024" } }), "upstream_response_too_large"],
    [new Response("x".repeat(180)), "upstream_response_too_large"]
  ]) {
    response = fixture;
    const result = await call(route());
    assert.equal(result.status, 502);
    assert.deepEqual(await result.json(), { error });
  }
});

test("aborts a stalled provider", async t => {
  const call = await app(t, (_url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }), { timeoutMs: 30 });
  const response = await call(route());
  assert.equal(response.status, 504);
  assert.deepEqual(await response.json(), { error: "upstream_timeout" });
});
