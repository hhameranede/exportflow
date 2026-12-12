import { createCreditLedger } from "../../src/core/credit-ledger.js";
import { executeDurableTask } from "../../src/core/task-store.js";

function assert(condition, message) {
  if (!condition) throw new Error("EF_CREDITS_ACCEPTANCE_ASSERTION: " + message);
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
async function expectError(action, expected) {
  try {
    await action();
  } catch (error) {
    const message = String(error?.message || error);
    assert(message.includes(expected), "expected " + expected + ", received " + message);
    return message;
  }
  throw new Error("EF_CREDITS_ACCEPTANCE_ASSERTION: expected " + expected + " to be thrown.");
}

export async function runEfCreditsLedgerAcceptance({ db, runId } = {}) {
  assert(db && typeof db.prepare === "function" && typeof db.batch === "function",
    "A real D1 database binding is required.");
  assert(typeof runId === "string" && /^[A-Za-z0-9_-]{1,24}$/.test(runId), "runId is invalid.");

  const tenantId = "qa_ef_credits_" + runId;
  const policyVersion = "ef-credits-acceptance-" + runId;
  const taskId = "qa-ef-credits-task-" + runId;
  const triggerName = "fail_ef_credit_settle_" + runId.replace(/[^A-Za-z0-9_]/g, "_");
  let now = new Date().toISOString();
  const ledger = createCreditLedger({ db, now: () => now });
  let tenantCreated = false;
  let policyCreated = false;
  let triggerInstalled = false;
  let operationError = null;
  let cleanupError = null;
  const checks = {};
  const expiryFor = (from, seconds = 120) =>
    new Date(Date.parse(from) + seconds * 1000).toISOString();

  try {
    const [activePolicies, existingTenant, existingPolicy, plan] = await Promise.all([
      first(db, "SELECT COUNT(*) AS count FROM credit_rate_policies WHERE status='active'"),
      first(db, "SELECT tenant_id FROM tenants WHERE tenant_id=?1", tenantId),
      first(db, "SELECT policy_version FROM credit_rate_policies WHERE policy_version=?1", policyVersion),
      first(db, "SELECT plan_code,quota_period,request_limit,policy_version FROM plan_policies WHERE status='active' ORDER BY plan_code LIMIT 1"),
    ]);
    assert(Number(activePolicies?.count) === 0, "An active Acceptance EF policy already exists; refusing to change it.");
    assert(!existingTenant && !existingPolicy, "Synthetic Acceptance identifiers already exist.");
    assert(typeof plan?.plan_code === "string", "No active Acceptance request plan is available.");

    await run(db,
      "INSERT INTO credit_rate_policies (policy_version,status,effective_at,created_at) VALUES (?1,'draft',NULL,?2)",
      policyVersion, now);
    policyCreated = true;
    await run(db,
      "INSERT INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) " +
      "VALUES (?1,'fetch','unit',1,'exact',0,1000,'active')", policyVersion);
    await run(db,
      "INSERT INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) " +
      "VALUES (?1,'fetch','successful_resource',1,'exact',0,10000,'active')", policyVersion);
    await run(db,
      "INSERT INTO tenants (tenant_id,plan_code,status,created_at,updated_at) VALUES (?1,?2,'active',?3,?3)",
      tenantId, plan.plan_code, now);
    tenantCreated = true;

    const initial = await first(db,
      "SELECT available_balance,reserved_balance,consumed_lifetime FROM tenant_credit_accounts WHERE tenant_id=?1",
      tenantId);
    assert(initial && initial.available_balance === 0 && initial.reserved_balance === 0 &&
      initial.consumed_lifetime === 0, "Synthetic tenant account was not initialized at zero.");
    await run(db, "UPDATE credit_rate_policies SET effective_at=?1 WHERE policy_version=?2", now, policyVersion);
    await run(db, "UPDATE credit_rate_policies SET status='active' WHERE policy_version=?1", policyVersion);
    checks.fixture = "isolated synthetic tenant, zero-balance account and temporary pricing policy created";

    const metadata = { unitCode: "unit", successfulUnits: 100 };
    const grantKey = "pr309-grant-" + runId;
    const grant = await ledger.grant({
      tenantId, amount: 100, idempotencyKey: grantKey,
      reasonCode: "ACCEPTANCE_TEST_GRANT", actorType: "owner", metadata,
    });
    const grantReplay = await ledger.grant({
      tenantId, amount: 100, idempotencyKey: grantKey,
      reasonCode: "ACCEPTANCE_TEST_GRANT", actorType: "owner", metadata,
    });
    assert(grant.replayed === false && grantReplay.replayed === true, "Grant idempotency failed.");
    await expectError(() => ledger.grant({
      tenantId, amount: 101, idempotencyKey: grantKey,
      reasonCode: "ACCEPTANCE_TEST_GRANT", actorType: "owner", metadata,
    }), "CREDIT_IDEMPOTENCY_KEY_REUSED");
    checks.grant = "100 EF granted exactly once; same-key replay passed and conflicting replay rejected";

    const reserveInput = {
      tenantId, taskId, operation: "fetch", units: 3, unitCode: "unit", policyVersion,
      idempotencyKey: "pr309-reserve-partial-" + runId, expiresAt: expiryFor(now),
    };
    const reservation = await ledger.reserve(reserveInput);
    const reservationReplay = await ledger.reserve(reserveInput);
    assert(reservation.replayed === false && reservation.reservedAmount === 3 &&
      reservationReplay.replayed === true &&
      reservationReplay.entry?.reservation_id === reservation.reservationId, "Reserve replay failed.");
    await expectError(() => ledger.reserve({ ...reserveInput, units: 2 }), "CREDIT_IDEMPOTENCY_KEY_REUSED");
    checks.reserve = "3 EF reserved once; replay stable; conflicting request rejected";

    const settlementKey = "pr309-settle-partial-" + runId;
    const settlement = await ledger.settle({
      tenantId, reservationId: reservation.reservationId, amount: 2, idempotencyKey: settlementKey,
    });
    const settlementReplay = await ledger.settle({
      tenantId, reservationId: reservation.reservationId, amount: 2, idempotencyKey: settlementKey,
    });
    assert(settlement.replayed === false && settlement.settledAmount === 2 &&
      settlement.releasedAmount === 1 && settlementReplay.replayed === true, "Partial settlement failed.");
    checks.settle = "2 EF settled; 1 unused EF released; replay stable";

    const refundKey = "pr309-refund-partial-" + runId;
    const refundInput = {
      tenantId, reservationId: reservation.reservationId, amount: 1,
      idempotencyKey: refundKey, reasonCode: "ACCEPTANCE_TEST_REFUND", actorType: "owner",
    };
    const refund = await ledger.refund(refundInput);
    const refundReplay = await ledger.refund(refundInput);
    assert(refund.replayed === false && refund.refundedAmount === 1 && refundReplay.replayed === true,
      "Refund idempotency failed.");
    await expectError(() => ledger.refund({ ...refundInput, amount: 2 }), "CREDIT_IDEMPOTENCY_KEY_REUSED");
    checks.refund = "1 EF refunded once; replay stable; conflicting replay rejected";

    const releaseReservation = await ledger.reserve({
      tenantId, taskId, operation: "fetch", units: 1, unitCode: "unit", policyVersion,
      idempotencyKey: "pr309-reserve-release-" + runId, expiresAt: expiryFor(now),
    });
    const releaseInput = {
      tenantId, reservationId: releaseReservation.reservationId,
      idempotencyKey: "pr309-release-" + runId,
      reasonCode: "ACCEPTANCE_TEST_RELEASE", actorType: "system",
    };
    const released = await ledger.release(releaseInput);
    const releaseReplay = await ledger.release(releaseInput);
    assert(released.replayed === false && released.releasedAmount === 1 && releaseReplay.replayed === true,
      "Release replay failed.");
    checks.release = "Reservation released once; replay stable";

    const expiryReservation = await ledger.reserve({
      tenantId, taskId, operation: "fetch", units: 1, unitCode: "unit", policyVersion,
      idempotencyKey: "pr309-reserve-expiry-" + runId, expiresAt: expiryFor(now, 1),
    });
    now = expiryFor(now, 2);
    const expiry = await ledger.expire({ tenantId, limit: 10 });
    const expiredRow = await first(db,
      "SELECT status,released_amount FROM credit_reservations WHERE reservation_id=?1",
      expiryReservation.reservationId);
    assert(expiry.expired === 1 && expiredRow?.status === "expired" && expiredRow.released_amount === 1,
      "Expiry did not release the reservation.");
    checks.expiry = "Expired reservation released exactly once";

    now = new Date(Date.parse(now) + 1000).toISOString();
    const rollbackReservation = await ledger.reserve({
      tenantId, taskId, operation: "fetch", units: 1, unitCode: "unit", policyVersion,
      idempotencyKey: "pr309-reserve-rollback-" + runId, expiresAt: expiryFor(now),
    });
    const beforeAccount = await ledger.getAccount(tenantId);
    const beforeCount = await first(db,
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE tenant_id=?1", tenantId);
    await run(db,
      "CREATE TRIGGER " + triggerName + " BEFORE INSERT ON credit_ledger_entries " +
      "WHEN NEW.entry_type='settle' BEGIN SELECT RAISE(ABORT,'EF_CREDITS_ACCEPTANCE_INJECTED_FAILURE'); END");
    triggerInstalled = true;
    const rollbackKey = "pr309-settle-rollback-" + runId;
    await expectError(() => ledger.settle({
      tenantId, reservationId: rollbackReservation.reservationId, amount: 1, idempotencyKey: rollbackKey,
    }), "EF_CREDITS_ACCEPTANCE_INJECTED_FAILURE");
    await run(db, "DROP TRIGGER IF EXISTS " + triggerName);
    triggerInstalled = false;
    const afterAccount = await ledger.getAccount(tenantId);
    const afterCount = await first(db,
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE tenant_id=?1", tenantId);
    const afterReservation = await first(db,
      "SELECT status,settled_amount,released_amount FROM credit_reservations WHERE reservation_id=?1",
      rollbackReservation.reservationId);
    assert(afterAccount.available_balance === beforeAccount.available_balance &&
      afterAccount.reserved_balance === beforeAccount.reserved_balance &&
      afterAccount.consumed_lifetime === beforeAccount.consumed_lifetime &&
      afterCount.count === beforeCount.count &&
      afterReservation?.status === "reserved" &&
      afterReservation.settled_amount === 0 && afterReservation.released_amount === 0,
    "Injected failure did not roll back reservation, account and ledger atomically.");
    checks.rollback = "Injected D1 ledger-write failure rolled back the complete settlement batch";

    await ledger.settle({
      tenantId, reservationId: rollbackReservation.reservationId, amount: 1, idempotencyKey: rollbackKey,
    });
    await ledger.refund({
      tenantId, reservationId: rollbackReservation.reservationId, amount: 1,
      idempotencyKey: "pr309-refund-rollback-recovery-" + runId,
      reasonCode: "ACCEPTANCE_TEST_REFUND", actorType: "owner",
    });
    checks.rollbackRecovery = "Settlement succeeded after trigger removal; refund restored the test balance";

    const concurrencyReservation = await ledger.reserve({
      tenantId, taskId, operation: "fetch", units: 1, unitCode: "unit", policyVersion,
      idempotencyKey: "pr309-reserve-concurrency-" + runId, expiresAt: expiryFor(now),
    });
    const concurrentKey = "pr309-settle-concurrent-" + runId;
    const concurrent = await Promise.all([
      ledger.settle({ tenantId, reservationId: concurrencyReservation.reservationId, amount: 1, idempotencyKey: concurrentKey }),
      ledger.settle({ tenantId, reservationId: concurrencyReservation.reservationId, amount: 1, idempotencyKey: concurrentKey }),
    ]);
    assert(concurrent.filter((x) => x.replayed === false).length === 1 &&
      concurrent.filter((x) => x.replayed === true).length === 1,
    "Concurrent same-key settlement did not produce one commit and one replay.");
    await ledger.refund({
      tenantId, reservationId: concurrencyReservation.reservationId, amount: 1,
      idempotencyKey: "pr309-refund-concurrent-" + runId,
      reasonCode: "ACCEPTANCE_TEST_REFUND", actorType: "owner",
    });
    checks.concurrency = "Concurrent same-key settlement produced one commit and one replay";

    const beforeFinal = await ledger.getAccount(tenantId);
    assert(beforeFinal.reserved_balance === 0 && beforeFinal.available_balance === 99,
      "Unexpected spendable balance before final test settlement.");
    const finalReservation = await ledger.reserve({
      tenantId, taskId, operation: "fetch", units: 99, unitCode: "unit", policyVersion,
      idempotencyKey: "pr309-reserve-finalize-" + runId, expiresAt: expiryFor(now),
    });
    await ledger.settle({
      tenantId, reservationId: finalReservation.reservationId, amount: 99,
      idempotencyKey: "pr309-settle-finalize-" + runId,
    });
    const finalAccount = await ledger.getAccount(tenantId);
    const finalRecon = await ledger.reconcile(tenantId);
    assert(finalAccount.available_balance === 0 && finalAccount.reserved_balance === 0 &&
      finalAccount.consumed_lifetime === 100 && finalRecon.ok, "Final balance did not reconcile.");
    checks.finalBalance = "0 available / 0 reserved / 100 consumed lifetime; reconciled";
    // Exercise the real Task Store -> receipt registry -> EF Credits lifecycle
    // through this isolated Worker's actual D1 binding. No outbound network call.
    await ledger.grant({
      tenantId, amount: 1, idempotencyKey: "pr309-task-lifecycle-grant-" + runId,
      reasonCode: "ACCEPTANCE_TEST_GRANT", actorType: "owner",
      metadata: {},
    });
    const lifecycleTaskId = taskId + "-lifecycle";
    const lifecycleNow = now;
    const taskOutcome = await executeDurableTask({
      db,
      identity: {
        tenantId,
        planCode: plan.plan_code,
        policyVersion: plan.policy_version,
        quotaPeriod: plan.quota_period,
        requestLimit: Number(plan.request_limit),
      },
      input: { goal: "Acceptance Fetch task", operation: "fetch", url: "https://example.com/" },
      idempotencyKey: "pr309-task-lifecycle-" + runId,
      idFactory: () => lifecycleTaskId,
      now: () => lifecycleNow,
      creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" },
      executeTask: async (_input, options) => {
        const id = options.idFactory();
        const receiptId = id + ":fetch:source:1";
        return {
          id,
          state: "succeeded",
          execution: { path: "request", operation: "fetch", adapterId: "http.fetch.v1" },
          timestamps: { createdAt: lifecycleNow, startedAt: lifecycleNow, completedAt: lifecycleNow },
          usage: {
            billableOutput: {
              schemaVersion: 1,
              billingStatus: "candidate_not_billable",
              operation: "fetch",
              unitCode: "successful_resource",
              successfulUnits: 1,
              sourceReceiptIds: [receiptId],
            },
          },
          events: [],
          errors: [],
          result: {
            status: "succeeded",
            data: { httpStatus: 200, body: "ok" },
            sources: [{
              url: "https://example.com/",
              retrievedAt: lifecycleNow,
              evidence: [{
                type: "http_response", status: 200, bytes: 2,
                responseSha256: "a".repeat(64),
              }],
            }],
            warnings: [],
          },
        };
      },
    });
    assert(taskOutcome.ok && taskOutcome.task?.state === "succeeded",
      "Durable Task did not complete through the real D1 task store.");
    const taskReservation = await first(db,
      "SELECT status,reserved_amount,settled_amount,released_amount FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2",
      tenantId, lifecycleTaskId);
    assert(taskReservation?.status === "settled" && taskReservation.reserved_amount === 1 &&
      taskReservation.settled_amount === 1 && taskReservation.released_amount === 0,
      "Task output receipt did not settle its one-unit reservation.");
    const taskReceipt = await first(db,
      "SELECT receipt_id,billing_status,source_digest FROM task_output_receipts WHERE tenant_id=?1 AND task_id=?2",
      tenantId, lifecycleTaskId);
    assert(taskReceipt?.receipt_id === lifecycleTaskId + ":fetch:source:1" &&
      taskReceipt.billing_status === "candidate_not_billable" &&
      taskReceipt.source_digest === "a".repeat(64),
      "Task receipt was not persisted and read back before settlement.");
    const persistedTaskUsage = await first(db,
      "SELECT usage_json FROM tasks WHERE tenant_id=?1 AND task_id=?2",
      tenantId, lifecycleTaskId);
    const persistedBillableOutput = JSON.parse(persistedTaskUsage?.usage_json || "{}")?.billableOutput;
    assert(persistedBillableOutput?.receiptCount === 1 &&
      /^[a-f0-9]{64}$/.test(persistedBillableOutput.receiptSetSha256 || ""),
      "Task-scoped receipt-set digest was not persisted in the Task usage record.");
    const taskReplay = await executeDurableTask({
      db,
      identity: {
        tenantId, planCode: plan.plan_code, policyVersion: plan.policy_version,
        quotaPeriod: plan.quota_period, requestLimit: Number(plan.request_limit),
      },
      input: { goal: "Replay acceptance Fetch task", operation: "fetch", url: "https://example.com/" },
      idempotencyKey: "pr309-task-lifecycle-" + runId,
      idFactory: () => lifecycleTaskId,
      now: () => lifecycleNow,
      creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" },
      executeTask: async () => { throw new Error("Task replay must not call the adapter."); },
    });
    assert(taskReplay.ok && taskReplay.replayed === true,
      "Same-key terminal Task replay did not reconcile without executing the adapter.");
    const afterTaskAccount = await ledger.getAccount(tenantId);
    const afterTaskRecon = await ledger.reconcile(tenantId);
    assert(afterTaskAccount.available_balance === 0 && afterTaskAccount.reserved_balance === 0 &&
      afterTaskAccount.consumed_lifetime === 101 && afterTaskRecon.ok,
      "Task lifecycle settlement did not reconcile exact account and ledger balances.");
    checks.taskLifecycle = "Real Worker D1 Task Store reserved 1 EF before adapter execution, persisted/read back its immutable Fetch receipt, settled 1 EF, and same-key replay did not execute twice";

  } catch (error) {
    operationError = String(error?.message || error);
  } finally {
    if (triggerInstalled) {
      try {
        await run(db, "DROP TRIGGER IF EXISTS " + triggerName);
        triggerInstalled = false;
      } catch (error) {
        cleanupError = "Could not remove injected D1 trigger: " + String(error?.message || error);
      }
    }

    if (tenantCreated) {
      try {
        const outstanding = await all(db,
          "SELECT reservation_id FROM credit_reservations WHERE tenant_id=?1 AND status='reserved' ORDER BY created_at",
          tenantId);
        for (const row of outstanding) {
          await ledger.release({
            tenantId, reservationId: row.reservation_id,
            idempotencyKey: "pr309-cleanup-" + runId + "-" + row.reservation_id.slice(0, 12),
            reasonCode: "ACCEPTANCE_TEST_CLEANUP", actorType: "system",
          });
        }
        const account = await ledger.getAccount(tenantId);
        const policy = await first(db,
          "SELECT status FROM credit_rate_policies WHERE policy_version=?1", policyVersion);
        if (account && account.available_balance > 0 && policy?.status === "active") {
          const cleanupReservation = await ledger.reserve({
            tenantId, taskId, operation: "fetch", units: account.available_balance,
            unitCode: "unit", policyVersion,
            idempotencyKey: "pr309-cleanup-finalize-" + runId,
            expiresAt: expiryFor(now, 600),
          });
          await ledger.settle({
            tenantId, reservationId: cleanupReservation.reservationId,
            amount: account.available_balance,
            idempotencyKey: "pr309-cleanup-settle-" + runId,
          });
        }
        const currentAccount = await ledger.getAccount(tenantId);
        if (currentAccount && currentAccount.available_balance === 0 && currentAccount.reserved_balance === 0) {
          await run(db,
            "UPDATE tenant_credit_accounts SET account_status='closed',version=version+1,updated_at=?1 WHERE tenant_id=?2",
            now, tenantId);
          await run(db, "UPDATE tenants SET status='closed',updated_at=?1 WHERE tenant_id=?2", now, tenantId);
        } else {
          await run(db,
            "UPDATE tenant_credit_accounts SET account_status='suspended',version=version+1,updated_at=?1 WHERE tenant_id=?2",
            now, tenantId);
          await run(db, "UPDATE tenants SET status='suspended',updated_at=?1 WHERE tenant_id=?2", now, tenantId);
        }
      } catch (error) {
        cleanupError = [cleanupError, "Synthetic tenant cleanup failed: " + String(error?.message || error)]
          .filter(Boolean).join("; ");
      }
    }

    if (policyCreated) {
      try {
        const policy = await first(db,
          "SELECT status FROM credit_rate_policies WHERE policy_version=?1", policyVersion);
        if (policy && policy.status !== "retired") {
          await run(db, "UPDATE credit_rate_policies SET status='retired' WHERE policy_version=?1", policyVersion);
        }
      } catch (error) {
        cleanupError = [cleanupError, "Pricing policy retirement failed: " + String(error?.message || error)]
          .filter(Boolean).join("; ");
      }
    }
  }

  const tenant = tenantCreated ? await first(db, "SELECT status FROM tenants WHERE tenant_id=?1", tenantId) : null;
  const account = tenantCreated ? await ledger.getAccount(tenantId) : null;
  const policy = policyCreated ? await first(db, "SELECT status FROM credit_rate_policies WHERE policy_version=?1", policyVersion) : null;
  const rateRule = policyCreated ? await first(db,
    "SELECT status FROM credit_rate_rules WHERE policy_version=?1 AND operation='fetch' AND unit_code='unit'",
    policyVersion) : null;
  const activeEffectiveRules = Number((await first(db,
    "SELECT COUNT(*) AS count FROM credit_rate_rules AS r JOIN credit_rate_policies AS p " +
    "ON p.policy_version=r.policy_version WHERE r.status='active' AND p.status='active'")).count);
  const reservationCount = tenantCreated
    ? Number((await first(db, "SELECT COUNT(*) AS count FROM credit_reservations WHERE tenant_id=?1", tenantId)).count) : 0;
  const ledgerEntryCount = tenantCreated
    ? Number((await first(db, "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE tenant_id=?1", tenantId)).count) : 0;
  const finalReconciliation = tenantCreated ? await ledger.reconcile(tenantId) : null;
  return {
    passed: !operationError && !cleanupError && !!account &&
      account.available_balance === 0 && account.reserved_balance === 0 &&
      account.account_status === "closed" && tenant?.status === "closed" &&
      policy?.status === "retired" && activeEffectiveRules === 0 && finalReconciliation?.ok === true,
    runId, tenantId, policyVersion, checks,
    final: account ? {
      availableBalance: account.available_balance,
      reservedBalance: account.reserved_balance,
      consumedLifetime: account.consumed_lifetime,
      accountStatus: account.account_status,
      tenantStatus: tenant?.status,
      policyStatus: policy?.status,
      retainedRateRuleStatus: rateRule?.status,
      activeRateRulesUnderActivePolicies: activeEffectiveRules,
      reservationCount, ledgerEntryCount, reconciliation: finalReconciliation,
    } : null,
    retainedAuditRecord: "Immutable ledger entries, reservations, the succeeded synthetic Task, its output receipt and receipt-set digest, the retired pricing policy, and its rate-rule row remain as Acceptance audit evidence on the closed synthetic tenant.",
    operationError, cleanupError,
  };
}
