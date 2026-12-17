import { createServer } from "node:http";
import { serveSignin } from "./signin-static.js";
import { pathToFileURL } from "node:url";
import { handlePrivateMetadata, metadataRoute } from "./private-metadata-route.js";
import { createWalletAuth } from "./wallet-auth.js";
import { ApiError, createStellarExpert } from "./stellar-expert.js";

export function createApp({ stellarExpert = createStellarExpert(), walletAuth, privateMetadata } = {}) {
  const authenticate = createWalletAuth(walletAuth);
  return createServer(async (request, response) => {
    function send(status, payload, additional = {}) {
      const content = JSON.stringify(payload);
      response.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        ...additional
      });
      response.end(content);
    }

    if (await serveSignin(request, response)) return;
    if (request.url?.startsWith("/api/v1/auth/")) {
      try { return await authenticate(request, send); }
      catch { return send(500, { error: "internal_error" }); }
    }
    if (request.url === metadataRoute) {
      return handlePrivateMetadata(request, send, authenticate.getSession, privateMetadata);
    }
    if (request.method !== "GET") return send(405, { error: "method_not_allowed" }, { allow: "GET" });
    if (request.url === "/health") return send(200, { status: "ok" });
    const match = /^\/api\/v1\/stellar\/([^/?#]+)\/accounts\/([^/?#]+)(?:\/(balances|activity))?(?:\?([^#]*))?$/.exec(request.url ?? "");
    if (!match) return send(404, { error: "route_not_found" });

    try {
      const [, network, address, resource, query] = match;
      if (resource === "activity") {
        const cursor = query === undefined ? undefined : /^cursor=([0-9]{1,20})$/.exec(query)?.[1];
        if (query !== undefined && cursor === undefined) throw new ApiError(400, "invalid_activity_cursor");
        return send(200, await stellarExpert.activity(network, address, cursor));
      }
      if (query !== undefined) return send(404, { error: "route_not_found" });
      if (resource === "balances") return send(200, await stellarExpert.balances(network, address));
      return send(200, await stellarExpert.account(network, address));
    } catch (error) {
      if (error instanceof ApiError) return send(error.status, { error: error.code });
      return send(500, { error: "internal_error" });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createApp().listen(Number(process.env.PORT ?? 3000), "127.0.0.1", () => {
    console.log("Pony Pay API listening on loopback");
  });
}
