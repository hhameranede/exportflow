import test from "node:test";
import assert from "node:assert/strict";
import { authorizePlatformOwner, getAuthFeatureStatus, getAuthOptions, handleAuthRequest, handleOAuthBrowserPage, guardOwnerTwoFactorEndpoint, isSupportedOAuthAuthorizationRequest } from "../src/core/auth-app.js";
import { createWorker } from "../src/index.js";
import { getOAuthRuntimeConfig } from "../src/core/oauth-config.js";

test("OAuth authorization accepts optional RFC 8707 resource while binding supplied resources exactly", () => {
  const base = new URLSearchParams({
    sig: "signed",
    response_type: "code",
    code_challenge_method: "S256",
    code_challenge: "pkce-challenge",
  });
  assert.equal(isSupportedOAuthAuthorizationRequest(base, "https://mcp.exportflow.me/mcp"), true);
  base.set("resource", "https://mcp.exportflow.me/mcp");
  assert.equal(isSupportedOAuthAuthorizationRequest(base, "https://mcp.exportflow.me/mcp"), true);
  base.set("resource", "https://attacker.example/mcp");
  assert.equal(isSupportedOAuthAuthorizationRequest(base, "https://mcp.exportflow.me/mcp"), false);
  base.append("resource", "https://mcp.exportflow.me/mcp");
  assert.equal(isSupportedOAuthAuthorizationRequest(base, "https://mcp.exportflow.me/mcp"), false);
  base.delete("resource");
  base.set("code_challenge_method", "plain");
  assert.equal(isSupportedOAuthAuthorizationRequest(base, "https://mcp.exportflow.me/mcp"), false);
});

function createD1BindingStub(tableNames = []) {
  return {
    prepare() {
      return {
        bind() { return this; },
        async all() {
          return { results: tableNames.map((name) => ({ name })) };
        },
      };
    },
    batch() {},
  };
}

test("verified platform owners cannot bypass step-up through Better Auth TOTP re-verification or disable", async () => {
  const db = {
    prepare(sql) {
      assert.match(sql, /twoFactor/);
      return {
        bind(userId) {
          assert.equal(userId, "owner_123");
          return {
            async first() { return { twoFactorEnabled: 1, factorVerified: 1 }; },
          };
        },
      };
    },
  };
  const getSession = async () => ({
    user: { id: "owner_123", emailVerified: true },
    session: { id: "session_123" },
  });
  const options = {
    ownerUserIds: new Set(["owner_123"]),
    authDb: db,
    getSession,
  };

  const verify = await guardOwnerTwoFactorEndpoint(
    new Request("https://exportflow.me/api/auth/two-factor/verify-totp", {
      method: "POST",
      headers: { origin: "https://exportflow.me" },
      body: JSON.stringify({ code: "123456" }),
    }),
    options,
  );
  assert.equal(verify.status, 403);
  assert.equal((await verify.json()).error, "OWNER_TWO_FACTOR_MANAGEMENT_BLOCKED");

  const disable = await guardOwnerTwoFactorEndpoint(
    new Request("https://exportflow.me/api/auth/two-factor/disable", {
      method: "POST",
      headers: { origin: "https://exportflow.me" },
      body: JSON.stringify({}),
    }),
    options,
  );
  assert.equal(disable.status, 403);
  assert.equal((await disable.json()).error, "OWNER_TWO_FACTOR_MANAGEMENT_BLOCKED");
});

test("direct TOTP re-verification remains available to non-owners but an allowlisted owner must finish bootstrap first", async () => {
  const db = {
    prepare() {
      return {
        bind() {
          return {
            async first() { return { twoFactorEnabled: 0, factorVerified: null }; },
          };
        },
      };
    },
  };
  const request = new Request("https://exportflow.me/api/auth/two-factor/verify-totp", {
    method: "POST",
    headers: { origin: "https://exportflow.me" },
    body: JSON.stringify({ code: "123456" }),
  });
  const nonOwner = await guardOwnerTwoFactorEndpoint(request, {
    ownerUserIds: new Set(["another_owner"]),
    authDb: db,
    getSession: async () => ({ user: { id: "ordinary_user" }, session: { id: "ordinary_session" } }),
  });
  assert.equal(nonOwner, null);

  const pendingOwner = await guardOwnerTwoFactorEndpoint(request, {
    ownerUserIds: new Set(["owner_123"]),
    authDb: db,
    getSession: async () => ({ user: { id: "owner_123" }, session: { id: "session_123" } }),
  });
  assert.equal(pendingOwner.status, 403);
  assert.equal((await pendingOwner.json()).error, "OWNER_TWO_FACTOR_BOOTSTRAP_REQUIRED");
});

test("owner TOTP endpoint guard fails closed when factor storage is unavailable", async () => {
  const response = await guardOwnerTwoFactorEndpoint(
    new Request("https://exportflow.me/api/auth/two-factor/disable", {
      method: "POST",
      headers: { origin: "https://exportflow.me" },
    }),
    {
      ownerUserIds: new Set(["owner_123"]),
      authDb: { prepare() { throw new Error("synthetic D1 outage"); } },
      getSession: async () => ({ user: { id: "owner_123" }, session: { id: "session_123" } }),
    },
  );
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "OWNER_TWO_FACTOR_GUARD_UNAVAILABLE");
});


