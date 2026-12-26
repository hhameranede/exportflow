function getStub(namespace, tenantId, taskId) {
  if (!namespace || typeof namespace.idFromName !== "function" || typeof namespace.get !== "function") throw new Error("Crawl coordinator binding is unavailable.");
  const stub = namespace.get(namespace.idFromName(tenantId + ":" + taskId));
  if (!stub || typeof stub.fetch !== "function") throw new Error("Crawl coordinator stub is invalid.");
  return stub;
}
async function call(stub, path, payload) {
  const response = await stub.fetch(new Request("https://crawl-coordinator.internal" + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  }));
  let result;
  try { result = await response.json(); } catch { throw new Error("Crawl coordinator returned invalid JSON."); }
  if (!response.ok) {
    const error = new Error(typeof result?.message === "string" ? result.message : "Crawl coordinator request failed.");
    error.code = typeof result?.error === "string" ? result.error : "CRAWL_COORDINATOR_FAILED";
    error.httpStatus = response.status;
    throw error;
  }
  return result;
}
export function startCrawlCoordinator(namespace, { taskId, tenantId, input } = {}) {
  return call(getStub(namespace, tenantId, taskId), "/start", { taskId, tenantId, input });
}
export function getCrawlCoordinatorStatus(namespace, { taskId, tenantId } = {}) {
  return call(getStub(namespace, tenantId, taskId), "/status", { taskId, tenantId });
}
export function getCrawlCoordinatorPages(namespace, { taskId, tenantId, cursor, limit = 10 } = {}) {
  return call(getStub(namespace, tenantId, taskId), "/pages", { taskId, tenantId, cursor, limit });
}

function getResearchStub(namespace, tenantId, taskId) {
  if (!namespace || typeof namespace.idFromName !== "function" || typeof namespace.get !== "function") throw new Error("Research coordinator binding is unavailable.");
  const stub = namespace.get(namespace.idFromName(tenantId + ":" + taskId));
  if (!stub || typeof stub.fetch !== "function") throw new Error("Research coordinator stub is invalid.");
  return stub;
}
async function callResearch(stub, path, payload) {
  const response = await stub.fetch(new Request("https://research-coordinator.internal" + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
  }));
  let result;
  try { result = await response.json(); } catch { throw new Error("Research coordinator returned invalid JSON."); }
  if (!response.ok) {
    const error = new Error(typeof result?.message === "string" ? result.message : "Research coordinator request failed.");
    error.code = typeof result?.error === "string" ? result.error : "RESEARCH_COORDINATOR_FAILED";
    error.httpStatus = response.status;
    throw error;
  }
  return result;
}
export async function startResearchCoordinator(namespace, { taskId, tenantId, identity, input } = {}) {
  const stub = getResearchStub(namespace, tenantId, taskId);
  if (!input || !Array.isArray(input.urls) || input.urls.length < 1) {
    throw new Error("Research coordinator requires caller-supplied source URLs.");
  }
  const urls = input.urls;
  const definition = { ...input };
  delete definition.urls;

  // Keep each DO RPC comfortably below the 64 KiB request envelope. The
  // source index is deterministic, so a retry after a partial upload is safe.
  const started = await callResearch(stub, "/start", {
    taskId, tenantId, identity, input: definition, sourceCount: urls.length,
  });
  const chunkSize = 16;
  for (let offset = 0; offset < urls.length; offset += chunkSize) {
    await callResearch(stub, "/sources", {
      taskId, tenantId, offset, urls: urls.slice(offset, offset + chunkSize),
    });
  }
  return { ...started, sourcesReceived: urls.length };
}
export function getResearchCoordinatorStatus(namespace, { taskId, tenantId } = {}) {
  return callResearch(getResearchStub(namespace, tenantId, taskId), "/status", { taskId, tenantId });
}

export function getResearchCoordinatorResults(namespace, { taskId, tenantId, cursor, limit = 10 } = {}) {
  return callResearch(getResearchStub(namespace, tenantId, taskId), "/results", {
    taskId, tenantId, cursor, limit,
  });
}


function getMapStub(namespace, tenantId, taskId) {
  if (!namespace || typeof namespace.idFromName !== "function" || typeof namespace.get !== "function") throw new Error("Map coordinator binding is unavailable.");
  const stub = namespace.get(namespace.idFromName(tenantId + ":" + taskId));
  if (!stub || typeof stub.fetch !== "function") throw new Error("Map coordinator stub is invalid.");
  return stub;
}
async function callMap(stub, path, payload) {
  const response = await stub.fetch(new Request("https://map-coordinator.internal" + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
  }));
  let result;
  try { result = await response.json(); } catch { throw new Error("Map coordinator returned invalid JSON."); }
  if (!response.ok) {
    const error = new Error(typeof result?.message === "string" ? result.message : "Map coordinator request failed.");
    error.code = typeof result?.error === "string" ? result.error : "MAP_COORDINATOR_FAILED";
    error.httpStatus = response.status;
    throw error;
  }
  return result;
}
export function startMapCoordinator(namespace, { taskId, tenantId, input } = {}) {
  return callMap(getMapStub(namespace, tenantId, taskId), "/start", { taskId, tenantId, input });
}
export function getMapCoordinatorStatus(namespace, { taskId, tenantId } = {}) {
  return callMap(getMapStub(namespace, tenantId, taskId), "/status", { taskId, tenantId });
}
export function getMapCoordinatorUrls(namespace, { taskId, tenantId, cursor, limit = 10 } = {}) {
  return callMap(getMapStub(namespace, tenantId, taskId), "/urls", { taskId, tenantId, cursor, limit });
}
