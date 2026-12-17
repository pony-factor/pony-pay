import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createApp } from "../src/server.js";
import status from "../api/v1/auth/status.js";
import challenge from "../api/v1/auth/challenge.js";
import finish from "../api/v1/auth/finish.js";
import session from "../api/v1/auth/session.js";
import logout from "../api/v1/auth/logout.js";

const prefix = "/api/v1/auth/";
const routes = new Map(Object.entries({ status, challenge, finish, session, logout }));
const staticAsset = new Map([
  ["/signin/", ["signin/index.html", "text/html; charset=utf-8"]],
  ["/signin/signin.js", ["signin/signin.js", "text/javascript; charset=utf-8"]],
  ["/signin/signin.css", ["signin/signin.css", "text/css; charset=utf-8"]],
  ["/style.css", ["style.css", "text/css; charset=utf-8"]]
]);

function vercelEmulator() {
  return createServer(async (request, response) => {
    const path = new URL(request.url, "http://127.0.0.1").pathname;
    if (path.startsWith(prefix)) {
      const handler = routes.get(path.slice(prefix.length));
      if (handler) return handler(request, response);
    }
    const file = staticAsset.get(path);
    if (!file) {
      response.writeHead(404);
      return response.end();
    }
    response.writeHead(200, { "content-type": file[1] });
    response.end(await readFile(new URL("../site/" + file[0], import.meta.url)));
  });
}

async function listen(t, server) {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return "http://127.0.0.1:" + server.address().port;
}

test("Vercel Functions and unconfigured Node server expose the same fail-closed contract", async t => {
  for (const create of [vercelEmulator, createApp]) {
    const origin = await listen(t, create());
    const get = await fetch(origin + prefix + "status");
    assert.equal(get.status, 200);
    assert.equal(get.headers.get("cache-control"), "no-store");
    assert.equal(get.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(await get.json(), { available: false });
    const head = await fetch(origin + prefix + "status", { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
    const invalidStatus = await fetch(origin + prefix + "status", { method: "POST" });
    assert.equal(invalidStatus.status, 405);
    assert.equal(invalidStatus.headers.get("allow"), "GET, HEAD");
    for (const action of ["challenge", "finish", "session", "logout"]) {
      const denied = await fetch(origin + prefix + action, {
        method: "POST", headers: { origin, "content-type": "application/json", cookie: "__Host-pony-session=synthetic" },
        body: JSON.stringify({ available: true, trusted: true })
      });
      assert.equal(denied.status, 503);
      assert.equal(denied.headers.get("cache-control"), "no-store");
      assert.equal(denied.headers.get("set-cookie"), null);
      assert.equal(denied.headers.get("access-control-allow-origin"), null);
      assert.deepEqual(await denied.json(), { error: "wallet_auth_unavailable" });
      const wrongMethod = await fetch(origin + prefix + action);
      assert.equal(wrongMethod.status, 405);
      assert.equal(wrongMethod.headers.get("allow"), "POST");
    }
    assert.equal((await fetch(origin + prefix + "unknown")).status, 404);
  }
});

test("static sign-in and its same-origin readiness handler coexist", async t => {
  const origin = await listen(t, vercelEmulator());
  const signin = await fetch(origin + "/signin/");
  assert.equal(signin.status, 200);
  const html = await signin.text();
  assert.match(html, /<form id="signin" hidden>/);
  assert.match(html, /connect-src 'self'/);
  const script = await (await fetch(origin + "/signin/signin.js")).text();
  assert.match(script, /const prefix = "\/api\/v1\/auth\/";/);
  assert.match(script, /credentials: "same-origin"/);
  assert.equal((await fetch(origin + prefix + "status?available=true", {
    headers: { origin: "https://fixture.invalid", "x-pony-authority": "true" }
  })).headers.get("access-control-allow-origin"), null);
  assert.deepEqual(await (await fetch(origin + prefix + "status?available=true")).json(), { available: false });
});