test("verified owners cannot retrieve TOTP secrets, regenerate backup codes, or use alternate re-verification routes", async () => {
  const db = {
    prepare(sql) {
      assert.match(sql, /twoFactor/);
      return {
        bind(userId) {
          assert.equal(userId, "owner_123");
          return {
            async first() { return { twoFactorEnabled: 1, factorVerified: 1 }; },
          };
        },
      };
    },
  };
  const options = {
    ownerUserIds: new Set(["owner_123"]),
    authDb: db,
    getSession: async () => ({
      user: { id: "owner_123", emailVerified: true },
      session: { id: "session_123" },
    }),
  };
  const paths = [
    "/api/auth/two-factor/get-totp-uri",
    "/api/auth/two-factor/generate-backup-codes",
    "/api/auth/two-factor/verify-backup-code",
    "/api/auth/two-factor/verify-otp",
    "/api/auth/two-factor/send-otp",
    "/api/auth/two-factor/enable",
  ];
  for (const path of paths) {
    const response = await guardOwnerTwoFactorEndpoint(
      new Request("https://exportflow.me" + path, {
        method: "POST",
        headers: { origin: "https://exportflow.me" },
        body: JSON.stringify({}),
      }),
      options,
    );
    assert.equal(response.status, 403, path);
    assert.equal((await response.json()).error, "OWNER_TWO_FACTOR_MANAGEMENT_BLOCKED", path);
  }
});

test("an allowlisted owner with no verified TOTP is stopped from using two-factor management endpoints", async () => {
  const response = await guardOwnerTwoFactorEndpoint(
    new Request("https://exportflow.me/api/auth/two-factor/get-totp-uri", {
      method: "POST",
      headers: { origin: "https://exportflow.me" },
      body: JSON.stringify({}),
    }),
    {
      ownerUserIds: new Set(["owner_123"]),
      authDb: {
        prepare() {
          return {
            bind() {
              return {
                async first() { return { twoFactorEnabled: 0, factorVerified: null }; },
              };
            },
          };
        },
      },
      getSession: async () => ({ user: { id: "owner_123" }, session: { id: "session_123" } }),
    },
  );
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "OWNER_TWO_FACTOR_BOOTSTRAP_REQUIRED");
});

test("sessionless owner 2FA challenge is not blocked so normal sign-in remains possible", async () => {
  const request = new Request("https://exportflow.me/api/auth/two-factor/verify-backup-code", {
    method: "POST",
    headers: { origin: "https://exportflow.me" },
    body: JSON.stringify({ code: "backup-code" }),
  });
  const result = await guardOwnerTwoFactorEndpoint(request, {
    ownerUserIds: new Set(["owner_123"]),
    authDb: { prepare() { throw new Error("must not query account without a session"); } },
    getSession: async () => null,
  });
  assert.equal(result, null);
});

test("authentication remains disabled without a dedicated D1 binding and server secret", () => {
  const status = getAuthFeatureStatus({});
  assert.deepEqual(status, {
    authConfigured: false,
    tenantOAuthConfigured: false,
    googleEnabled: false,
    emailPasswordEnabled: false,
    efCreditsTopupsEnabled: false,
    efCreditsSandboxEnabled: false,
    efCreditsSandboxTopupsEnabled: false,
  });
});


test("Production Sandbox account status requires the isolated Sandbox configuration", () => {
  const base = {
    BETTER_AUTH_URL: "https://exportflow.me",
    FREEMIUS_PRODUCTION_SANDBOX_ENABLED: "true",
    FREEMIUS_PRODUCTION_ENABLED: "false",
    FREEMIUS_PRODUCTION_CHECKOUT_ENABLED: "false",
    EF_CREDITS_BILLING_ENABLED: "false",
    FREEMIUS_SANDBOX_DB: createD1BindingStub(),
    FREEMIUS_SANDBOX_PRODUCT_ID: "48408",
    FREEMIUS_SANDBOX_PLAN_DEVELOPER_ID: "85616",
    FREEMIUS_SANDBOX_PLAN_PRO_ID: "85902",
    FREEMIUS_SANDBOX_PUBLIC_KEY: "sandbox-public-key",
    FREEMIUS_SANDBOX_API_KEY: "sandbox-api-key",
    FREEMIUS_SANDBOX_SECRET_KEY: "sandbox-secret-key",
  };
  assert.equal(getAuthFeatureStatus(base).efCreditsSandboxEnabled, true);
  assert.equal(getAuthFeatureStatus(base).efCreditsSandboxTopupsEnabled, false);
  assert.equal(getAuthFeatureStatus({
    ...base,
    FREEMIUS_PRODUCTION_ENABLED: "true",
  }).efCreditsSandboxEnabled, false);
});

test("authentication fails closed when AUTH_DB is not a D1 binding", () => {
  const secret = "a-long-test-secret-that-is-not-a-real-credential";
  assert.equal(getAuthFeatureStatus({ AUTH_DB: {}, BETTER_AUTH_SECRET: secret }).authConfigured, false);
  assert.equal(getAuthFeatureStatus({ AUTH_DB: { prepare() {} }, BETTER_AUTH_SECRET: secret }).authConfigured, false);
  assert.equal(getAuthFeatureStatus({ AUTH_DB: { batch() {} }, BETTER_AUTH_SECRET: secret }).authConfigured, false);
});

