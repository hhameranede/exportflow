
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createTenantAdminService } from "../src/core/tenant-admin.js";
import { reservePlanRequest } from "../src/core/plan-quota.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function makeD1({ changes = [1, 1, 1, 1], changesByBatch = null, fail = false } = {}) {
  const calls = [];
  let batchIndex = 0;
  return {
    calls,
    prepare(sql) {
      let values = [];
      return {
        sql,
        bind(...params) {
          values = params;
          return { sql, params: values };
        },
      };
    },
    async batch(statements) {
      calls.push(statements.map((statement) => ({ sql: statement.sql, params: statement.params })));
      if (fail) throw new Error("synthetic storage failure");
      const selectedChanges = changesByBatch?.[batchIndex++] || changes;
      return statements.map((_statement, index) => ({ meta: { changes: selectedChanges[index] ?? 1 } }));
    },
  };
}

function makeVerifiedAuthDb({ userId = "user_123", emailVerified = true, fail = false } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      let params = [];
      return {
        bind(...values) { params = values; return this; },
        async first() {
          calls.push({ sql, params });
          if (fail) throw new Error("synthetic Better Auth D1 failure");
          if (!sql.includes("FROM user") || !sql.includes("emailVerified = 1")) {
            throw new Error("Unexpected Better Auth D1 query.");
          }
          return emailVerified && params[0] === userId ? { id: userId } : null;
        },
      };
    },
  };
}

function makeService(options = {}) {
  const db = options.db || makeD1();
  const authorizations = [];
  const service = createTenantAdminService({
    db,
    authDb: options.authDb,
    now: () => "2026-11-20T12:00:00.000Z",
    authorizeAdmin: options.authorizeAdmin || (async (request) => {
      authorizations.push(request);
      return { allowed: true, actorId: "operator_123" };
    }),
  });
  return { service, db, authorizations };
}

test("tenant admin service cannot be constructed without D1 and a trusted authorizer", () => {
  assert.throws(() => createTenantAdminService({}), /Cloudflare D1 binding/);
  assert.throws(() => createTenantAdminService({ db: makeD1() }), /authorizeAdmin/);
});

test("every operation fails closed when the trusted admin authorizer denies access", async () => {
  const db = makeD1();
  const service = createTenantAdminService({
    db,
    authorizeAdmin: async () => ({ allowed: false }),
    now: () => "2026-11-20T12:00:00.000Z",
  });
  await assert.rejects(
    () => service.createPlanPolicy({ planCode: "free", quotaPeriod: "daily", requestLimit: 100, policyVersion: "v1" }),
    { code: "ADMIN_FORBIDDEN", httpStatus: 403 },
  );
  assert.equal(db.calls.length, 0);
});

test("plan policy writes and audit records are committed in one D1 batch", async () => {
  const { service, db, authorizations } = makeService();
  const result = await service.createPlanPolicy({
    planCode: "developer",
    quotaPeriod: "monthly",
    requestLimit: 2500,
    policyVersion: "2026-11-v1",
  });
  assert.deepEqual(result, {
    planCode: "developer",
    quotaPeriod: "monthly",
    requestLimit: 2500,
    policyVersion: "2026-11-v1",
    status: "active",
    updatedAt: "2026-11-20T12:00:00.000Z",
  });
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].length, 2);
  assert.match(db.calls[0][0].sql, /INSERT INTO plan_policies/);
  assert.match(db.calls[0][1].sql, /INSERT INTO tenant_admin_audit_log/);
  assert.deepEqual(authorizations[0], { action: "plans:write", resourceType: "plan", resourceId: "developer" });
});

test("tenant provisioning requires an active plan and records the operator atomically", async () => {
  const { service, db } = makeService();
  const result = await service.provisionTenant({ planCode: "free" });
  assert.match(result.tenantId, /^tenant_[0-9a-f]{32}$/);
  assert.equal(result.planCode, "free");
  assert.equal(result.status, "active");
  assert.match(db.calls[0][0].sql, /WHERE EXISTS[\s\S]*status = 'active'/);
  assert.match(db.calls[0][1].sql, /WHERE changes\(\) = 1/);
  assert.equal(db.calls[0][1].params[1], "operator_123");
});

