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
  credentials: "same-origin", redirect: "error", cache: "no-store", referrerPolicy: "same-origin",
  signal: AbortSignal.timeout(8_000),
  ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
});

const labelInput = byId("wallet-label-input");
const labelSave = byId("wallet-label-save");
const labelRefresh = byId("wallet-label-refresh");
const labelStatus = text => { byId("wallet-label-status").textContent = text; };
let labelRequest;
let labelVersion = null;
let labelSession = false;

function clearLabel() {
  labelRequest?.abort();
  labelRequest = undefined;
  labelSession = false;
  labelVersion = null;
  labelInput.value = "";
  labelInput.disabled = true;
  labelSave.disabled = true;
  labelRefresh.hidden = true;
  labelStatus("");
}

function validLabel(value) {
  return typeof value === "string" && value.length > 0 && value === value.trim() &&
    new TextEncoder().encode(value).length <= 96 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(value);
}

async function updateLabel(writing) {
  if (!labelSession || labelRequest || (writing && labelVersion === null)) return;
  const value = labelInput.value;
  if (writing && !validLabel(value)) {
    labelStatus("Use 1–96 UTF-8 bytes with no leading or trailing space or control characters.");
    return;
  }
  const controller = new AbortController();
  labelRequest = controller;
  labelInput.disabled = true;
  labelSave.disabled = true;
  labelRefresh.hidden = true;
  const expectedVersion = labelVersion;
  labelVersion = null;
  labelStatus(writing ? "Saving label…" : "Loading saved label…");
  try {
    const response = await fetch("/api/v1/private/metadata", {
      method: writing ? "PUT" : "GET",
      credentials: "same-origin", redirect: "error", cache: "no-store", referrerPolicy: "same-origin",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]),
      ...(writing ? { headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedVersion, label: value }) } : {})
    });
    if (labelRequest !== controller) return;
    if (response.status === 401) {
      setSession(null);
      status("Your wallet session ended. Sign in again.");
      return;
    }
    if (writing && response.status === 409) {
      labelStatus("The saved label changed elsewhere. Reload it before trying another edit.");
      return;
    }
    if (!response.ok) throw Error("Private label unavailable");
    const data = await response.json();
    if (labelRequest !== controller) return;
    const record = data?.metadata;
    if (record === null && !writing) {
      labelInput.value = "";
      labelVersion = 0;
      labelStatus("No label saved.");
    } else if (validLabel(record?.label) && Number.isSafeInteger(record.version) && record.version > 0 &&
        (!writing || (record.version === expectedVersion + 1 && record.label === value))) {
      labelInput.value = record.label;
      labelVersion = record.version;
      labelStatus(writing ? "Label saved." : "Saved label loaded.");
    } else throw Error("Invalid label response");
  } catch {
    if (labelRequest !== controller) return;
    labelStatus(writing ? "Could not confirm the save. Reload the saved label before trying again." :
      "The private label is unavailable.");
  } finally {
    if (labelRequest === controller) {
      labelRequest = undefined;
      labelInput.disabled = labelVersion === null;
      labelSave.disabled = labelVersion === null;
      labelRefresh.hidden = labelVersion !== null;
    }
  }
}

byId("wallet-label").addEventListener("submit", event => {
  event.preventDefault();
  void updateLabel(true);
});
labelRefresh.addEventListener("click", () => void updateLabel(false));

function setSession(principal) {
  const valid = typeof principal?.account === "string" && accountPattern.test(principal.account) &&
    principal.network === network && supportedNetwork(principal.network);
  clearLabel();
  byId("signed-account").textContent = valid ? principal.account : "";
  byId("signed-network").textContent = valid ? (network === "public" ? "Mainnet" : "Testnet") : "";
  byId("session").hidden = !valid;
  byId("signin").hidden = valid || !network;
  if (valid) {
    byId("account").value = "";
    labelSession = true;
    void updateLabel(false);
  }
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
