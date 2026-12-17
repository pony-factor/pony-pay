import { once } from "node:events";
import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../src/server.js";
import { createWalletAuthority } from "../src/wallet-authority.js";
import { mockMetadata } from "../test-support/private-metadata-fixture.js";

const origin = "https://pay.example.test";
const b64 = bytes => Buffer.from(bytes).toString("base64url");
const sha = value => createHash("sha256").update(value).digest();
function address(byte) {
  const raw = Buffer.concat([Buffer.from([16]), Buffer.alloc(32, byte), Buffer.alloc(2)]);
  let crc = 0;
  for (const data of raw.subarray(0, 33)) {
    crc ^= data << 8;
    for (let index = 0; index < 8; index++) crc = ((crc << 1) ^ (crc & 32768 ? 0x1021 : 0)) & 65535;
  }
  raw.writeUInt16LE(crc, 33);
  const bits = [...raw].map(n => n.toString(2).padStart(8, "0")).join("");
  return bits.match(/.{5}/g).map(n => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[parseInt(n, 2)]).join("");
}

async function start(t, walletAuth, privateMetadata) {
  const server = createApp({ walletAuth, privateMetadata }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const post = (route, payload, cookie, requestOrigin = origin) => fetch(
    `http://127.0.0.1:${server.address().port}/api/v1/auth/${route}`,
    { method: "POST", headers: { origin: requestOrigin, "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(payload) });
  post.metadata = (options = {}) => fetch(`http://127.0.0.1:${server.address().port}/api/v1/private/metadata`, options);
  return post;
}

function fixture(withSecondWallet = false, network = "testnet") {
  const validWallet = value => value === address(1) || (withSecondWallet && value === address(2));
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  let at = 100000;
  const authority = {
    async prepare(context) {
      if (!validWallet(context.account)) return null;
      return { challenge: b64(sha(JSON.stringify(context))), credentialId: "fixture-credential", policyId: "fixture-policy" };
    },
    async verify(attempt, a) {
      const clientBytes = Buffer.from(a.clientDataJSON, "base64url");
      const authData = Buffer.from(a.authenticatorData, "base64url");
      const client = JSON.parse(clientBytes);
      if (!validWallet(attempt.account) || attempt.network !== network ||
          client.type !== "webauthn.get" || client.origin !== attempt.origin || client.crossOrigin ||
          client.challenge !== attempt.challenge || a.id !== attempt.credentialId ||
          authData.length !== 37 || !authData.subarray(0, 32).equals(sha(attempt.rpId)) || (authData[32] & 5) !== 5 ||
          !verify("sha256", Buffer.concat([authData, sha(clientBytes)]), publicKey, Buffer.from(a.signature, "base64url"))) return null;
      return { authorized: true, userVerified: true, challenge: attempt.challenge, policyId: attempt.policyId,
        account: attempt.account, network: attempt.network, credentialId: attempt.credentialId };
    }
  };
  return {
    walletAuth: { origin, network, authority, now: () => at },
    advance: delta => { at += delta; },
    assertion(options, signedOrigin = origin, flags = 5) {
      const client = Buffer.from(JSON.stringify({ type: "webauthn.get", origin: signedOrigin, challenge: options.challenge, crossOrigin: false }));
      const authData = Buffer.concat([sha(options.rpId), Buffer.from([flags, 0, 0, 0, 0])]);
      return { id: options.credentialId, clientDataJSON: b64(client), authenticatorData: b64(authData),
        signature: b64(sign("sha256", Buffer.concat([authData, sha(client)]), privateKey)) };
    }
  };
}
const input = { account: address(1), network: "testnet" };
const cookie = r => r.headers.getSetCookie()[0].split(";")[0];

test("stock app does not start an authentication session", async t => {
  const post = await start(t);
  const response = await post("challenge", input);
  assert.equal(response.status, 503);
  assert.equal(response.headers.has("set-cookie"), false);
});

test("real signed synthetic assertion yields one hardened session, concurrent replay loses", async t => {
  const f = fixture(), post = await start(t, f.walletAuth);
  const challenge = await post("challenge", input);
  assert.equal(challenge.status, 200);
  const assertion = f.assertion(await challenge.json());
  const [a, b] = await Promise.all([post("finish", { assertion }, cookie(challenge)), post("finish", { assertion }, cookie(challenge))]);
  assert.deepEqual([a.status, b.status].sort(), [200, 401]);
  const session = [a, b].find(x => x.ok);
  assert.match(session.headers.getSetCookie()[0], /; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=300$/);
  assert.deepEqual(await (await post("session", {}, cookie(session))).json(), input);
  f.advance(300001);
  assert.equal((await post("session", {}, cookie(session))).status, 401);
});

test("origin, network, unsupported address or wallet, forged proof and stale challenges fail closed", async t => {
  const f = fixture(), post = await start(t, f.walletAuth);
  assert.equal((await post("challenge", input, null, "https://elsewhere.example")).status, 403);
  for (const body of [{ ...input, network: "public" }, { ...input, account: input.account.slice(0,-1) + "!" }]) {
    assert.equal((await post("challenge", body)).status, 400);
  }
  assert.equal((await post("challenge", { ...input, account: address(2) })).status, 401);
  for (const bad of [o => f.assertion(o, "https://elsewhere.example"), o => f.assertion(o, origin, 1),
                    o => ({ ...f.assertion(o), signature: b64("forged") }),
                    o => ({ ...f.assertion(o), id: "wrong-key" }),
                    o => f.assertion({ ...o, challenge: b64(sha("unrelated challenge")) })]) {
    const ch = await post("challenge", input), o = await ch.json();
    const result = await post("finish", { assertion: bad(o) }, cookie(ch));
    assert.equal(result.status, 401);
    assert.equal(result.headers.has("set-cookie"), false);
  }
  const ch = await post("challenge", input);
  f.advance(90001);
  assert.equal((await post("finish", { assertion: f.assertion(await ch.json()) }, cookie(ch))).status, 401);
});

test("trusted adapter mismatches and outages do not mint sessions", async t => {
  const f = fixture(), post = await start(t, f.walletAuth);
  const verifyProof = f.walletAuth.authority.verify;
  for (const overrides of [{account: address(2)}, {network: "public"}, { policyId: "rotated" }, { authorized: false }]) {
    f.walletAuth.authority.verify = async (...args) => ({ ...await verifyProof(...args), ...overrides });
    const ch = await post("challenge", input);
    assert.equal((await post("finish", { assertion: f.assertion(await ch.json()) }, cookie(ch))).status, 401);
  }
  f.walletAuth.authority.verify = async () => { throw Error("offline"); };
  const ch = await post("challenge", input);
  assert.equal((await post("finish", { assertion: f.assertion(await ch.json()) }, cookie(ch))).status, 503);
});

async function login(post, f, authInput) {
  const challenge = await post("challenge", authInput);
  assert.equal(challenge.status, 200);
  const response = await post("finish", { assertion: f.assertion(await challenge.json()) }, cookie(challenge));
  assert.equal(response.status, 200);
  return cookie(response);
}

test("private metadata HTTP isolates signed wallet sessions and bounds writes", async t => {
  const { store, calls } = mockMetadata();
  const f = fixture(true, "public"), post = await start(t, f.walletAuth, store);
  const first = await login(post, f, { ...input, network: "public" });
  const second = await login(post, f, { account: address(2), network: "public" });
  const put = (session, payload, requestOrigin = origin) => post.metadata({
    method: "PUT", headers: { cookie: session, "content-type": "application/json", ...(requestOrigin ? { origin: requestOrigin } : {}) },
    body: JSON.stringify(payload)
  });
  assert.equal((await post.metadata()).status, 401);
  assert.equal((await put(first, { expectedVersion: 0, label: "Private" }, null)).status, 403);
  assert.equal((await put(first, { expectedVersion: 0, label: "Private" }, "https://wrong.example")).status, 403);
  assert.equal((await put(first, { expectedVersion: 0, label: "x".repeat(1200) })).status, 413);
  const oversizedStream = new ReadableStream({ start(controller) {
    controller.enqueue(Buffer.alloc(600, 32));
    controller.enqueue(Buffer.alloc(600, 32));
    controller.close();
  } });
  assert.equal((await post.metadata({
    method: "PUT", headers: { cookie: first, origin, "content-type": "application/json" },
    body: oversizedStream, duplex: "half"
  })).status, 413);
  assert.equal(calls.length, 0);
  assert.equal((await put(first, { expectedVersion: 0, label: "Private" })).status, 200);
  assert.equal((await put(second, { expectedVersion: 1, label: "Wrong owner", account: address(1) })).status, 400);
  assert.equal((await put(second, { expectedVersion: 1, label: "Wrong owner" })).status, 409);
  assert.equal((await put(first, { expectedVersion: 0, label: "Stale" })).status, 409);
  assert.deepEqual(await (await post.metadata({ headers: { cookie: second } })).json(), { metadata: null });
  const result = await post.metadata({ headers: { cookie: first } });
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.deepEqual(await result.json(), { metadata: { version: 1, label: "Private" } });
  f.advance(300001);
  assert.equal((await post.metadata({ headers: { cookie: first } })).status, 401);
});

test("private metadata HTTP fails closed without configured storage or trusted auth", async t => {
  const noAuth = await start(t);
  assert.equal((await noAuth.metadata()).status, 503);
  const f = fixture(), noStore = await start(t, f.walletAuth);
  const session = await login(noStore, f, input);
  const response = await noStore.metadata({ headers: { cookie: session } });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "private_metadata_unavailable" });
});

test("pinned wallet authority serves one real locally signed synthetic session", async t => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const credentialId = b64("synthetic-credential");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" });
  const at = 200000;
  let policyOverrides = {}, verdictOverrides = {}, authorityCalls = 0, revokeDuring = false;
  const authority = createWalletAuthority({
    origin, network: "testnet", now: () => at,
    async readPolicy(scope) {
      return { ...scope, publicKeyPem, credentialId, revision: "fixture-v1",
        checkedAt: at, role: "owner", status: "active", ...policyOverrides };
    },
    async authorizeAttempt(binding) {
      authorityCalls++;
      if (revokeDuring) policyOverrides = { status: "revoked" };
      if (verdictOverrides.unavailable) throw Error("Synthetic authority outage");
      return { ...binding, authorized: true, checkedAt: at, role: "owner", ...verdictOverrides };
    },
  });
  const post = await start(t, { origin, network: "testnet", now: () => at, authority });
  const attempt = async ({ signedOrigin = origin, flags = 5, rpIdOverride, corrupt = false } = {}) => {
    const challenge = await post("challenge", input);
    assert.equal(challenge.status, 200);
    const options = await challenge.json();
    const client = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: options.challenge,
      origin: signedOrigin, crossOrigin: false }));
    const auth = Buffer.concat([sha(rpIdOverride ?? options.rpId), Buffer.from([flags, 0, 0, 0, 0])]);
    const signature = sign("sha256", Buffer.concat([auth, sha(client)]), privateKey);
    if (corrupt) signature.fill(0);
    const assertion = { id: credentialId, clientDataJSON: b64(client), authenticatorData: b64(auth), signature: b64(signature) };
    return { finish: () => post("finish", { assertion }, cookie(challenge)) };
  };
  for (const options of [{ signedOrigin: "https://wrong.example.test" }, { flags: 1 },
    { rpIdOverride: "wrong.example.test" }, { corrupt: true }]) {
    const a = await attempt(options);
    assert.equal((await a.finish()).status, 401);
  }
  assert.equal(authorityCalls, 0);
  for (const invalid of [{ checkedAt: at - 30001 }, { network: "public" }, { role: "viewer" },
    { status: "revoked" }, { account: address(2) }]) {
    policyOverrides = invalid;
    assert.equal((await post("challenge", input)).status, 401);
  }
  policyOverrides = {};
  for (const invalid of [{ checkedAt: at - 30001 }, { network: "public" }, { role: "viewer" },
    { origin: "https://wrong.example.test" }, { keyHash: "wrong-key" }, { challenge: "wrong-challenge" }]) {
    verdictOverrides = invalid;
    const a = await attempt();
    const response = await a.finish();
    assert.equal(response.status, 401);
    assert.equal(response.headers.has("set-cookie"), false);
  }
  verdictOverrides = { unavailable: true };
  const offline = await attempt();
  assert.equal((await offline.finish()).status, 503);
  assert.equal((await offline.finish()).status, 401);
  verdictOverrides = {};
  revokeDuring = true;
  const revoked = await attempt();
  assert.equal((await revoked.finish()).status, 401);
  policyOverrides = {};
  revokeDuring = false;
  const success = await attempt();
  const outcomes = await Promise.all([success.finish(), success.finish()]);
  assert.deepEqual(outcomes.map(r => r.status).sort(), [200,401]);
  const session = outcomes.find(result => result.ok);
  assert.deepEqual(await (await post("session", {}, cookie(session))).json(), input);
});

