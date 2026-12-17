import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";
import { isContractAccount } from "./wallet-auth.js";

const maxAge = 30_000;
const sha = value => createHash("sha256").update(value).digest();
const bounded = (value, limit) => typeof value === "string" && value.length > 0 && value.length <= limit;
const decode = (value, bytes) => {
  if (!bounded(value, Math.ceil(bytes * 4 / 3)) || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const decoded = Buffer.from(value, "base64url");
  return decoded.length <= bytes && decoded.toString("base64url") === value ? decoded : null;
};
const match = (value, context) => value?.account === context.account &&
  value.network === context.network && value.origin === context.origin && value.rpId === context.rpId;
const isFresh = (at, now) => Number.isSafeInteger(at) && at <= now && now - at <= maxAge;

async function boundedCall(fn, value) {
  const signal = AbortSignal.timeout(2_000);
  const timeout = new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  return Promise.race([Promise.resolve().then(() => fn(value, { signal })), timeout]);
}

/**
 * Optional, reviewed-provider seam. This v1 challenge is NOT SEP-45. No
 * policy/authorization provider is selected automatically or exposed to clients.
 */
export function createWalletAuthority({ origin, network, readPolicy, authorizeAttempt, now = Date.now } = {}) {
  const url = new URL(origin);
  if (url.origin !== origin || url.protocol !== "https:" || !["public","testnet"].includes(network) ||
      typeof readPolicy !== "function" || typeof authorizeAttempt !== "function")
    throw new TypeError("Explicit trusted wallet policy and authorization sources are required");
  const rpId = url.hostname;
  const scope = context => context?.origin === origin && context.rpId === rpId && context.network === network &&
    isContractAccount(context.account) && Number.isSafeInteger(context.expires) &&
    context.expires > now() && context.expires <= now() + 90_000 && decode(context.nonce, 32)?.length === 32;

  async function policy(context) {
    const { account } = context;
    const value = await boundedCall(readPolicy, Object.freeze({ account, network, origin, rpId }));
    if (!match(value, context) || !isFresh(value.checkedAt, now()) || value.status !== "active" ||
        value.role !== "owner" || !bounded(value.revision, 128) || !decode(value.credentialId, 768) ||
        !bounded(value.publicKeyPem, 512)) return null;
    let key;
    try { key = createPublicKey(value.publicKeyPem); } catch { return null; }
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") return null;
    const keyHash = sha(key.export({ type: "spki", format: "der" })).toString("base64url");
    const policyId = sha(JSON.stringify([value.revision, value.credentialId, keyHash])).toString("base64url");
    return { key, policyId, credentialId: value.credentialId, keyHash };
  }

  const challengeFor = (context, policyId) => sha(JSON.stringify([
    "pony-pay/wallet-sign-in/v1", context.origin, context.rpId, context.account, context.network,
    context.nonce, context.expires, policyId,
  ])).toString("base64url");

  return {
    async prepare(context) {
      if (!scope(context)) return null;
      const entry = await policy(context);
      if (!entry || !scope(context)) return null;
      return { credentialId: entry.credentialId, policyId: entry.policyId,
        challenge: challengeFor(context, entry.policyId) };
    },
    async verify(attempt, assertion) {
      if (!scope(attempt) || assertion?.id !== attempt.credentialId) return null;
      const client = decode(assertion.clientDataJSON, 3_072);
      const auth = decode(assertion.authenticatorData, 37);
      const signature = decode(assertion.signature, 80);
      if (!client || auth?.length !== 37 || !signature ||
          !auth.subarray(0, 32).equals(sha(rpId)) ||
          (auth[32] & 0x05) !== 0x05 || (auth[32] & 0xc0) !== 0 ||
          ((auth[32] & 0x10) && !(auth[32] & 0x08))) return null;
      let data;
      try { data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(client)); } catch { return null; }
      if (data?.type !== "webauthn.get" || data.challenge !== attempt.challenge || data.origin !== origin ||
          (data.crossOrigin !== undefined && data.crossOrigin !== false) || data.topOrigin !== undefined) return null;
      const entry = await policy(attempt);
      if (!entry || entry.policyId !== attempt.policyId || entry.credentialId !== attempt.credentialId ||
          challengeFor(attempt, entry.policyId) !== attempt.challenge ||
          !verifySignature("sha256", Buffer.concat([auth, sha(client)]), entry.key, signature)) return null;
      const binding = Object.freeze({
        account: attempt.account, network, origin, rpId, challenge: attempt.challenge,
        policyId: entry.policyId, credentialId: entry.credentialId, keyHash: entry.keyHash,
        expires: attempt.expires,
      });
      const verdict = await boundedCall(authorizeAttempt, binding);
      if (!scope(attempt) || !match(verdict, binding) || verdict.authorized !== true ||
          verdict.role !== "owner" || !isFresh(verdict.checkedAt, now()) ||
          verdict.challenge !== binding.challenge || verdict.policyId !== binding.policyId ||
          verdict.credentialId !== binding.credentialId || verdict.keyHash !== binding.keyHash ||
          verdict.expires !== binding.expires) return null;
      const latest = await policy(attempt);
      if (!scope(attempt) || latest?.policyId !== entry.policyId || !isFresh(verdict.checkedAt, now())) return null;
      return { authorized: true, userVerified: true, challenge: binding.challenge, policyId: binding.policyId,
        account: binding.account, network, credentialId: binding.credentialId };
    },
  };
}
