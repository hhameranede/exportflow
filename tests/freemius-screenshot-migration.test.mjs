import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const NOW = "2026-12-20T10:00:00.000Z";
const TENANT = "tenant_alpha";

function seedFreemiusSandboxReceipts(sqlite) {
  sqlite.prepare(
    "INSERT INTO freemius_sandbox_monthly_credit_grant_claims " +
    "(payment_id,subscription_id,license_id,tenant_id,freemius_user_id,product_id,plan_id,plan_code," +
    "billing_cycle,is_renewal,environment,payment_created_at,paid_period_ends_at,monthly_allowance,idempotency_key,created_at) " +
    "VALUES ('99000001','99000011','99000021',?1,'99000031','48408','379','developer',1,0,1,?2,?3,5000,'sandbox-monthly-99000001',?2)",
  ).run(TENANT, NOW, "2027-01-20T10:00:00.000Z");
  sqlite.prepare(
    "INSERT INTO freemius_sandbox_topup_grant_claims " +
    "(payment_id,tenant_id,freemius_user_id,product_id,plan_id,pricing_id,credits,gross_cents,currency,environment,idempotency_key,created_at) " +
    "VALUES ('99000002',?1,'99000031','48408','379','135913',1500,299,'usd',1,'sandbox-topup-99000002',?2)",
  ).run(TENANT, NOW);

  for (const [entryId, key] of [
    ["sandbox-monthly-ledger-1", "sandbox-monthly-ledger-1"],
    ["sandbox-topup-ledger-1", "sandbox-topup-ledger-1"],
  ]) {
    sqlite.prepare(
      "INSERT INTO credit_ledger_entries " +
      "(entry_id,tenant_id,entry_type,amount,available_delta,reserved_delta,consumed_delta,task_id,reservation_id," +
      "idempotency_key,operation_fingerprint,pricing_policy_version,reason_code,actor_type,created_at,metadata_json) " +
      "VALUES (?1,?2,'grant',100,100,0,0,NULL,NULL,?3,?4,'candidate-2026-12-19-v3','FREMIUS_TEST_GRANT','payment',?5,'{}')",
    ).run(entryId, TENANT, key, "a".repeat(64), NOW);
  }

  sqlite.prepare(
    "INSERT INTO freemius_sandbox_monthly_credit_grant_receipts " +
    "(payment_id,tenant_id,ledger_entry_id,granted_at) VALUES ('99000001',?1,'sandbox-monthly-ledger-1',?2)",
  ).run(TENANT, NOW);
  sqlite.prepare(
    "INSERT INTO freemius_sandbox_topup_grant_receipts " +
    "(payment_id,tenant_id,ledger_entry_id,granted_at) VALUES ('99000002',?1,'sandbox-topup-ledger-1',?2)",
  ).run(TENANT, NOW);
}

test("Freemius Screenshot migration rebuilds ledger safely and preserves all receipt references", () => {
  const fixture = createDurableTaskD1({ skipScreenshotOperationMigration: true });
  try {
    seedFreemiusSandboxReceipts(fixture.sqlite);
    const before = {
      monthly: fixture.sqlite.prepare(
        "SELECT payment_id,tenant_id,ledger_entry_id,granted_at FROM freemius_sandbox_monthly_credit_grant_receipts",
      ).all(),
      topup: fixture.sqlite.prepare(
        "SELECT payment_id,tenant_id,ledger_entry_id,granted_at FROM freemius_sandbox_topup_grant_receipts",
      ).all(),
      ledger: fixture.sqlite.prepare(
        "SELECT entry_id,tenant_id,amount,idempotency_key FROM credit_ledger_entries ORDER BY entry_id",
      ).all(),
    };

    fixture.sqlite.exec(readFileSync(
      resolve(ROOT, "migrations", "0023_expand_ef_credit_screenshot_operation.sql"),
      "utf8",
    ));

    assert.deepEqual(fixture.sqlite.prepare(
      "SELECT payment_id,tenant_id,ledger_entry_id,granted_at FROM freemius_sandbox_monthly_credit_grant_receipts",
    ).all(), before.monthly);
    assert.deepEqual(fixture.sqlite.prepare(
      "SELECT payment_id,tenant_id,ledger_entry_id,granted_at FROM freemius_sandbox_topup_grant_receipts",
    ).all(), before.topup);
    assert.deepEqual(fixture.sqlite.prepare(
      "SELECT entry_id,tenant_id,amount,idempotency_key FROM credit_ledger_entries ORDER BY entry_id",
    ).all(), before.ledger);

    assert.equal(fixture.sqlite.prepare("PRAGMA foreign_key_check").all().length, 0);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name LIKE '%0023_backup'",
    ).get().count, 0);

    const receiptIndexes = fixture.sqlite.prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND name IN (" +
      "'idx_freemius_credit_grant_receipts_tenant','idx_freemius_topup_receipts_tenant'," +
      "'idx_freemius_sandbox_monthly_receipts_tenant','idx_freemius_sandbox_topup_receipts_tenant') ORDER BY name",
    ).all().map(row => row.name);
    assert.deepEqual(receiptIndexes, [
      "idx_freemius_credit_grant_receipts_tenant",
      "idx_freemius_sandbox_monthly_receipts_tenant",
      "idx_freemius_sandbox_topup_receipts_tenant",
      "idx_freemius_topup_receipts_tenant",
    ]);

    const receiptTriggers = fixture.sqlite.prepare(
      "SELECT name FROM sqlite_master WHERE type='trigger' AND name IN (" +
      "'guard_freemius_credit_grant_receipt_delete','guard_freemius_credit_grant_receipt_update'," +
      "'guard_freemius_topup_receipt_delete','guard_freemius_topup_receipt_update'," +
      "'guard_freemius_sandbox_monthly_receipt_delete','guard_freemius_sandbox_monthly_receipt_update'," +
      "'guard_freemius_sandbox_topup_receipt_delete','guard_freemius_sandbox_topup_receipt_update') ORDER BY name",
    ).all().map(row => row.name);
    assert.deepEqual(receiptTriggers, [
      "guard_freemius_credit_grant_receipt_delete",
      "guard_freemius_credit_grant_receipt_update",
      "guard_freemius_sandbox_monthly_receipt_delete",
      "guard_freemius_sandbox_monthly_receipt_update",
      "guard_freemius_sandbox_topup_receipt_delete",
      "guard_freemius_sandbox_topup_receipt_update",
      "guard_freemius_topup_receipt_delete",
      "guard_freemius_topup_receipt_update",
    ]);
    assert.throws(() => fixture.sqlite.prepare(
      "DELETE FROM freemius_sandbox_monthly_credit_grant_receipts WHERE payment_id='99000001'",
    ).run());
    assert.throws(() => fixture.sqlite.prepare(
      "UPDATE freemius_sandbox_topup_grant_receipts SET granted_at=?1 WHERE payment_id='99000002'",
    ).run(NOW));
  } finally {
    fixture.close();
  }
});
