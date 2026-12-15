import test from "node:test";
import assert from "node:assert/strict";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import { createCreditLedger } from "../src/core/credit-ledger.js";
import { createWorker } from "../src/index.js";
import {
  grantMonthlyCreditsForVerifiedPayment,
  settleDueMonthlyCreditGrants,
} from "../src/core/freemius-credit-grants.js";
import {
  grantSandboxMonthlyCreditsForVerifiedPayment,
  settleDueSandboxMonthlyCreditGrants,
} from "../src/core/freemius-sandbox-monthly-grants.js";

const PAYMENT_AT = "2026-12-15T12:00:00.000Z";
const PERIOD_START = "2027-01-11T12:00:00.000Z";
const PERIOD_END = "2027-02-10T12:00:00.000Z";
const PLAN = {
  developer: { planId: "85616", amount: 5000 },
  pro: { planId: "85902", amount: 25000 },
};

function seedAccount(fixture) {
  fixture.sqlite.prepare(
    "INSERT OR IGNORE INTO tenant_credit_accounts (tenant_id, available_balance, reserved_balance, consumed_lifetime, account_status, version, updated_at) " +
    "VALUES ('tenant_alpha', 0, 0, 0, 'active', 0, ?)",
  ).run(PAYMENT_AT);
}

function seedProductionPolicy(fixture, planCode, amount) {
  if (!fixture.sqlite.prepare("SELECT plan_code FROM plan_policies WHERE plan_code = ?").get(planCode)) {
    fixture.sqlite.prepare(
      "INSERT INTO plan_policies (plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at) " +
      "VALUES (?, 'monthly', 100, 'early-renewal-quota', 'active', ?, ?)",
    ).run(planCode, PAYMENT_AT, PAYMENT_AT);
  }
  const version = "early-renewal-v1";
  fixture.sqlite.prepare(
    "INSERT INTO credit_rate_policies (policy_version, status, effective_at, created_at) VALUES (?, 'draft', ?, ?)",
  ).run(version, PAYMENT_AT, PAYMENT_AT);
  fixture.sqlite.prepare(
    "INSERT INTO credit_plan_grants (plan_code, policy_version, monthly_allowance, effective_at, status) VALUES (?, ?, ?, ?, 'draft')",
  ).run(planCode, version, amount, PAYMENT_AT);
  fixture.sqlite.prepare(
    "UPDATE credit_plan_grants SET status='active' WHERE plan_code=? AND policy_version=?",
  ).run(planCode, version);
  fixture.sqlite.prepare(
    "UPDATE credit_rate_policies SET status='active' WHERE policy_version=?",
  ).run(version);
}

function productionPayment(planCode, id = "9001") {
  return {
    id, subscriptionId: "8001", licenseId: "123", productId: "48408",
    planId: PLAN[planCode].planId, userId: "7001",
    type: "payment", environment: 0, billingCycle: 1, isRenewal: true,
    createdAt: PAYMENT_AT,
  };
}

function productionEntitlement(planCode) {
  return {
    tenant_id: "tenant_alpha", license_id: "123", product_id: "48408",
    plan_id: PLAN[planCode].planId, plan_code: planCode,
    freemius_user_id: "7001", entitlement_type: "subscription",
  };
}

function sandboxPayment(planCode, id = "9101") {
  return {
    id, subscriptionId: "8101", licenseId: "987", productId: "48408",
    planId: PLAN[planCode].planId, userId: "7101",
    type: "payment", environment: 1, billingCycle: 1, isRenewal: true,
    createdAt: PAYMENT_AT,
  };
}

function sandboxEntitlement(planCode) {
  return {
    tenant_id: "tenant_alpha", license_id: "987", product_id: "48408",
    plan_id: PLAN[planCode].planId, plan_code: planCode,
    freemius_user_id: "7101", entitlement_type: "subscription",
    is_canceled: 0, expiration: null,
  };
}