test("browser readiness and logout use the first-party server and revoke session replay", async t => {
  const f = fixture();
  const app = createApp({ walletAuth: f.walletAuth }).listen(0, "127.0.0.1");
  await once(app, "listening");
  t.after(() => new Promise(resolve => app.close(resolve)));
  const base = `http://127.0.0.1:${app.address().port}`;
  const api = base + "/api/v1/auth/";
  const page = await fetch(base + "/signin/");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Sign in with passkey/);
  const code = await fetch(base + "/signin/signin.js");
  assert.match(code.headers.get("content-type"), /^text\/javascript/);
  assert.equal((await fetch(base + "/signin/../package.json")).status, 404);
  assert.deepEqual(await (await fetch(api + "status")).json(), { available: true, network: "testnet" });
  assert.equal((await fetch(api + "status", { headers: { origin: "https://other.example" } })).status, 403);
  const post = (route, payload, token, from = origin) => fetch(api + route, {
    method: "POST", headers: { origin: from, "content-type": "application/json", ...(token ? { cookie: token } : {}) },
    body: JSON.stringify(payload)
  });
  const challenge = await post("challenge", input);
  const assertion = f.assertion(await challenge.json());
  const signedIn = await post("finish", { assertion }, cookie(challenge));
  const session = cookie(signedIn);
  assert.equal((await post("logout", {}, session, "https://other.example")).status, 403);
  assert.equal((await post("session", {}, session)).status, 200);
  const logout = await post("logout", {}, session);
  assert.equal(logout.status, 200);
  assert.equal(logout.headers.getSetCookie().filter(line => /Max-Age=0$/.test(line)).length, 2);
  assert.equal((await post("session", {}, session)).status, 401);
  const stock = createApp().listen(0, "127.0.0.1");
  await once(stock, "listening");
  t.after(() => new Promise(resolve => stock.close(resolve)));
  const off = await fetch(`http://127.0.0.1:${stock.address().port}/api/v1/auth/status`);
  assert.deepEqual(await off.json(), { available: false });
});
