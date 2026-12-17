import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import {
  createWebsiteMonitor,
  listWebsiteMonitors,
  updateWebsiteMonitor,
  deleteWebsiteMonitor,
  getWebsiteMonitorHistory,
  handleWebsiteMonitoringRequest,
} from "../src/core/website-monitoring-control-plane.js";

function fixture() {
  const f = createDurableTaskD1({
    customerTenantMigrations: true,
    planCode: "free",
    tenantIds: ["tenant_alpha", "tenant_beta"],
  });
  f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0005_website_monitoring.sql", import.meta.url), "utf8"));
  return f;
}

const identity = (tenantId = "tenant_alpha") => ({ tenantId, planCode: "free", scopes: ["monitors:read", "monitors:write"] });

test("tenant-scoped Monitoring CRUD applies approved Free limits and pause/resume", async () => {
  const f = fixture();
  try {
    const created = await createWebsiteMonitor({
      db: f.db, identity: identity(), input: { url: "https://example.com/" },
      now: () => "2026-12-17T12:00:00.000Z", id: () => "monitor_alpha_001",
    });
    assert.equal(created.monitor.intervalSeconds, 3600);
    assert.equal(created.admission.projectedMonthlyChecks, 720);

    const listed = await listWebsiteMonitors({ db: f.db, identity: identity() });
    assert.equal(listed.monitors.length, 1);
    assert.equal(listed.monitors[0].id, "monitor_alpha_001");

    await assert.rejects(
      createWebsiteMonitor({ db: f.db, identity: identity(), input: { url: "https://example.org/" }, id: () => "monitor_alpha_002" }),
      error => error.code === "MONITOR_PLAN_LIMIT" && error.httpStatus === 429,
    );

    await updateWebsiteMonitor({
      db: f.db, identity: identity(), monitorId: "monitor_alpha_001",
      input: { enabled: false },
    });
    const second = await createWebsiteMonitor({
      db: f.db, identity: identity(), input: { url: "https://example.org/" },
      id: () => "monitor_alpha_002",
    });
    assert.equal(second.monitor.intervalSeconds, 3600);

    await assert.rejects(
      updateWebsiteMonitor({
        db: f.db, identity: identity(), monitorId: "monitor_alpha_001",
        input: { enabled: true },
      }),
      error => error.code === "MONITOR_PLAN_LIMIT" && error.httpStatus === 429,
    );
  } finally {
    f.close();
  }
});

test("tenant boundaries hide other tenants' monitor identifiers", async () => {
  const f = fixture();
  try {
    await createWebsiteMonitor({
      db: f.db, identity: identity(), input: { url: "https://example.com/", intervalSeconds: 3600 },
      id: () => "monitor_alpha_001",
    });
    await assert.rejects(
      getWebsiteMonitorHistory({ db: f.db, identity: identity("tenant_beta"), monitorId: "monitor_alpha_001" }),
      error => error.code === "MONITOR_NOT_FOUND" && error.httpStatus === 404,
    );
    await assert.rejects(
      deleteWebsiteMonitor({ db: f.db, identity: identity("tenant_beta"), monitorId: "monitor_alpha_001" }),
      error => error.code === "MONITOR_NOT_FOUND" && error.httpStatus === 404,
    );
  } finally {
    f.close();
  }
});

test("REST handler requests dedicated scopes and returns bounded tenant results", async () => {
  const f = fixture();
  try {
    const required = [];
    const handler = (request, env) => handleWebsiteMonitoringRequest(request, env, {
      authenticate: async (_request, _env, options) => {
        required.push(options.requiredScope);
        return { ok: true, identity: identity() };
      },
      now: () => "2026-12-17T12:00:00.000Z",
    });
    const create = await handler(new Request("https://exportflow.me/api/v1/monitors", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://example.com/" }),
    }), { EXPORTFLOW_AUTH_DB: f.db, WEBSITE_MONITORING_ENABLED: "true" });
    assert.equal(create.status, 201);
    const list = await handler(new Request("https://exportflow.me/api/v1/monitors"), { EXPORTFLOW_AUTH_DB: f.db, WEBSITE_MONITORING_ENABLED: "true" });
    assert.equal(list.status, 200);
    assert.deepEqual(required, ["monitors:write", "monitors:read"]);
  } finally {
    f.close();
  }
});

test("REST Monitoring routes stay hidden until the feature flag is enabled", async () => {
  const response = await handleWebsiteMonitoringRequest(
    new Request("https://exportflow.me/api/v1/monitors"),
    { WEBSITE_MONITORING_ENABLED: "false" },
    { authenticate: async () => { throw new Error("must not authenticate a disabled route"); } },
  );
  assert.equal(response.status, 404);
});
