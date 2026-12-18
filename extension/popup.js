import { origin } from "./config.js";
import { createLookup } from "./lookup.js";

const $ = id => document.getElementById(id);
const form = $("lookup");
const addr = $("address");
const network = $("network");
const lookup = createLookup(origin);
let revision = 0;

$("mode").textContent = origin
  ? "Developer build. A lookup sends the public address to local Pony Cash, which queries StellarExpert."
  : "Live lookups aren’t available in this prelaunch build. Try the offline demo without an account.";
form.hidden = !origin;

function list(id, entries, empty) {
  $(id).replaceChildren(...(entries.length ? entries : [empty]).map(text => {
    const item = document.createElement("li");
    item.textContent = text;
    return item;
  }));
}

function show(title, address, result) {
  $("result-title").textContent = title;
  $("result-address").textContent = address;
  list("balances", result.balances, result.unknown ? "No indexed balance information; this is not a zero balance." : "No holdings reported.");
  list("activity", result.activity, "No recent activity reported.");
  $("results").hidden = false;
}

$("demo").addEventListener("click", () => {
  revision++;
  $("status").textContent = "Demo loaded. No network requests were made by this action.";
  show("Offline demo · fictional data", "", {
    balances: ["12.5 XLM"], activity: ["Example ledger 12345 · 2026-11-01 · sample transaction"]
  });
});

form.addEventListener("submit", async event => {
  event.preventDefault();
  const current = ++revision;
  const address = addr.value.trim();
  const selectedNetwork = network.value;
  $("results").hidden = true;
  $("status").textContent = "Checking indexed data…";
  try {
    const result = await lookup(selectedNetwork, address);
    if (revision !== current) return;
    show((selectedNetwork === "testnet" ? "Testnet" : "Mainnet") + " · StellarExpert index", address, result);
    $("status").textContent = "Lookup complete.";
  } catch (error) {
    if (revision !== current) return;
    $("status").textContent = ({
      address: "Enter a checksum-valid Stellar public G-address or C-address. Never enter a secret key.",
      plan: "Mainnet lookups are unavailable with the current provider plan."
    })[error.message] || "Couldn’t read current indexed data. No balance or activity was inferred.";
  }
});

for (const field of [addr, network]) field.addEventListener("input", () => {
  revision++;
  $("results").hidden = true;
  $("status").textContent = "";
});
