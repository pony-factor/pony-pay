import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const src = await readFile(new URL("../site/signin/signin.js", import.meta.url), "utf8");
const principal = { network: "testnet", account: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM" };
const reply = (data, status = 200) => ({ status, ok: status === 200, async json() { return data; } });
const route = "/api/v1/private/metadata";
const settle = () => new Promise(resolve => setImmediate(resolve));
function boot(available) {
  const nodes = new Map(), requests = [], events = {};
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { value: "", handlers: {}, focus() {},
      addEventListener(type, handler) { this.handlers[type] = handler; } });
    return nodes.get(id);
  };
  runInNewContext(src, {
    document: { getElementById: node },
    window: { addEventListener(type, callback) { events[type] = callback; } },
    AbortController, AbortSignal, TextEncoder,
    fetch(path, options) {
      if (path.endsWith("/status")) return Promise.resolve(reply({ available, network: "testnet" }));
      if (path.endsWith("/session")) return Promise.resolve(reply(principal));
      if (path.endsWith("/logout")) return Promise.resolve(reply({}));
      assert.equal(path, route);
      return new Promise(resolve => requests.push({ options, resolve }));
    }
  });
  return { node, requests, events, fire: (id, type) => node(id).handlers[type]({ preventDefault() {} }) };
}

test("stock signed-out view makes no private label request", async () => {
  const { node, requests } = boot(false);
  await settle();
  assert.equal(node("session").hidden, true);
  assert.equal(node("wallet-label-input").value, "");
  assert.equal(requests.length, 0);
});

test("private label retains CAS safety and ignores a stale response after sign-out", async () => {
  const { node, requests, fire } = boot(true);
  await settle();
  const input = node("wallet-label-input");
  const save = node("wallet-label-save");
  const feedback = node("wallet-label-status");
  assert.equal(requests[0].options.method, "GET");
  assert.equal(requests[0].options.credentials, "same-origin");
  assert.equal(requests[0].options.cache, "no-store");
  requests[0].resolve(reply({ metadata: null }));
  await settle();
  assert.equal(save.disabled, false);
  input.value = "Synthetic wallet";
  fire("wallet-label", "submit");
  assert.deepEqual(JSON.parse(requests[1].options.body), { expectedVersion: 0, label: input.value });
  requests[1].resolve(reply({}, 409));
  await settle();
  assert.equal(save.disabled, true);
  assert.match(feedback.textContent, /changed elsewhere/);
  fire("wallet-label", "submit");
  assert.equal(requests.length, 2);
  fire("wallet-label-refresh", "click");
  requests[2].resolve(reply({ metadata: { version: 2, label: "Remote winner" } }));
  await settle();
  assert.equal(input.value, "Remote winner");
  input.value = "Local edit";
  fire("wallet-label", "submit");
  assert.equal(JSON.parse(requests[3].options.body).expectedVersion, 2);
  fire("logout", "click");
  assert.equal(input.value, "");
  assert.equal(requests[3].options.signal.aborted, true);
  requests[3].resolve(reply({ metadata: { version: 3, label: "Local edit" } }));
  await settle();
  assert.equal(input.value, "");
  assert.equal(feedback.textContent, "");
  assert.equal(node("session").hidden, true);
});