for (const planCode of ["developer", "pro"]) {
  test("early " + planCode + " renewal defers the monthly allowance until the next paid period", async () => {
    const fixture = createDurableTaskD1();
    try {
      seedAccount(fixture);
      seedProductionPolicy(fixture, planCode, PLAN[planCode].amount);
      const oldLedger = createCreditLedger({ db: fixture.db, now: () => PAYMENT_AT });
      await oldLedger.grant({
        tenantId: "tenant_alpha",
        amount: PLAN[planCode].amount,
        idempotencyKey: "old-paid-period-" + planCode,
        reasonCode: "PLAN_ALLOWANCE",
        actorType: "payment",
        expiresAt: PERIOD_START,
      });

      const first = await grantMonthlyCreditsForVerifiedPayment({
        db: fixture.db,
        payment: productionPayment(planCode),
        entitlement: productionEntitlement(planCode),
        paidPeriodEndsAt: PERIOD_END,
        now: () => PAYMENT_AT,
      });
      assert.equal(first.status, "deferred");
      assert.equal(first.activatesAt, PERIOD_START);
      assert.equal((await oldLedger.getAccount("tenant_alpha")).available_balance, PLAN[planCode].amount);
      assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_credit_grant_receipts").get().count, 0,
        "the early renewal must not create a grant receipt before the period starts");

      const secondPayment = await grantMonthlyCreditsForVerifiedPayment({
        db: fixture.db,
        payment: productionPayment(planCode, "9002"),
        entitlement: productionEntitlement(planCode),
        paidPeriodEndsAt: PERIOD_END,
        now: () => PAYMENT_AT,
      });
      assert.equal(secondPayment.status, "manual_review");
      assert.equal(secondPayment.failureCode, "MONTHLY_PERIOD_ALREADY_CLAIMED");

      const boundaryNow = () => PERIOD_START;
      const ledgerAtBoundary = createCreditLedger({ db: fixture.db, now: boundaryNow });
      await ledgerAtBoundary.expireDueGrantLots({ tenantLimit: 100, limit: 100 });
      const settled = await settleDueMonthlyCreditGrants({ db: fixture.db, now: boundaryNow });
      assert.equal(settled.granted, 1);
      assert.equal((await ledgerAtBoundary.getAccount("tenant_alpha")).available_balance, PLAN[planCode].amount);
      assert.equal(fixture.sqlite.prepare(
        "SELECT COUNT(*) AS count FROM freemius_credit_grant_receipts",
      ).get().count, 1);
      assert.equal(fixture.sqlite.prepare(
        "SELECT expires_at FROM credit_grant_lots WHERE expires_at = ?",
      ).get(PERIOD_END).expires_at, PERIOD_END);
    } finally {
      fixture.close();
    }
  });

  test("Sandbox early " + planCode + " renewal also defers and settles exactly once", async () => {
    const fixture = createDurableTaskD1();
    try {
      seedAccount(fixture);
      const oldLedger = createCreditLedger({ db: fixture.db, now: () => PAYMENT_AT });
      await oldLedger.grant({
        tenantId: "tenant_alpha",
        amount: PLAN[planCode].amount,
        idempotencyKey: "sandbox-old-paid-period-" + planCode,
        reasonCode: "PLAN_ALLOWANCE",
        actorType: "payment",
        expiresAt: PERIOD_START,
      });

      const first = await grantSandboxMonthlyCreditsForVerifiedPayment({
        db: fixture.db,
        payment: sandboxPayment(planCode),
        entitlement: sandboxEntitlement(planCode),
        paidPeriodEndsAt: PERIOD_END,
        now: () => PAYMENT_AT,
      });
      assert.equal(first.status, "deferred");
      assert.equal(first.activatesAt, PERIOD_START);
      assert.equal((await oldLedger.getAccount("tenant_alpha")).available_balance, PLAN[planCode].amount);

      const secondPayment = await grantSandboxMonthlyCreditsForVerifiedPayment({
        db: fixture.db,
        payment: sandboxPayment(planCode, "9102"),
        entitlement: sandboxEntitlement(planCode),
        paidPeriodEndsAt: PERIOD_END,
        now: () => PAYMENT_AT,
      });
      assert.equal(secondPayment.status, "manual_review");
      assert.equal(secondPayment.failureCode, "SANDBOX_MONTHLY_PERIOD_ALREADY_CLAIMED");

      const boundaryNow = () => PERIOD_START;
      const ledgerAtBoundary = createCreditLedger({ db: fixture.db, now: boundaryNow });
      await ledgerAtBoundary.expireDueGrantLots({ tenantLimit: 100, limit: 100 });
      const settled = await settleDueSandboxMonthlyCreditGrants({ db: fixture.db, now: boundaryNow });
      assert.equal(settled.granted, 1);
      assert.equal((await ledgerAtBoundary.getAccount("tenant_alpha")).available_balance, PLAN[planCode].amount);
      assert.equal(fixture.sqlite.prepare(
        "SELECT COUNT(*) AS count FROM freemius_sandbox_monthly_credit_grant_receipts",
      ).get().count, 1);
    } finally {
      fixture.close();
    }
  });
}


