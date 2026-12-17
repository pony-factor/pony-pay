import { createHash, randomBytes } from "node:crypto";
import { unavailableWalletAuth } from "./wallet-auth-unavailable.js";

const code = /^[A-Z2-7]{56}$/;
const token = () => randomBytes(32).toString("base64url");
const isToken = value => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
const hash = value => createHash("sha256").update(value).digest("base64url");
const authPrefix = "/api/v1/auth/";
const cookie = (name, value, age) =>
  `__Host-pony-${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${age}`;

function getCookie(request, name) {
  const values = (request.headers.cookie ?? "").split(";").map(part => part.trim())
    .filter(part => part.startsWith(`__Host-pony-${name}=`));
  const value = values.length === 1 ? values[0].split("=")[1] : null;
  return isToken(value) ? value : null;
}

export function isContractAccount(address) {
  if (typeof address !== "string" || !code.test(address) || !address.startsWith("C")) return false;
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, available = 0;
  const bytes = [];
  for (const char of address) {
    bits = (bits << 5) | alphabet.indexOf(char);
    available += 5;
    if (available >= 8) { available -= 8; bytes.push((bits >>> available) & 255); }
  }
  let crc = 0;
  for (const byte of bytes.slice(0, 33)) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = ((crc << 1) ^ (crc & 32768 ? 0x1021 : 0)) & 65535;
  }
  return bytes[0] === 16 && bytes[33] === (crc & 255) && bytes[34] === (crc >>> 8);
}

async function json(request) {
  if (request.headers["content-type"] !== "application/json") return null;
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 16000) return null;
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks));
    return value && Object.getPrototypeOf(value) === Object.prototype ? value : null;
  } catch { return null; }
}

