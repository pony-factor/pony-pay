import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

export async function startExample() {
  let parentOrigin, frameOrigin;
  const serve = kind => createServer(async (request, response) => {
    const bound = kind === "merchant" ? parentOrigin : frameOrigin;
    if (request.method !== "GET" || request.headers.host !== new URL(bound).host) {
      response.writeHead(404).end(); return;
    }
    const policy = "default-src 'none'; script-src 'self'; base-uri 'none'; form-action 'none'; " +
      (kind === "merchant" ? "frame-src " + frameOrigin + "; frame-ancestors 'none'" : "frame-ancestors " + parentOrigin);
    const routes = {
      "/config.js": "export const parentOrigin = " + JSON.stringify(parentOrigin) + "; export const frameOrigin = " + JSON.stringify(frameOrigin) + ";",
      "/fixture.js": await readFile(new URL("../../test-support/checkout-preview-fixture.js", import.meta.url), "utf8"),
      ...(kind === "frame" ? { "/validator.js": await readFile(new URL("../../src/checkout-preview.js", import.meta.url), "utf8") } : {})
    };
    let body = Object.hasOwn(routes, request.url) ? routes[request.url] : undefined;
    if (request.url === "/app.js") body = (await readFile(new URL("./" + kind + ".js", import.meta.url), "utf8"));
    if (request.url === "/") body = '<!doctype html><html lang="en"><meta charset="utf-8"><title>Offline checkout preview</title>' +
      (kind === "merchant" ? '<h1>Synthetic Testnet checkout</h1><iframe title="Unsigned preview" sandbox="allow-scripts allow-same-origin"></iframe><button>Show unsigned preview</button>'
      : '<h1>Unsigned Testnet preview</h1><p>Not authorized or settled.</p><pre>Waiting for preview</pre>') +
      '<script type="module" src="/app.js"></script></html>';
    response.writeHead(body === undefined ? 404 : 200, {
      "content-type": request.url === "/" ? "text/html; charset=utf-8" : "text/javascript; charset=utf-8",
      "content-security-policy": policy, "referrer-policy": "no-referrer",
      "cache-control": "no-store", "x-content-type-options": "nosniff"
    }).end(body);
  }).listen(0, "127.0.0.1");
  const merchant = serve("merchant"), frame = serve("frame");
  await Promise.all([once(merchant, "listening"), once(frame, "listening")]);
  parentOrigin = "http://127.0.0.1:" + merchant.address().port;
  frameOrigin = "http://127.0.0.1:" + frame.address().port;
  return { parentOrigin, frameOrigin, async close() {
    await Promise.all([merchant, frame].map(server => new Promise(resolve => server.close(resolve))));
  } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log((await startExample()).parentOrigin);
}