test("one-minute Worker cron expires the old lot before settling a due Production Sandbox renewal", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedAccount(fixture);
    const ledger = createCreditLedger({ db: fixture.db, now: () => PAYMENT_AT });
    await ledger.grant({
      tenantId: "tenant_alpha",
      amount: PLAN.developer.amount,
      idempotencyKey: "cron-old-period-developer",
      reasonCode: "PLAN_ALLOWANCE",
      actorType: "payment",
      expiresAt: PERIOD_START,
    });
    const pending = await grantSandboxMonthlyCreditsForVerifiedPayment({
      db: fixture.db,
      payment: sandboxPayment("developer"),
      entitlement: sandboxEntitlement("developer"),
      paidPeriodEndsAt: PERIOD_END,
      now: () => PAYMENT_AT,
    });
    assert.equal(pending.status, "deferred");

    const worker = createWorker({ now: () => PERIOD_START });
    await worker.scheduled({}, {
      FREEMIUS_PRODUCTION_SANDBOX_ENABLED: "true",
      FREEMIUS_SANDBOX_DB: fixture.db,
    });
    const account = await createCreditLedger({ db: fixture.db, now: () => PERIOD_START }).getAccount("tenant_alpha");
    assert.equal(account.available_balance, PLAN.developer.amount);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_sandbox_monthly_credit_grant_receipts",
    ).get().count, 1);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='expiry'",
    ).get().count, 1);
  } finally {
    fixture.close();
  }
});

test("Live Worker cron settles due claims only behind the Live billing flag", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedAccount(fixture);
    seedProductionPolicy(fixture, "pro", PLAN.pro.amount);
    const ledger = createCreditLedger({ db: fixture.db, now: () => PAYMENT_AT });
    await ledger.grant({
      tenantId: "tenant_alpha",
      amount: PLAN.pro.amount,
      idempotencyKey: "cron-live-old-period-pro",
      reasonCode: "PLAN_ALLOWANCE",
      actorType: "payment",
      expiresAt: PERIOD_START,
    });
    const pending = await grantMonthlyCreditsForVerifiedPayment({
      db: fixture.db,
      payment: productionPayment("pro"),
      entitlement: productionEntitlement("pro"),
      paidPeriodEndsAt: PERIOD_END,
      now: () => PAYMENT_AT,
    });
    assert.equal(pending.status, "deferred");

    const worker = createWorker({ now: () => PERIOD_START });
    await worker.scheduled({}, { EXPORTFLOW_AUTH_DB: fixture.db });
    assert.equal((await createCreditLedger({ db: fixture.db, now: () => PERIOD_START }).getAccount("tenant_alpha")).available_balance, 0,
      "the old lot expires, but the new Live claim is not settled while the Live flag is false");

    await worker.scheduled({}, {
      FREEMIUS_PRODUCTION_ENABLED: "true",
      EXPORTFLOW_AUTH_DB: fixture.db,
    });
    const account = await createCreditLedger({ db: fixture.db, now: () => PERIOD_START }).getAccount("tenant_alpha");
    assert.equal(account.available_balance, PLAN.pro.amount);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_credit_grant_receipts",
    ).get().count, 1);
  } finally {
    fixture.close();
  }
});


test("new period identity checks legacy payment claims that predate migration 0019", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedAccount(fixture);
    seedProductionPolicy(fixture, "developer", PLAN.developer.amount);
    fixture.sqlite.prepare(
      "INSERT INTO freemius_credit_grant_claims " +
      "(payment_id, subscription_id, license_id, tenant_id, plan_code, billing_cycle, is_renewal, " +
      "payment_created_at, paid_period_ends_at, monthly_allowance, policy_version, idempotency_key, created_at) " +
      "VALUES ('8999', '8001', '123', 'tenant_alpha', 'developer', 1, 0, ?, ?, 5000, 'early-renewal-v1', 'legacy-period-claim-8999', ?)",
    ).run(PAYMENT_AT, "2027-01-15T12:00:00.000Z", PAYMENT_AT);

    const result = await grantMonthlyCreditsForVerifiedPayment({
      db: fixture.db,
      payment: productionPayment("developer", "9003"),
      entitlement: productionEntitlement("developer"),
      paidPeriodStartsAt: PAYMENT_AT,
      paidPeriodEndsAt: "2027-01-15T12:00:00.000Z",
      now: () => PAYMENT_AT,
    });
    assert.equal(result.status, "manual_review");
    assert.equal(result.failureCode, "MONTHLY_PERIOD_ALREADY_CLAIMED");
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_credit_grant_claims",
    ).get().count, 1);
  } finally {
    fixture.close();
  }
});


