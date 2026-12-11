const RESERVED_PRODUCTION_WORKER_NAMES = new Set([
  "exportflow-platform",
  "exportflow-mcp-preview",
]);

/**
 * Returns the normalized origin only for an explicitly permitted Preview host.
 * Production hostnames and the known Production workers.dev aliases are never Preview origins.
 */
export function getFreemiusPreviewOrigin(value) {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  try {
    const parsed = new URL(value.trim());
    const hostname = parsed.hostname.toLowerCase();
    const isLocalHost = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
    const isProductionDomain = hostname === "exportflow.me" || hostname.endsWith(".exportflow.me");
    const isReservedProductionWorker = RESERVED_PRODUCTION_WORKER_NAMES.has(hostname.split(".")[0]);
    const isAllowedHost = hostname.endsWith(".workers.dev") || hostname === "exportflow.test" || isLocalHost;
    const isAllowedProtocol = parsed.protocol === "https:" || (parsed.protocol === "http:" && isLocalHost);
    if (isProductionDomain || isReservedProductionWorker || !isAllowedHost || !isAllowedProtocol ||
        parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}
