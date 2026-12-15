import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolveFreemiusSandboxExecutionContext } from "../src/core/freemius-sandbox-execution.js";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import { createCreditLedger } from "../src/core/credit-ledger.js";
import { executeDurableTask } from "../src/core/task-store.js";

const OWNER = "owner-user-123";
const SANDBOX_TENANT = "freemius-sandbox-" + createHash("sha256").update(OWNER).digest("hex").slice(0, 32);
const NOW = "2026-12-15T12:00:00.000Z";

function fakeDb({
  authUser = { id: OWNER, emailVerified: 1 },
  membershipRows = [{
    tenant_id: SANDBOX_TENANT, user_id: OWNER, role: "owner", status: "active", tenant_status: "active",
  }],
  account = {
    account_status: "active", available_balance: 35_500, reserved_balance: 0, consumed_lifetime: 0,
  },
  entitlements = [{
    license_id: "license-1", plan_code: "pro", expiration: "2027-01-16T00:00:00.000Z", is_canceled: 1,
  }],
  activePolicy = null,
  activeRule = null,
  plan = {
    plan_code: "sandbox", quota_period: "monthly", request_limit: 1000,
    policy_version: "freemius-sandbox-execution-v1",
  },
} = {}) {
  return {
    prepare(sql) {
      const statement = {
        async all() {
          if (sql.includes("SELECT m.tenant_id,m.user_id")) return { results: membershipRows };
          if (sql.includes("SELECT license_id,plan_code")) return { results: entitlements };
          return { results: [] };
        },
        async first() {
          if (sql.includes("SELECT id,emailVerified FROM user")) return authUser;
          if (sql.includes("SELECT account_status")) return account;
          if (sql.includes("SELECT plan_code,quota_period")) return plan;
          if (sql.includes("SELECT policy_version FROM credit_rate_policies")) return activePolicy;
          if (sql.includes("SELECT 1 AS active FROM credit_rate_rules")) return activeRule;
          return null;
        },
      };
      return { ...statement, bind() { return statement; } };
    },
    async batch() { return []; },
  };
}

function env(overrides = {}) {
  return {
    BETTER_AUTH_URL: "https://exportflow.me",
    FREEMIUS_PRODUCTION_SANDBOX_ENABLED: "true",
    FREEMIUS_PRODUCTION_SANDBOX_EXECUTION_ENABLED: "true",
    FREEMIUS_PRODUCTION_ENABLED: "false",
    FREEMIUS_PRODUCTION_CHECKOUT_ENABLED: "false",
    EF_CREDITS_BILLING_ENABLED: "false",
    FREEMIUS_SANDBOX_PRODUCT_ID: "48408",
    FREEMIUS_SANDBOX_PLAN_DEVELOPER_ID: "85616",
    FREEMIUS_SANDBOX_PLAN_PRO_ID: "85902",
    AUTH_DB: fakeDb(),
    FREEMIUS_SANDBOX_DB: fakeDb(),
    ...overrides,
  };
}

