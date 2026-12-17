import { executeWebTask } from "../../src/core/tasks.js";
import { getAdapterCatalog } from "../../src/core/adapters.js";
import { createExportFlowPreviewWorker } from "../../src/mcp/preview-worker.js";

const overCapSearchAdapter = {
  id: "web.search.v1",
  async execute(input, options = {}) {
    const results = Array.from({ length: 11 }, (_, index) => ({
      url: "https://example.com/pr388-mcp-result-" + (index + 1),
      title: "Deterministic MCP Acceptance result " + (index + 1),
      snippet: "Synthetic grounded Search result for the PR #388 remote acceptance test.",
      rank: index + 1,
    }));
    options.onUsageReceipt?.({
      schemaVersion: 1,
      transport: "websocket",
      requestCount: 1,
      outcome: "response",
      responseBodyBytesRead: 256,
      bytesSource: "websocket_message_utf8",
      elapsedMs: 12,
      elapsedBasis: "io_inclusive_wall_elapsed_not_cpu",
      errorCode: null,
      httpStatus: 200,
      groundedResultCount: results.length,
      searchQueryCount: 1,
      searchQueryCountKnown: true,
    });
    return {
      status: "succeeded",
      data: {
        query: input.query,
        source: "web",
        engine: "exportflow-search-acceptance",
        answer: "Deterministic grounded Search acceptance answer.",
        searchQueries: [input.query],
        resultCount: results.length,
        results,
        cacheStatus: null,
      },
      sources: results.map((result) => ({
        url: result.url,
        title: result.title,
        evidence: [{ type: "web_search_result", query: input.query, rank: result.rank }],
      })),
      warnings: [],
    };
  },
};

const injectedExecuteWebTask = (input, options = {}) =>
  executeWebTask(input, { ...options, searchAdapter: overCapSearchAdapter });

export default createExportFlowPreviewWorker({
  executeWebTask: injectedExecuteWebTask,
  getAdapterCatalog,
  tenantBurstLimit: 100,
  tenantBurstWindowMs: 60_000,
});
