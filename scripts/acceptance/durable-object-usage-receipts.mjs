import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { aggregateCrawlCoordinatorPeriodicGroups, hasCompleteCrawlTaskPeriodicMetrics } from "./durable-object-usage-aggregate.mjs";

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || "";
const API_TOKEN = process.env.CLOUDFLARE_API_TOKEN || "";
const STARTED_AT = process.env.CRAWL_ACCEPTANCE_STARTED_AT || "";
const SCRIPT_NAME = "exportflow-task-platform-acceptance-20261124";
const CLASS_NAME = "CrawlCoordinator";
const ACCEPTANCE_D1_DATABASE_ID = "1f94eee0-219e-4a41-86ce-49c29067ef06";
const OUTPUT = join(process.env.RUNNER_TEMP || process.cwd(), "exportflow-durable-object-crawl-usage.json");
const MAX_ATTEMPTS = 81; // 20 minutes within the Acceptance job's 35-minute budget.
const RETRY_DELAY_MS = 15_000;

function validIso(value, label) {
  const date = new Date(value);
  assert.ok(Number.isFinite(date.getTime()), label + " must be a valid ISO timestamp.");
  return date.toISOString();
}

async function readJson(url, init, label) {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(15_000),
  });
  let body;
  try {
    body = await response.json();
  } catch {
    throw new Error(label + " returned non-JSON HTTP " + response.status + ".");
  }
  if (!response.ok || body?.success === false) {
    const messages = Array.isArray(body?.errors)
      ? body.errors.map((item) => String(item?.message || "Cloudflare API error").slice(0, 240))
      : [];
    throw new Error(label + " failed with HTTP " + response.status + ": " + messages.join("; "));
  }
  return body;
}

async function listExpectedCrawlTaskIds() {
  const runId = process.env.GITHUB_RUN_ID || "";
  assert.ok(/^\d+$/.test(runId), "GITHUB_RUN_ID is required to identify run-scoped Crawl Tasks.");
  const tenantId = "qa_task_crawl_" + runId;
  const url = "https://api.cloudflare.com/client/v4/accounts/" + ACCOUNT_ID +
    "/d1/database/" + ACCEPTANCE_D1_DATABASE_ID + "/query";
  const body = await readJson(url, {
    method: "POST",
    headers: {
      authorization: "Bearer " + API_TOKEN,
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      sql: "SELECT task_id FROM tasks WHERE tenant_id = ? AND operation = 'crawl' ORDER BY created_at",
      params: [tenantId],
    }),
  }, "Cloudflare run-scoped Crawl Task inventory");
  const rows = body.result?.[0]?.results;
  assert.ok(Array.isArray(rows), "Cloudflare D1 did not return the run-scoped Crawl Task inventory.");
  const taskIds = rows.map(row => row?.task_id).filter(value => typeof value === "string");
  assert.equal(taskIds.length, 2,
    "REST + MCP Crawl Acceptance must create exactly two run-scoped Crawl Tasks before resource collection.");
  return taskIds;
}

async function listCrawlNamespace() {
  const url = "https://api.cloudflare.com/client/v4/accounts/" + ACCOUNT_ID +
    "/workers/durable_objects/namespaces?per_page=1000";
  const body = await readJson(url, {
    headers: {
      authorization: "Bearer " + API_TOKEN,
      accept: "application/json",
    },
  }, "Cloudflare Durable Object namespace inventory");
  const matches = (body.result || []).filter((item) =>
    item?.script === SCRIPT_NAME && item?.class === CLASS_NAME && item?.use_sqlite === true
  );
  assert.equal(matches.length, 1,
    "Expected exactly one SQLite CrawlCoordinator namespace for the isolated Acceptance Platform.");
  return matches[0];
}