test("API key issuance stores only the digest and audits metadata without the secret", async () => {
  const { service, db } = makeService();
  const result = await service.issueApiKey({
    tenantId: "tenant_alpha",
    scopes: ["tasks:fetch", "tasks:map"],
  });
  assert.match(result.token, /^ef_live_[A-Za-z0-9_-]{16}_[A-Za-z0-9_-]{43}$/);
  assert.equal(result.revealOnce, true);
  assert.deepEqual(result.scopes, ["tasks:fetch", "tasks:map"]);
  const insert = db.calls[0][0];
  const audit = db.calls[0][1];
  assert.match(insert.sql, /INSERT INTO api_keys/);
  assert.equal(insert.params[2].length, 64);
  assert.notEqual(insert.params[2], result.token);
  assert.equal(audit.params[1], "operator_123");
  assert.equal(JSON.stringify(audit.params).includes(result.token), false);
  assert.equal(JSON.stringify(audit.params).includes(insert.params[2]), false);
});

test("API keys can be issued with Search, Research, Screenshot and read-only task scopes", async () => {
  const { service, db } = makeService();
  const scopes = ["tasks:search", "tasks:research", "tasks:screenshot", "tasks:read"];
  const result = await service.issueApiKey({ tenantId: "tenant_alpha", scopes });
  assert.deepEqual(result.scopes, scopes);
  assert.equal(db.calls.length, 1);
  assert.deepEqual(JSON.parse(db.calls[0][0].params[3]), scopes);
});

test("API keys can be issued with dedicated Website Monitoring scopes", async () => {
  const { service, db } = makeService();
  const scopes = ["monitors:read", "monitors:write"];
  const result = await service.issueApiKey({ tenantId: "tenant_alpha", scopes });
  assert.deepEqual(result.scopes, scopes);
  assert.deepEqual(JSON.parse(db.calls[0][0].params[3]), scopes);
});

test("API key issue rejects unknown and duplicate scopes before any D1 write", async () => {
  const { service, db } = makeService();
  await assert.rejects(
    () => service.issueApiKey({ tenantId: "tenant_alpha", scopes: ["tasks:fetch", "admin:*"] }),
    { code: "INVALID_API_KEY_SCOPES" },
  );
  await assert.rejects(
    () => service.issueApiKey({ tenantId: "tenant_alpha", scopes: ["tasks:fetch", "tasks:fetch"] }),
    { code: "INVALID_API_KEY_SCOPES" },
  );
  assert.equal(db.calls.length, 0);
});

test("revocation is scoped to the tenant and active key and writes an audit event", async () => {
  const { service, db } = makeService();
  const result = await service.revokeApiKey({ tenantId: "tenant_alpha", keyId: "0123456789abcdef" });
  assert.equal(result.status, "revoked");
  assert.match(db.calls[0][0].sql, /key_id = \?2 AND tenant_id = \?3 AND status = 'active'/);
  assert.match(db.calls[0][1].sql, /WHERE changes\(\) = 1/);
  assert.equal(db.calls[0][1].params[1], "operator_123");
});

test("revocation reports a missing or already revoked key without adding an audit event", async () => {
  const db = makeD1({ changes: [0, 0] });
  const { service } = makeService({ db });
  await assert.rejects(
    () => service.revokeApiKey({ tenantId: "tenant_alpha", keyId: "0123456789abcdef" }),
    { code: "ACTIVE_API_KEY_NOT_FOUND", httpStatus: 404 },
  );
  assert.equal(db.calls[0][1].params[2], "0123456789abcdef");
});

test("tenant suspension and plan reassignment are privileged and auditable", async () => {
  const { service, db, authorizations } = makeService();
  const suspended = await service.setTenantStatus({ tenantId: "tenant_alpha", status: "suspended" });
  const reassigned = await service.assignTenantPlan({ tenantId: "tenant_alpha", planCode: "pro" });
  assert.equal(suspended.status, "suspended");
  assert.equal(reassigned.planCode, "pro");
  assert.deepEqual(authorizations.map((item) => item.action), ["tenants:status", "tenants:plan"]);
  assert.equal(db.calls.length, 2);
  assert.equal(db.calls[0].length, 2);
  assert.equal(db.calls[1].length, 3);
});

