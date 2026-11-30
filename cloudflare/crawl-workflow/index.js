import { WorkflowEntrypoint } from "cloudflare:workers";
import { runResumableCrawlWorkflow } from "../../src/core/resumable-crawl.js";

export class ExportFlowCrawlWorkflow extends WorkflowEntrypoint {
  async run(event, step) {
    const payload = event?.payload || {};
    return runResumableCrawlWorkflow({
      db: this.env?.EXPORTFLOW_AUTH_DB,
      tenantId: payload.tenantId,
      taskId: payload.taskId,
      input: payload.input,
      step,
    });
  }
}

export default {
  async fetch() {
    return new Response("ExportFlow Crawl Workflow", {
      status: 404,
      headers: { "cache-control": "no-store" },
    });
  },
};
