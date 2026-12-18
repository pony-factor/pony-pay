import { createFixtureIntent } from "/fixture.js";
const { frameOrigin } = await import("/config.js");
const session = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte =>
  byte.toString(16).padStart(2, "0")).join("");
const frame = document.querySelector("iframe");
frame.src = frameOrigin + "/#" + session;
document.querySelector("button").addEventListener("click", () => {
  frame.contentWindow.postMessage({ type: "checkout-preview", session, intent: createFixtureIntent() }, frameOrigin);
});