function graphQuery(namespaceId, startedAt, endedAt) {
  const filter = "{namespaceId:\"" + namespaceId + "\",datetime_geq:\"" +
    startedAt + "\",datetime_leq:\"" + endedAt + "\"}";
  return `query {
    viewer { accounts(filter:{accountTag:"${ACCOUNT_ID}"}) {
      periodic: durableObjectsPeriodicGroups(filter:${filter},limit:1000) {
        dimensions { datetime namespaceId name objectId }
        sum { rowsRead rowsWritten cpuTime duration subrequests storageDeletes storageReadUnits storageWriteUnits activeTime }
      }
      invocations: durableObjectsInvocationsAdaptiveGroups(filter:${filter},limit:1000) {
        dimensions { datetime namespaceId scriptName status type }
        sum { requests errors responseBodySize wallTime }
      }
      subrequests: durableObjectsSubrequestsAdaptiveGroups(filter:${filter},limit:1000) {
        dimensions { datetime namespaceId scriptName }
        sum { requestBodySizeUncached }
      }
      storage: durableObjectsStorageGroups(
        filter:{namespaceIds_has:"${namespaceId}",datetime_geq:"${startedAt}",datetime_leq:"${endedAt}"},
        limit:1000
      ) {
        dimensions { datetime namespaceIds }
        max { storedBytes }
      }
    }}
  }`;
}

async function fetchAnalytics(query) {
  const body = await readJson("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: {
      authorization: "Bearer " + API_TOKEN,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({ query }),
  }, "Cloudflare Durable Object Analytics");
  if (Array.isArray(body.errors) && body.errors.length) {
    throw new Error("Cloudflare GraphQL Analytics returned: " +
      body.errors.map((item) => String(item?.message || "GraphQL error").slice(0, 240)).join("; "));
  }
  const account = body?.data?.viewer?.accounts?.[0];
  assert.ok(account, "Cloudflare GraphQL did not return the requested account.");
  return {
    periodic: account.periodic || [],
    invocations: account.invocations || [],
    subrequests: account.subrequests || [],
    storage: account.storage || [],
  };
}

function sumField(groups, key) {
  if (!Array.isArray(groups) || groups.length === 0) return null;
  let total = 0;
  for (const group of groups) {
    const raw = group?.sum?.[key];
    if (raw === null || raw === undefined || raw === "") return null;
    const value = Number(raw);
    if (!Number.isFinite(value)) return null;
    total += value;
  }
  return total;
}

function maxField(groups, key) {
  if (!Array.isArray(groups) || groups.length === 0) return null;
  let maximum = -Infinity;
  for (const group of groups) {
    const raw = group?.max?.[key];
    if (raw === null || raw === undefined || raw === "") return null;
    const value = Number(raw);
    if (!Number.isFinite(value)) return null;
    maximum = Math.max(maximum, value);
  }
  return maximum;
}