// Trusted injection seam only. The stock server never configures it. An
// implementation must validate WebAuthn AND current account-policy execution
// for the exact attempt, not translate a client assertion into "verified".
export function createWalletAuth({ origin, network, authority, state, now = Date.now } = {}) {
  if (authority === undefined) return (request, send) =>
    unavailableWalletAuth(request.url?.slice(authPrefix.length), request.method, send);
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.origin !== origin || !["public", "testnet"].includes(network) ||
      typeof authority.prepare !== "function" || typeof authority.verify !== "function") {
    throw new TypeError("Invalid trusted wallet auth configuration");
  }
  const rpId = url.hostname;
  const durable = state !== undefined;
  const methods = ["matchesScope", "admitChallenge", "putChallenge", "consumeChallenge", "cancelChallenge",
    "commitVerifiedSession", "getFencedSession", "revokeSession"];
  if (durable && (!state || methods.some(method => typeof state[method] !== "function") ||
      !state.matchesScope(origin, network))) throw new TypeError("Invalid trusted wallet state configuration");
  const pending = new Map(), sessions = new Map();
  const challengeAge = 90, sessionAge = 300;
  async function getSession(request, { requireOrigin = true } = {}) {
    if ((requireOrigin || request.headers.origin !== undefined) && request.headers.origin !== origin) {
      return { status: 403, error: "origin_not_allowed" };
    }
    const browser = getCookie(request, "session");
    let session;
    try { session = browser && (durable ? await state.getFencedSession(browser) : sessions.get(hash(browser))); }
    catch { return { status: 503, error: "wallet_auth_unavailable" }; }
    if (session && (session.network !== network || !isContractAccount(session.account))) {
      return { status: 503, error: "wallet_auth_unavailable" };
    }
    if (!session || session.expires <= now()) return { status: 401, error: "authentication_required" };
    return { principal: Object.freeze({ account: session.account, network: session.network }) };
  }
  const handler = async (request, send) => {
    if (request.method === "GET" && request.url === authPrefix + "status" &&
        (request.headers.origin === undefined || request.headers.origin === origin))
      return send(200, { available: true, network });
    if (request.headers.origin !== origin) return send(403, { error: "origin_not_allowed" });
    if (request.method !== "POST") return send(405, { error: "method_not_allowed" }, { allow: "POST" });
    const route = request.url.slice(authPrefix.length);
    if (!["challenge", "finish", "session", "logout"].includes(route)) return send(404, { error: "route_not_found" });
    if (!durable) for (const map of [pending, sessions]) for (const [id, row] of map) if (row.expires <= now()) map.delete(id);
    if (route === "logout") {
      const browser = getCookie(request, "session");
      const challenge = getCookie(request, "challenge");
      try {
        // Cancel the attempt first; even a just-committed session linked to
        // it becomes unreadable when the browser has not received its cookie.
        if (challenge) {
          if (durable) await state.cancelChallenge(challenge);
          else pending.delete(hash(challenge));
        }
        if (browser) {
          if (durable) await state.revokeSession(browser);
          else sessions.delete(hash(browser));
        }
      } catch { return send(503, { error: "wallet_auth_unavailable" }); }
      return send(200, { signedOut: true }, {
        "set-cookie": [cookie("session", "", 0), cookie("challenge", "", 0)]
      });
    }
    if (route === "session") {
      const { principal, status, error } = await getSession(request);
      return principal ? send(200, principal) : send(status, { error });
    }
    const body = await json(request);
    if (!body) return send(400, { error: "invalid_request" });
    if (route === "challenge") {
      if (Object.keys(body).length !== 2 || network !== body.network || !isContractAccount(body.account)) {
        return send(400, { error: "invalid_account_or_network" });
      }
      if (durable) {
        try {
          if (!await state.admitChallenge()) return send(429, { error: "too_many_challenges" });
          const previous = getCookie(request, "challenge");
          if (previous) await state.cancelChallenge(previous);
        } catch { return send(503, { error: "wallet_auth_unavailable" }); }
      } else if (pending.size >= 256) return send(429, { error: "too_many_challenges" });
      const nonce = token(), browser = token(), id = hash(browser);
      const context = Object.freeze({ nonce, origin, rpId, network, account: body.account, expires: now() + challengeAge * 1000 });
      // Reserve before awaiting authority; bounded even across concurrent requests.
      if (!durable) pending.set(id, { expires: context.expires });
      try {
        const proof = await authority.prepare(context);
        if (!proof || !isToken(proof.challenge) || typeof proof.policyId !== "string" || !proof.policyId ||
            typeof proof.credentialId !== "string" || !proof.credentialId || proof.credentialId.length > 1024 ||
            context.expires <= now() || (!durable && !pending.has(id))) {
          pending.delete(id);
          return send(401, { error: "wallet_not_authorized" });
        }
        const attempt = { ...context, challenge: proof.challenge, credentialId: proof.credentialId, policyId: proof.policyId };
        if (durable) {
          // The v1 durable store does not persist opaque provider payloads.
          if (proof.authorization !== undefined || !await state.putChallenge(browser, attempt)) {
            return send(503, { error: "wallet_auth_unavailable" });
          }
        } else pending.set(id, { ...attempt, authorization: proof.authorization });
        return send(200, { challenge: proof.challenge, rpId, credentialId: proof.credentialId,
          userVerification: "required", authorization: proof.authorization }, { "set-cookie": cookie("challenge", browser, challengeAge) });
      } catch {
        pending.delete(id);
        return send(503, { error: "wallet_auth_unavailable" });
      }
    }
    const browser = getCookie(request, "challenge");
    const id = hash(browser ?? "");
    let attempt;
    try {
      if (durable) attempt = browser && await state.consumeChallenge(browser);
      else {
        attempt = pending.get(id);
        // Synchronous consume before invoking any asynchronous verifier.
        pending.delete(id);
      }
    } catch { return send(503, { error: "wallet_auth_unavailable" }); }
    if (!attempt?.challenge || attempt.expires <= now() || Object.keys(body).length !== 1 ||
        !body.assertion || typeof body.assertion !== "object" || Array.isArray(body.assertion)) {
      return send(401, { error: "invalid_or_used_challenge" });
    }
    let proof;
    try { proof = await authority.verify(Object.freeze(attempt), body.assertion); }
    catch { return send(503, { error: "wallet_auth_unavailable" }); }
    if (!proof || proof.authorized !== true || proof.userVerified !== true || proof.challenge !== attempt.challenge ||
        proof.policyId !== attempt.policyId || proof.account !== attempt.account || proof.network !== network ||
        proof.credentialId !== attempt.credentialId || attempt.expires <= now()) {
      return send(401, { error: "wallet_not_authorized" });
    }
    if (!durable && sessions.size >= 256) return send(429, { error: "too_many_sessions" });
    const session = token();
    const previous = getCookie(request, "session");
    const principal = { account: attempt.account, network, expires: now() + sessionAge * 1000 };
    try {
      if (durable) {
        // A failed rotation can sign out the old session but never leaves
        // two valid sessions or revives an attempt concurrently cancelled.
        if (previous) await state.revokeSession(previous);
        if (!await state.commitVerifiedSession(browser, attempt.expires, session, principal)) {
          return send(401, { error: "invalid_or_used_challenge" });
        }
      } else {
        if (previous) sessions.delete(hash(previous));
        sessions.set(hash(session), principal);
      }
    } catch { return send(503, { error: "wallet_auth_unavailable" }); }
    return send(200, { network, account: attempt.account }, {
      "set-cookie": [cookie("session", session, sessionAge), cookie("challenge", "", 0)]
    });
  };
  handler.getSession = getSession;
  return handler;
}
