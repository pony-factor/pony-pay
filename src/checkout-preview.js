const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const fields = (value, keys) => value !== null && typeof value === "object" &&
  !Array.isArray(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key));
const reject = () => { throw new Error("Invalid or out-of-scope unsigned Testnet checkout intent"); };

function classicAccount(value) {
  if (typeof value !== "string" || !/^G[A-Z2-7]{55}$/.test(value)) return false;
  const bytes = [];
  let bits = 0, pending = 0;
  for (const char of value) {
    pending = (pending << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((pending >>> bits) & 255); }
  }
  if (bytes.length !== 35 || bytes[0] !== 48) return false;
  let crc = 0;
  for (const byte of bytes.slice(0, 33)) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = ((crc << 1) ^ (crc & 32768 ? 0x1021 : 0)) & 65535;
  }
  return crc === (bytes[33] | (bytes[34] << 8));
}

export function previewCheckout(serialized, merchantFixture, nowSeconds) {
  if (typeof serialized !== "string" || new TextEncoder().encode(serialized).byteLength > 1024 ||
      !Number.isSafeInteger(nowSeconds) || nowSeconds < 0) reject();
  let intent;
  try { intent = JSON.parse(serialized); } catch { reject(); }
  const keys = ["version", "network", "recipient", "asset", "amount", "reference", "expiresAtUnix"];
  if (!fields(intent, keys) || !fields(intent.asset, ["code", "issuer"]) ||
      // The creator uses compact JSON.stringify. Reject noncanonical JSON, including duplicate keys.
      serialized !== JSON.stringify(intent) ||
      intent.version !== 1 || intent.network !== "testnet" || !classicAccount(intent.recipient) ||
      !classicAccount(intent.asset.issuer) || typeof intent.asset.code !== "string" ||
      !/^[A-Za-z0-9]{1,12}$/.test(intent.asset.code) ||
      intent.recipient !== merchantFixture?.recipient || intent.asset.issuer !== merchantFixture?.issuer ||
      intent.asset.code !== merchantFixture?.code ||
      typeof intent.reference !== "string" || !/^[a-f0-9]{32}$/.test(intent.reference) ||
      !Number.isSafeInteger(intent.expiresAtUnix) || intent.expiresAtUnix <= nowSeconds ||
      intent.expiresAtUnix - nowSeconds > 600 ||
      typeof intent.amount !== "string" || !/^(0|[1-9][0-9]{0,11})\.[0-9]{7}$/.test(intent.amount)) reject();
  const units = BigInt(intent.amount.replace(".", ""));
  if (units === 0n || units > 9223372036854775807n) reject();
  return {
    state: "unsigned-preview", network: intent.network, recipient: intent.recipient,
    asset: { code: intent.asset.code, issuer: intent.asset.issuer }, amount: intent.amount,
    reference: intent.reference, expiresAtUnix: intent.expiresAtUnix
  };
}
