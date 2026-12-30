import assert from "node:assert/strict";
import test from "node:test";
import { provisionPersonalWorkspace } from "../src/core/personal-workspace.js";

function createDb({ freePlan = true, existing = null, beforeBatch = null } = {}) {
  const tenants = new Map();
  const memberships = new Map();
  if (existing) {
    tenants.set(existing.tenantId, { tenant_id: existing.tenantId, plan_code: "free", status: "active" });
    memberships.set(existing.userId + ":" + existing.tenantId, {
      membership_id: "existing-membership",
      user_id: existing.userId,
      tenant_id: existing.tenantId,
      role: existing.role || "member",
      status: "active",
    });
  }
  return {
    tenants,
    memberships,
    async batch(statements) {
      if (beforeBatch) await beforeBatch({ tenants, memberships });
      const results = [];
      for (const statement of statements) {
        const { sql, params } = statement;
        if (sql.includes("INSERT INTO tenants")) {
          const [userId, tenantId, createdAt] = params;
          const hasMembership = [...memberships.values()].some(
            (row) => row.user_id === userId && row.status === "active" && !row.tenant_id.startsWith("freemius-sandbox-"),
          );
          const canCreate = freePlan && !hasMembership;
          if (canCreate && !tenants.has(tenantId)) {
            tenants.set(tenantId, { tenant_id: tenantId, plan_code: "free", status: "active", created_at: createdAt });
            results.push({ meta: { changes: 1 } });
          } else {
            results.push({ meta: { changes: 0 } });
          }
        } else if (sql.includes("INSERT INTO tenant_memberships")) {
          const [membershipId, userId, tenantId, createdAt] = params;
          const hasMembership = [...memberships.values()].some(
            (row) => row.user_id === userId && row.status === "active" && !row.tenant_id.startsWith("freemius-sandbox-"),
          );
          const tenant = tenants.get(tenantId);
          const key = userId + ":" + tenantId;
          if (tenant?.status === "active" && tenant.plan_code === "free" &&
              !hasMembership && !memberships.has(key)) {
            memberships.set(key, {
              membership_id: membershipId,
              user_id: userId,
              tenant_id: tenantId,
              role: "owner",
              status: "active",
              created_at: createdAt,
            });
            results.push({ meta: { changes: 1 } });
          } else {
            results.push({ meta: { changes: 0 } });
          }
        } else {
          throw new Error("Unexpected batch statement.");
        }
      }
      return results;
    },
    prepare(sql) {
      let params = [];
      return {
        sql,
        get params() { return params; },
        bind(...values) { params = values; return this; },
        async first() {
          if (sql.includes("FROM tenant_memberships AS m") && sql.includes("tenant_id = ?2")) {
            return memberships.get(params[0] + ":" + params[1]) || null;
          }
          if (sql.includes("FROM tenant_memberships AS m")) {
            return [...memberships.values()].find(
              (row) => row.user_id === params[0] && row.status === "active" && !row.tenant_id.startsWith("freemius-sandbox-"),
            ) || null;
          }
          throw new Error("Unexpected query.");
        },
      };
    },
  };
}

const deterministicCrypto = {
  subtle: globalThis.crypto.subtle,
  randomUUID: () => "membership-test-id",
};

test("new verified-account identity receives a dedicated Free personal workspace and owner membership", async () => {
  const db = createDb();
  const result = await provisionPersonalWorkspace({
    db,
    userId: "user_new_1",
    now: () => "2026-12-16T10:00:00.000Z",
    cryptoImpl: deterministicCrypto,
  });

  assert.equal(result.created, true);
  assert.equal(result.role, "owner");
  assert.match(result.tenantId, /^tenant_personal_[a-f0-9]{40}$/);
  assert.equal(db.tenants.get(result.tenantId).plan_code, "free");
  assert.equal(db.memberships.get("user_new_1:" + result.tenantId).role, "owner");
});

test("retries and concurrent signup/session hooks converge on one personal workspace", async () => {
  const db = createDb();
  const args = {
    db,
    userId: "user_concurrent",
    now: () => "2026-12-16T10:00:00.000Z",
    cryptoImpl: deterministicCrypto,
  };
  const results = await Promise.all([
    provisionPersonalWorkspace(args),
    provisionPersonalWorkspace(args),
    provisionPersonalWorkspace(args),
  ]);

  assert.equal(db.tenants.size, 1);
  assert.equal(db.memberships.size, 1);
  assert.equal(new Set(results.map((item) => item.tenantId)).size, 1);
  assert.equal(results.every((item) => item.role === "owner"), true);
});

test("a membership accepted during provisioning wins without failing account creation", async () => {
  const db = createDb({
    beforeBatch: ({ tenants, memberships }) => {
      tenants.set("tenant_invited", {
        tenant_id: "tenant_invited",
        plan_code: "free",
        status: "active",
      });
      memberships.set("user_raced:tenant_invited", {
        membership_id: "invited-membership",
        user_id: "user_raced",
        tenant_id: "tenant_invited",
        role: "member",
        status: "active",
      });
    },
  });

  const result = await provisionPersonalWorkspace({
    db,
    userId: "user_raced",
    cryptoImpl: deterministicCrypto,
  });

  assert.equal(result.tenantId, "tenant_invited");
  assert.equal(result.role, "member");
  assert.equal(result.created, false);
  assert.equal(result.reason, "active_membership_won_provisioning_race");
  assert.equal(db.tenants.size, 1);
  assert.equal(db.memberships.size, 1);
});

test("an existing active membership is preserved and never auto-joins another tenant", async () => {
  const db = createDb({
    existing: { userId: "user_member", tenantId: "tenant_shared", role: "member" },
  });
  const result = await provisionPersonalWorkspace({
    db,
    userId: "user_member",
    cryptoImpl: deterministicCrypto,
  });

  assert.equal(result.tenantId, "tenant_shared");
  assert.equal(result.role, "member");
  assert.equal(result.created, false);
  assert.equal(db.tenants.size, 1);
  assert.equal(db.memberships.size, 1);
});

test("an isolated Sandbox mirror does not become the default workspace or block Free provisioning", async () => {
  const db = createDb({
    existing: { userId: "user_sandbox_mirror", tenantId: "freemius-sandbox-user_sandbox_mirror", role: "owner" },
  });
  const result = await provisionPersonalWorkspace({
    db,
    userId: "user_sandbox_mirror",
    cryptoImpl: deterministicCrypto,
  });
  assert.match(result.tenantId, /^tenant_personal_[a-f0-9]{40}$/);
  assert.equal(result.role, "owner");
  assert.equal(result.created, true);
  assert.equal(db.memberships.size, 2);
  assert.equal(db.memberships.has("user_sandbox_mirror:freemius-sandbox-user_sandbox_mirror"), true);
});

test("missing active Free policy fails closed without creating an orphan tenant", async () => {
  const db = createDb({ freePlan: false });
  await assert.rejects(
    provisionPersonalWorkspace({
      db,
      userId: "user_without_free_policy",
      cryptoImpl: deterministicCrypto,
    }),
    /PERSONAL_WORKSPACE_PROVISIONING_INCOMPLETE/,
  );
  assert.equal(db.tenants.size, 0);
  assert.equal(db.memberships.size, 0);
});

test("invalid user IDs and missing tenant database are rejected", async () => {
  await assert.rejects(provisionPersonalWorkspace({ db: {}, userId: "user" }), /tenant D1 binding/i);
  await assert.rejects(
    provisionPersonalWorkspace({ db: createDb(), userId: " user " }),
    /valid Better Auth user ID/i,
  );
});
