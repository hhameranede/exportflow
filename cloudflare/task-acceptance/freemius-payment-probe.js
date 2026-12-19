import { handleFreemiusPaymentWebhook } from "../../src/core/freemius-payment-events.js";
import { createCreditLedger } from "../../src/core/credit-ledger.js";

const PRODUCT_ID = "48408";
const PLAN_ID = "85616";
const PRICING_ID = "501";
const FREEMIUS_USER_ID = "7001";
const SECRET = "exportflow-isolated-payment-acceptance-secret";
const API_KEY = "exportflow-isolated-payment-acceptance-api-key";
const NOW = "2026-12-11T00:00:00.000Z";
const MONTHLY_ALLOWANCE = 5000;

function assert(condition, message) {
  if (!condition) throw new Error("FREEMIUS_PAYMENT_ACCEPTANCE_ASSERTION: " + message);
}

async function first(db, sql, ...values) {
  return db.prepare(sql).bind(...values).first();
}

async function all(db, sql, ...values) {
  return (await db.prepare(sql).bind(...values).all())?.results || [];
}

async function run(db, sql, ...values) {
  return db.prepare(sql).bind(...values).run();
}

function idFor(base, offset = 0) {
  return String(BigInt(base) + BigInt(offset));
}

function payment(id, overrides = {}) {
  return {
    id: String(id),
    plugin_id: PRODUCT_ID,
    license_id: overrides.license_id,
    plan_id: PLAN_ID,
    pricing_id: PRICING_ID,
    user_id: FREEMIUS_USER_ID,
    bound_payment_id: null,
    gross: 19,
    currency: "usd",
    environment: 0,
    type: "payment",
    subscription_id: "7000000000000000001",
    billing_cycle: 1,
    is_renewal: false,
    created: "2026-12-11 00:00:00",
    ...overrides,
  };
}