test("closed tenants cannot be reactivated or have plans reassigned", async () => {
  const { service, db } = makeService({ db: makeD1({ changes: [0, 0] }) });
  await assert.rejects(
    () => service.setTenantStatus({ tenantId: "tenant_alpha", status: "active" }),
    { code: "TENANT_NOT_UPDATABLE" },
  );
  await assert.rejects(
    () => service.assignTenantPlan({ tenantId: "tenant_alpha", planCode: "pro" }),
    { code: "TENANT_OR_ACTIVE_PLAN_NOT_FOUND" },
  );
  assert.equal(db.calls.length, 2);
});

test("rotation revokes the old active key and inserts a replacement in one D1 batch", async () => {
  const { service, db } = makeService();
  const oldKeyId = "0123456789abcdef";
  const rotated = await service.rotateApiKey({ tenantId: "tenant_alpha", keyId: oldKeyId, scopes: ["tasks:fetch"] });
  assert.notEqual(rotated.keyId, oldKeyId);
  assert.match(rotated.token, /^ef_live_[A-Za-z0-9_-]{16}_[A-Za-z0-9_-]{43}$/);
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].length, 4);
  assert.match(db.calls[0][0].sql, /UPDATE api_keys/);
  assert.match(db.calls[0][2].sql, /INSERT INTO api_keys/);
  assert.match(db.calls[0][2].sql, /status = 'active'/);
  assert.equal(JSON.stringify(db.calls[0]).includes(rotated.token), false);
});

test("invalid or expired API key expiry values are rejected", async () => {
  const { service, db } = makeService();
  await assert.rejects(
    () => service.issueApiKey({ tenantId: "tenant_alpha", scopes: ["tasks:fetch"], expiresAt: "not-a-date" }),
    { code: "INVALID_API_KEY_EXPIRY" },
  );
  await assert.rejects(
    () => service.issueApiKey({ tenantId: "tenant_alpha", scopes: ["tasks:fetch"], expiresAt: "2026-11-20T11:59:00.000Z" }),
    { code: "INVALID_API_KEY_EXPIRY" },
  );
  assert.equal(db.calls.length, 0);
});

test("D1 batch failure returns a sanitized service error", async () => {
  const { service } = makeService({ db: makeD1({ fail: true }) });
  await assert.rejects(
    () => service.provisionTenant({ planCode: "free" }),
    { code: "TENANT_ADMIN_STORAGE_UNAVAILABLE", httpStatus: 503 },
  );
});

test("tenant status updates are repeatable but a closed tenant remains terminal", async () => {
  const db = makeD1({ changesByBatch: [[1, 1], [1, 1], [1, 1], [0, 0]] });
  const { service } = makeService({ db });
  const first = await service.setTenantStatus({ tenantId: "tenant_alpha", status: "suspended" });
  const repeated = await service.setTenantStatus({ tenantId: "tenant_alpha", status: "suspended" });
  const closed = await service.setTenantStatus({ tenantId: "tenant_alpha", status: "closed" });
  assert.equal(first.status, "suspended");
  assert.equal(repeated.status, "suspended");
  assert.equal(closed.status, "closed");
  assert.ok(db.calls[0][0].sql.includes("status <> 'closed' OR ?1 = 'closed'"));
  await assert.rejects(
    () => service.setTenantStatus({ tenantId: "tenant_alpha", status: "active" }),
    { code: "TENANT_NOT_UPDATABLE" },
  );
  assert.equal(db.calls.length, 4);
});


