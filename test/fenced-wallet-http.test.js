import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createApp } from "../src/server.js";
import { createDynamoWalletAuthStore } from "../src/dynamo-wallet-auth-store.js";
import { fakeWalletDynamo } from "../test-support/dynamo-wallet-auth-fixture.js";

const origin = "https://fixture-wallet.example.test";
const network = "testnet";
const account = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const tableName = "FixtureWalletAuth";
const code = n => Buffer.alloc(32, n).toString("base64url");
const candidate = { account, network };
const cookie = result => result.headers.getSetCookie()[0]?.split(";")[0];

async function replicas(t, verify) {
  const backend = fakeWalletDynamo(tableName);
  const authority = {
    async prepare() { return { challenge: code(11), policyId: code(12), credentialId: code(13) }; },
    async verify(attempt, assertion) {
      await verify?.();
      if (assertion.synthetic !== true) return null;
      return { ...attempt, authorized: true, userVerified: true };
    }
  };
  const post = async () => {
    const state = createDynamoWalletAuthStore({ client: backend.client(), tableName, origin, network });
    const server = createApp({ walletAuth: { origin, network, authority, state } }).listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise(resolve => server.close(resolve)));
    return (action, body, current, requestOrigin = origin) =>
      fetch("http://127.0.0.1:" + server.address().port + "/api/v1/auth/" + action, {
        method: "POST",
        headers: { origin: requestOrigin, "content-type": "application/json", ...(current ? { cookie: current } : {}) },
        body: JSON.stringify(body)
      });
  };
  return { a: await post(), b: await post(), backend };
}

test("logout on another replica fences a finish whose verifier has not returned", { timeout: 5_000 }, async t => {
  let release, entered;
  const paused = new Promise(resolve => { release = resolve; });
  const verifying = new Promise(resolve => { entered = resolve; });
  const { a, b, backend } = await replicas(t, () => { entered(); return paused; });
  const response = await a("challenge", candidate);
  assert.equal(response.status, 200);
  const challenge = cookie(response);
  assert.match(challenge, /^__Host-pony-challenge=/);
  const finishing = a("finish", { assertion: { synthetic: true } }, challenge);
  await Promise.race([verifying, finishing.then(response => {
    throw new Error("Finish returned before verification: HTTP " + response.status);
  })]);
  try {
    const replay = await b("finish", { assertion: { synthetic: true } }, challenge);
    assert.equal(replay.status, 401);
    assert.equal(replay.headers.has("set-cookie"), false);
    assert.equal((await b("logout", {}, challenge, "https://other.example.test")).status, 403);
    const logout = await b("logout", {}, challenge);
    assert.equal(logout.status, 200);
    assert.ok(logout.headers.getSetCookie().every(value => value.includes("Max-Age=0")));
  } finally { release(); }
  const late = await finishing;
  assert.equal(late.status, 401);
  assert.equal(late.headers.has("set-cookie"), false);
  assert.equal([...backend.rows.values()].filter(row => row.kind.S === "session").length, 0);
});

test("challenge-only logout revokes the just-committed session whose cookie has not reached the browser", async t => {
  const { a, b, backend } = await replicas(t);
  assert.equal((await a("challenge", { ...candidate, network: "public" })).status, 400);
  const challenged = await a("challenge", candidate);
  const challenge = cookie(challenged);
  const finished = await a("finish", { assertion: { synthetic: true } }, challenge);
  assert.equal(finished.status, 200);
  const session = cookie(finished);
  assert.match(session, /^__Host-pony-session=/);
  const active = await b("session", {}, session);
  assert.equal(active.status, 200);
  assert.deepEqual(await active.json(), candidate);
  // The second request only has the earlier challenge cookie; simulate
  // the finish having committed before its new session cookie was applied.
  assert.equal((await b("logout", {}, challenge)).status, 200);
  assert.equal((await a("session", {}, session)).status, 401);
  assert.equal((await b("session", {}, session)).status, 401);
  assert.equal([...backend.rows.values()].filter(row => row.kind.S === "active").length, 0);
});

test("ambiguous durable failures and an unapproved proof do not set session cookies", async t => {
  const { a, b, backend } = await replicas(t);
  const challenge = cookie(await a("challenge", candidate));
  const unverified = await b("finish", { assertion: { synthetic: false } }, challenge);
  assert.equal(unverified.status, 401);
  assert.equal(unverified.headers.has("set-cookie"), false);
  const next = cookie(await a("challenge", candidate));
  backend.fail(new Error("backend failure"));
  const unavailable = await b("finish", { assertion: { synthetic: true } }, next);
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.has("set-cookie"), false);
  assert.equal((await b("logout", {}, next)).status, 503);
});

test("durable state cannot be attached to a different origin or wallet network", () => {
  const state = createDynamoWalletAuthStore({ client: fakeWalletDynamo(tableName).client(), tableName, origin, network });
  const authority = { prepare() {}, verify() {} };
  assert.throws(() => createApp({ walletAuth: { origin, network: "public", authority, state } }), TypeError);
  assert.throws(() => createApp({ walletAuth: { origin: "https://other.example.test", network, authority, state } }), TypeError);
});
