import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { startExample } from "./server.mjs";
import { createFixtureIntent } from "../../test-support/checkout-preview-fixture.js";

// Explicit external driver for the optional smoke; not an app dependency.
const { default: puppeteer } = await import(pathToFileURL(process.env.PUPPETEER_MODULE));
const demo = await startExample();
const browser = await puppeteer.launch({
  executablePath: process.env.CHROMIUM_BINARY,
  headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"]
});
try {
  const page = await browser.newPage(), external = [];
  await page.setRequestInterception(true);
  page.on("request", request => {
    if ([demo.parentOrigin, demo.frameOrigin].includes(new URL(request.url()).origin)) void request.continue();
    else { external.push(request.url()); void request.abort(); }
  });
  await page.goto(demo.parentOrigin);
  await page.waitForFunction(() => document.querySelector("iframe").src.includes("#"));
  const frame = await (await page.$("iframe")).contentFrame();
  await frame.waitForSelector("pre");
  // Confirm the configured script has evaluated before sending any messages.
  await frame.evaluate(() => import("/app.js"));
  const session = new URL(frame.url()).hash.slice(1);
  const packet = { type: "checkout-preview", session, intent: createFixtureIntent() };
  const send = async p => page.evaluate((message, target) =>
    document.querySelector("iframe").contentWindow.postMessage(message, target), p, demo.frameOrigin);
  await send({ ...packet, session: "0".repeat(32) });
  await send({ ...packet, intent: createFixtureIntent({ network: "public" }) });
  // A test bypass marker would only be emitted by an unsafe listener.
  const intruders = await page.evaluate(async ({ parentOrigin, frameOrigin }) => {
    const add = url => new Promise(resolve => {
      const child = document.createElement("iframe");
      child.onload = () => resolve();
      child.src = url;
      document.body.append(child);
    });
    // The merchant CSP forbids its own origin framing; create a same-origin blank sibling.
    await add("about:blank");
    await add(frameOrigin + "/");
    return Array.from(document.querySelectorAll("iframe"), el => el.src);
  }, demo);
  assert.equal(intruders.length, 3);
  const children = page.mainFrame().childFrames();
  await children[1].evaluate((message, target) => window.parent.frames[0].postMessage(message, target), packet, demo.frameOrigin);
  await children[2].evaluate((message, target) => window.parent.frames[0].postMessage(message, target), packet, demo.frameOrigin);
  // postMessage events from both intruders have been queued before this barrier.
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(await frame.$eval("pre", node => node.textContent), "Waiting for preview");
  await page.click("button");
  await frame.waitForFunction(() => document.querySelector("pre").textContent.includes("123456789012.0000001"));
  await send({ ...packet, intent: createFixtureIntent({ amount: "1.2345678" }) });
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(JSON.parse(await frame.$eval("pre", node => node.textContent)).amount, "123456789012.0000001");
  assert.deepEqual(external, []);
  console.log("Chromium: rejected wrong session, network, browser source/origin and repeat; rendered one valid preview; no external requests.");
} finally { await browser.close(); await demo.close(); }
