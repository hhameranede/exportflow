export async function ensureCrawlWorkflow(binding, { taskId, tenantId, input } = {}) {
  if (!binding || typeof binding.create !== "function" || typeof binding.get !== "function") {
    throw Object.assign(new Error("The Crawl Workflow binding is unavailable."), { code: "CRAWL_WORKFLOW_UNAVAILABLE" });
  }
  if (typeof taskId !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(taskId) ||
      typeof tenantId !== "string" || !tenantId ||
      !input || input.operation !== "crawl") {
    throw Object.assign(new Error("The Crawl Workflow payload is invalid."), { code: "INVALID_TASK" });
  }

  const workflowInput = {
    operation: "crawl",
    url: input.url,
    ...(Number.isInteger(input.maxPages) ? { maxPages: input.maxPages } : {}),
    ...(Number.isInteger(input.maxDepth) ? { maxDepth: input.maxDepth } : {}),
    ...(typeof input.cacheMode === "string" ? { cacheMode: input.cacheMode } : {}),
  };

  try {
    const instance = await binding.create({
      id: taskId,
      params: { taskId, tenantId, input: workflowInput },
      retention: { successRetention: "1 day", errorRetention: "1 day" },
    });
    return { created: true, id: instance.id };
  } catch {
    // An idempotent REST/MCP retry may race an already-created Workflow instance.
    let existing;
    try {
      existing = await binding.get(taskId);
    } catch {
      throw Object.assign(new Error("The Crawl Workflow could not be created or recovered."), { code: "CRAWL_WORKFLOW_START_FAILED" });
    }
    if (!existing || typeof existing.status !== "function") {
      throw Object.assign(new Error("The Crawl Workflow instance could not be recovered."), { code: "CRAWL_WORKFLOW_START_FAILED" });
    }
    let status;
    try {
      status = await existing.status();
    } catch {
      throw Object.assign(new Error("The Crawl Workflow status could not be verified."), { code: "CRAWL_WORKFLOW_START_FAILED" });
    }
    if (["errored", "terminated"].includes(status?.status)) {
      if (typeof existing.restart !== "function") {
        throw Object.assign(new Error("The existing Crawl Workflow cannot be restarted by this runtime."), { code: "CRAWL_WORKFLOW_TERMINAL" });
      }
      try {
        await existing.restart();
      } catch {
        throw Object.assign(new Error("The existing Crawl Workflow could not be restarted from its durable D1 checkpoint."), { code: "CRAWL_WORKFLOW_RESTART_FAILED" });
      }
      return { created: false, id: taskId, status: "restarted" };
    }
    return { created: false, id: taskId, status: status?.status || "unknown" };
  }
}
