import { handleFreemiusProductionWebhook } from "../../src/core/freemius-production.js";

const NOW = "2026-12-17T00:05:00.000Z";
const SECRET = "isolated-freemius-license-acceptance-secret";

function assert(condition, message) {
  if (!condition) throw new Error("FREEMIUS_LICENSE_LIFECYCLE_ACCEPTANCE_ASSERTION: " + message);
}
async function first(db, sql, ...values) {
  return db.prepare(sql).bind(...values).first();
}
async function run(db, sql, ...values) {
  return db.prepare(sql).bind(...values).run();
}

export async function insertAcceptanceAuthUsers(authDb, { userId, email, newOwnerUserId, newOwnerEmail, now }) {
  const schema = await authDb.prepare("PRAGMA table_info(user)").all();
  const columns = new Set((schema?.results || []).map((column) => column.name));
  for (const required of ["id", "name", "email", "emailVerified", "createdAt", "updatedAt"]) {
    assert(columns.has(required), "Existing Better Auth user schema is missing required column: " + required);
  }
  await authDb.batch([
    authDb.prepare("INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?1,?2,?3,1,?4,?4)")
      .bind(userId, "ExportFlow Acceptance", email, now),
    authDb.prepare("INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?1,?2,?3,1,?4,?4)")
      .bind(newOwnerUserId, "ExportFlow Acceptance", newOwnerEmail, now),
  ]);
}

export async function cleanupAcceptanceAuthUsers(authDb, { userId, newOwnerUserId }) {
  await run(authDb, "DELETE FROM user WHERE id IN (?1,?2)", userId, newOwnerUserId);
  const remaining = await first(authDb,
    "SELECT COUNT(*) AS count FROM user WHERE id IN (?1,?2)", userId, newOwnerUserId);
  assert(Number(remaining?.count ?? -1) === 0, "Run-scoped synthetic Auth users were not removed.");
}
function hex(bytes) {
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function signedRequest(body) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const signature = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return new Request("https://exportflow.me/api/webhooks/freemius", {
    method: "POST",
    headers: { "content-type": "application/json", "x-signature": signature },
    body,
  });
}