test("tenant state updates accept D1 batch change counts that include membership trigger effects", async () => {
  // Updating a tenant's status or plan also updates membership_version on its
  // memberships. Cloudflare D1 may report more than one changed row for the
  // tenant UPDATE statement; the service must not misreport that committed
  // tenant change as a 404.
  const db = makeD1({ changes: [3, 1] });
  const { service } = makeService({ db });

  const status = await service.setTenantStatus({
    tenantId: "tenant_alpha",
    status: "suspended",
  });
  const plan = await service.assignTenantPlan({
    tenantId: "tenant_alpha",
    planCode: "pro",
  });

  assert.equal(status.status, "suspended");
  assert.equal(plan.planCode, "pro");
  assert.equal(db.calls.length, 2);
  assert.equal(db.calls[0].length, 2);
  assert.equal(db.calls[1].length, 3);
});

test("administrative methods reject null or array inputs with a controlled error", async () => {
  const { service, db } = makeService();
  await assert.rejects(
    () => service.provisionTenant(null),
    { code: "INVALID_ADMIN_INPUT" },
  );
  await assert.rejects(
    () => service.createPlanPolicy([]),
    { code: "INVALID_ADMIN_INPUT" },
  );
  assert.equal(db.calls.length, 0);
});

test("authorizer infrastructure failures fail closed without writing to D1", async () => {
  const db = makeD1();
  const service = createTenantAdminService({
    db,
    authorizeAdmin: async () => { throw new Error("synthetic identity provider failure"); },
    now: () => "2026-11-20T12:00:00.000Z",
  });
  await assert.rejects(
    () => service.revokeApiKey({ tenantId: "tenant_alpha", keyId: "0123456789abcdef" }),
    { code: "ADMIN_FORBIDDEN", httpStatus: 403 },
  );
  assert.equal(db.calls.length, 0);
});


test("tenant membership assignment requires an existing email-verified Better Auth user", async () => {
  const authDb = makeVerifiedAuthDb({ userId: "user_123", emailVerified: true });
  const { service, db, authorizations } = makeService({ authDb });
  const result = await service.assignTenantMembership({
    tenantId: "tenant_alpha",
    userId: "user_123",
    role: "member",
  });

  assert.deepEqual(result, {
    tenantId: "tenant_alpha",
    userId: "user_123",
    role: "member",
    status: "active",
    updatedAt: "2026-11-20T12:00:00.000Z",
  });
  assert.equal(authDb.calls.length, 1);
  assert.match(authDb.calls[0].sql, /SELECT id FROM user WHERE id = \?1 AND emailVerified = 1 LIMIT 1/);
  assert.deepEqual(authDb.calls[0].params, ["user_123"]);
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].length, 2);
  assert.match(db.calls[0][0].sql, /INSERT INTO tenant_memberships/);
  assert.match(db.calls[0][0].sql, /membership_version = tenant_memberships\.membership_version \+ 1/);
  assert.match(db.calls[0][1].sql, /tenant_memberships:assign/);
  assert.equal(db.calls[0][1].params[1], "operator_123");
  assert.deepEqual(authorizations[0], {
    action: "tenant_memberships:assign",
    resourceType: "tenant_membership",
    resourceId: "tenant_alpha/user_123",
  });
});

test("tenant membership assignment rejects unverified or unknown users before tenant D1 writes", async () => {
  for (const authDb of [
    makeVerifiedAuthDb({ userId: "user_123", emailVerified: false }),
    makeVerifiedAuthDb({ userId: "another_user", emailVerified: true }),
  ]) {
    const { service, db } = makeService({ authDb });
    await assert.rejects(
      () => service.assignTenantMembership({
        tenantId: "tenant_alpha",
        userId: "user_123",
        role: "member",
      }),
      { code: "VERIFIED_USER_NOT_FOUND", httpStatus: 404 },
    );
    assert.equal(authDb.calls.length, 1);
    assert.equal(db.calls.length, 0);
  }
});

