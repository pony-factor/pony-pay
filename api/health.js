export default function health(request, response) {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Content-Type", "application/json; charset=utf-8");

  if (request.method !== "GET" && request.method !== "HEAD") {
    response.setHeader("Allow", "GET, HEAD");
    response.statusCode = 405;
    response.end('{"error":"method_not_allowed"}');
    return;
  }

  response.statusCode = 200;
  response.end(request.method === "HEAD" ? undefined : '{"status":"ok"}');
}
