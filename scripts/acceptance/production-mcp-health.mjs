const EXPECTED_TOOLS = [
  "exportflow_capabilities",
  "web_credit_quote",
  "web_task_status",
  "web_crawl_pages",
  "web_fetch",
  "web_map",
  "web_map_urls",
  "web_crawl",
  "web_extract",
  "web_research",
  "web_monitor",
  "web_screenshot",
];

function diagnostic(label, response, body) {
  const contentType = response.headers.get("content-type") || "(missing)";
  const prefix = body.slice(0, 240).replace(/[\\r\\n\\t]+/g, " ");
  return label + " returned HTTP " + response.status +
    " (content-type: " + contentType + "; body prefix: " + JSON.stringify(prefix) + ")";
}

function parseJsonBody(body, label, response) {
  try {
    return JSON.parse(body);
  } catch {
    throw new Error(diagnostic(label + " returned non-JSON", response, body));
  }
}

export async function fetchHealthJson(url, {
  fetchImpl = fetch,
  attempts = 6,
  timeoutMs = 15000,
  delayMs = 500,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const body = await response.text();
      const contentType = response.headers.get("content-type") || "";
      const retryableStatus = [408, 421, 425, 429].includes(response.status) || response.status >= 500;
      if (!response.ok) {
        const error = new Error(diagnostic("Health endpoint", response, body));
        if (!retryableStatus) throw error;
        lastError = error;
      } else if (!contentType.toLowerCase().includes("application/json")) {
        lastError = new Error(diagnostic("Health endpoint returned unexpected content type", response, body));
      } else {
        const payload = parseJsonBody(body, "Health endpoint", response);
        if (payload.status === "ok") return payload;
        lastError = new Error("Health endpoint JSON did not report status=ok: " + JSON.stringify(payload).slice(0, 240));
      }
    } catch (error) {
      lastError = error;
      if (error?.message?.includes("Health endpoint returned HTTP ") &&
          !/HTTP (408|421|425|429|5\\d\\d)\\b/.test(error.message)) {
        throw error;
      }
    }
    if (attempt < attempts) await sleep(Math.min(delayMs * (2 ** (attempt - 1)), 4000));
  }
  throw new Error("MCP health did not become ready after " + attempts + " attempts. Last response: " +
    String(lastError?.message || lastError || "unknown error"));
}

function parseEventStream(body, requestId) {
  for (const event of body.split(/\\r?\\n\\r?\\n/)) {
    const data = event.split(/\\r?\\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\\n");
    if (!data || data === "[DONE]") continue;
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      continue;
    }
    if (message.id === requestId || message.id === String(requestId)) return message;
  }
  throw new Error("MCP SSE response did not contain a JSON-RPC message for request id " + requestId +
    "; body prefix: " + JSON.stringify(body.slice(0, 240)));
}

async function postJsonRpc(url, request, {
  fetchImpl,
  sessionId,
} = {}) {
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2025-11-25",
  };
  if (sessionId) headers["mcp-session-id"] = sessionId;
  const response = await fetchImpl(url, {
    method: "POST",
    headers,
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(20000),
  });
  const body = await response.text();
  if (!response.ok) throw new Error(diagnostic("MCP " + request.method, response, body));
  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  let message;
  if (contentType.includes("text/event-stream")) {
    message = parseEventStream(body, request.id);
  } else if (contentType.includes("application/json")) {
    message = parseJsonBody(body, "MCP " + request.method, response);
  } else {
    throw new Error(diagnostic("MCP " + request.method + " returned unexpected content type", response, body));
  }
  if (message.error) {
    throw new Error("MCP " + request.method + " returned JSON-RPC error: " + JSON.stringify(message.error).slice(0, 400));
  }
  return { message, sessionId: response.headers.get("mcp-session-id") || sessionId || null };
}

async function postInitializedNotification(url, {
  fetchImpl,
  sessionId,
} = {}) {
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2025-11-25",
  };
  if (sessionId) headers["mcp-session-id"] = sessionId;
  const response = await fetchImpl(url, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    signal: AbortSignal.timeout(20000),
  });
  if (response.status !== 202) {
    const body = await response.text();
    throw new Error(diagnostic("MCP notifications/initialized", response, body));
  }
}

export async function verifyMcpProduction({
  healthUrl = "https://mcp.exportflow.me/health",
  rpcUrl = "https://mcp.exportflow.me/mcp",
  fetchImpl = fetch,
  healthOptions = {},
} = {}) {
  const health = await fetchHealthJson(healthUrl, { fetchImpl, ...healthOptions });
  const initialized = await postJsonRpc(rpcUrl, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "exportflow-production-release", version: "1.0.0" },
    },
  }, { fetchImpl });
  if (initialized.message.result?.serverInfo?.name !== "ExportFlow") {
    throw new Error("Unexpected MCP initialize response: " + JSON.stringify(initialized.message).slice(0, 400));
  }
  await postInitializedNotification(rpcUrl, {
    fetchImpl,
    sessionId: initialized.sessionId,
  });
  const listed = await postJsonRpc(rpcUrl, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
    params: {},
  }, { fetchImpl, sessionId: initialized.sessionId });
  const names = listed.message.result?.tools?.map((tool) => tool.name) || [];
  const missing = EXPECTED_TOOLS.filter((name) => !names.includes(name));
  if (missing.length) throw new Error("MCP tools/list is missing: " + missing.join(", "));
  return { health, tools: names, sessionIdUsed: Boolean(initialized.sessionId) };
}

export { EXPECTED_TOOLS };