test("tenant membership assignment fails closed when the Better Auth directory is missing or unavailable", async () => {
  const missing = makeService();
  await assert.rejects(
    () => missing.service.assignTenantMembership({
      tenantId: "tenant_alpha",
      userId: "user_123",
    }),
    { code: "AUTH_USER_DIRECTORY_UNAVAILABLE", httpStatus: 503 },
  );
  assert.equal(missing.db.calls.length, 0);

  const authDb = makeVerifiedAuthDb({ fail: true });
  const unavailable = makeService({ authDb });
  await assert.rejects(
    () => unavailable.service.assignTenantMembership({
      tenantId: "tenant_alpha",
      userId: "user_123",
    }),
    { code: "AUTH_USER_DIRECTORY_UNAVAILABLE", httpStatus: 503 },
  );
  assert.equal(unavailable.db.calls.length, 0);
});


function createSqliteD1(sqlite) {
  return {
    prepare(sql) {
      let params = [];
      return {
        sql,
        bind(...values) {
          params = values;
          this.params = params;
          return this;
        },
        async first() {
          return sqlite.prepare(sql).get(...params) ?? null;
        },
      };
    },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((statement) => ({
          meta: { changes: Number(sqlite.prepare(statement.sql).run(...statement.params).changes) },
        }));
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

test("mid-month plan reassignment snapshots the old monthly allowance even before the first request", async () => {
  const sqlite = new DatabaseSync(":memory:");
  try {
    sqlite.exec("PRAGMA foreign_keys = ON");
    for (const filename of ["0001_tenant_auth_quota.sql", "0002_guard_quota_period_transitions.sql"]) {
      sqlite.exec(readFileSync(resolve(ROOT, "migrations", filename), "utf8"));
    }
    for (const filename of ["0001_free_plan_policy.sql", "0010_monthly_request_plan_policies.sql"]) {
      sqlite.exec(readFileSync(resolve(ROOT, "tenant-migrations", filename), "utf8"));
    }
    sqlite.exec(
      "CREATE TABLE tenant_admin_audit_log (" +
      "event_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, action TEXT NOT NULL, " +
      "resource_type TEXT NOT NULL, resource_id TEXT NOT NULL, details_json TEXT NOT NULL, created_at TEXT NOT NULL)"
    );
    sqlite.prepare(
      "INSERT INTO tenants (tenant_id, plan_code, status, created_at, updated_at) VALUES (?, 'free', 'active', ?, ?)"
    ).run("tenant_snapshot", "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z");

    const db = createSqliteD1(sqlite);
    const service = createTenantAdminService({
      db,
      now: () => "2026-12-19T10:00:00.000Z",
      authorizeAdmin: async () => ({ allowed: true, actorId: "operator_test" }),
      cryptoImpl: globalThis.crypto,
    });

    await service.assignTenantPlan({ tenantId: "tenant_snapshot", planCode: "developer" });

    const snapshot = sqlite.prepare(
      "SELECT window_id, plan_code, policy_version, request_limit, requests_used " +
      "FROM tenant_request_usage WHERE tenant_id = ? AND window_id = '2026-12'"
    ).get("tenant_snapshot");
    assert.deepEqual({ ...snapshot }, {
      window_id: "2026-12",
      plan_code: "free",
      policy_version: "free-v1",
      request_limit: 1000,
      requests_used: 0,
    });

    const currentMonth = await reservePlanRequest({
      db,
      identity: {
        tenantId: "tenant_snapshot",
        planCode: "developer",
        quotaPeriod: "monthly",
        requestLimit: 5000,
        policyVersion: "developer-request-quota-v1",
      },
      now: () => "2026-12-19T10:01:00.000Z",
    });
    assert.equal(currentMonth.allowed, true);
    assert.equal(currentMonth.limit, 1000);
    assert.equal(currentMonth.used, 1);

    const nextMonth = await reservePlanRequest({
      db,
      identity: {
        tenantId: "tenant_snapshot",
        planCode: "developer",
        quotaPeriod: "monthly",
        requestLimit: 5000,
        policyVersion: "developer-request-quota-v1",
      },
      now: () => "2027-01-01T00:00:00.000Z",
    });
    assert.equal(nextMonth.allowed, true);
    assert.equal(nextMonth.limit, 5000);
    assert.equal(nextMonth.used, 1);
  } finally {
    sqlite.close();
  }
});