async function signedRequest(event, valid = true) {
  const body = JSON.stringify(event);
  let signature = "0".repeat(64);
  if (valid) {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const digest = new Uint8Array(await crypto.subtle.sign(
      "HMAC", key, new TextEncoder().encode(body),
    ));
    signature = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  return new Request("https://exportflow.me/api/webhooks/freemius", {
    method: "POST",
    headers: { "content-type": "application/json", "x-signature": signature },
    body,
  });
}

export async function runFreemiusPaymentAcceptance({ db, runId } = {}) {
  assert(db && typeof db.prepare === "function" && typeof db.batch === "function",
    "A real Cloudflare D1 binding is required.");
  assert(typeof runId === "string" && /^[A-Za-z0-9_-]{1,24}$/.test(runId),
    "Acceptance runId is invalid.");

  const runDigits = runId.replace(/[^0-9]/g, "").slice(-12);
  assert(runDigits.length > 0, "Acceptance runId must contain digits.");
  const paymentBase = idFor("9000000000000000000", Number(runDigits) * 10);
  const licenseId = idFor("8000000000000000000", Number(runDigits));
  const tenantId = "qa_freemius_payment_" + runId;
  const userId = "qa_freemius_user_" + runId;
  const createdAt = NOW;
  const policyVersion = "freemius-acceptance-" + runId;
  const paymentId = idFor(paymentBase, 1);
  const grantIdempotencyKey = "freemius-payment-" + paymentId;
  const beforeLedger = Number((await first(db,
    "SELECT COUNT(*) AS count FROM credit_ledger_entries",
  ))?.count ?? -1);
  assert(beforeLedger >= 0, "Could not read the Acceptance EF Credits ledger baseline.");

  let tenantCreated = false;
  let entitlementCreated = false;
  let report;
  try {
    const existing = await first(db,
      "SELECT tenant_id FROM tenants WHERE tenant_id = ?1 LIMIT 1", tenantId);
    assert(!existing, "Synthetic tenant already exists; refusing to reuse Acceptance data.");
    const activePlan = await first(db,
      "SELECT plan_code FROM plan_policies WHERE plan_code = 'qa_daily' AND status = 'active' LIMIT 1");
    assert(activePlan?.plan_code === "qa_daily", "The isolated QA plan is not active.");
    const activeCreditPolicy = await first(db,
      "SELECT policy_version FROM credit_rate_policies WHERE status = 'active' LIMIT 1");
    assert(!activeCreditPolicy, "An active credit policy already exists; refusing to change shared Acceptance policy state.");
    await run(db,
      "INSERT OR IGNORE INTO plan_policies (plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at) " +
      "VALUES ('developer', 'monthly', 100, 'freemius-acceptance-quota-v1', 'active', ?1, ?1)",
      createdAt);
    await run(db,
      "INSERT INTO credit_rate_policies (policy_version, status, effective_at, created_at) VALUES (?1, 'draft', ?2, ?2)",
      policyVersion, createdAt);
    await run(db,
      "INSERT INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) " +
      "VALUES (?1,'fetch','page',10,'exact',0,100,'active')",
      policyVersion);
    await run(db,
      "INSERT INTO credit_plan_grants (plan_code, policy_version, monthly_allowance, effective_at, status) " +
      "VALUES ('developer', ?1, ?2, ?3, 'draft')",
      policyVersion, MONTHLY_ALLOWANCE, createdAt);
    await run(db,
      "UPDATE credit_plan_grants SET status = 'active' WHERE plan_code = 'developer' AND policy_version = ?1",
      policyVersion);
    await run(db,
      "UPDATE credit_rate_policies SET status = 'active' WHERE policy_version = ?1",
      policyVersion);

    await run(db,
      "INSERT INTO tenants (tenant_id, plan_code, status, created_at, updated_at) VALUES (?1, 'qa_daily', 'active', ?2, ?2)",
      tenantId, createdAt);
    tenantCreated = true;

    await run(db,
      "INSERT INTO freemius_entitlements " +
      "(license_id, tenant_id, user_id, product_id, plan_id, plan_code, pricing_id, freemius_user_id, " +
      "entitlement_type, expiration, is_canceled, created_at, updated_at) " +
      "VALUES (?1, ?2, ?3, ?4, ?5, 'developer', ?6, ?7, 'subscription', NULL, 0, ?8, ?8)",
      licenseId, tenantId, userId, PRODUCT_ID, PLAN_ID, PRICING_ID, FREEMIUS_USER_ID, createdAt);
    entitlementCreated = true;

    const accountBefore = await first(db,
      "SELECT available_balance, reserved_balance, consumed_lifetime FROM tenant_credit_accounts WHERE tenant_id = ?1",
      tenantId);
    assert(accountBefore && accountBefore.available_balance === 0 &&
      accountBefore.reserved_balance === 0 && accountBefore.consumed_lifetime === 0,
      "Synthetic payment tenant must begin with a zero EF Credits balance.");

    const payments = new Map();
    payments.set(paymentId, payment(paymentId, { license_id: licenseId }));
    const eventCases = [
      { eventType: "payment.refund", paymentType: "refund", offset: 2 },
      { eventType: "payment.dispute.created", paymentType: "disputed", offset: 3 },
      { eventType: "payment.dispute.closed", paymentType: "refund", offset: 4 },
      { eventType: "payment.dispute.lost", paymentType: "lost_dispute", offset: 5 },
      { eventType: "payment.dispute.won", paymentType: "won_dispute", offset: 6 },
    ];
    for (const item of eventCases) {
      const id = idFor(paymentBase, item.offset);
      payments.set(id, payment(id, {
        license_id: licenseId,
        type: item.paymentType,
        bound_payment_id: idFor(paymentBase, 1),
      }));
    }
    const sandboxId = idFor(paymentBase, 7);
    payments.set(sandboxId, payment(sandboxId, {
      license_id: licenseId,
      environment: 1,
    }));

    const fetchCalls = [];
    const subscriptionCalls = [];
    const fetchImpl = async (url, init) => {
      const resource = String(url);
      assert(init?.headers?.authorization === "Bearer " + API_KEY,
        "Handler did not use the configured product-scoped API token.");
      const subscriptionMatch = /\/subscriptions\/([0-9]+)\.json$/.exec(resource);
      if (subscriptionMatch) {
        subscriptionCalls.push(subscriptionMatch[1]);
        return new Response(JSON.stringify({
          id: subscriptionMatch[1],
          plugin_id: PRODUCT_ID,
          user_id: FREEMIUS_USER_ID,
          plan_id: PLAN_ID,
          license_id: licenseId,
          billing_cycle: 1,
          environment: 0,
          next_payment: "2027-01-11 00:00:00",
        }), { status: 200 });
      }
      const match = /\/payments\/([0-9]+)\.json$/.exec(resource);
      assert(match, "Handler requested an unexpected Freemius API resource.");
      fetchCalls.push(match[1]);
      const value = payments.get(match[1]);
      return value
        ? new Response(JSON.stringify(value), { status: 200 })
        : new Response("not found", { status: 404 });
    };
    const env = {
      FREEMIUS_PRODUCTION_ENABLED: "true",
      EF_CREDITS_BILLING_ENABLED: "true",
      FREEMIUS_PRODUCT_ID: PRODUCT_ID,
      FREEMIUS_PLAN_DEVELOPER_ID: PLAN_ID,
      FREEMIUS_PLAN_PRO_ID: "85902",
      FREEMIUS_API_KEY: API_KEY,
      FREEMIUS_SECRET_KEY: SECRET,
      EXPORTFLOW_AUTH_DB: db,
    };
    const now = () => NOW;
    const invoke = async (event, valid = true) => {
      const request = await signedRequest(event, valid);
      return handleFreemiusPaymentWebhook(request, env, { fetchImpl, now });
    };

    const createdEvent = {
      id: "qa-payment-created-" + runId,
      type: "payment.created",
      objects: { payment: { id: idFor(paymentBase, 1) } },
    };
    const createdResponse = await invoke(createdEvent);
    assert(createdResponse?.status === 200, "payment.created did not return HTTP 200.");
    assert(JSON.stringify(await createdResponse.json()) === JSON.stringify({
      ok: true, creditGranted: true, credits: MONTHLY_ALLOWANCE, replayed: false,
    }), "Verified monthly payment.created did not grant the approved monthly allowance.");
    const callsAfterCreate = fetchCalls.length;
    const replayResponse = await invoke(createdEvent);
    assert(JSON.stringify(await replayResponse.json()) === JSON.stringify({
      ok: true, duplicate: true,
    }), "Exact webhook replay was not idempotent.");
    assert(fetchCalls.length === callsAfterCreate,
      "Exact replay unexpectedly called the Freemius API again.");

    const invalidResponse = await invoke({
      id: "qa-invalid-signature-" + runId,
      type: "payment.created",
      objects: { payment: { id: idFor(paymentBase, 1) } },
    }, false);
    assert(JSON.stringify(await invalidResponse.json()) === JSON.stringify({ ok: true }),
      "Invalid signature response did not fail closed.");
    assert(fetchCalls.length === callsAfterCreate,
      "Invalid signature unexpectedly called the Freemius API.");

    for (const item of eventCases) {
      const id = idFor(paymentBase, item.offset);
      const response = await invoke({
        id: "qa-" + item.eventType.replaceAll(".", "-") + "-" + runId,
        type: item.eventType,
        objects: { payment: { id: id } },
      });
      assert(response?.status === 200, item.eventType + " did not return HTTP 200.");
      const body = await response.json();
      assert(body.ok === true && body.manualReview === true,
        item.eventType + " must remain in manual review until credit reversal policy is enabled.");
    }

    const sandboxResponse = await invoke({
      id: "qa-sandbox-payment-" + runId,
      type: "payment.created",
      objects: { payment: { id: sandboxId } },
    });
    assert(JSON.stringify(await sandboxResponse.json()) === JSON.stringify({
      ok: true, manualReview: true,
    }), "Sandbox payment was not routed to manual review.");

    const rows = await all(db,
      "SELECT event_type, payment_id, original_payment_id, payment_type, tenant_id, " +
      "processing_status, credit_action_status, failure_code " +
      "FROM freemius_payment_events WHERE tenant_id = ?1 ORDER BY payment_id",
      tenantId);
    assert(rows.length === 6,
      "Expected six production-environment payment receipts; received " + rows.length + ".");
    const created = rows.find((row) => row.event_type === "payment.created");
    assert(created && created.processing_status === "verified" &&
      created.credit_action_status === "granted" && created.failure_code === null,
      "Successful monthly payment evidence was not stored as verified/granted.");
    for (const item of eventCases) {
      const row = rows.find((entry) => entry.event_type === item.eventType);
      assert(row && row.payment_type === item.paymentType &&
        row.original_payment_id === idFor(paymentBase, 1) &&
        row.processing_status === "verified" &&
        row.credit_action_status === "manual_review" &&
        row.failure_code === "CREDIT_REVERSAL_MAPPING_NOT_ENABLED",
        item.eventType + " did not retain its original-payment linkage and manual-review status.");
    }
    const sandboxRows = await all(db,
      "SELECT tenant_id, processing_status, credit_action_status, failure_code FROM freemius_payment_events " +
      "WHERE payment_id = ?1", sandboxId);
    assert(sandboxRows.length === 1 && sandboxRows[0].tenant_id === null && sandboxRows[0].processing_status === "manual_review" &&
      sandboxRows[0].credit_action_status === "manual_review" &&
      sandboxRows[0].failure_code === "NON_PRODUCTION_PAYMENT_ENVIRONMENT",
      "Sandbox payment receipt did not fail closed.");

    const grantClaim = await first(db,
      "SELECT paid_period_ends_at FROM freemius_credit_grant_claims WHERE payment_id = ?1", paymentId);
    const monthlyLot = await first(db,
      "SELECT grant_entry_id,expires_at,available_amount FROM credit_grant_lots WHERE tenant_id = ?1 AND source_type='ledger_grant' AND grant_entry_id = (SELECT ledger_entry_id FROM freemius_credit_grant_receipts WHERE payment_id = ?2)",
      tenantId, paymentId);
    assert(grantClaim?.paid_period_ends_at === "2027-01-11T00:00:00.000Z" &&
      monthlyLot?.expires_at === grantClaim.paid_period_ends_at &&
      monthlyLot?.available_amount === MONTHLY_ALLOWANCE,
      "Monthly payment grant was not bound to its persisted Freemius paid-period boundary.");
    assert(subscriptionCalls.length === 1,
      "Expected exactly one authoritative subscription lookup for the payment.");
    const ledgerAfterMonthlyGrant = Number((await first(db,
      "SELECT COUNT(*) AS count FROM credit_ledger_entries",
    ))?.count ?? -1);
    assert(ledgerAfterMonthlyGrant === beforeLedger + 1,
      "Expected exactly one ledger grant from the verified monthly payment.");

    let expiryNow = NOW;
    let expiryId = 0;
    const expiryLedger = createCreditLedger({
      db,
      now: () => expiryNow,
      idFactory: () => "freemius-expiry-acceptance-" + runId + "-" + (++expiryId),
    });
    await expiryLedger.grant({
      tenantId,
      amount: 100,
      idempotencyKey: "freemius-expiry-acceptance-" + runId,
      reasonCode: "OWNER_TEST_GRANT",
      actorType: "owner",
      expiresAt: "2026-12-11T00:01:00.000Z",
    });
    const expiryReservation = await expiryLedger.reserve({
      tenantId,
      operation: "fetch",
      units: 2,
      unitCode: "page",
      policyVersion,
      idempotencyKey: "freemius-expiry-reserve-" + runId,
      expiresAt: "2026-12-12T00:00:00.000Z",
    });
    expiryNow = "2026-12-11T00:02:00.000Z";
    await expiryLedger.expireGrantLots({ tenantId, limit: 100 });
    const expirySettlement = await expiryLedger.settle({
      tenantId,
      reservationId: expiryReservation.reservationId,
      amount: 10,
      idempotencyKey: "freemius-expiry-settle-" + runId,
    });
    const expiryRefund = await expiryLedger.refund({
      tenantId,
      reservationId: expiryReservation.reservationId,
      amount: 10,
      idempotencyKey: "freemius-expiry-refund-" + runId,
    });
    const expiryLot = await first(db,
      "SELECT available_amount,reserved_amount,consumed_amount,expired_amount,status FROM credit_grant_lots WHERE grant_entry_id = (SELECT entry_id FROM credit_ledger_entries WHERE tenant_id = ?1 AND idempotency_key = ?2)",
      tenantId, "freemius-expiry-acceptance-" + runId);
    const expiryAccount = await first(db,
      "SELECT available_balance,reserved_balance,consumed_lifetime FROM tenant_credit_accounts WHERE tenant_id = ?1",
      tenantId);
    assert(expirySettlement.expiredAmount === 10 && expiryRefund.expiredRefundAmount === 10 &&
      expiryLot?.available_amount === 0 && expiryLot?.reserved_amount === 0 &&
      expiryLot?.consumed_amount === 0 && expiryLot?.expired_amount === 100 &&
      expiryLot?.status === "expired",
      "Grant-lot settlement/refund after period end did not expire the unused amount.");
    assert(expiryAccount?.available_balance === MONTHLY_ALLOWANCE &&
      expiryAccount?.reserved_balance === 0 && expiryAccount?.consumed_lifetime === 0,
      "Synthetic expiry lifecycle changed the monthly payment grant balance.");
    const expiryReconciliation = await expiryLedger.reconcile(tenantId);
    assert(expiryReconciliation.ok === true,
      "Aggregate ledger and grant-lot accounting did not reconcile after expiry lifecycle.");

    const grantClaims = await first(db,
      "SELECT COUNT(*) AS count FROM freemius_credit_grant_claims WHERE payment_id = ?1", paymentId);
    const grantReceipts = await first(db,
      "SELECT COUNT(*) AS count FROM freemius_credit_grant_receipts WHERE payment_id = ?1", paymentId);
    assert(Number(grantClaims?.count) === 1 && Number(grantReceipts?.count) === 1,
      "The verified payment is not bound to exactly one immutable credit grant receipt.");
    const triggers = await all(db,
      "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name IN (" +
      "'guard_freemius_payment_event_update','guard_freemius_payment_event_delete'," +
      "'guard_freemius_credit_grant_claim_update','guard_freemius_credit_grant_claim_delete'," +
      "'guard_freemius_credit_grant_receipt_update','guard_freemius_credit_grant_receipt_delete')");
    assert(triggers.length === 6, "Append-only payment and credit-grant guards are missing.");
    const receipt = await first(db,
      "SELECT payload_sha256, processing_status FROM freemius_payment_events WHERE tenant_id = ?1 LIMIT 1", tenantId);
    assert(typeof receipt?.payload_sha256 === "string" && /^[a-f0-9]{64}$/.test(receipt.payload_sha256),
      "Payment event payload digest was not retained for the append-only probe.");
    assert(receipt.processing_status === "verified",
      "Payment receipt did not begin in its expected verified state.");

    let updateRejected = false;
    let updateError = null;
    try {
      await run(db,
        "UPDATE freemius_payment_events SET processing_status = 'manual_review' WHERE payload_sha256 = ?1",
        receipt.payload_sha256);
    } catch (error) {
      updateError = String(error?.message || error);
      updateRejected = true;
    }
    assert(updateRejected,
      "Payment event UPDATE unexpectedly succeeded; append-only trigger is not enforcing immutability.");
    const afterUpdate = await first(db,
      "SELECT processing_status FROM freemius_payment_events WHERE payload_sha256 = ?1",
      receipt.payload_sha256);
    assert(afterUpdate?.processing_status === "verified",
      "Rejected payment event UPDATE changed the immutable receipt.");

    let deleteRejected = false;
    let deleteError = null;
    try {
      await run(db,
        "DELETE FROM freemius_payment_events WHERE payload_sha256 = ?1",
        receipt.payload_sha256);
    } catch (error) {
      deleteError = String(error?.message || error);
      deleteRejected = true;
    }
    assert(deleteRejected,
      "Payment event DELETE unexpectedly succeeded; append-only trigger is not enforcing immutability.");
    const afterDelete = await first(db,
      "SELECT COUNT(*) AS count FROM freemius_payment_events WHERE payload_sha256 = ?1",
      receipt.payload_sha256);
    assert(Number(afterDelete?.count) === 1,
      "Rejected payment event DELETE removed the immutable receipt.");

    const accountAfterGrant = await first(db,
      "SELECT available_balance, reserved_balance, consumed_lifetime FROM tenant_credit_accounts WHERE tenant_id = ?1",
      tenantId);
    const afterGrantLedger = Number((await first(db,
      "SELECT COUNT(*) AS count FROM credit_ledger_entries",
    ))?.count ?? -1);
    assert(accountAfterGrant && accountAfterGrant.available_balance === MONTHLY_ALLOWANCE &&
      accountAfterGrant.reserved_balance === 0 && accountAfterGrant.consumed_lifetime === 0,
      "The verified payment did not create exactly the approved monthly balance.");
    assert(afterGrantLedger === beforeLedger + 7,
      "Expected seven append-only ledger entries across the monthly grant and isolated expiry lifecycle.");

    report = {
      passed: true,
      runId,
      checks: {
        signedPaymentCreated: "verified and journaled; one monthly EF Credits grant issued",
        duplicateDelivery: "idempotent; no repeated Freemius API lookup",
        invalidSignature: "rejected before provider lookup or D1 write",
        refundAndDisputeEvents: "all five event types linked to original payment and kept in manual review",
        sandboxPayment: "manual review; no entitlement activation",
        appendOnly: "UPDATE and DELETE both rejected by D1 triggers",
        monthlyGrant: "5,000 EF granted once and linked to persisted Freemius paid-period boundary",
        grantLotExpiry: "partial Task settlement and post-expiry refund preserve grant-lot conservation",
      },
      retainedReceipts: rows.length + sandboxRows.length,
      ledgerEntriesBefore: beforeLedger,
      ledgerEntriesAfter: afterGrantLedger,
      tenantId,
    };
  } finally {
    if (tenantCreated) {
      const ledger = createCreditLedger({ db, now: () => NOW });
      const sourceGrant = await first(db,
        "SELECT entry_id FROM credit_ledger_entries WHERE tenant_id = ?1 AND idempotency_key = ?2 LIMIT 1",
        tenantId, grantIdempotencyKey);
      if (sourceGrant) {
        await ledger.reverseGrant({
          tenantId,
          grantIdempotencyKey,
          amount: MONTHLY_ALLOWANCE,
          idempotencyKey: "freemius-acceptance-cleanup-" + paymentId,
          reasonCode: "OWNER_TEST_GRANT",
          actorType: "admin",
        });
      }
      await run(db,
        "UPDATE credit_rate_policies SET status = 'retired' WHERE policy_version = ?1 AND status = 'active'",
        policyVersion);
      const cleanupAt = new Date().toISOString();
      const account = await first(db,
        "SELECT available_balance, reserved_balance FROM tenant_credit_accounts WHERE tenant_id = ?1",
        tenantId);
      if (account && account.available_balance === 0 && account.reserved_balance === 0) {
        await run(db,
          "UPDATE tenant_credit_accounts SET account_status = 'closed', version = version + 1, updated_at = ?1 " +
          "WHERE tenant_id = ?2 AND available_balance = 0 AND reserved_balance = 0",
          cleanupAt, tenantId);
      }
      await run(db,
        "UPDATE tenants SET status = 'closed', updated_at = ?1 WHERE tenant_id = ?2",
        cleanupAt, tenantId);
    }
    if (entitlementCreated) {
      await run(db, "DELETE FROM freemius_entitlements WHERE license_id = ?1", licenseId);
    }
  }

  const finalTenant = tenantCreated
    ? await first(db, "SELECT status FROM tenants WHERE tenant_id = ?1", tenantId)
    : null;
  const finalAccount = tenantCreated
    ? await first(db,
      "SELECT available_balance, reserved_balance, consumed_lifetime, account_status " +
      "FROM tenant_credit_accounts WHERE tenant_id = ?1", tenantId)
    : null;
  const remainingEntitlements = await first(db,
    "SELECT COUNT(*) AS count FROM freemius_entitlements WHERE license_id = ?1", licenseId);
  const tenantReceipts = await first(db,
    "SELECT COUNT(*) AS count FROM freemius_payment_events WHERE tenant_id = ?1", tenantId);
  const finalLedger = Number((await first(db,
    "SELECT COUNT(*) AS count FROM credit_ledger_entries",
  ))?.count ?? -1);
  const finalPassed = report?.passed === true &&
    finalLedger === beforeLedger + 8 &&
    finalTenant?.status === "closed" &&
    finalAccount?.account_status === "closed" &&
    finalAccount?.available_balance === 0 &&
    finalAccount?.reserved_balance === 0 &&
    finalAccount?.consumed_lifetime === 0 &&
    Number(remainingEntitlements?.count) === 0 &&
    Number(tenantReceipts?.count) === 6;
  return {
    ...report,
    passed: finalPassed,
    ledgerEntriesAfter: finalLedger,
    retainedReceipts: Number(tenantReceipts?.count || 0) + 1,
    final: {
      tenantStatus: finalTenant?.status ?? null,
      accountStatus: finalAccount?.account_status ?? null,
      availableBalance: finalAccount?.available_balance ?? null,
      reservedBalance: finalAccount?.reserved_balance ?? null,
      consumedLifetime: finalAccount?.consumed_lifetime ?? null,
      remainingEntitlements: Number(remainingEntitlements?.count || 0),
      tenantPaymentReceipts: Number(tenantReceipts?.count || 0),
      ledgerEntriesBefore: report?.ledgerEntriesBefore ?? null,
      ledgerEntriesAfter: finalLedger,
    },
  };
}
