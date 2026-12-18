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
});
older.addEventListener("click", () => { if (cursor !== null && !older.disabled) void load(); });

for (const id of ["network", "address"]) element(id).addEventListener("input", () => {
  request?.abort();
  request = undefined;
  selection = undefined;
  cursor = null;
  older.hidden = true;
  results.replaceChildren();
  status("Submit the new lookup to see its activity.");
});
