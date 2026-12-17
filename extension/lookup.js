const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const maxBytes = 1024 * 1024;

export function isPublicAddress(value, versions = { G: 48, C: 16 }) {
  if (typeof value !== "string" || !/^[A-Z2-7]{56}$/.test(value) || !Object.hasOwn(versions, value[0])) return false;
  const bytes = [];
  let bits = 0;
  let count = 0;
  for (const letter of value) {
    bits = (bits << 5) | alphabet.indexOf(letter);
    count += 5;
    if (count >= 8) { count -= 8; bytes.push((bits >> count) & 255); }
  }
  let crc = 0;
  for (const byte of bytes.slice(0, 33)) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 65535;
  }
  return bytes[0] === versions[value[0]] && bytes[33] === (crc & 255) && bytes[34] === (crc >> 8);
}

function amountDisplay(raw, decimals) {
  if (decimals === null) return raw + " base units (precision unavailable)";
  const padded = raw.padStart(decimals + 1, "0");
  const fraction = padded.slice(-decimals).replace(/0+$/, "");
  return padded.slice(0, -decimals) + (fraction ? "." + fraction : "");
}

function balanceLine(row) {
  if (typeof row?.amountBaseUnits !== "string" || !/^(0|[1-9][0-9]{0,38})$/.test(row.amountBaseUnits)) throw Error("invalid");
  const asset = row.asset;
  let label;
  if (asset?.kind === "native" && asset.code === "XLM" && asset.decimals === 7) label = "XLM";
  if (asset?.kind === "issued" && /^[a-z0-9]{1,12}$/i.test(asset.code) && typeof asset.code === "string" &&
      asset.decimals === 7 && isPublicAddress(asset.issuer, { G: 48 })) label = asset.code + " · issuer " + asset.issuer;
  if (asset?.kind === "contract" && asset.decimals === null && isPublicAddress(asset.contract, { C: 16 })) label = "Token " + asset.contract;
  if (asset?.kind === "liquidity_pool" && asset.decimals === 7 && isPublicAddress(asset.pool, { L: 88 })) label = "Pool " + asset.pool;
  if (!label) throw Error("invalid");
  return amountDisplay(row.amountBaseUnits, asset.decimals) + " " + label;
}

function activityLine(row) {
  if (typeof row?.hash !== "string" || !/^[a-f0-9]{64}$/.test(row.hash) ||
      !Number.isSafeInteger(row.ledger) || row.ledger <= 0 ||
      !Number.isSafeInteger(row.closedAtUnix) || row.closedAtUnix <= 0) throw Error("invalid");
  return "Ledger " + row.ledger + " · " + new Date(row.closedAtUnix * 1000).toISOString().slice(0, 10) + " · " + row.hash;
}

async function readJson(response) {
  if (!response.headers.get("content-type")?.startsWith("application/json") || !response.body) throw Error("unavailable");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw Error("unavailable");
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    reader.cancel().catch(() => {});
  }
}

export function createLookup(origin, fetchImpl = globalThis.fetch) {
  return async (network, address) => {
    if (!isPublicAddress(address) || !["testnet", "mainnet"].includes(network)) throw Error("address");
    if (origin !== "http://127.0.0.1:3000") throw Error("unavailable");
    const path = origin + "/api/v1/stellar/" + network + "/accounts/" + address;
    const get = async resource => {
      const response = await fetchImpl(path + "/" + resource, {
        method: "GET", credentials: "omit", redirect: "error", cache: "no-store",
        referrerPolicy: "no-referrer", signal: AbortSignal.timeout(5000)
      });
      const data = await readJson(response);
      if (!response.ok) throw Error(response.status === 503 && data?.error === "upstream_plan_required" ? "plan" : "unavailable");
      if (data?.address !== address || data.network !== network || data.source !== "StellarExpert") throw Error("unavailable");
      return data;
    };
    const [balances, activity] = await Promise.all([get("balances"), get("activity")]);
    if (!Array.isArray(balances.balances) || balances.balances.length > 3000 ||
        !["reported", "unknown_or_empty"].includes(balances.status) ||
        (balances.status === "unknown_or_empty" && (!address.startsWith("C") || balances.balances.length)) ||
        !Array.isArray(activity.transactions) || activity.transactions.length > 10) throw Error("unavailable");
    return { balances: balances.balances.map(balanceLine), activity: activity.transactions.map(activityLine),
      unknown: balances.status === "unknown_or_empty" };
  };
}