test("Google OAuth is enabled only when D1, the Better Auth secret, and both Google credentials exist", () => {
  const binding = createD1BindingStub();
  const partial = getAuthFeatureStatus({
    AUTH_DB: binding,
    BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
    GOOGLE_CLIENT_ID: "test-client-id",
  });
  assert.equal(partial.authConfigured, true);
  assert.equal(partial.googleEnabled, false);

  const ready = getAuthFeatureStatus({
    AUTH_DB: binding,
    BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
    BETTER_AUTH_URL: "https://exportflow.me",
    GOOGLE_CLIENT_ID: "test-client-id",
    GOOGLE_CLIENT_SECRET: "test-client-secret",
  });
  assert.equal(ready.authConfigured, true);
  assert.equal(ready.googleEnabled, true);
  assert.equal(ready.emailPasswordEnabled, false);
});

test("Google OAuth requires a verified provider email and explicit account linking", () => {
  const options = getAuthOptions({
    AUTH_DB: createD1BindingStub(),
    BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
    BETTER_AUTH_URL: "https://exportflow.me",
    GOOGLE_CLIENT_ID: "test-client-id",
    GOOGLE_CLIENT_SECRET: "test-client-secret",
  });

  assert.deepEqual(options.disabledPaths, ["/token"]);
  assert.equal(options.socialProviders.google.requireEmailVerification, true);
  assert.equal(options.account.accountLinking.enabled, true);
  assert.equal(options.account.accountLinking.disableImplicitLinking, true);
  assert.deepEqual(options.account.accountLinking.trustedProviders, ["google"]);
  assert.deepEqual(options.advanced.ipAddress.ipAddressHeaders, ["cf-connecting-ip"]);
  assert.equal(options.plugins.some((plugin) => plugin.id === "two-factor"), true);
});

test("email/password remains disabled until a Cloudflare Email binding and sender address exist", () => {
  const base = {
    AUTH_DB: createD1BindingStub(),
    BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
  };
  assert.equal(getAuthFeatureStatus(base).emailPasswordEnabled, false);
  assert.equal(getAuthFeatureStatus({
    ...base,
    EMAIL: { send() {} },
  }).emailPasswordEnabled, false);
  assert.equal(getAuthFeatureStatus({
    ...base,
    EMAIL: { send() {} },
    AUTH_EMAIL_FROM: "accounts@exportflow.me",
  }).emailPasswordEnabled, true);
  assert.equal(getAuthFeatureStatus({
    ...base,
    BETTER_AUTH_URL: "http://example.com",
  }).authConfigured, false);
  assert.equal(getAuthFeatureStatus({
    ...base,
    BETTER_AUTH_URL: "ftp://localhost/",
  }).authConfigured, false);
  assert.equal(getAuthFeatureStatus({
    ...base,
    BETTER_AUTH_URL: "https://user:pass@exportflow.me/",
  }).authConfigured, false);
  assert.equal(getAuthFeatureStatus({
    ...base,
    BETTER_AUTH_URL: "http://localhost:8787/",
  }).authConfigured, true);
});

