import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createCustomerTenantAcceptanceWorker } from "../cloudflare/customer-tenant-acceptance/worker.js";

const token = "retired-monitoring-mode-test-token-123456789";
const tokenHash = createHash("sha256").update(token).digest("hex");

test("customer-tenant acceptance rejects the retired Monitoring mode", async () => {
  const worker = createCustomerTenantAcceptanceWorker();
  const response = await worker.fetch(new Request("https://acceptance.example/__acceptance/customer-tenant-migration", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ runId: "retired-test", mode: "monitoring-live" }),
  }), { CUSTOMER_MIGRATION_ACCEPTANCE_TOKEN_SHA256: tokenHash, EXPORTFLOW_AUTH_DB: {} });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "invalid_request" });
});
