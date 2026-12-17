import { ApiError } from "./stellar-expert.js";

export const metadataRoute = "/api/v1/private/metadata";
const maxBytes = 1024;

async function getBody(request) {
  if (request.headers["content-type"] !== "application/json") throw new ApiError(415, "json_content_required");
  if (Number(request.headers["content-length"]) > maxBytes) throw new ApiError(413, "private_metadata_body_too_large");
  let length = 0;
  const chunks = [];
  // Keep the connection open long enough to report 413.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > maxBytes) throw new ApiError(413, "private_metadata_body_too_large");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new ApiError(400, "invalid_private_metadata");
  }
}

export async function handlePrivateMetadata(request, send, getSession, store) {
  const writing = request.method === "PUT";
  if (!writing && request.method !== "GET") return send(405, { error: "method_not_allowed" }, { allow: "GET, PUT" });
  if (!getSession || !store) return send(503, { error: "private_metadata_unavailable" });
  const { principal, status, error } = await getSession(request, { requireOrigin: writing });
  if (!principal) return send(status, { error });

  try {
    const metadata = writing
      ? await store.replace(principal, await getBody(request))
      : await store.get(principal);
    return send(200, { metadata });
  } catch (failure) {
    if (failure instanceof ApiError) {
      return send(failure.status, { error: failure.code }, failure.status === 413 ? { connection: "close" } : {});
    }
    return send(500, { error: "internal_error" });
  }
}
