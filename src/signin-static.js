import { readFile } from "node:fs/promises";

const html = "text/html; charset=utf-8";
const css = "text/css; charset=utf-8";
const files = new Map([
  ["/signin/", ["signin/index.html", html]],
  ["/signin/signin.css", ["signin/signin.css", css]],
  ["/signin/signin.js", ["signin/signin.js", "text/javascript; charset=utf-8"]],
  ["/activity/", ["activity/index.html", html]],
  ["/activity/activity.js", ["activity/activity.js", "text/javascript; charset=utf-8"]],
  ["/style.css", ["style.css", css]],
]);

export async function serveSignin(request, response) {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  if (request.url === "/signin") {
    response.writeHead(308, { location: "/signin/" });
    response.end();
    return true;
  }
  const file = files.get(request.url);
  if (!file) return false;
  let contents;
  try { contents = await readFile(new URL("../site/" + file[0], import.meta.url)); }
  catch {
    response.writeHead(503, { "cache-control": "no-store" });
    response.end();
    return true;
  }
  response.writeHead(200, { "content-type": file[1], "cache-control": "no-store",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
  response.end(request.method === "HEAD" ? undefined : contents);
  return true;
}
