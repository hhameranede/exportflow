import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { webcrypto } from "node:crypto";
import {
  isAccountEmailInDeletionRetention,
  prepareAccountDeletion,
  finalizeAccountDeletion,
  purgeExpiredAccountDeletionRetention,
} from "../src/core/account-deletion.js";

const authMigration = readFileSync(
  new URL("../auth-migrations/0001_workspace_tables.sql", import.meta.url),
  "utf8",
);
const retentionMigration = readFileSync(
  new URL("../auth-migrations/0002_account_deletion_retention.sql", import.meta.url),
  "utf8",
);
const SECRET = "test-only-account-deletion-secret-that-is-long-enough";

function d1(db) {
  return {
    prepare(sql) {
      const statement = {
        sql,
        params: [],
        bind(...params) {
          this.params = params;
          return this;
        },
        async first() {
          return db.prepare(sql).get(...this.params) || null;
        },
        async all() {
          return { results: db.prepare(sql).all(...this.params) };
        },
        async run() {
          return db.prepare(sql).run(...this.params);
        },
      };
      return statement;
    },
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const results = statements.map((statement) =>
          db.prepare(statement.sql).run(...statement.params),
        );
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

function createAuthDb() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(authMigration);
  raw.exec(retentionMigration);
  raw.prepare(
    "INSERT INTO workspace_api_keys (id,user_id,name,key_prefix,key_hash,scopes_json,created_at) VALUES (?,?,?,?,?,?,?)",
  ).run("wk-1", "user-1", "Personal key", "ef_ws_test", "hash-1", '["tasks:fetch"]', "2026-12-20T00:00:00.000Z");
  raw.prepare(
    "INSERT INTO workspace_executions (id,user_id,goal,requested_url,operation,mode,state,created_at) VALUES (?,?,?,?,?,?,?,?)",
  ).run("exec-1", "user-1", "bounded fetch", "https://example.com/", "fetch", "live", "succeeded", "2026-12-20T00:00:00.000Z");
  return { raw, db: d1(raw) };
}

function createTenantDb({ plan = "free", tenantId = "tenant_personal_user1", members = null } = {}) {
  const raw = new DatabaseSync(":memory:");
  raw.exec(`
    CREATE TABLE tenants (
      tenant_id TEXT PRIMARY KEY,
      plan_code TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('active','suspended','closed')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE tenant_memberships (
      membership_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      tenant_id TEXT NOT NULL,
      role TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      revoked_at TEXT
    );
    CREATE TABLE tenant_oauth_selections (
      session_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      tenant_id TEXT NOT NULL,
      selected_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE TABLE api_keys (
      key_id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      status TEXT NOT NULL,
      revoked_at TEXT
    );
    CREATE TABLE freemius_credit_grant_claims (
      payment_id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      paid_period_ends_at TEXT NOT NULL
    );
    CREATE TABLE freemius_entitlements (
      license_id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      entitlement_type TEXT NOT NULL,
      expiration TEXT
    );
  `);
  raw.prepare(
    "INSERT INTO tenants (tenant_id,plan_code,status,created_at,updated_at) VALUES (?,?,?,?,?)",
  ).run(tenantId, plan, "active", "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z");
  const membershipRows = members || [{ userId: "user-1", role: "owner", membershipId: "m-1" }];
  for (const item of membershipRows) {
    raw.prepare(
      "INSERT INTO tenant_memberships (membership_id,user_id,tenant_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
    ).run(item.membershipId, item.userId, tenantId, item.role, "active", "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z");
  }
  raw.prepare("INSERT INTO api_keys (key_id,tenant_id,status) VALUES (?,?,?)")
    .run("tenant-key-1", tenantId, "active");
  raw.prepare(
    "INSERT INTO tenant_oauth_selections (session_id,user_id,tenant_id,selected_at,expires_at) VALUES (?,?,?,?,?)",
  ).run("session-1", "user-1", tenantId, "2026-12-20T00:00:00.000Z", "2026-12-27T00:00:00.000Z");
  return { raw, db: d1(raw) };
}

test("account deletion stores only a keyed email fingerprint through the current Free grant period", async () => {
  const auth = createAuthDb();
  const tenant = createTenantDb();
  try {
    const result = await prepareAccountDeletion({
      authDb: auth.db,
      tenantDb: tenant.db,
      user: { id: "user-1", email: "User@Example.com" },
      secret: SECRET,
      cryptoImpl: webcrypto,
      now: () => new Date("2026-12-23T12:00:00.000Z"),
    });

    assert.equal(result.expiresAt, "2027-01-01T00:00:00.000Z");
    assert.equal(result.emailHash.length, 64);
    assert.equal(result.emailHash.includes("user@example.com"), false);

    const marker = auth.raw.prepare(
      "SELECT email_hash,user_id,expires_at,status FROM account_deletion_retention",
    ).get();
    assert.deepEqual({ ...marker }, {
      email_hash: result.emailHash,
      user_id: "user-1",
      expires_at: "2027-01-01T00:00:00.000Z",
      status: "pending",
    });
    assert.equal(tenant.raw.prepare("SELECT status FROM tenants WHERE tenant_id = ?").get("tenant_personal_user1").status, "closed");
    assert.equal(tenant.raw.prepare("SELECT status FROM api_keys WHERE key_id = ?").get("tenant-key-1").status, "revoked");
    assert.equal(tenant.raw.prepare("SELECT COUNT(*) AS count FROM tenant_oauth_selections").get().count, 0);

    const retained = await isAccountEmailInDeletionRetention({
      authDb: auth.db,
      email: " user@example.com ",
      secret: SECRET,
      cryptoImpl: webcrypto,
      now: () => new Date("2026-12-30T00:00:00.000Z"),
    });
    assert.equal(retained.expiresAt, "2027-01-01T00:00:00.000Z");

    assert.equal(await finalizeAccountDeletion({
      authDb: auth.db,
      userId: "user-1",
      email: "User@Example.com",
      secret: SECRET,
      cryptoImpl: webcrypto,
    }), true);
    assert.equal(auth.raw.prepare("SELECT COUNT(*) AS count FROM workspace_api_keys").get().count, 0);
    assert.equal(auth.raw.prepare("SELECT COUNT(*) AS count FROM workspace_executions").get().count, 0);
    assert.deepEqual(
      { ...auth.raw.prepare("SELECT user_id,status FROM account_deletion_retention").get() },
      { user_id: null, status: "active" },
    );

    const sweep = await purgeExpiredAccountDeletionRetention({
      authDb: auth.db,
      cryptoImpl: webcrypto,
      now: () => new Date("2027-01-01T00:00:00.000Z"),
    });
    assert.deepEqual(sweep, { scanned: 1, deleted: 1, failed: 0 });
    assert.equal(auth.raw.prepare("SELECT COUNT(*) AS count FROM account_deletion_retention").get().count, 0);
    assert.equal(await isAccountEmailInDeletionRetention({
      authDb: auth.db,
      email: "user@example.com",
      secret: SECRET,
      cryptoImpl: webcrypto,
      now: () => new Date("2027-01-01T00:00:00.000Z"),
    }), null);
  } finally {
    auth.raw.close();
    tenant.raw.close();
  }
});

test("a verified paid subscription extends the anti-abuse marker to its paid-period end", async () => {
  const auth = createAuthDb();
  const tenant = createTenantDb({ plan: "pro" });
  tenant.raw.prepare(
    "INSERT INTO freemius_credit_grant_claims (payment_id,tenant_id,paid_period_ends_at) VALUES (?,?,?)",
  ).run("payment-1", "tenant_personal_user1", "2027-01-15T00:00:00.000Z");
  try {
    const result = await prepareAccountDeletion({
      authDb: auth.db,
      tenantDb: tenant.db,
      user: { id: "user-1", email: "user@example.com" },
      secret: SECRET,
      cryptoImpl: webcrypto,
      now: () => new Date("2026-12-23T12:00:00.000Z"),
    });
    assert.equal(result.expiresAt, "2027-01-15T00:00:00.000Z");
  } finally {
    auth.raw.close();
    tenant.raw.close();
  }
});

test("paid-account marker ends exactly at the verified current subscription period end", async () => {
  const auth = createAuthDb();
  const tenant = createTenantDb({ plan: "developer" });
  tenant.raw.prepare(
    "INSERT INTO freemius_credit_grant_claims (payment_id,tenant_id,paid_period_ends_at) VALUES (?,?,?)",
  ).run("payment-early", "tenant_personal_user1", "2026-12-25T00:00:00.000Z");
  try {
    const result = await prepareAccountDeletion({
      authDb: auth.db,
      tenantDb: tenant.db,
      user: { id: "user-1", email: "user@example.com" },
      secret: SECRET,
      cryptoImpl: webcrypto,
      now: () => new Date("2026-12-23T12:00:00.000Z"),
    });
    assert.equal(result.expiresAt, "2026-12-25T00:00:00.000Z");
  } finally {
    auth.raw.close();
    tenant.raw.close();
  }
});

test("deleting the only owner of a shared workspace is blocked until ownership is transferred", async () => {
  const auth = createAuthDb();
  const tenant = createTenantDb({
    tenantId: "tenant_shared_1",
    members: [
      { userId: "user-1", role: "owner", membershipId: "m-1" },
      { userId: "user-2", role: "member", membershipId: "m-2" },
    ],
  });
  try {
    await assert.rejects(
      prepareAccountDeletion({
        authDb: auth.db,
        tenantDb: tenant.db,
        user: { id: "user-1", email: "user@example.com" },
        secret: SECRET,
        cryptoImpl: webcrypto,
        now: () => new Date("2026-12-23T12:00:00.000Z"),
      }),
      /ACCOUNT_DELETION_TRANSFER_OWNERSHIP_REQUIRED/,
    );
    assert.equal(auth.raw.prepare("SELECT COUNT(*) AS count FROM account_deletion_retention").get().count, 0);
    assert.equal(tenant.raw.prepare("SELECT status FROM tenant_memberships WHERE user_id = ?").get("user-1").status, "active");
    assert.equal(tenant.raw.prepare("SELECT status FROM tenants WHERE tenant_id = ?").get("tenant_shared_1").status, "active");
  } finally {
    auth.raw.close();
    tenant.raw.close();
  }
});

test("the account deletion retention migration is additive and idempotent", () => {
  const raw = new DatabaseSync(":memory:");
  try {
    raw.exec(retentionMigration);
    raw.exec(retentionMigration);
    const columns = raw.prepare("PRAGMA table_info(account_deletion_retention)").all().map((row) => row.name);
    assert.deepEqual(columns, ["email_hash", "user_id", "expires_at", "status", "created_at"]);
    assert.ok(raw.prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_account_deletion_retention_expiry'",
    ).get());
    raw.prepare(
      "INSERT INTO account_deletion_retention (email_hash,user_id,expires_at,status,created_at) VALUES (?,?,?,?,?)",
    ).run("a".repeat(64), "user-1", "2027-01-01T00:00:00.000Z", "pending", "2026-12-23T12:00:00.000Z");
    assert.throws(() => raw.prepare(
      "INSERT INTO account_deletion_retention (email_hash,user_id,expires_at,status,created_at) VALUES (?,?,?,?,?)",
    ).run("bad", "user-2", "2027-01-01T00:00:00.000Z", "pending", "2026-12-23T12:00:00.000Z"));
  } finally {
    raw.close();
  }
});
