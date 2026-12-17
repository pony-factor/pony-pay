import { createHash } from "node:crypto";
import { GetItemCommand, PutItemCommand, TransactWriteItemsCommand, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { isContractAccount } from "./wallet-auth.js";

const hash = value => createHash("sha256").update(value).digest("base64url");
const text = value => ({ S: value });
const number = value => ({ N: String(value) });
const boundedString = (value, limit) => typeof value === "string" && value.length > 0 && value.length <= limit;
function canonicalBase64(value, max) {
  return boundedString(value, max) && /^[A-Za-z0-9_-]+$/.test(value) &&
    Buffer.from(value, "base64url").toString("base64url") === value;
}
function token(value) {
  return typeof value === "string" && value.length === 43 && canonicalBase64(value, 43);
}
function expiryField(value) {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,15}$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}
const exact = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const challengeKeys = ["account", "network", "origin", "rpId", "nonce", "challenge", "credentialId", "policyId", "expires"];
const sessionKeys = ["account", "network", "expires"];

export class WalletAuthStateUnavailable extends Error {
  constructor() { super("Wallet authentication state unavailable"); }
}

/**
 * Explicit server-side injection only. No clients, credentials, or tables are
 * configured here. Use a dedicated, single-region table and one trusted origin.
 */
export function createDynamoWalletAuthStore({ client, tableName, origin, network, now = Date.now, minuteLimit = 60 } = {}) {
  let url;
  try { url = new URL(origin); } catch {}
  const enabled = typeof client?.send === "function" && typeof tableName === "string" &&
    /^[A-Za-z0-9_.-]{3,255}$/.test(tableName) && url?.protocol === "https:" && url.origin === origin &&
    ["public", "testnet"].includes(network) && typeof now === "function" &&
    Number.isInteger(minuteLimit) && minuteLimit >= 1 && minuteLimit <= 1200;
  const scope = enabled ? hash(JSON.stringify(["pony-wallet-auth-v1", origin, network])) : null;
  function clock() {
    if (!enabled) throw new WalletAuthStateUnavailable();
    const value = now();
    if (!Number.isSafeInteger(value) || value < 1 || value > Number.MAX_SAFE_INTEGER - 600_000) {
      throw new WalletAuthStateUnavailable();
    }
    return value;
  }
  function storageKey(kind, value) {
    return { id: text([kind, scope, value].join("#")) };
  }
  function stateKey(kind, browserToken) {
    clock();
    if (!token(browserToken)) throw new TypeError("Invalid wallet state token");
    return storageKey(kind, hash(browserToken));
  }
  function row(kind, key, expires) {
    return { ...key, kind: text(kind), scope: text(scope), expires: number(expires),
      ttl: number(Math.ceil(expires / 1000)) };
  }
  function checkExpiry(value, horizon) {
    const time = clock();
    return Number.isSafeInteger(value) && value > time && value <= time + horizon;
  }
  function checkRecord(item, key, kind, horizon) {
    if (!item || item.id?.S !== key.id.S || item.kind?.S !== kind || item.scope?.S !== scope) {
      throw new WalletAuthStateUnavailable();
    }
    const expires = expiryField(item.expires?.N);
    const time = clock();
    if (expires === null || expires > time + horizon || item.ttl?.N !== String(Math.ceil(expires / 1000))) {
      throw new WalletAuthStateUnavailable();
    }
    return expires > time ? expires : null;
  }
  // Distinguish a conditional refusal from a backend/network error. Neither
  // receives a recovery retry here; ambiguous writes must fail closed.
  async function send(Command, input, conditional = false) {
    try {
      const parameters = Command === TransactWriteItemsCommand ? input : { TableName: tableName, ...input };
      const output = await client.send(new Command(parameters), {
        abortSignal: AbortSignal.timeout(3000)
      });
      if (!output || typeof output !== "object" || Array.isArray(output)) throw new WalletAuthStateUnavailable();
      return output;
    } catch (error) {
      if (conditional && error?.name === "ConditionalCheckFailedException") return null;
      if (conditional && error?.name === "TransactionCanceledException" && Array.isArray(error.CancellationReasons)) {
        const reasons = error.CancellationReasons.map(reason => reason?.Code);
        if (reasons.includes("ConditionalCheckFailed") &&
            reasons.every(code => code === "None" || code === "ConditionalCheckFailed")) return null;
      }
      throw new WalletAuthStateUnavailable();
    }
  }
  async function insert(Item) {
    return !!await send(PutItemCommand, { Item, ConditionExpression: "attribute_not_exists(id)" }, true);
  }
  function boundedPolicy(attempt) {
    return isContractAccount(attempt.account) && token(attempt.nonce) && token(attempt.challenge) &&
      token(attempt.policyId) && canonicalBase64(attempt.credentialId, 1024);
  }

  return Object.freeze({
    matchesScope: (expectedOrigin, expectedNetwork) => enabled && expectedOrigin === origin && expectedNetwork === network,
    // Global per-origin/network ceiling. Call only from the trusted server
    // before costly authority work. It is not a substitute for edge abuse controls.
    async admitChallenge() {
      const time = clock();
      const bucket = Math.floor(time / 60_000);
      const expires = (bucket + 1) * 60_000;
      const Key = storageKey("rate", String(bucket));
      return !!await send(UpdateItemCommand, {
        Key,
        UpdateExpression: "SET #kind = :kind, #scope = :scope, #expires = :expires, #ttl = :ttl ADD #count :one",
        ConditionExpression: "attribute_not_exists(id) OR (#kind = :kind AND #scope = :scope AND #expires = :expires AND #count >= :zero AND #count < :limit)",
        ExpressionAttributeNames: { "#kind": "kind", "#scope": "scope", "#expires": "expires", "#ttl": "ttl", "#count": "count" },
        ExpressionAttributeValues: { ":kind": text("rate"), ":scope": text(scope), ":expires": number(expires),
          ":ttl": number(Math.ceil(expires / 1000)), ":one": number(1), ":zero": number(0), ":limit": number(minuteLimit) }
      }, true);
    },
    async putChallenge(browserToken, attempt) {
      const key = stateKey("challenge", browserToken);
      if (!exact(attempt, challengeKeys) || !boundedPolicy(attempt) || attempt.origin !== origin ||
          attempt.network !== network || attempt.rpId !== url.hostname || !checkExpiry(attempt.expires, 90_000)) {
        throw new TypeError("Invalid wallet challenge");
      }
      return insert({ ...row("challenge", key, attempt.expires), account: text(attempt.account),
        nonce: text(attempt.nonce), challenge: text(attempt.challenge), credentialId: text(attempt.credentialId),
        policyId: text(attempt.policyId) });
    },
    async consumeChallenge(browserToken) {
      const Key = stateKey("challenge", browserToken);
      const result = await send(UpdateItemCommand, {
        Key, ReturnValues: "ALL_OLD",
        UpdateExpression: "SET #kind = :consumed REMOVE account, nonce, challenge, credentialId, policyId",
        ConditionExpression: "#kind = :kind AND #scope = :scope AND #expires > :now",
        ExpressionAttributeNames: { "#kind": "kind", "#scope": "scope", "#expires": "expires" },
        ExpressionAttributeValues: { ":kind": text("challenge"), ":consumed": text("consumed"), ":scope": text(scope),
          ":now": number(clock()) }
      }, true);
      if (result === null) return null;
      const item = result.Attributes;
      const expires = checkRecord(item, Key, "challenge", 90_000);
      if (!expires) return null;
      const attempt = { account: item.account?.S, origin, network, rpId: url.hostname, expires,
        nonce: item.nonce?.S, challenge: item.challenge?.S, credentialId: item.credentialId?.S, policyId: item.policyId?.S };
      if (!boundedPolicy(attempt)) throw new WalletAuthStateUnavailable();
      return Object.freeze(attempt);
    },
    async cancelChallenge(browserToken) {
      const Key = stateKey("challenge", browserToken);
      await send(UpdateItemCommand, {
        Key,
        UpdateExpression: "SET #kind = :cancelled REMOVE account, nonce, challenge, credentialId, policyId, sessionId",
        ConditionExpression: "#scope = :scope AND #kind IN (:challenge, :consumed, :active, :cancelled)",
        ExpressionAttributeNames: { "#kind": "kind", "#scope": "scope" },
        ExpressionAttributeValues: { ":scope": text(scope), ":challenge": text("challenge"), ":consumed": text("consumed"),
          ":active": text("active"), ":cancelled": text("cancelled") }
      }, true);
    },
    // Atomically bind the freshly verified session to the exact un-cancelled
    // attempt that was consumed before verification began.
    async commitVerifiedSession(challengeToken, challengeExpires, sessionToken, session) {
      const Key = stateKey("challenge", challengeToken);
      const sessionKey = stateKey("session", sessionToken);
      if (!exact(session, sessionKeys) || session.network !== network || !isContractAccount(session.account) ||
          !checkExpiry(session.expires, 300_000)) throw new TypeError("Invalid wallet session");
      if (!checkExpiry(challengeExpires, 90_000)) return false;
      const item = { ...row("session", sessionKey, session.expires), account: text(session.account),
        fenceId: Key.id };
      const committed = await send(TransactWriteItemsCommand, {
        TransactItems: [
          { Update: { TableName: tableName, Key,
            UpdateExpression: "SET #kind = :active, #expires = :expires, #ttl = :ttl, sessionId = :sessionId",
            ConditionExpression: "#scope = :scope AND #kind = :consumed AND #expires = :attemptExpires AND #expires > :now",
            ExpressionAttributeNames: { "#kind": "kind", "#scope": "scope", "#expires": "expires", "#ttl": "ttl" },
            ExpressionAttributeValues: { ":scope": text(scope), ":consumed": text("consumed"), ":active": text("active"),
              ":attemptExpires": number(challengeExpires), ":now": number(clock()), ":expires": number(session.expires),
              ":ttl": number(Math.ceil(session.expires / 1000)), ":sessionId": sessionKey.id }
          } },
          { Put: { TableName: tableName, Item: item, ConditionExpression: "attribute_not_exists(id)" } }
        ]
      }, true);
      // A transaction response can arrive after the short challenge expires.
      return !!committed && challengeExpires > clock();
    },
    async getFencedSession(browserToken) {
      const Key = stateKey("session", browserToken);
      const { Item } = await send(GetItemCommand, { Key, ConsistentRead: true });
      if (Item === undefined) return null;
      if (Item?.kind?.S === "revoked") {
        checkRecord(Item, Key, "revoked", 300_000);
        return null;
      }
      const expires = checkRecord(Item, Key, "session", 300_000);
      if (!expires) return null;
      const fence = Item.fenceId?.S;
      const prefix = "challenge#" + scope + "#";
      if (!isContractAccount(Item.account?.S) || typeof fence !== "string" ||
          !fence.startsWith(prefix) || !token(fence.slice(prefix.length))) throw new WalletAuthStateUnavailable();
      const fenceKey = { id: text(fence) };
      const { Item: gate } = await send(GetItemCommand, { Key: fenceKey, ConsistentRead: true });
      if (!gate || gate.kind?.S === "cancelled") return null;
      if (gate.sessionId?.S !== Key.id.S || checkRecord(gate, fenceKey, "active", 300_000) !== expires ||
          expires <= clock()) return null;
      return Object.freeze({ account: Item.account.S, network, expires });
    },
    // Only a separately approved wallet authority may justify calling this.
    async putSession(browserToken, session) {
      const key = stateKey("session", browserToken);
      if (!exact(session, sessionKeys) || session.network !== network || !isContractAccount(session.account) ||
          !checkExpiry(session.expires, 300_000)) throw new TypeError("Invalid wallet session");
      return insert({ ...row("session", key, session.expires), account: text(session.account) });
    },
    async getSession(browserToken) {
      const Key = stateKey("session", browserToken);
      const { Item } = await send(GetItemCommand, {
        Key, ConsistentRead: true, ProjectionExpression: "id, #kind, #scope, #expires, #ttl, account",
        ExpressionAttributeNames: { "#kind": "kind", "#scope": "scope", "#expires": "expires", "#ttl": "ttl" }
      });
      if (Item === undefined) return null;
      if (Item?.kind?.S === "revoked") {
        checkRecord(Item, Key, "revoked", 300_000);
        return null;
      }
      const expires = checkRecord(Item, Key, "session", 300_000);
      if (!expires) return null;
      if (!isContractAccount(Item.account?.S)) throw new WalletAuthStateUnavailable();
      return Object.freeze({ account: Item.account.S, network, expires });
    },
    async revokeSession(browserToken) {
      const Key = stateKey("session", browserToken);
      const expires = clock() + 300_000;
      // Leave a short-lived tombstone so the same token cannot be inserted
      // again by a stale writer after the revocation. Remove the principal.
      await send(UpdateItemCommand, {
        Key,
        UpdateExpression: "SET #kind = :revoked, #scope = :scope, #expires = :expires, #ttl = :ttl REMOVE account",
        ConditionExpression: "#scope = :scope AND (#kind = :session OR #kind = :revoked)",
        ExpressionAttributeNames: { "#kind": "kind", "#scope": "scope", "#expires": "expires", "#ttl": "ttl" },
        ExpressionAttributeValues: { ":revoked": text("revoked"), ":session": text("session"), ":scope": text(scope),
          ":expires": number(expires), ":ttl": number(Math.ceil(expires / 1000)) }
      }, true);
    }
  });
}
