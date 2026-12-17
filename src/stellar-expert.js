const origin = "https://api.stellar.expert";
const networks = new Map([["mainnet", "public"], ["testnet", "testnet"]]);
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function hasStrKey(value, prefix, version) {
  if (typeof value !== "string" || !value.startsWith(prefix) || !/^[A-Z2-7]{56}$/.test(value)) return false;
  const bytes = new Uint8Array(35);
  let bits = 0;
  let remaining = 0;
  let position = 0;
  for (const char of value) {
    bits = (bits << 5) | alphabet.indexOf(char);
    remaining += 5;
    if (remaining >= 8) {
      remaining -= 8;
      bytes[position++] = (bits >> remaining) & 255;
    }
  }
  if (bytes[0] !== version) return false;
  let crc = 0;
  for (const byte of bytes.subarray(0, 33)) {
    crc ^= byte << 8;
    for (let index = 0; index < 8; index++) {
      crc = ((crc << 1) ^ ((crc & 0x8000) ? 0x1021 : 0)) & 65535;
    }
  }
  return bytes[33] === (crc & 255) && bytes[34] === (crc >> 8);
}

async function readJson(response, maxBytes) {
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) {
    response.body?.cancel().catch(() => {});
    throw new ApiError(502, "upstream_response_too_large");
  }
  if (!response.body) throw new ApiError(502, "upstream_invalid_response");
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        reader.cancel().catch(() => {});
        throw new ApiError(502, "upstream_response_too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ApiError(502, "upstream_invalid_response");
  }
}

const isAccountId = value => hasStrKey(value, "G", 48);
const isContractId = value => hasStrKey(value, "C", 16);
const isPoolId = value => hasStrKey(value, "L", 88);
const invalidResponse = () => new ApiError(502, "upstream_invalid_response");
const pageSize = 10;
const isUint64 = value => typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value) &&
  BigInt(value) <= 18446744073709551615n;
const isPositiveInteger = value => Number.isSafeInteger(value) && value > 0;

function networkFor(network, address, allowContract = false) {
  const upstreamNetwork = networks.get(network);
  if (!upstreamNetwork || !(isAccountId(address) || (allowContract && isContractId(address)))) {
    throw new ApiError(400, "invalid_network_or_account");
  }
  return upstreamNetwork;
}

function normalizeBalance(record) {
  if (!record || typeof record.asset !== "string" || typeof record.balance !== "string" ||
      !/^(0|[1-9][0-9]{0,38})$/.test(record.balance) ||
      (record.deleted !== undefined && typeof record.deleted !== "boolean")) throw invalidResponse();
  const id = record.asset;
  let asset;
  if (id === "XLM") asset = { kind: "native", code: "XLM", decimals: 7 };
  else if (isContractId(id)) asset = { kind: "contract", contract: id, decimals: null };
  else if (isPoolId(id)) asset = { kind: "liquidity_pool", pool: id, decimals: 7 };
  else {
    const parts = /^([A-Za-z0-9]{1,12})-(G[A-Z2-7]{55})-([12])$/.exec(id);
    if (!parts || !isAccountId(parts[2]) || (parts[1].length <= 4 ? "1" : "2") !== parts[3]) {
      throw invalidResponse();
    }
    asset = { kind: "issued", code: parts[1], issuer: parts[2], decimals: 7 };
  }
  return { asset, amountBaseUnits: record.balance };
}

export function createStellarExpert({ fetchImpl = globalThis.fetch, timeoutMs = 3500, maxBytes = 256 * 1024 } = {}) {
  async function get(url, notFound = "account_not_found") {
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const response = await fetchImpl(url, {
        method: "GET",
        headers: { accept: "application/json" },
        redirect: "error",
        signal
      });
      if (!response.ok) {
        response.body?.cancel().catch(() => {});
        switch (response.status) {
          case 402: throw new ApiError(503, "upstream_plan_required");
          case 404: throw new ApiError(404, notFound);
          case 429: throw new ApiError(503, "upstream_rate_limited");
          default: throw new ApiError(502, "upstream_unavailable");
        }
      }
      return await readJson(response, maxBytes);
    } catch (error) {
      if (signal.aborted) throw new ApiError(504, "upstream_timeout");
      if (error instanceof ApiError) throw error;
      throw new ApiError(502, "upstream_unavailable");
    }
  }

  return {
    async account(network, address) {
      const upstreamNetwork = networkFor(network, address);
      const data = await get(new URL(`/explorer/${upstreamNetwork}/account/${address}`, origin));
      if (!data || data.address !== address || !Number.isSafeInteger(data.created) || data.created < 0) {
        throw invalidResponse();
      }
      return { network, address, createdAtUnix: data.created, source: "StellarExpert" };
    },
    async balances(network, address) {
      const upstreamNetwork = networkFor(network, address, true);
      const contract = isContractId(address);
      const route = contract ? "contract" : "account";
      const data = await get(new URL(`/explorer/${upstreamNetwork}/${route}/${address}/balance`, origin));
      const rows = contract ? data : data?.address === address ? data.balances : null;
      if (!Array.isArray(rows)) throw invalidResponse();
      const seen = new Set();
      const balances = [];
      for (const record of rows) {
        const normalized = normalizeBalance(record);
        if (record.deleted === true) continue;
        if (seen.has(record.asset)) throw invalidResponse();
        seen.add(record.asset);
        balances.push(normalized);
      }
      return { network, address, source: "StellarExpert",
        status: contract && !balances.length ? "unknown_or_empty" : "reported", balances };
    },
    async activity(network, address, cursor) {
      const upstreamNetwork = networkFor(network, address, true);
      if (cursor !== undefined && !isUint64(cursor)) throw new ApiError(400, "invalid_activity_cursor");
      const url = new URL(`/explorer/${upstreamNetwork}/tx`, origin);
      url.search = new URLSearchParams({ address, order: "desc", limit: String(pageSize) }).toString();
      if (cursor !== undefined) url.searchParams.set("cursor", cursor);
      const data = await get(url, "activity_not_found");
      const rows = data?._embedded?.records;
      if (!Array.isArray(rows) || rows.length > pageSize) throw invalidResponse();
      let previous = cursor;
      const transactions = rows.map(record => {
        if (!record || !isUint64(record.id) || record.paging_token !== record.id ||
            (previous !== undefined && BigInt(record.id) >= BigInt(previous)) ||
            typeof record.hash !== "string" || !/^[0-9a-f]{64}$/.test(record.hash) ||
            !isPositiveInteger(record.ts) || !isPositiveInteger(record.ledger)) throw invalidResponse();
        previous = record.id;
        return { id: record.id, hash: record.hash, ledger: record.ledger, closedAtUnix: record.ts };
      });
      return { network, address, source: "StellarExpert", transactions,
        nextCursor: transactions.length === pageSize ? transactions.at(-1).id : null };
    }
  };
}