export async function runFreemiusLicenseLifecycleAcceptance({ db, authDb = db, runId } = {}) {
  assert(db && typeof db.prepare === "function" && typeof db.batch === "function",
    "A real Cloudflare D1 tenant binding is required.");
  assert(authDb && typeof authDb.prepare === "function" && typeof authDb.batch === "function",
    "A real Cloudflare D1 auth binding is required.");
  assert(typeof runId === "string" && /^[A-Za-z0-9_-]{1,24}$/.test(runId),
    "Acceptance runId is invalid.");

  const tenantId = "qa_license_" + runId;
  const newOwnerTenantId = "qa_license_new_owner_" + runId;
  const userId = "qa_license_user_" + runId;
  const newOwnerUserId = "qa_license_new_user_" + runId;
  const email = "license-owner-" + runId + "@example.invalid";
  const newOwnerEmail = "license-new-owner-" + runId + "@example.invalid";
  const licenseId = String(9000000000 + Number(runId.replace(/\D/g, "").slice(-8)));
  const productId = "48408";
  const developerPlanId = "85616";
  const proPlanId = "85902";

  const ledgerBefore = Number((await first(db,
    "SELECT COUNT(*) AS count FROM credit_ledger_entries"))?.count ?? -1);
  const grantReceiptsBefore = Number((await first(db,
    "SELECT COUNT(*) AS count FROM freemius_credit_grant_receipts"))?.count ?? -1);
  assert(ledgerBefore >= 0 && grantReceiptsBefore >= 0,
    "Could not read pre-test EF ledger/grant receipt baselines.");

  await insertAcceptanceAuthUsers(authDb, { userId, email, newOwnerUserId, newOwnerEmail, now: NOW });
  try {
  await run(db,
    "INSERT INTO tenants (tenant_id,plan_code,status,created_at,updated_at) VALUES (?1,'free','active',?2,?2)",
    tenantId, NOW);
  await run(db,
    "INSERT INTO tenants (tenant_id,plan_code,status,created_at,updated_at) VALUES (?1,'free','active',?2,?2)",
    newOwnerTenantId, NOW);
  await run(db,
    "INSERT INTO tenant_memberships (membership_id,user_id,tenant_id,role,status,created_by,created_at,updated_at) " +
    "VALUES (?1,?2,?3,'owner','active',?2,?4,?4)",
    "membership_" + runId, userId, tenantId, NOW);
  await run(db,
    "INSERT INTO tenant_memberships (membership_id,user_id,tenant_id,role,status,created_by,created_at,updated_at) " +
    "VALUES (?1,?2,?3,'owner','active',?2,?4,?4)",
    "membership_new_" + runId, newOwnerUserId, newOwnerTenantId, NOW);

  let purchaseState = {
    email,
    planId: developerPlanId,
    expiration: null,
    isCanceled: false,
  };
  let purchaseLookups = 0;
  class MockFreemius {
    constructor(config) {
      assert(config.productId === productId, "Unexpected Freemius product configuration.");
      this.purchase = {
        async retrievePurchase(requestedLicenseId) {
          purchaseLookups += 1;
          const state = { ...purchaseState };
          return {
            toData() {
              return {
                licenseId: requestedLicenseId,
                email: state.email,
                planId: state.planId,
                pricingId: "501",
                userId: "7001",
              };
            },
            toEntitlementRecord() {
              return {
                fsLicenseId: requestedLicenseId,
                fsPlanId: state.planId,
                fsPricingId: "501",
                fsUserId: "7001",
                type: "subscription",
                expiration: state.expiration,
                isCanceled: state.isCanceled,
                createdAt: NOW,
              };
            },
          };
        },
      };
    }
  }

  const env = {
    FREEMIUS_PRODUCTION_ENABLED: "true",
    FREEMIUS_PRODUCT_ID: productId,
    FREEMIUS_PLAN_DEVELOPER_ID: developerPlanId,
    FREEMIUS_PLAN_PRO_ID: proPlanId,
    FREEMIUS_PUBLIC_KEY: "pk_isolated_acceptance",
    FREEMIUS_API_KEY: "mocked-freemius-api-key",
    FREEMIUS_SECRET_KEY: SECRET,
    EF_CREDITS_BILLING_ENABLED: "false",
    AUTH_DB: authDb,
    EXPORTFLOW_AUTH_DB: db,
  };

  let eventIndex = 0;
  let lastBody = "";
  async function deliver(type, { deleted = false, duplicate = false } = {}) {
    let body;
    if (duplicate) {
      body = lastBody;
    } else {
      eventIndex += 1;
      const event = {
        id: "license-lifecycle-" + runId + "-" + eventIndex,
        timestamp: "2026-12-17T00:05:" + String(eventIndex).padStart(2, "0") + ".000Z",
        type,
        ...(deleted
          ? { data: { license_id: licenseId } }
          : { objects: { license: { id: licenseId } } }),
      };
      body = JSON.stringify(event);
      lastBody = body;
    }
    const response = await handleFreemiusProductionWebhook(await signedRequest(body), env, {
      FreemiusClient: MockFreemius,
      now: () => NOW,
      fetchImpl: async () => new Response("unexpected provider request", { status: 500 }),
    });
    const result = await response.json();
    return { status: response.status, result };
  }
  async function entitlement() {
    return await first(db,
      "SELECT tenant_id,user_id,plan_id,plan_code,expiration,is_canceled " +
      "FROM freemius_entitlements WHERE license_id=?1", licenseId);
  }
  async function expectProcessed(type) {
    const response = await deliver(type);
    assert(response.status === 200 && response.result?.ok === true,
      type + " was not processed: " + JSON.stringify(response.result));
  }

  await expectProcessed("license.created");
  let current = await entitlement();
  assert(current?.tenant_id === tenantId && current?.user_id === userId &&
    current?.plan_id === developerPlanId && current?.plan_code === "developer" &&
    current?.is_canceled === 0,
    "Created event did not persist the verified Developer entitlement.");

  purchaseState = { ...purchaseState, planId: proPlanId };
  await expectProcessed("license.plan.changed");
  current = await entitlement();
  assert(current?.plan_id === proPlanId && current?.plan_code === "pro",
    "Plan change did not reconcile to the verified Pro plan.");
  const lookupsAfterPlanChange = purchaseLookups;
  const duplicate = await deliver("license.plan.changed", { duplicate: true });
  assert(duplicate.status === 200 && duplicate.result?.duplicate === true &&
    purchaseLookups === lookupsAfterPlanChange,
    "Duplicate license event was not idempotent.");

  purchaseState = { ...purchaseState, isCanceled: true, expiration: "2027-01-17T00:00:00.000Z" };
  await expectProcessed("license.cancelled");
  current = await entitlement();
  assert(current?.is_canceled === 1 && current?.expiration === "2027-01-17T00:00:00.000Z",
    "Cancellation did not preserve verified paid-through expiry.");

  purchaseState = { ...purchaseState, expiration: "2027-02-17T00:00:00.000Z" };
  await expectProcessed("license.extended");
  assert((await entitlement())?.expiration === "2027-02-17T00:00:00.000Z",
    "License extension was not persisted.");

  purchaseState = { ...purchaseState, expiration: "2027-01-20T00:00:00.000Z" };
  await expectProcessed("license.shortened");
  assert((await entitlement())?.expiration === "2027-01-20T00:00:00.000Z",
    "License shortening was not persisted.");

  purchaseState = { ...purchaseState, isCanceled: true, expiration: "2026-12-01T00:00:00.000Z" };
  await expectProcessed("license.expired");
  current = await entitlement();
  assert(current?.is_canceled === 1 && current?.expiration === "2026-12-01T00:00:00.000Z",
    "Expired license state was not reconciled.");

  purchaseState = { ...purchaseState, isCanceled: false, expiration: "2027-02-20T00:00:00.000Z" };
  await expectProcessed("license.activated");
  assert((await entitlement())?.is_canceled === 0,
    "Activation did not restore the verified active state.");

  purchaseState = { ...purchaseState, isCanceled: true };
  await expectProcessed("license.deactivated");
  assert((await entitlement())?.is_canceled === 1,
    "Deactivation did not persist the verified canceled state.");

  await expectProcessed("license.quota.changed");
  current = await entitlement();
  assert(current?.plan_code === "pro" && current?.plan_id === proPlanId,
    "Quota change unexpectedly altered the plan mapping.");

  await expectProcessed("license.updated");
  current = await entitlement();
  assert(current?.plan_code === "pro" && current?.is_canceled === 1,
    "Generic license update did not refresh the provider snapshot.");

  const beforeOwnershipChange = { ...current };
  purchaseState = { ...purchaseState, email: newOwnerEmail };
  const ownership = await deliver("license.ownership.changed");
  assert(ownership.status === 200 && ownership.result?.manualReview === true,
    "Ownership change must fail closed to manual review.");
  current = await entitlement();
  assert(JSON.stringify(current) === JSON.stringify(beforeOwnershipChange),
    "Ownership change moved or rewrote the existing entitlement.");

  const deleted = await deliver("license.deleted", { deleted: true });
  assert(deleted.status === 200 && deleted.result?.ok === true,
    "License deletion did not complete.");
  assert(await entitlement() === null,
    "Deleted license entitlement remains active.");
  const tombstone = await first(db,
    "SELECT license_id FROM freemius_deleted_licenses WHERE license_id=?1", licenseId);
  assert(tombstone?.license_id === licenseId, "Deleted-license tombstone was not persisted.");

  const stale = await deliver("license.created");
  assert(stale.status === 200 && stale.result?.manualReview === true,
    "Stale create-after-delete event did not fail closed.");

  const eventCounts = await first(db,
    "SELECT COUNT(*) AS total, " +
    "SUM(CASE WHEN processing_status='processed' THEN 1 ELSE 0 END) AS processed, " +
    "SUM(CASE WHEN processing_status='manual_review' THEN 1 ELSE 0 END) AS manual_review " +
    "FROM freemius_webhook_events WHERE license_id=?1", licenseId);
  assert(Number(eventCounts?.total) === 13 &&
    Number(eventCounts?.processed) === 11 &&
    Number(eventCounts?.manual_review) === 2,
    "Append-only lifecycle webhook receipt counts/statuses do not match expectations.");

  const ledgerAfter = Number((await first(db,
    "SELECT COUNT(*) AS count FROM credit_ledger_entries"))?.count ?? -1);
  const grantReceiptsAfter = Number((await first(db,
    "SELECT COUNT(*) AS count FROM freemius_credit_grant_receipts"))?.count ?? -1);
  assert(ledgerAfter === ledgerBefore,
    "License lifecycle events unexpectedly wrote EF ledger entries.");
  assert(grantReceiptsAfter === grantReceiptsBefore,
    "License lifecycle events unexpectedly created EF grant receipts.");

  const accountRows = await db.prepare(
    "SELECT tenant_id,available_balance,reserved_balance,consumed_lifetime " +
    "FROM tenant_credit_accounts WHERE tenant_id IN (?1,?2) ORDER BY tenant_id",
  ).bind(tenantId, newOwnerTenantId).all();
  const accounts = accountRows?.results || [];
  assert(accounts.length === 2 && accounts.every(row =>
    row.available_balance === 0 && row.reserved_balance === 0 && row.consumed_lifetime === 0),
  "Lifecycle-only tenants must retain zero EF balances.");

  return {
    passed: true,
    eventReceipts: Number(eventCounts.total),
    processedEvents: Number(eventCounts.processed),
    manualReviewEvents: Number(eventCounts.manual_review),
    duplicateDeliveryIdempotent: true,
    ownershipChangeManualReview: true,
    deletedLicenseTombstone: true,
    ledgerEntriesBefore: ledgerBefore,
    ledgerEntriesAfter: ledgerAfter,
    grantReceiptsBefore: grantReceiptsBefore,
    grantReceiptsAfter: grantReceiptsAfter,
    purchaseLookups,
    final: { entitlementRemaining: 0, tenantCreditBalances: accounts },
  };
  } finally {
    await cleanupAcceptanceAuthUsers(authDb, { userId, newOwnerUserId });
  }
}
