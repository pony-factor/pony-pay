const element = id => document.getElementById(id);
const status = message => { element("status").textContent = message; };
const results = element("transactions");
const older = element("older");
const addressPattern = /^[GC][A-Z2-7]{55}$/;
const networks = new Set(["testnet", "mainnet"]);
const validCursor = value => typeof value === "string" && /^(0|[1-9][0-9]{0,19})$/.test(value) &&
  BigInt(value) <= 18446744073709551615n;
let request;
let selection;
let cursor = null;

function parsePage(data, expected, before) {
  if (!data || data.network !== expected.network || data.address !== expected.address ||
      data.source !== "StellarExpert" || !Array.isArray(data.transactions) || data.transactions.length > 10) {
    throw Error("Invalid activity");
  }
  let last = before;
  for (const row of data.transactions) {
    if (!row || !validCursor(row.id) || (last !== null && BigInt(row.id) >= BigInt(last)) ||
        typeof row.hash !== "string" || !/^[a-f0-9]{64}$/.test(row.hash) ||
        !Number.isSafeInteger(row.ledger) || row.ledger <= 0 ||
        !Number.isSafeInteger(row.closedAtUnix) || row.closedAtUnix <= 0 ||
        row.closedAtUnix > 253402300799) throw Error("Invalid transaction");
    last = row.id;
  }
  if (data.transactions.length === 10 ? data.nextCursor !== last : data.nextCursor !== null) throw Error("Invalid cursor");
  return data;
}

const balances = element("balances");
const balanceStatus = message => { element("balance-status").textContent = message; };
let balanceRequest;

function balanceText(row) {
  const asset = row?.asset;
  const units = row?.amountBaseUnits;
  if (!asset || typeof units !== "string" || !/^(0|[1-9][0-9]{0,38})$/.test(units)) throw Error("Invalid amount");
  if (asset.kind === "contract" && asset.decimals === null && typeof asset.contract === "string" && /^C[A-Z2-7]{55}$/.test(asset.contract)) {
    return units + " base units · Contract " + asset.contract + " (decimal precision not reported)";
  }
  if (asset.decimals !== 7) throw Error("Invalid precision");
  const padded = units.padStart(8, "0");
  const fraction = padded.slice(-7).replace(/0+$/, "");
  const amount = padded.slice(0, -7) + (fraction ? "." + fraction : "");
  if (asset.kind === "native" && asset.code === "XLM") return amount + " XLM · Native asset";
  if (asset.kind === "issued" && typeof asset.code === "string" && typeof asset.issuer === "string" &&
      /^[A-Za-z0-9]{1,12}$/.test(asset.code) && /^G[A-Z2-7]{55}$/.test(asset.issuer)) {
    return amount + " " + asset.code + " · Issuer " + asset.issuer;
  }
  if (asset.kind === "liquidity_pool" && typeof asset.pool === "string" && /^L[A-Z2-7]{55}$/.test(asset.pool)) {
    return amount + " shares · Liquidity pool " + asset.pool;
  }
  throw Error("Invalid asset");
}

async function loadBalances(selected) {
  balanceRequest?.abort();
  const current = new AbortController();
  balanceRequest = current;
  balances.replaceChildren();
  balanceStatus("Loading reported balances…");
  try {
    const path = "/api/v1/stellar/" + selected.network + "/accounts/" + selected.address + "/balances";
    const response = await fetch(path, { redirect: "error", cache: "no-store", credentials: "omit",
      signal: AbortSignal.any([current.signal, AbortSignal.timeout(8000)]) });
    if (balanceRequest !== current) return;
    if (response.status === 404) {
      balanceStatus("StellarExpert could not find a balance record for this address.");
      return;
    }
    if (!response.ok) throw Error("Balances unavailable");
    const data = await response.json();
    if (balanceRequest !== current) return;
    if (!data || data.source !== "StellarExpert" || data.network !== selected.network ||
        data.address !== selected.address || !Array.isArray(data.balances)) throw Error("Invalid balances");
    if (data.status === "unknown_or_empty" && selected.address.startsWith("C") && !data.balances.length) {
      balanceStatus("StellarExpert cannot distinguish an empty contract from missing balance coverage.");
      return;
    }
    if (data.status !== "reported") throw Error("Invalid balance coverage");
    const rows = data.balances.map(row => {
      const item = document.createElement("li");
      item.textContent = balanceText(row);
      return item;
    });
    balances.replaceChildren(...rows);
    balanceStatus(rows.length ? "Balances reported by StellarExpert." : "StellarExpert reported no balance entries.");
  } catch {
    if (balanceRequest === current) balanceStatus("Could not load reported balances. Try the lookup again.");
  }
}

async function load() {
  const selected = selection;
  const before = cursor;
  request?.abort();
  const current = new AbortController();
  request = current;
  older.disabled = true;
  status("Loading activity…");
  try {
    const path = "/api/v1/stellar/" + selected.network + "/accounts/" + selected.address + "/activity" +
      (before === null ? "" : "?cursor=" + before);
    const response = await fetch(path, { redirect: "error", cache: "no-store", credentials: "omit",
      signal: AbortSignal.any([current.signal, AbortSignal.timeout(8000)]) });
    if (!response.ok) throw Error("Activity unavailable");
    const page = parsePage(await response.json(), selected, before);
    if (request !== current) return;
    const rows = page.transactions.map(row => {
      const item = document.createElement("li");
      item.textContent = new Date(row.closedAtUnix * 1000).toISOString() + " · Ledger " + row.ledger + " · " + row.hash;
      return item;
    });
    results.replaceChildren(...rows);
    cursor = page.nextCursor;
    older.hidden = cursor === null;
    status(rows.length ? "Showing " + rows.length + " transactions." : before === null ?
      "No transactions reported for this address." : "No older transactions reported.");
  } catch {
    if (request !== current) return;
    status(before === null ? "Could not load activity. Try the lookup again." :
      "Could not load older activity. Showing the previous page.");
  } finally {
    if (request === current) older.disabled = false;
  }
}
element("lookup").addEventListener("submit", event => {
  event.preventDefault();
  const network = element("network").value;
  const address = element("address").value;
  if (!networks.has(network) || !addressPattern.test(address)) return;
  selection = { network, address };
  cursor = null;
  results.replaceChildren();
  older.hidden = true;
  void load();
  void loadBalances(selection);
});
older.addEventListener("click", () => { if (cursor !== null && !older.disabled) void load(); });

for (const id of ["network", "address"]) element(id).addEventListener("input", () => {
  request?.abort();
  balanceRequest?.abort();
  balanceRequest = undefined;
  balances.replaceChildren();
  balanceStatus("Submit the new lookup to see reported balances.");
  request = undefined;
  selection = undefined;
  cursor = null;
  older.hidden = true;
  results.replaceChildren();
  status("Submit the new lookup to see its activity.");
});