test("sandbox execution is disabled unless its dedicated flag is explicitly true", async () => {
  const result = await resolveFreemiusSandboxExecutionContext({
    env: env({ FREEMIUS_PRODUCTION_SANDBOX_EXECUTION_ENABLED: "false" }),
    identity: { userId: OWNER },
    now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "SANDBOX_EXECUTION_DISABLED");
  assert.equal(result.httpStatus, 404);
});

test("maps the verified Sandbox subscription owner to the isolated tenant", async () => {
  const sandboxDb = fakeDb();
  const result = await resolveFreemiusSandboxExecutionContext({
    env: env({ FREEMIUS_SANDBOX_DB: sandboxDb }),
    identity: { userId: OWNER, scopes: ["tasks:fetch"], authMethod: "sandbox-session" },
    now: NOW,
  });
  assert.equal(result.ok, true);
  assert.equal(result.db, sandboxDb);
  assert.equal(result.identity.tenantId, SANDBOX_TENANT);
  assert.equal(result.identity.userId, OWNER);
  assert.equal(result.identity.planCode, "sandbox");
  assert.equal(result.identity.requestLimit, 1000);
  assert.equal(result.identity.policyVersion, "freemius-sandbox-execution-v1");
  assert.equal(result.creditEnv.EF_CREDITS_BILLING_ENABLED, "true");
  assert.equal(result.creditEnv.EF_CREDITS_PDF_PAGE_METERING_ENABLED, "true");
  assert.equal(result.subscription.planCode, "pro");
  assert.equal(result.subscription.canceled, true);
  assert.equal(result.balance.available, 35_500);
});

test("rejects a token whose Sandbox tenant claim does not match its verified subject", async () => {
  const result = await resolveFreemiusSandboxExecutionContext({
    env: env(),
    identity: { userId: OWNER, tenantId: "tenant_sameranede_owner" },
    now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "SANDBOX_TENANT_IDENTITY_MISMATCH");
  assert.equal(result.httpStatus, 403);
});

test("requires a verified Better Auth user for Sandbox execution", async () => {
  const result = await resolveFreemiusSandboxExecutionContext({
    env: env({ AUTH_DB: fakeDb({ authUser: { id: OWNER, emailVerified: 0 } }) }),
    identity: { userId: OWNER },
    now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "VERIFIED_SANDBOX_ACCOUNT_REQUIRED");
  assert.equal(result.httpStatus, 401);
});

test("requires exactly one active paid-through Freemius Sandbox subscription", async () => {
  const result = await resolveFreemiusSandboxExecutionContext({
    env: env({ FREEMIUS_SANDBOX_DB: fakeDb({ entitlements: [] }) }),
    identity: { userId: OWNER },
    now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "SANDBOX_SUBSCRIPTION_REQUIRED");
  assert.equal(result.httpStatus, 402);
});

test("fails before task acceptance when the Sandbox pricing policy is still draft", async () => {
  const result = await resolveFreemiusSandboxExecutionContext({
    env: env(),
    identity: { userId: OWNER },
    operation: "fetch",
    now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "CREDIT_PRICING_POLICY_NOT_ACTIVE");
  assert.equal(result.httpStatus, 409);
});

test("requires an active operation-specific rate before enabling a billable task", async () => {
  const result = await resolveFreemiusSandboxExecutionContext({
    env: env({ FREEMIUS_SANDBOX_DB: fakeDb({ activePolicy: { policy_version: "approved-sandbox-v1" } }) }),
    identity: { userId: OWNER },
    operation: "fetch",
    now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "CREDIT_RATE_RULE_NOT_ACTIVE");
});

test("accepts a billable Sandbox task only after an active policy and matching rate exist", async () => {
  const sandboxDb = fakeDb({
    activePolicy: { policy_version: "approved-sandbox-v1" },
    activeRule: { active: 1 },
  });
  const result = await resolveFreemiusSandboxExecutionContext({
    env: env({ FREEMIUS_SANDBOX_DB: sandboxDb }),
    identity: { userId: OWNER },
    operation: "fetch",
    now: NOW,
  });
  assert.equal(result.ok, true);
  assert.equal(result.db, sandboxDb);
});

test("rejects Research until it has a billable EF Credit rate", async () => {
  const result = await resolveFreemiusSandboxExecutionContext({
    env: env(),
    identity: { userId: OWNER },
    operation: "research",
    now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "SANDBOX_OPERATION_UNSUPPORTED");
  assert.equal(result.httpStatus, 400);
});

test("never enables the Sandbox lane when a global Live billing gate is on", async () => {
  const result = await resolveFreemiusSandboxExecutionContext({
    env: env({ EF_CREDITS_BILLING_ENABLED: "true" }),
    identity: { userId: OWNER },
    now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "SANDBOX_EXECUTION_NOT_ISOLATED");
});


test("verified Sandbox execution reserves and settles EF Credits in its isolated D1", async () => {
  const fixture = createDurableTaskD1({ tenantIds: [] });
  const taskId = "sandbox_credit_e2e_001";
  const receiptId = taskId + ":fetch:source:1";
  const responseDigest = "f".repeat(64);
  try {
    fixture.sqlite.prepare(
      "INSERT INTO plan_policies (plan_code,quota_period,request_limit,policy_version,status,created_at,updated_at) " +
      "VALUES ('sandbox','monthly',1000,'freemius-sandbox-execution-v1','active',?1,?1)",
    ).run(NOW);
    fixture.sqlite.prepare(
      "INSERT INTO tenants (tenant_id,plan_code,status,created_at,updated_at) VALUES (?1,'sandbox','active',?2,?2)",
    ).run(SANDBOX_TENANT, NOW);
    fixture.sqlite.prepare(
      "INSERT INTO tenant_memberships (membership_id,user_id,tenant_id,role,status,created_by,created_at,updated_at) " +
      "VALUES (?1,?2,?3,'owner','active',?2,?4,?4)",
    ).run("sandbox-owner-e2e", OWNER, SANDBOX_TENANT, NOW);
    fixture.sqlite.prepare(
      "INSERT INTO freemius_entitlements " +
      "(license_id,tenant_id,user_id,product_id,plan_id,plan_code,pricing_id,freemius_user_id,entitlement_type,expiration,is_canceled,created_at,updated_at) " +
      "VALUES ('sandbox-license-e2e',?1,?2,'48408','85616','developer','501','7001','subscription','2027-01-16T00:00:00.000Z',0,?3,?3)",
    ).run(SANDBOX_TENANT, OWNER, NOW);
    fixture.sqlite.prepare(
      "INSERT INTO credit_rate_policies (policy_version,status,effective_at,created_at) " +
      "VALUES ('sandbox-e2e-v1','draft',?1,?1)",
    ).run(NOW);
    fixture.sqlite.prepare(
      "INSERT INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) " +
      "VALUES ('sandbox-e2e-v1','fetch','successful_resource',3,'exact',0,10,'active')",
    ).run();
    fixture.sqlite.prepare(
      "UPDATE credit_rate_policies SET status='active' WHERE policy_version='sandbox-e2e-v1'",
    ).run();

    const ledger = createCreditLedger({ db: fixture.db, now: () => NOW });
    await ledger.grant({
      tenantId: SANDBOX_TENANT,
      amount: 100,
      idempotencyKey: "sandbox-e2e-initial-grant",
      reasonCode: "OWNER_TEST_GRANT",
      actorType: "owner",
    });

    const runtimeEnv = env({
      AUTH_DB: fakeDb({ authUser: { id: OWNER, emailVerified: 1 } }),
      FREEMIUS_SANDBOX_DB: fixture.db,
    });
    const execution = await resolveFreemiusSandboxExecutionContext({
      env: runtimeEnv,
      identity: { userId: OWNER, scopes: ["tasks:fetch"], authMethod: "sandbox-session" },
      operation: "fetch",
      now: NOW,
    });
    assert.equal(execution.ok, true);
    assert.equal(execution.db, fixture.db);
    assert.equal(execution.identity.tenantId, SANDBOX_TENANT);
    assert.equal(execution.creditEnv.EF_CREDITS_BILLING_ENABLED, "true");
    assert.equal(execution.balance.available, 100);

    const candidateRows = [{
      id: receiptId,
      digest: responseDigest,
      status: 200,
      bytes: 120,
    }];
    const receiptSetSha256 = createHash("sha256")
      .update("exportflow-credit-receipt-set-v1:" + JSON.stringify(candidateRows))
      .digest("hex");
    let adapterCalls = 0;
    const result = await executeDurableTask({
      db: execution.db,
      identity: execution.identity,
      creditEnv: execution.creditEnv,
      input: {
        goal: "Fetch one public page",
        operation: "fetch",
        url: "https://example.com/",
      },
      idempotencyKey: "sandbox-credit-e2e-key-001",
      now: () => NOW,
      idFactory: () => taskId,
      executeTask: async (_input, options) => {
        adapterCalls += 1;
        return {
          id: options.idFactory(),
          state: "succeeded",
          execution: { path: "request", operation: "fetch", adapterId: "http.fetch.v1" },
          timestamps: { createdAt: NOW, startedAt: NOW, completedAt: NOW },
          usage: {
            billableOutput: {
              schemaVersion: 1,
              billingStatus: "candidate_not_billable",
              operation: "fetch",
              unitCode: "successful_resource",
              successfulUnits: 1,
              sourceReceiptIds: [receiptId],
              receiptCount: 1,
              receiptSetSha256,
            },
          },
          events: [],
          errors: [],
          result: {
            status: "succeeded",
            data: { httpStatus: 200, body: "ok" },
            sources: [{
              url: "https://example.com/",
              retrievedAt: NOW,
              evidence: [{
                type: "http_response",
                status: 200,
                bytes: 120,
                responseSha256: responseDigest,
              }],
            }],
            warnings: [],
          },
        };
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.task.state, "succeeded");
    assert.equal(result.task.usage.billableOutput.receiptCount, 1);
    assert.equal(adapterCalls, 1);

    const reservation = fixture.sqlite.prepare(
      "SELECT status,reserved_amount,settled_amount,released_amount FROM credit_reservations " +
      "WHERE tenant_id=?1 AND task_id=?2",
    ).get(SANDBOX_TENANT, taskId);
    assert.deepEqual({ ...reservation }, {
      status: "settled",
      reserved_amount: 3,
      settled_amount: 3,
      released_amount: 0,
    });
    const account = await ledger.getAccount(SANDBOX_TENANT);
    assert.equal(account.available_balance, 97);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 3);

    const replay = await executeDurableTask({
      db: execution.db,
      identity: execution.identity,
      creditEnv: execution.creditEnv,
      input: {
        goal: "Fetch one public page",
        operation: "fetch",
        url: "https://example.com/",
      },
      idempotencyKey: "sandbox-credit-e2e-key-001",
      now: () => NOW,
      idFactory: () => taskId,
      executeTask: async () => {
        throw new Error("A replay must not execute the adapter again.");
      },
    });
    assert.equal(replay.ok, true);
    assert.equal(replay.replayed, true);
    assert.equal(adapterCalls, 1);
    const reconciliation = await ledger.reconcile(SANDBOX_TENANT);
    assert.equal(reconciliation.ok, true);
  } finally {
    fixture.close();
  }
});
