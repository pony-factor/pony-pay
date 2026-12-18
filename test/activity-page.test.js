import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createApp } from "../src/server.js";

test("local activity UI is same-origin, does not query a provider itself, and declines writes", async t => {
  let calls = 0;
  const server = createApp({ stellarExpert: { activity() { calls++; } } }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const local = "http://127.0.0.1:" + server.address().port;
  const html = await fetch(local + "/activity/");
  assert.equal(html.status, 200);
  assert.equal(html.headers.get("cache-control"), "no-store");
  assert.match(await html.text(), /connect-src 'self'; base-uri 'none'; form-action 'none'/);
  const script = await fetch(local + "/activity/activity.js");
  assert.match(script.headers.get("content-type"), /javascript/);
  assert.match(await script.text(), /credentials: "omit"/);
  assert.equal((await fetch(local + "/activity/", { method: "POST" })).status, 405);
  assert.equal(calls, 0);
});

test("activity retries the exact cursor and ignores a successful reply after changing scope", async () => {
  const fetches = [];
  const balanceFetches = [];
  const controls = new Map(["lookup", "network", "address", "older", "transactions", "status", "balances", "balance-status"].map(id => [id, {
    listeners: {},
    addEventListener(type, handler) { this.listeners[type] = handler; },
    replaceChildren(...rows) { this.rows = rows; }
  }]));
  const address = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
  const control = id => controls.get(id);
  const dispatch = (id, type) => control(id).listeners[type]({ preventDefault() {} });
  const vm = await import("node:vm");
  const { readFile } = await import("node:fs/promises");
  const script = await readFile(new URL("../site/activity/activity.js", import.meta.url), "utf8");
  vm.runInNewContext(script, {
    document: { getElementById: control, createElement() { return {}; } },
    fetch: (path, options) => new Promise(resolve => { (path.endsWith("/balances") ? balanceFetches : fetches).push({ path, options, resolve }); }),
    AbortController,
    AbortSignal
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const reply = (index, ids, nextCursor, network = "testnet") => fetches[index].resolve({
    ok: true,
    async json() {
      return { source: "StellarExpert", network, address, nextCursor, transactions: ids.map(id => ({
        id: String(id), hash: "a".repeat(64), ledger: 12, closedAtUnix: 1700000000
      })) };
    }
  });
  control("network").value = "testnet";
  control("address").value = address;
  dispatch("lookup", "submit");
  assert.match(fetches[0].path, /^\/api\/v1\/stellar\/testnet\//);
  assert.equal(fetches[0].options.credentials, "omit");
  reply(0, Array.from({ length: 10 }, (_, i) => 100 - i), "91");
  await settle();
  const previousRows = control("transactions").rows;
  assert.equal(previousRows.length, 10);
  dispatch("older", "click");
  assert.equal(fetches[1].path, fetches[0].path + "?cursor=91");
  fetches[1].resolve({ ok: false, status: 503 });
  await settle();
  assert.equal(control("transactions").rows, previousRows);
  assert.equal(control("older").disabled, false);
  dispatch("older", "click");
  assert.equal(fetches[2].path, fetches[1].path);
  reply(2, [91], null);
  await settle();
  assert.equal(control("transactions").rows, previousRows, "reject non-descending cursor");
  dispatch("older", "click");
  assert.equal(fetches[3].path, fetches[1].path);
  control("network").value = "mainnet";
  dispatch("network", "input");
  assert.equal(fetches[3].options.signal.aborted, true);
  dispatch("lookup", "submit");
  assert.match(fetches[4].path, /^\/api\/v1\/stellar\/mainnet\//);
  reply(4, [22], null, "mainnet");
  const issuer1 = "G" + "A".repeat(55);
  const issuer2 = "G" + "B".repeat(55);
  const claim = (network, status, balances) => ({
    ok: true, async json() { return { address, network, source: "StellarExpert", status, balances }; }
  });
  assert.equal(balanceFetches[0].options.signal.aborted, true);
  assert.equal(balanceFetches[1].options.credentials, "omit");
  assert.equal(balanceFetches[1].path, fetches[4].path.replace(/activity$/, "balances"));
  balanceFetches[1].resolve(claim("mainnet", "reported", [
    { amountBaseUnits: "90071992547409931234567", asset: { kind: "issued", code: "USD", issuer: issuer1, decimals: 7 } },
    { amountBaseUnits: "0", asset: { kind: "issued", code: "USD", issuer: issuer2, decimals: 7 } },
    { amountBaseUnits: "123", asset: { kind: "contract", contract: address, decimals: null } }
  ]));
  await settle();
  const currentRows = control("transactions").rows;
  assert.equal(currentRows.length, 1);
  const currentBalances = control("balances").rows;
  assert.deepEqual(Array.from(currentBalances, row => row.textContent), [
    "9007199254740993.1234567 USD · Issuer " + issuer1,
    "0 USD · Issuer " + issuer2,
    "123 base units · Contract " + address + " (decimal precision not reported)"
  ]);
  balanceFetches[0].resolve(claim("testnet", "unknown_or_empty", []));
  reply(3, [90, 89], null);
  await settle();
  assert.equal(control("transactions").rows, currentRows);
  assert.equal(control("older").hidden, true);
  assert.equal(control("balances").rows, currentBalances);
  dispatch("lookup", "submit");
  balanceFetches[2].resolve(claim("mainnet", "unknown_or_empty", []));
  await settle();
  assert.match(control("balance-status").textContent, /missing balance coverage/);
  dispatch("lookup", "submit");
  balanceFetches[3].resolve(claim("mainnet", "reported", []));
  await settle();
  assert.match(control("balance-status").textContent, /no balance entries/);
  dispatch("lookup", "submit");
  balanceFetches[4].resolve(claim("mainnet", "reported", [
    { amountBaseUnits: 23, asset: { kind: "native", code: "XLM", decimals: 7 } }
  ]));
  await settle();
  assert.match(control("balance-status").textContent, /Could not load/);
});

test("each lookup selector value reaches the real activity adapter", async t => {
  const { createStellarExpert } = await import("../src/stellar-expert.js");
  const seen = [];
  const app = createApp({ stellarExpert: createStellarExpert({
    async fetchImpl(url) {
      assert.equal(url.origin, "https://api.stellar.expert");
      seen.push(url.pathname);
      return Response.json({ _embedded: { records: [] } });
    }
  }) }).listen(0, "127.0.0.1");
  await once(app, "listening");
  t.after(() => new Promise(resolve => app.close(resolve)));
  const origin = "http://127.0.0.1:" + app.address().port;
  const address = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
  const html = await (await fetch(origin + "/activity/")).text();
  const networks = Array.from(html.matchAll(/<option value="([^"]+)">/g), m => m[1]);
  assert.deepEqual(networks, ["testnet", "mainnet"]);
  for (const network of networks) {
    const response = await fetch(origin + "/api/v1/stellar/" + network + "/accounts/" + address + "/activity");
    assert.equal(response.status, 200);
    assert.equal((await response.json()).network, network);
  }
  assert.deepEqual(seen, ["/explorer/testnet/tx", "/explorer/public/tx"]);
});