async function main() {
  assert.ok(ACCOUNT_ID && /^[a-f0-9]{32}$/i.test(ACCOUNT_ID), "CLOUDFLARE_ACCOUNT_ID is required.");
  assert.ok(API_TOKEN, "CLOUDFLARE_API_TOKEN is required for real Cloudflare resource receipts.");
  const startedAt = validIso(STARTED_AT, "CRAWL_ACCEPTANCE_STARTED_AT");
  const [namespace, expectedTaskIds] = await Promise.all([
    listCrawlNamespace(),
    listExpectedCrawlTaskIds(),
  ]);

  let analytics = null;
  let endedAt = new Date().toISOString();
  let lastError = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    endedAt = new Date().toISOString();
    try {
      analytics = await fetchAnalytics(graphQuery(namespace.id, startedAt, endedAt));
      const requests = sumField(analytics.invocations, "requests");
      const rowsWritten = sumField(analytics.periodic, "rowsWritten");
      const candidateUsage = aggregateCrawlCoordinatorPeriodicGroups(analytics.periodic, tenantId);
      const completeTaskCoverage = hasCompleteCrawlTaskPeriodicMetrics(candidateUsage, expectedTaskIds);
      if (analytics.periodic.length > 0 && analytics.invocations.length > 0 &&
          requests > 0 && rowsWritten > 0 && completeTaskCoverage) {
        break;
      }
      const observedIds = new Set(candidateUsage.perObject.map(item => item.taskId).filter(Boolean));
      const missingIds = expectedTaskIds.filter(taskId => !observedIds.has(taskId));
      lastError = new Error(
        "Cloudflare Analytics has not ingested complete per-Task CrawlCoordinator metrics yet; " +
        missingIds.length + " of " + expectedTaskIds.length + " expected Task IDs remain unseen.",
      );
    } catch (error) {
      lastError = error;
      const message = String(error?.message || error);
      if (/HTTP (?:400|401|403)|GraphQL Analytics returned/.test(message)) throw error;
    }
    if ((attempt + 1) % 4 === 0) {
      console.log("Waiting for Durable Object Analytics ingestion: attempt " +
        (attempt + 1) + "/" + MAX_ATTEMPTS + "; elapsed seconds=" +
        Math.round((Date.now() - Date.parse(startedAt)) / 1000) + ".");
    }
    if (attempt + 1 < MAX_ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    }
  }

  const observed = analytics || { periodic: [], invocations: [], subrequests: [], storage: [] };
  const requests = sumField(observed.invocations, "requests");
  const rowsWritten = sumField(observed.periodic, "rowsWritten");
  const hasUsageReceipts = observed.periodic.length > 0 &&
    observed.invocations.length > 0 && requests > 0 && rowsWritten > 0;
  const perObjectUsage = aggregateCrawlCoordinatorPeriodicGroups(observed.periodic, tenantId);
  const perTaskCoverageComplete = hasCompleteCrawlTaskPeriodicMetrics(perObjectUsage, expectedTaskIds);
  const observedTaskIds = new Set(perObjectUsage.perObject.map(item => item.taskId).filter(Boolean));
  const missingTaskIds = expectedTaskIds.filter(taskId => !observedTaskIds.has(taskId));
  if (!hasUsageReceipts || !perTaskCoverageComplete) {
    const diagnostic = {
      status: hasUsageReceipts ? "incomplete" : "unavailable",
      expectedCrawlTaskCount: expectedTaskIds.length,
      observedCrawlTaskCount: perObjectUsage.perObject.filter(item => item.taskId).length,
      missingCrawlTaskIds: missingTaskIds,
      evidenceType: "cloudflare-account-analytics-real-durable-object-namespace",
      scriptName: SCRIPT_NAME,
      className: CLASS_NAME,
      namespaceId: namespace.id,
      namespaceName: namespace.name,
      startedAt,
      endedAt,
      pollWindowMinutes: (MAX_ATTEMPTS - 1) * RETRY_DELAY_MS / 60_000,
      groups: {
        periodic: observed.periodic.length,
        invocations: observed.invocations.length,
        subrequests: observed.subrequests.length,
        storage: observed.storage.length,
      },
      totals: {
        durableObjectRequests: requests,
        sqliteRowsWritten: rowsWritten,
      },
      observations: {
        invocationMetricsAreNamespaceAggregates: true,
        storageCapacityMetricsAreNamespaceAggregates: true,
        periodicMetricsArePerObject: observed.periodic.length > 0,
        periodicStorageCountersArePerObject: observed.periodic.length > 0,
        perTaskPeriodicMetricsAvailable: perObjectUsage.perTaskPeriodicMetricsAvailable,
        perTaskPeriodicMetricsCompleteForExpectedTasks: perTaskCoverageComplete,
        perTaskDurableObjectRequestCountAvailable: false,
        analyticsIngestionConfirmed: observed.periodic.length > 0 && observed.invocations.length > 0,
      },
      lastError: String(lastError?.message || "Cloudflare returned no analytics rows").slice(0, 500),
    };
    writeFileSync(OUTPUT, JSON.stringify(diagnostic, null, 2) + "\n", {
      encoding: "utf8",
      mode: 0o600,
    });
    console.error("Durable Object Analytics receipt unavailable after the full poll window; diagnostic artifact saved: " + OUTPUT);
    throw new Error(
      "Cloudflare did not provide complete CrawlCoordinator per-Task usage receipts after " +
      diagnostic.pollWindowMinutes + " minutes: " + diagnostic.lastError +
      (missingTaskIds.length ? "; missing Task IDs=" + missingTaskIds.join(",") : ""),
    );
  }
  analytics = observed;
  const cpuTimeMicroseconds = sumField(analytics.periodic, "cpuTime");
  const activeTimeMicroseconds = sumField(analytics.periodic, "activeTime");

  const report = {
    evidenceType: "cloudflare-account-analytics-real-durable-object-namespace",
    scope: "isolated Acceptance; periodic resources are grouped per Durable Object, while invocation request totals remain namespace-scoped",
    scriptName: SCRIPT_NAME,
    className: CLASS_NAME,
    namespaceId: namespace.id,
    namespaceName: namespace.name,
    startedAt,
    endedAt,
    groups: {
      periodic: analytics.periodic.length,
      perObject: perObjectUsage.perObject.length,
      invocations: analytics.invocations.length,
      subrequests: analytics.subrequests.length,
      storage: analytics.storage.length,
    },
    totals: {
      durableObjectRequests: requests,
      invocationErrors: sumField(analytics.invocations, "errors"),
      invocationResponseBodyBytes: sumField(analytics.invocations, "responseBodySize"),
      invocationWallTimeMs: sumField(analytics.invocations, "wallTime"),
      sqliteRowsRead: sumField(analytics.periodic, "rowsRead"),
      sqliteRowsWritten: rowsWritten,
      sqliteStorageReadUnits: sumField(analytics.periodic, "storageReadUnits"),
      sqliteStorageWriteUnits: sumField(analytics.periodic, "storageWriteUnits"),
      sqliteStorageDeletes: sumField(analytics.periodic, "storageDeletes"),
      activeTimeMicroseconds,
      activeTimeMs: activeTimeMicroseconds === null ? null : activeTimeMicroseconds / 1_000,
      cpuTimeMicroseconds,
      cpuTimeMs: cpuTimeMicroseconds === null ? null : cpuTimeMicroseconds / 1_000,
      durationGBSeconds: sumField(analytics.periodic, "duration"),
      durableObjectSubrequests: sumField(analytics.periodic, "subrequests"),
      uncachedSubrequestRequestBodyBytes: sumField(analytics.subrequests, "requestBodySizeUncached"),
      maxStoredBytes: maxField(analytics.storage, "storedBytes"),
    },
    perObjectMetrics: perObjectUsage.perObject,
    observations: {
      invocationMetricsAreNamespaceAggregates: true,
      storageCapacityMetricsAreNamespaceAggregates: true,
      periodicMetricsArePerObject: true,
      periodicStorageCountersArePerObject: true,
      perTaskPeriodicMetricsAvailable: perObjectUsage.perTaskPeriodicMetricsAvailable,
      perTaskPeriodicMetricsCompleteForExpectedTasks: perTaskCoverageComplete,
      expectedCrawlTaskCount: expectedTaskIds.length,
      perTaskAttributionBasis: "CrawlCoordinator names use tenantId:taskId; Task UUID suffixes, one-to-one object IDs, and the complete REST+MCP Acceptance Task inventory are validated.",
      perTaskDurableObjectRequestCountAvailable: false,
      concurrentCrawlAcceptanceRunsSerializedByWorkflowConcurrency: true,
    },
  };

  writeFileSync(OUTPUT, JSON.stringify(report, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  console.log("Cloudflare Durable Object resource receipts: " + JSON.stringify({
    namespaceId: report.namespaceId,
    ...report.totals,
    output: OUTPUT,
  }));
}

await main();