test("Resend can deliver Preview account verification and password-reset emails to arbitrary recipients", async () => {
  const previousFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ id: "email_test_id" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const base = {
      AUTH_DB: createD1BindingStub(),
      BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
      AUTH_EMAIL_PROVIDER: "resend",
      AUTH_EMAIL_FROM: "ExportFlow <accounts@send.exportflow.me>",
      AUTH_EMAIL_REPLY_TO: "support@exportflow.me",
    };
    assert.equal(getAuthFeatureStatus(base).emailPasswordEnabled, false);
    assert.equal(getAuthFeatureStatus({ ...base, RESEND_API_KEY: "re_test_key" }).emailPasswordEnabled, true);

    const options = getAuthOptions({ ...base, RESEND_API_KEY: "re_test_key" });
    assert.equal(options.emailAndPassword.enabled, true);
    assert.equal(options.emailAndPassword.requireEmailVerification, true);
    assert.equal(options.emailVerification.sendOnSignUp, true);
    assert.equal(options.emailVerification.sendOnSignIn, true);
    await options.emailVerification.sendVerificationEmail({
      user: { email: "new-preview-user@example.net" },
      url: "https://preview.example/verify?token=safe-test-token",
    });
    await options.emailAndPassword.sendResetPassword({
      user: { email: "new-preview-user@example.net" },
      url: "https://preview.example/reset?token=safe-reset-token",
    });

    assert.equal(requests.length, 2);
    for (const request of requests) {
      assert.equal(request.url, "https://api.resend.com/emails");
      assert.equal(request.init.method, "POST");
      assert.equal(request.init.headers.authorization, "Bearer re_test_key");
      assert.equal(request.body.from, "ExportFlow <accounts@send.exportflow.me>");
      assert.equal(request.body.reply_to, "support@exportflow.me");
      assert.equal(request.body.to, "new-preview-user@example.net");
    }
    assert.match(requests[0].body.html, /safe-test-token/);
    for (const request of requests) {
      assert.ok(request.body.html.includes("https://raw.githubusercontent.com/hhameranede/exportflow/main/assets/exportflow-mark.svg"));
      assert.match(request.body.html, /alt="ExportFlow"/);
      assert.match(request.body.html, /ExportFlow · The execution layer for AI/);
      assert.match(request.body.html, /copy and paste this link/);
      assert.ok(request.body.text.includes("https://preview.example/"));
    }
    assert.match(requests[1].body.html, /safe-reset-token/);
    assert.equal(requests[0].body.subject, "Verify your ExportFlow email");
    assert.equal(requests[1].body.subject, "Reset your ExportFlow password");
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("Resend delivery errors fail closed without exposing provider response bodies", async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("private provider diagnostic", { status: 403 });
  try {
    const options = getAuthOptions({
      AUTH_DB: createD1BindingStub(),
      BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
      AUTH_EMAIL_PROVIDER: "resend",
      AUTH_EMAIL_FROM: "ExportFlow <accounts@send.exportflow.me>",
      AUTH_EMAIL_REPLY_TO: "support@exportflow.me",
      RESEND_API_KEY: "re_test_key",
    });
    await assert.rejects(
      options.emailVerification.sendVerificationEmail({
        user: { email: "new-preview-user@example.net" },
        url: "https://preview.example/verify?token=safe-test-token",
      }),
      (error) => {
        assert.match(error.message, /Resend HTTP 403/);
        assert.equal(error.message.includes("private provider diagnostic"), false);
        return true;
      },
    );
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("public auth config returns capability booleans only and never returns credentials", async () => {
  const env = {
    AUTH_DB: createD1BindingStub(),
    BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
    GOOGLE_CLIENT_ID: "test-client-id",
    GOOGLE_CLIENT_SECRET: "test-client-secret",
    AUTH_MIGRATION_TOKEN: "test-migration-token",
  };
  const response = await handleAuthRequest(
    new Request("https://exportflow.me/api/auth/config"),
    env,
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.authConfigured, true);
  assert.equal(body.authReady, false);
  assert.equal(body.googleEnabled, false);
  assert.equal(body.emailPasswordEnabled, false);
  assert.equal("migrationEnabled" in body, false);
  assert.equal(JSON.stringify(body).includes("test-client-secret"), false);
  assert.equal(JSON.stringify(body).includes("test-migration-token"), false);
});


test("public auth capabilities stay disabled until all required Better Auth D1 tables exist", async () => {
  const requiredTables = ["user", "session", "account", "verification", "twoFactor"];
  const response = await handleAuthRequest(
    new Request("https://exportflow.me/api/auth/config"),
    {
      AUTH_DB: createD1BindingStub(requiredTables),
      BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
      GOOGLE_CLIENT_ID: "test-client-id",
      GOOGLE_CLIENT_SECRET: "test-client-secret",
    },
  );
  const body = await response.json();
  assert.equal(body.authConfigured, true);
  assert.equal(body.authReady, true);
  assert.equal(body.googleEnabled, true);

  const incomplete = await handleAuthRequest(
    new Request("https://exportflow.me/api/auth/config"),
    {
      AUTH_DB: createD1BindingStub(["user", "session", "account"]),
      BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
      GOOGLE_CLIENT_ID: "test-client-id",
      GOOGLE_CLIENT_SECRET: "test-client-secret",
    },
  );
  const incompleteBody = await incomplete.json();
  assert.equal(incompleteBody.authConfigured, true);
  assert.equal(incompleteBody.authReady, false);
  assert.equal(incompleteBody.googleEnabled, false);
});

test("Better Auth account deletion requires email confirmation and server-side retention hooks", () => {
  const options = getAuthOptions({
    AUTH_DB: createD1BindingStub(["user", "session", "account", "verification", "twoFactor", "account_deletion_retention"]),
    BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
    BETTER_AUTH_URL: "https://exportflow.me",
  });
  assert.equal(options.user.deleteUser.enabled, true);
  assert.equal(typeof options.user.deleteUser.sendDeleteAccountVerification, "function");
  assert.equal(typeof options.user.deleteUser.beforeDelete, "function");
  assert.equal(typeof options.user.deleteUser.afterDelete, "function");
  assert.equal(typeof options.user.validateUserInfo, "function");
});

test("same-email deletion cooldown blocks new email/password and OAuth identities", async () => {
  const statements = [];
  const authDb = {
    prepare(sql) {
      const statement = {
        sql,
        params: [],
        bind(...params) { this.params = params; return this; },
        async first() {
          if (this.sql.includes("sqlite_master")) return { name: "account_deletion_retention" };
          if (this.sql.includes("SELECT expires_at FROM account_deletion_retention")) {
            assert.equal(this.params[0].length, 64, "only the keyed email fingerprint may be queried");
            assert.notEqual(this.params[0], "user@example.com");
            return { expires_at: "2027-01-01T00:00:00.000Z" };
          }
          return null;
        },
      };
      statements.push(statement);
      return statement;
    },
    async batch() { return []; },
  };
  const options = getAuthOptions({
    AUTH_DB: authDb,
    BETTER_AUTH_SECRET: "test-only-account-deletion-secret-that-is-long-enough",
    BETTER_AUTH_URL: "https://exportflow.me",
  });

  for (const source of [
    { action: "create-user", method: "email" },
    { action: "create-user", method: "google" },
  ]) {
    const result = await options.user.validateUserInfo({
      user: { email: "User@Example.com" },
      source,
    });
    assert.equal(result.error, "ACCOUNT_DELETION_COOLDOWN");
    assert.match(result.errorDescription, /current Free monthly period or verified paid subscription period/);
  }
  assert.equal(statements.filter((statement) => statement.sql.includes("SELECT expires_at FROM account_deletion_retention")).length, 2);
});

test("public auth config keeps account deletion disabled until both retention and tenant schemas are ready", async () => {
  const authTables = [
    "user", "session", "account", "verification", "twoFactor",
    "account_deletion_retention", "workspace_api_keys", "workspace_executions",
  ];
  const tenantObjects = [
    "tenants", "plan_policies", "tenant_request_usage", "tenant_memberships", "tenant_oauth_selections",
    "api_keys", "freemius_credit_grant_claims", "freemius_entitlements",
    "guard_tenant_membership_last_owner", "prevent_tenant_membership_identity_update",
    "prevent_tenant_membership_delete", "bump_tenant_membership_version_on_tenant_state_change",
  ];
  const response = await handleAuthRequest(
    new Request("https://exportflow.me/api/auth/config"),
    {
      AUTH_DB: createD1BindingStub(authTables),
      EXPORTFLOW_AUTH_DB: createD1BindingStub(tenantObjects),
      BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
      GOOGLE_CLIENT_ID: "test-client-id",
      GOOGLE_CLIENT_SECRET: "test-client-secret",
    },
  );
  const body = await response.json();
  assert.equal(body.authReady, true);
  assert.equal(body.accountDeletionReady, true);
});

test("public auth config fails closed when the D1 schema readiness query fails", async () => {
  const response = await handleAuthRequest(
    new Request("https://exportflow.me/api/auth/config"),
    {
      AUTH_DB: {
        prepare() {
          return {
            bind() { return this; },
            async all() { throw new Error("synthetic schema access failure"); },
          };
        },
        batch() {},
      },
      BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
      GOOGLE_CLIENT_ID: "test-client-id",
      GOOGLE_CLIENT_SECRET: "test-client-secret",
    },
  );
  const body = await response.json();
  assert.equal(body.authConfigured, true);
  assert.equal(body.authReady, false);
  assert.equal(body.googleEnabled, false);
});

test("auth configuration endpoint rejects non-GET methods", async () => {
  const response = await handleAuthRequest(
    new Request("https://exportflow.me/api/auth/config", { method: "POST" }),
    {},
  );
  assert.equal(response.status, 405);
});

test("Worker routes /api/auth before its generic GET-only fallback", async () => {
  const worker = createWorker();
  const config = await worker.fetch(new Request("https://exportflow.me/api/auth/config"));
  assert.equal(config.status, 200);
  const configBody = await config.json();
  assert.equal(configBody.authConfigured, false);

  const session = await worker.fetch(new Request("https://exportflow.me/api/auth/get-session"));
  assert.equal(session.status, 503);
  const sessionBody = await session.json();
  assert.equal(sessionBody.error, "AUTH_NOT_CONFIGURED");

  const admin = await worker.fetch(new Request("https://exportflow.me/api/v1/admin/tenants", {
    method: "POST",
    headers: { origin: "https://exportflow.me", "content-type": "application/json", "cf-connecting-ip": "203.0.113.10" },
    body: JSON.stringify({ planCode: "free" }),
  }));
  assert.equal(admin.status, 503);
  const adminBody = await admin.json();
  assert.equal(adminBody.error.code, "ADMIN_RATE_LIMIT_UNAVAILABLE");
});

test("Worker routes path-inserted OAuth discovery aliases through Better Auth", async () => {
  const worker = createWorker();
  const paths = [
    "/.well-known/oauth-authorization-server/api/auth",
    "/.well-known/openid-configuration/api/auth",
  ];

  for (const path of paths) {
    const response = await worker.fetch(new Request("https://exportflow.me" + path));
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.error, "AUTH_NOT_CONFIGURED");
  }

  const rejectedMethod = await worker.fetch(new Request(
    "https://exportflow.me/.well-known/oauth-authorization-server/api/auth",
    { method: "POST" },
  ));
  assert.equal(rejectedMethod.status, 405);
  assert.equal(rejectedMethod.headers.get("allow"), "GET, HEAD");
});

test("account API requests return 503 until the Better Auth schema is migrated", async () => {
  const response = await handleAuthRequest(
    new Request("https://exportflow.me/api/auth/get-session"),
    {
      AUTH_DB: createD1BindingStub(["user", "session", "account"]),
      BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
      GOOGLE_CLIENT_ID: "test-client-id",
      GOOGLE_CLIENT_SECRET: "test-client-secret",
    },
  );
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error, "AUTH_SCHEMA_NOT_READY");
});

test("weak migration secrets do not expose the schema migration route", async () => {
  const response = await handleAuthRequest(
    new Request("https://exportflow.me/api/auth/_ops/migrate", { method: "POST" }),
    {
      AUTH_DB: createD1BindingStub(),
      BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
      AUTH_MIGRATION_TOKEN: "short",
    },
  );
  assert.equal(response.status, 404);
});

test("schema migration route stays hidden unless dedicated auth storage and migration secret are configured", async () => {
  const response = await handleAuthRequest(
    new Request("https://exportflow.me/api/auth/_ops/migrate", { method: "POST" }),
    {},
  );
  assert.equal(response.status, 404);
});


test("platform owner authorization fails closed when owner allowlist is absent", async () => {
  const response = await authorizePlatformOwner(
    new Request("https://exportflow.me/api/v1/admin/tenants", {
      method: "POST",
      headers: { origin: "https://exportflow.me" },
    }),
    {
      AUTH_DB: createD1BindingStub(["user", "session", "account", "verification", "twoFactor"]),
      BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
    },
  );
  assert.deepEqual(response, { allowed: false });
});

test("platform owner authorization fails closed when auth schema is incomplete", async () => {
  const response = await authorizePlatformOwner(
    new Request("https://exportflow.me/api/v1/admin/tenants", {
      method: "POST",
      headers: { origin: "https://exportflow.me" },
    }),
    {
      AUTH_DB: createD1BindingStub(["user", "session", "account"]),
      BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
      EXPORTFLOW_OWNER_USER_IDS: "owner_user_id",
    },
  );
  assert.deepEqual(response, { allowed: false });
});
test("Tenant OAuth remains unavailable until all required D1 tables and triggers exist", async () => {
  const authTables = [
    "user", "session", "account", "verification", "twoFactor",
    "jwks", "oauthClient", "oauthResource", "oauthClientResource",
    "oauthRefreshToken", "oauthAccessToken", "oauthConsent", "oauthClientAssertion",
  ];
  const tenantTables = [
    "tenants", "plan_policies", "tenant_request_usage",
    "tenant_memberships", "tenant_oauth_selections",
  ];
  const tenantTriggers = [
    "guard_tenant_membership_last_owner",
    "prevent_tenant_membership_identity_update",
    "prevent_tenant_membership_delete",
    "bump_tenant_membership_version_on_tenant_state_change",
  ];
  const env = {
    AUTH_DB: createD1BindingStub(authTables),
    EXPORTFLOW_AUTH_DB: createD1BindingStub([...tenantTables, ...tenantTriggers.slice(0, -1)]),
    BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
    BETTER_AUTH_URL: "https://auth-acceptance.hhameranede.workers.dev",
    MCP_RESOURCE_URL: "https://mcp-acceptance.hhameranede.workers.dev/mcp",
  };

  const configResponse = await handleAuthRequest(
    new Request(env.BETTER_AUTH_URL + "/api/auth/config"),
    env,
  );
  const config = await configResponse.json();
  assert.equal(config.authReady, true);
  assert.equal(config.tenantOAuthConfigured, false);
  assert.equal(config.oauthReady, false);

  const oauthResponse = await handleAuthRequest(
    new Request(env.BETTER_AUTH_URL + "/api/auth/oauth2/register", { method: "POST" }),
    env,
  );
  assert.equal(oauthResponse.status, 503);
  const body = await oauthResponse.json();
  assert.equal(body.error, "TENANT_OAUTH_SCHEMA_NOT_READY");
});

test("OAuth endpoints derive from the configured Auth and MCP origins", () => {
  const endpoints = getOAuthRuntimeConfig({
    BETTER_AUTH_URL: "https://auth-acceptance.hhameranede.workers.dev",
    MCP_RESOURCE_URL: "https://mcp-acceptance.hhameranede.workers.dev/mcp",
  });
  assert.equal(endpoints.issuer, "https://auth-acceptance.hhameranede.workers.dev/api/auth");
  assert.equal(endpoints.jwksUrl, "https://auth-acceptance.hhameranede.workers.dev/api/auth/jwks");
  assert.equal(endpoints.resource, "https://mcp-acceptance.hhameranede.workers.dev/mcp");
  assert.equal(endpoints.resourceMetadataUrl, "https://mcp-acceptance.hhameranede.workers.dev/.well-known/oauth-protected-resource/mcp");
});

test("OAuth endpoints reject non-HTTPS, credential-bearing, or unexpected paths", () => {
  assert.throws(() => getOAuthRuntimeConfig({ BETTER_AUTH_URL: "http://auth.example.test" }));
  assert.throws(() => getOAuthRuntimeConfig({ BETTER_AUTH_URL: "https://user:pass@auth.example.test" }));
  assert.throws(() => getOAuthRuntimeConfig({ MCP_RESOURCE_URL: "https://mcp.example.test/other" }));
});

test("email/password is enabled without email delivery only on the isolated acceptance Worker", () => {
  const env = {
    AUTH_DB: createD1BindingStub(),
    BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
    BETTER_AUTH_URL: "https://exportflow-auth-acceptance-20261122.hhameranede.workers.dev",
    MCP_RESOURCE_URL: "https://exportflow-mcp-acceptance-20261122.hhameranede.workers.dev/mcp",
    EXPORTFLOW_ACCEPTANCE_MODE: "true",
  };
  const status = getAuthFeatureStatus(env);
  assert.equal(status.authConfigured, true);
  assert.equal(status.emailPasswordEnabled, true);
  const options = getAuthOptions(env);
  assert.equal(options.emailAndPassword.enabled, true);
  assert.equal(options.emailAndPassword.requireEmailVerification, false);
  assert.equal(options.emailVerification, undefined);

  const productionLike = getAuthFeatureStatus({
    ...env,
    BETTER_AUTH_URL: "https://exportflow.me",
  });
  assert.equal(productionLike.emailPasswordEnabled, false);

  const untrustedWorkerOrigin = getAuthFeatureStatus({
    ...env,
    BETTER_AUTH_URL: "https://another-worker.hhameranede.workers.dev",
  });
  assert.equal(untrustedWorkerOrigin.emailPasswordEnabled, false);

  const mismatchedMcpResource = getAuthFeatureStatus({
    ...env,
    MCP_RESOURCE_URL: "https://other-mcp.hhameranede.workers.dev/mcp",
  });
  assert.equal(mismatchedMcpResource.emailPasswordEnabled, false);
});


test("Google OAuth and email/password can be enabled together and dispatch auth messages through the Email binding", async () => {
  const sent = [];
  const env = {
    AUTH_DB: createD1BindingStub(),
    BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
    BETTER_AUTH_URL: "https://exportflow.me",
    GOOGLE_CLIENT_ID: "synthetic-google-client-id",
    GOOGLE_CLIENT_SECRET: "synthetic-google-client-secret",
    EMAIL: {
      async send(message) {
        sent.push(message);
        return { messageId: "synthetic-message-" + sent.length };
      },
    },
    AUTH_EMAIL_FROM: "accounts@exportflow.me",
  };

  const status = getAuthFeatureStatus(env);
  assert.equal(status.authConfigured, true);
  assert.equal(status.googleEnabled, true);
  assert.equal(status.emailPasswordEnabled, true);

  const options = getAuthOptions(env);
  assert.equal(options.socialProviders.google.clientId, env.GOOGLE_CLIENT_ID);
  assert.equal(options.socialProviders.google.clientSecret, env.GOOGLE_CLIENT_SECRET);
  assert.equal(options.socialProviders.google.requireEmailVerification, true);
  assert.equal(options.emailAndPassword.enabled, true);
  assert.equal(options.emailAndPassword.requireEmailVerification, true);
  assert.equal(typeof options.emailAndPassword.sendResetPassword, "function");
  assert.equal(typeof options.emailVerification.sendVerificationEmail, "function");

  const user = { email: "synthetic-user@example.test" };
  await options.emailVerification.sendVerificationEmail({
    user,
    url: "https://exportflow.me/api/auth/verify-email?token=synthetic-verification-token",
  });
  await options.emailAndPassword.sendResetPassword({
    user,
    url: "https://exportflow.me/reset-password?token=synthetic-reset-token",
  });

  assert.equal(sent.length, 2);
  assert.deepEqual(sent.map((message) => ({
    from: message.from,
    to: message.to,
    subject: message.subject,
  })), [
    {
      from: "accounts@exportflow.me",
      to: "synthetic-user@example.test",
      subject: "Verify your ExportFlow email",
    },
    {
      from: "accounts@exportflow.me",
      to: "synthetic-user@example.test",
      subject: "Reset your ExportFlow password",
    },
  ]);
  assert.match(sent[0].html, /synthetic-verification-token/);
  assert.match(sent[1].text, /synthetic-reset-token/);
});


test("OAuth unavailable page respects the strict Content Security Policy without inline styles", async () => {
  const response = await handleOAuthBrowserPage(
    new Request("https://exportflow.test/oauth/consent"),
    {},
  );
  assert.ok(response, "OAuth consent route should be handled");
  assert.equal(response.status, 503);
  const html = await response.text();
  assert.match(html, /<h1 class="ef-auth-title">Authorization unavailable<\/h1>/);
  assert.match(html, /href="\/assets\/marketing\.css\?v=9"/);
  assert.doesNotMatch(html, /\sstyle\s*=/i, "OAuth fail-closed page must not use inline style attributes");
  assert.match(html, /account authorization is not initialized yet|configured OAuth endpoints are invalid/i);
});


test("Worker routes every localized OAuth browser page through the auth handler before site fallback", async () => {
  const worker = createWorker();
  const locales = ["en", "ar", "fr", "es", "de", "pt", "zh", "ja"];
  const paths = ["/oauth/consent"];

  for (const locale of locales) {
    for (const path of paths) {
      const response = await worker.fetch(
        new Request("https://exportflow.me/" + locale + path),
      );
      assert.equal(response.status, 503, locale + path + " must reach the OAuth fail-closed handler");
      const html = await response.text();
      assert.match(html, new RegExp('<html lang="' + locale + '"'));
      if (locale === "ar") assert.match(html, /<html lang="ar" dir="rtl">/);
      assert.match(html, /Authorization unavailable/);
    }
  }
});

test("localized OAuth browser routes are handled by the OAuth fail-closed page", async () => {
  const locales = ["en", "ar", "fr", "es", "de", "pt", "zh", "ja"];
  const paths = ["/oauth/consent", "/oauth/select-tenant"];

  for (const locale of locales) {
    for (const path of paths) {
      const response = await handleOAuthBrowserPage(
        new Request("https://exportflow.test/" + locale + path),
        {},
      );
      assert.ok(response, locale + path + " should be handled by the OAuth browser route");
      assert.equal(response.status, 503, locale + path + " must fail closed while authorization storage is unavailable");
      const html = await response.text();
      assert.match(html, new RegExp('<html lang="' + locale + '"'));
      if (locale === "ar") assert.match(html, /<html lang="ar" dir="rtl">/);
      assert.ok(html.includes('<h1 class="ef-auth-title">Authorization unavailable'), locale + path + " must show the unavailable heading");
      assert.match(html, /account authorization is not initialized yet|configured OAuth endpoints are invalid/i);
      assert.doesNotMatch(html, /style=/i);
    }
  }
});


test("OAuth browser no longer exposes a workspace-selection step", async () => {
  const response = await handleOAuthBrowserPage(
    new Request("https://exportflow.test/oauth/select-tenant"),
    {},
  );
  assert.equal(response, null);
});

test("account and session creation hooks provision personal workspaces when tenant D1 is configured", () => {
  const options = getAuthOptions({
    AUTH_DB: createD1BindingStub(),
    EXPORTFLOW_AUTH_DB: createD1BindingStub(),
    BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
    BETTER_AUTH_URL: "https://exportflow.me",
  });
  assert.equal(typeof options.databaseHooks.user.create.after, "function");
  assert.equal(typeof options.databaseHooks.session.create.after, "function");

  const withoutTenantDatabase = getAuthOptions({
    AUTH_DB: createD1BindingStub(),
    BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
    BETTER_AUTH_URL: "https://exportflow.me",
  });
  assert.equal(withoutTenantDatabase.databaseHooks, undefined);
});


test("OAuth browser authorization accepts only the configured resource while tolerating identical repeated resource parameters", async () => {
  const { isSupportedOAuthAuthorizationRequest } = await import("../src/core/auth-app.js");
  const valid = new URLSearchParams();
  valid.append("sig", "signed");
  valid.append("response_type", "code");
  valid.append("code_challenge_method", "S256");
  valid.append("code_challenge", "challenge");
  valid.append("resource", "https://mcp.exportflow.me/mcp");
  assert.equal(isSupportedOAuthAuthorizationRequest(valid, "https://mcp.exportflow.me/mcp"), true);

  valid.append("resource", "https://mcp.exportflow.me/mcp");
  assert.equal(isSupportedOAuthAuthorizationRequest(valid, "https://mcp.exportflow.me/mcp"), true,
    "identical duplicate resource indicators must not break the same single-resource authorization");
  valid.append("resource", "https://other.example/mcp");
  assert.equal(isSupportedOAuthAuthorizationRequest(valid, "https://mcp.exportflow.me/mcp"), false,
    "a different resource must remain rejected");
  assert.equal(isSupportedOAuthAuthorizationRequest(new URLSearchParams("sig=x&response_type=code&code_challenge_method=S256&code_challenge=abc"), "https://mcp.exportflow.me/mcp"), true,
    "resource omission is valid under RFC 8707");
});


test("OAuth consent accepts Monitoring-only capability grants", async () => {
  const { MCP_CONSENT_CAPABILITY_SCOPES } = await import("../src/core/auth-app.js");
  assert.equal(MCP_CONSENT_CAPABILITY_SCOPES.has("monitors:read"), true);
  assert.equal(MCP_CONSENT_CAPABILITY_SCOPES.has("monitors:write"), true);
  assert.equal(MCP_CONSENT_CAPABILITY_SCOPES.has("unknown:scope"), false);
});


test("OAuth consent reference is versioned per selected tenant for one-time contract re-consent", async () => {
  const { buildTenantOAuthConsentReference, MCP_CONSENT_CONTRACT_VERSION } =
    await import("../src/core/tenant-membership.js");
  assert.equal(MCP_CONSENT_CONTRACT_VERSION, "2026-12-30-v2");
  assert.equal(
    buildTenantOAuthConsentReference("tenant_personal_123"),
    "tenant_personal_123::exportflow-mcp-consent::2026-12-30-v2",
  );
  assert.notEqual(
    buildTenantOAuthConsentReference("tenant_personal_123"),
    buildTenantOAuthConsentReference("tenant_personal_456"),
    "consent must remain isolated to the selected tenant",
  );
});


test("repeated sign-in session hook provisions a workspace without touching EF Credits", async () => {
  const queries = [];
  const tenantDb = {
    prepare(sql) {
      queries.push(sql);
      return {
        bind() { return this; },
        async first() {
          if (sql.includes("FROM tenant_memberships AS m")) {
            return {
              membership_id: "membership_existing",
              tenant_id: "tenant_existing",
              role: "owner",
              status: "active",
            };
          }
          throw new Error("Unexpected query in credit-neutral session hook test.");
        },
        async all() { return { results: [] }; },
      };
    },
    async batch() { throw new Error("Existing membership must not need workspace writes."); },
  };
  const options = getAuthOptions({
    AUTH_DB: createD1BindingStub(),
    EXPORTFLOW_AUTH_DB: tenantDb,
    BETTER_AUTH_SECRET: "a-long-test-secret-that-is-not-a-real-credential",
    BETTER_AUTH_URL: "https://exportflow.me",
  });
  assert.equal(typeof options.databaseHooks.session.create.after, "function");
  queries.length = 0;
  await options.databaseHooks.session.create.after({ userId: "user_existing" });
  assert.equal(queries.some((sql) => /tenant_credit_accounts|tenant_credit_ledger|credit_ledger/i.test(sql)), false);
  assert.equal(queries.length, 1, "reconnect session provisioning should only revalidate the existing membership");
});
