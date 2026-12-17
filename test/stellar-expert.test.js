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

const accountIssuer = "GAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQDZ7H";
const contract = "CABAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAFNSZ";
const pool = "LABQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQG3AW";

test("balances preserve exact base units and distinguish issuer, native, pool, and contract assets", async t => {
  const call = await app(t, (url, options) => {
    assert.equal(url.href, `https://api.stellar.expert/explorer/public/account/${address}/balance`);
    assert.equal(options.redirect, "error");
    return Response.json({ address, total: 3, currency: "USD", balances: [
      { asset: "XLM", balance: "9007199254740993", value: 3 },
      { asset: `USDC-${address}-1`, balance: "0" },
      { asset: `USDC-${accountIssuer}-1`, balance: "5" },
      { asset: pool, balance: "3" },
      { asset: contract, balance: "900719925474099399999" },
      { asset: `DELETED-${address}-2`, balance: "8", deleted: true }
    ] });
  });
  const response = await call(route("mainnet") + "/balances");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    network: "mainnet", address, source: "StellarExpert", status: "reported", balances: [
      { asset: { kind: "native", code: "XLM", decimals: 7 }, amountBaseUnits: "9007199254740993" },
      { asset: { kind: "issued", code: "USDC", issuer: address, decimals: 7 }, amountBaseUnits: "0" },
      { asset: { kind: "issued", code: "USDC", issuer: accountIssuer, decimals: 7 }, amountBaseUnits: "5" },
      { asset: { kind: "liquidity_pool", pool, decimals: 7 }, amountBaseUnits: "3" },
      { asset: { kind: "contract", contract, decimals: null }, amountBaseUnits: "900719925474099399999" }
    ]
  });
});

test("contract balance lookup distinguishes provider empty or unknown from a zero amount", async t => {
  const call = await app(t, url => {
    assert.equal(url.href, `https://api.stellar.expert/explorer/testnet/contract/${contract}/balance`);
    return Response.json([]);
  });
  assert.deepEqual(await (await call(route("testnet", contract) + "/balances")).json(), {
    network: "testnet", address: contract, source: "StellarExpert", status: "unknown_or_empty", balances: []
  });
});

test("confirmed ledger activity uses only the addressed filter and a bounded exact cursor", async t => {
  const rows = Array.from({ length: 10 }, (_, index) => {
    const id = String(268004640715882496n - BigInt(index));
    return { id, paging_token: id, hash: "a".repeat(64), ledger: 62399693, ts: 1777810510,
      body: "do not expose", meta: "do not expose", result: "do not expose" };
  });
  const call = await app(t, (url, options) => {
    assert.equal(url.origin + url.pathname, "https://api.stellar.expert/explorer/testnet/tx");
    assert.equal(url.searchParams.get("address"), contract);
    assert.equal(url.searchParams.get("order"), "desc");
    assert.equal(url.searchParams.get("limit"), "10");
    assert.deepEqual(options.headers, { accept: "application/json" });
    const cursor = url.searchParams.get("cursor");
    if (cursor) assert.equal(cursor, rows.at(-1).id);
    return Response.json({ _links: { next: { href: "https://untrusted.invalid/unfollowed" } },
      _embedded: { records: cursor ? [] : rows } });
  });
  const path = route("testnet", contract) + "/activity";
  const response = await call(path);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { network: "testnet", address: contract, source: "StellarExpert",
    transactions: rows.map(row => ({ id: row.id, hash: row.hash, ledger: row.ledger, closedAtUnix: row.ts })),
    nextCursor: rows.at(-1).id });
  assert.deepEqual(await (await call(path + "?cursor=" + rows.at(-1).id)).json(), {
    network: "testnet", address: contract, source: "StellarExpert", transactions: [], nextCursor: null
  });
});

test("new endpoints reject caller overrides, malformed provider records, and paid/rate-limited responses", async t => {
  let result, requests = 0;
  const call = await app(t, (_url, options) => {
    requests++;
    assert.equal(options.redirect, "error");
    assert.deepEqual(options.headers, { accept: "application/json" });
    return result;
  });
  for (const path of [route("no-network") + "/balances", route("testnet", contract.slice(0, -1) + "A") + "/activity",
    ...["0", "0002", "18446744073709551616", "10&cursor=9", "10&limit=99", "https://x"].map(x => route() + "/activity?cursor=" + x)]) {
    assert.equal((await call(path)).status, 400);
  }
  assert.equal(requests, 0);
  for (const [provider, code] of [[402, "upstream_plan_required"], [429, "upstream_rate_limited"]]) {
    for (const kind of ["balances", "activity"]) {
      result = new Response("secret upstream detail", { status: provider, headers: { "payment-required": "ignored" } });
      const response = await call(route("mainnet") + "/" + kind);
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), { error: code });
    }
  }
  for (const [path, data] of [
    ["/balances", { address: accountIssuer, balances: [] }],
    ["/balances", { address, balances: [{ asset: "XLM", balance: 0 }] }],
    ["/balances", { address, balances: [{ asset: "XLM", balance: "1" }, { asset: "XLM", balance: "2" }] }],
    ["/activity", { _embedded: { records: [{ id: "2", paging_token: "1", hash: "a".repeat(64), ledger: 1, ts: 1 }] } }]
  ]) {
    result = Response.json(data);
    assert.deepEqual(await (await call(route() + path)).json(), { error: "upstream_invalid_response" });
  }
});
