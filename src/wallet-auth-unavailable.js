// This adapter has no authority, credentials, stores, or environment switches.
const actions = new Set(["challenge", "finish", "session", "logout"]);

export function unavailableWalletAuth(action, method, send) {
  if (action === "status") {
    return method === "GET" || method === "HEAD"
      ? send(200, { available: false })
      : send(405, { error: "method_not_allowed" }, { allow: "GET, HEAD" });
  }
  if (!actions.has(action)) return send(404, { error: "route_not_found" });
  return method === "POST"
    ? send(503, { error: "wallet_auth_unavailable" })
    : send(405, { error: "method_not_allowed" }, { allow: "POST" });
}

export function createUnavailableVercelAuth(action) {
  return (request, response) => unavailableWalletAuth(action, request.method, (status, payload, headers = {}) => {
    response.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers
    });
    response.end(request.method === "HEAD" ? undefined : JSON.stringify(payload));
  });
}
