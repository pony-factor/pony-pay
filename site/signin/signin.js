const byId = id => document.getElementById(id);
const accountPattern = /^C[A-Z2-7]{55}$/;
const supportedNetwork = network => ["public", "testnet"].includes(network);
const prefix = "/api/v1/auth/";
const status = text => { byId("status").textContent = text; };
let network = null;
let pending = false;
let generation = 0;

const decode = value => {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,1024}$/.test(value)) throw Error("Invalid challenge");
  return Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), char => char.charCodeAt(0));
};
const encode = value => btoa(String.fromCharCode(...new Uint8Array(value)))
  .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const request = (suffix, body) => fetch(prefix + suffix, {
  method: body === undefined ? "GET" : "POST",
  credentials: "same-origin", redirect: "error", cache: "no-store",
  signal: AbortSignal.timeout(8_000),
  ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
});

function setSession(principal) {
  const valid = typeof principal?.account === "string" && accountPattern.test(principal.account) &&
    principal.network === network && supportedNetwork(principal.network);
  byId("signed-account").textContent = valid ? principal.account : "";
  byId("signed-network").textContent = valid ? (network === "public" ? "Mainnet" : "Testnet") : "";
  byId("session").hidden = !valid;
  byId("signin").hidden = valid || !network;
  if (valid) byId("account").value = "";
  return valid;
}

const passkeySupported = () => window.isSecureContext && typeof window.PublicKeyCredential === "function" &&
  typeof navigator.credentials?.get === "function";

async function initialize() {
  const check = ++generation;
  network = null;
  setSession(null);
  try {
    const response = await request("status");
    const readiness = response.ok ? await response.json() : null;
    if (check !== generation) return;
    if (readiness?.available !== true || !supportedNetwork(readiness.network)) {
      status("Sign-in is not available here yet.");
      return;
    }
    network = readiness.network;
    const active = await request("session", {});
    const principal = active.ok ? await active.json() : null;
    if (check !== generation) return;
    if (setSession(principal)) {
      status("Signed in.");
      return;
    }
    if (active.status !== 401) throw Error("Session check failed");
    if (!passkeySupported()) {
      network = null;
      setSession(null);
      status("This browser cannot use a passkey on this page.");
      return;
    }
    setSession(null);
    status("Ready to sign in with an existing passkey.");
  } catch {
    if (check !== generation) return;
    network = null;
    setSession(null);
    status("Sign-in could not be checked. Reload to try again.");
  }
}

byId("signin").addEventListener("submit", async event => {
  event.preventDefault();
  if (pending || !network || !passkeySupported() || !byId("signin").reportValidity()) return;
  const account = byId("account").value;
  const check = generation;
  pending = true;
  byId("submit").disabled = true;
  status("Requesting a passkey challenge…");
  try {
    const prepared = await request("challenge", { account, network });
    if (!prepared.ok) throw Error("Challenge unavailable");
    const options = await prepared.json();
    if (options.rpId !== location.hostname || options.userVerification !== "required") throw Error("Invalid challenge scope");
    const challenge = decode(options.challenge);
    if (challenge.byteLength !== 32) throw Error("Invalid challenge size");
    if (check !== generation) return;
    status("Use your passkey to continue.");
    const credential = await navigator.credentials.get({ publicKey: {
      challenge, rpId: options.rpId, userVerification: "required", timeout: 60_000,
      allowCredentials: [{ type: "public-key", id: decode(options.credentialId) }],
    } });
    if (check !== generation) return;
    if (credential?.type !== "public-key" || credential.id !== options.credentialId) throw Error("Incorrect credential");
    const { clientDataJSON, authenticatorData, signature } = credential.response;
    const finished = await request("finish", { assertion: { id: credential.id, clientDataJSON: encode(clientDataJSON),
      authenticatorData: encode(authenticatorData), signature: encode(signature) } });
    const principal = finished.ok ? await finished.json() : null;
    if (check !== generation) return;
    if (!setSession(principal)) throw Error("Sign-in rejected");
    status("Signed in.");
    byId("logout").focus();
  } catch (error) {
    if (check !== generation) return;
    status(error.name === "NotAllowedError" ? "Passkey sign-in was cancelled or timed out." :
      "Sign-in could not be completed. Check your smart-account address or try again.");
  } finally {
    pending = false;
    byId("submit").disabled = false;
  }
});

byId("logout").addEventListener("click", async () => {
  if (pending) return;
  pending = true;
  const check = ++generation;
  setSession(null);
  byId("account").value = "";
  byId("signin").hidden = true;
  try {
    const response = await request("logout", {});
    if (!response.ok) throw Error("Sign-out unavailable");
    if (check !== generation) return;
    setSession(null);
    status("Signed out.");
    byId("account").focus();
  } catch {
    if (check !== generation) return;
    network = null;
    status("Signed-out view shown, but sign-out could not be confirmed. Reload to check your session.");
  } finally { pending = false; }
});

window.addEventListener("pagehide", () => {
  generation++;
  network = null;
  setSession(null);
  byId("account").value = "";
});
window.addEventListener("pageshow", event => { if (event.persisted) void initialize(); });
void initialize();