test("Sandbox renewal replay keeps the persisted period after Freemius advances next_payment", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedAccount(fixture);
    const payment = sandboxPayment("developer", "9103");
    const entitlement = sandboxEntitlement("developer");
    const first = await grantSandboxMonthlyCreditsForVerifiedPayment({
      db: fixture.db,
      payment,
      entitlement,
      paidPeriodStartsAt: PERIOD_START,
      paidPeriodEndsAt: PERIOD_END,
      now: () => PAYMENT_AT,
    });
    assert.equal(first.status, "deferred");
    assert.equal(first.activatesAt, PERIOD_START);

    // Freemius now reports the next cycle after the persisted paid period.
    const settled = await grantSandboxMonthlyCreditsForVerifiedPayment({
      db: fixture.db,
      payment,
      entitlement,
      paidPeriodStartsAt: PERIOD_END,
      paidPeriodEndsAt: "2027-03-12T12:00:00.000Z",
      now: () => PERIOD_START,
    });
    assert.equal(settled.status, "granted");
    assert.equal(settled.replayed, true);
    assert.equal((await createCreditLedger({ db: fixture.db, now: () => PERIOD_START })
      .getAccount("tenant_alpha")).available_balance, PLAN.developer.amount);

    const replay = await grantSandboxMonthlyCreditsForVerifiedPayment({
      db: fixture.db,
      payment,
      entitlement,
      paidPeriodStartsAt: "2027-03-12T12:00:00.000Z",
      paidPeriodEndsAt: "2027-04-11T12:00:00.000Z",
      now: () => PERIOD_START,
    });
    assert.equal(replay.status, "granted");
    assert.equal(replay.replayed, true);
    assert.equal((await createCreditLedger({ db: fixture.db, now: () => PERIOD_START })
      .getAccount("tenant_alpha")).available_balance, PLAN.developer.amount);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_sandbox_monthly_credit_grant_receipts WHERE payment_id='9103'",
    ).get().count, 1);
  } finally {
    fixture.close();
  }
});

test("legacy Production early-renewal replay without a grant receipt fails closed", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedAccount(fixture);
    seedProductionPolicy(fixture, "developer", PLAN.developer.amount);
    fixture.sqlite.prepare(
      "INSERT INTO freemius_credit_grant_claims " +
      "(payment_id, subscription_id, license_id, tenant_id, plan_code, billing_cycle, is_renewal, " +
      "payment_created_at, paid_period_ends_at, monthly_allowance, policy_version, idempotency_key, created_at) " +
      "VALUES ('9001', '8001', '123', 'tenant_alpha', 'developer', 1, 1, ?, ?, 5000, 'early-renewal-v1', 'freemius-payment-9001', ?)",
    ).run(PAYMENT_AT, PERIOD_END, PAYMENT_AT);

    const replay = await grantMonthlyCreditsForVerifiedPayment({
      db: fixture.db,
      payment: productionPayment("developer"),
      entitlement: productionEntitlement("developer"),
      paidPeriodEndsAt: PERIOD_END,
      now: () => PAYMENT_AT,
    });
    assert.equal(replay.status, "manual_review");
    assert.equal(replay.failureCode, "LEGACY_EARLY_RENEWAL_CLAIM_REQUIRES_REVIEW");
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='grant'").get().count, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_credit_grant_receipts").get().count, 0);
  } finally {
    fixture.close();
  }
});

test("legacy Sandbox early-renewal replay without a grant receipt fails closed", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedAccount(fixture);
    fixture.sqlite.prepare(
      "INSERT INTO freemius_sandbox_monthly_credit_grant_claims " +
      "(payment_id, subscription_id, license_id, tenant_id, freemius_user_id, product_id, plan_id, plan_code, " +
      "billing_cycle, is_renewal, environment, payment_created_at, paid_period_ends_at, monthly_allowance, idempotency_key, created_at) " +
      "VALUES ('9101', '8101', '987', 'tenant_alpha', '7101', '48408', '85616', 'developer', " +
      "1, 1, 1, ?, ?, 5000, 'freemius-sandbox-monthly-payment-9101', ?)",
    ).run(PAYMENT_AT, PERIOD_END, PAYMENT_AT);

    const replay = await grantSandboxMonthlyCreditsForVerifiedPayment({
      db: fixture.db,
      payment: sandboxPayment("developer"),
      entitlement: sandboxEntitlement("developer"),
      paidPeriodStartsAt: PERIOD_START,
      paidPeriodEndsAt: PERIOD_END,
      now: () => PAYMENT_AT,
    });
    assert.equal(replay.status, "manual_review");
    assert.equal(replay.failureCode, "LEGACY_SANDBOX_EARLY_RENEWAL_CLAIM_REQUIRES_REVIEW");
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='grant'").get().count, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_sandbox_monthly_credit_grant_receipts").get().count, 0);
  } finally {
    fixture.close();
  }
});
