import { previewCheckout } from "/validator.js";
import { clock, merchant } from "/fixture.js";
const { parentOrigin } = await import("/config.js");
const session = location.hash.slice(1);
const output = document.querySelector("pre");
let accepted = false;
window.addEventListener("message", event => {
  if (accepted || window.parent === window || event.origin !== parentOrigin || event.source !== window.parent ||
      !/^[a-f0-9]{32}$/.test(session)) return;
  const value = event.data;
  if (!value || typeof value !== "object" || Object.keys(value).length !== 3 ||
      value.type !== "checkout-preview" || value.session !== session || typeof value.intent !== "string") return;
  try {
    const preview = previewCheckout(value.intent, merchant, clock);
    accepted = true;
    output.textContent = JSON.stringify(preview, null, 2);
  } catch { /* Invalid inputs leave the existing view unchanged. */ }
});
