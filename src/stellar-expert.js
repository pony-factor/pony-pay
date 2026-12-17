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

function isAccountId(value) {
  if (!/^G[A-Z2-7]{55}$/.test(value)) return false;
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
  if (bytes[0] !== 48) return false;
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

export function createStellarExpert({ fetchImpl = globalThis.fetch, timeoutMs = 3500, maxBytes = 256 * 1024 } = {}) {
  return {
    async account(network, address) {
      const upstreamNetwork = networks.get(network);
      if (!upstreamNetwork || !isAccountId(address)) throw new ApiError(400, "invalid_network_or_account");
      const url = new URL(`/explorer/${upstreamNetwork}/account/${address}`, origin);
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
            case 404: throw new ApiError(404, "account_not_found");
            case 429: throw new ApiError(503, "upstream_rate_limited");
            default: throw new ApiError(502, "upstream_unavailable");
          }
        }
        const data = await readJson(response, maxBytes);
        if (!data || data.address !== address || !Number.isSafeInteger(data.created) || data.created < 0) {
          throw new ApiError(502, "upstream_invalid_response");
        }
        return { network, address, createdAtUnix: data.created, source: "StellarExpert" };
      } catch (error) {
        if (signal.aborted) throw new ApiError(504, "upstream_timeout");
        if (error instanceof ApiError) throw error;
        throw new ApiError(502, "upstream_unavailable");
      }
    }
  };
}
