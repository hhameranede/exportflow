import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("Live customer-tenant top-up migration creates environment-0 append-only claims and receipts", () => {
  const fixture = createDurableTaskD1({
    customerTenantMigrations: true,
    customerPdfPageMigrations: true,
    skipResearchMigrations: true,
  });
  try {
    const migration = readFileSync(
      resolve(ROOT, "tenant-migrations", "0014_freemius_credit_topups.sql"),
      "utf8",
    );
    fixture.sqlite.exec(migration);

    const tables = fixture.sqlite.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name IN " +
      "('freemius_topup_grant_claims','freemius_topup_grant_receipts') ORDER BY name",
    ).all().map((row) => row.name);
    assert.deepEqual(tables, [
      "freemius_topup_grant_claims",
      "freemius_topup_grant_receipts",
    ]);

    fixture.sqlite.prepare(
      "INSERT INTO freemius_topup_grant_claims " +
      "(payment_id,tenant_id,freemius_user_id,product_id,plan_id,pricing_id,credits,gross_cents,currency,environment,idempotency_key,created_at) " +
      "VALUES ('payment_live_1','tenant_alpha','7001','48408','live_topup_plan','135913',1500,299,'usd',0,'freemius-topup-payment_live_1','2026-12-19T00:00:00.000Z')",
    ).run();

    assert.throws(() => fixture.sqlite.prepare(
      "UPDATE freemius_topup_grant_claims SET credits=2000 WHERE payment_id='payment_live_1'",
    ).run(), /FREEMIUS_TOPUP_CLAIM_APPEND_ONLY/);
    assert.throws(() => fixture.sqlite.prepare(
      "DELETE FROM freemius_topup_grant_claims WHERE payment_id='payment_live_1'",
    ).run(), /FREEMIUS_TOPUP_CLAIM_APPEND_ONLY/);
    assert.throws(() => fixture.sqlite.prepare(
      "INSERT INTO freemius_topup_grant_claims " +
      "(payment_id,tenant_id,freemius_user_id,product_id,plan_id,pricing_id,credits,gross_cents,currency,environment,idempotency_key,created_at) " +
      "VALUES ('payment_sandbox_1','tenant_alpha','7001','48408','live_topup_plan','135913',1500,299,'usd',1,'freemius-topup-payment_sandbox_1','2026-12-19T00:00:00.000Z')",
    ).run(), /CHECK constraint failed/);
  } finally {
    fixture.close();
  }
});
