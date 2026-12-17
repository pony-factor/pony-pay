import assert from "node:assert/strict";
import test from "node:test";
import { fakeWalletDynamo } from "../test-support/dynamo-wallet-auth-fixture.js";
import { createDynamoWalletAuthStore, WalletAuthStateUnavailable } from "../src/dynamo-wallet-auth-store.js";

const tableName = "SyntheticWalletAuth";
const origin = "https://wallet.example.test";
const network = "testnet";
const account = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const token = byte => Buffer.alloc(32, byte).toString("base64url");
const credentialId = Buffer.from("synthetic device ID").toString("base64url");

function fixture() {
  const fake = fakeWalletDynamo(tableName);
  let time = 1_800_000_000_000;
  const factory = options => createDynamoWalletAuthStore({
    client: fake.client(), tableName, origin, network, now: () => time, minuteLimit: 3, ...options
  });
  const attempt = () => ({ account, network, origin, rpId: new URL(origin).hostname,
    nonce: token(3), challenge: token(4), policyId: token(5), credentialId, expires: time + 10_000 });
  const principal = () => ({ account, network, expires: time + 50_000 });
  return { ...fake, factory, attempt, principal, tick: delta => { time += delta; } };
}

test("two replicas can consume an approved challenge only once without retaining a cookie or proof", async () => {
  const f = fixture(), a = f.factory(), b = f.factory(), browser = token(1), attempt = f.attempt();
  assert.equal(await a.putChallenge(browser, attempt), true);
  assert.equal(await b.putChallenge(browser, attempt), false);
  assert.equal(JSON.stringify([...f.rows.values()]).includes(browser), false);
  const outcomes = await Promise.all(Array.from({ length: 12 }, (_, i) =>
    (i % 2 ? a : b).consumeChallenge(browser)));
  assert.deepEqual(outcomes.filter(Boolean), [attempt]);
  assert.equal(await b.putChallenge(browser, attempt), false);
  const stored = [...f.rows.values()][0];
  assert.equal(stored.kind.S, "consumed");
  assert.equal(stored.account, undefined);
  assert.equal(stored.challenge, undefined);
});

test("revocation is visible across replicas and prevents stale reinsertion of the token", async () => {
  const f = fixture(), a = f.factory(), b = f.factory(), browser = token(2), principal = f.principal();
  assert.equal(await a.putSession(browser, principal), true);
  assert.deepEqual(await b.getSession(browser), principal);
  await b.revokeSession(browser);
  await b.revokeSession(browser);
  assert.equal(await a.getSession(browser), null);
  assert.equal(await a.putSession(browser, principal), false);
  assert.equal(await a.putSession(token(8), principal), true);
  const size = f.rows.size;
  await a.revokeSession(token(9));
  assert.equal(f.rows.size, size);
  const tombstone = [...f.rows.values()].find(row => row.kind.S === "revoked");
  assert.equal(tombstone.account, undefined);
});

test("durable TTL is cleanup only, and malformed, foreign and expired inputs fail closed", async () => {
  const f = fixture(), store = f.factory(), other = f.factory({ origin: "https://other.example.test" });
  const foreignNetwork = f.factory({ network: "public" });
  const challengeCookie = token(10), sessionCookie = token(11);
  await assert.rejects(store.putChallenge(challengeCookie, { ...f.attempt(), authorization: {} }), TypeError);
  await assert.rejects(store.putChallenge(challengeCookie, { ...f.attempt(), rpId: "wrong.example.test" }), TypeError);
  await assert.rejects(store.putSession("malformed", f.principal()), TypeError);
  await assert.rejects(store.putSession(sessionCookie, { ...f.principal(), network: "public" }), TypeError);
  await store.putChallenge(challengeCookie, f.attempt());
  await store.putSession(sessionCookie, f.principal());
  assert.equal(await other.consumeChallenge(challengeCookie), null);
  assert.equal(await other.getSession(sessionCookie), null);
  assert.equal(await foreignNetwork.getSession(sessionCookie), null);
  f.tick(50_000);
  assert.equal(await store.consumeChallenge(challengeCookie), null);
  assert.equal(await store.getSession(sessionCookie), null);
  assert.equal(f.rows.size, 2);
});

test("global minute admission is atomic across replicas and resets without reading expired rows", async () => {
  const f = fixture(), a = f.factory(), b = f.factory();
  const attempts = await Promise.all(Array.from({ length: 20 }, (_, index) =>
    (index % 2 ? a : b).admitChallenge()));
  assert.equal(attempts.filter(Boolean).length, 3);
  assert.equal(await a.admitChallenge(), false);
  f.tick(60_000);
  assert.equal(await b.admitChallenge(), true);
  assert.equal(f.rows.size, 2);
});

test("unknown backend outcomes and corrupt results never authorize", async () => {
  const disabled = createDynamoWalletAuthStore();
  await assert.rejects(disabled.admitChallenge(), WalletAuthStateUnavailable);
  const f = fixture(), store = f.factory(), browser = token(14);
  await store.putSession(browser, f.principal());
  [...f.rows.values()][0].ttl.N = "1";
  await assert.rejects(store.getSession(browser), WalletAuthStateUnavailable);
  f.fail(new Error("private provider detail"));
  await assert.rejects(store.admitChallenge(), { message: "Wallet authentication state unavailable" });
  await assert.rejects(store.consumeChallenge(browser), WalletAuthStateUnavailable);
  await assert.rejects(store.revokeSession(browser), WalletAuthStateUnavailable);
});
