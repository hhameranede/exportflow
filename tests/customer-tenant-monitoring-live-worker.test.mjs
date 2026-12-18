import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { createCustomerTenantAcceptanceWorker } from "../cloudflare/customer-tenant-acceptance/worker.js";

const token = "monitoring-live-acceptance-token-1234567890";
const tokenHash = createHash("sha256").update(token).digest("hex");

test("monitoring-live mode runs only the Monitoring probe without requiring AUTH_DB", async () => {
  const calls = [];
  const db = { marker: "tenant-d1" };
  const worker = createCustomerTenantAcceptanceWorker({
    monitoringProbe: async (input) => {
      calls.push(input);
      return {
        passed: true,
        liveOutbound: {
          dispatches: 1,
          outcome: "up",
          statusCode: 200,
        },
      };
    },
    freemiusPaymentProbe: async () => {
      throw new Error("Freemius payment probe must not run in monitoring-live mode.");
    },
    freemiusLicenseLifecycleProbe: async () => {
      throw new Error("Freemius lifecycle probe must not run in monitoring-live mode.");
    },
  });

  const response = await worker.fetch(
    new Request("https://acceptance.example/__acceptance/customer-tenant-migration", {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
      },
      body: JSON.stringify({ runId: "501850-test", mode: "monitoring-live" }),
    }),
    {
      CUSTOMER_MIGRATION_ACCEPTANCE_TOKEN_SHA256: tokenHash,
      EXPORTFLOW_AUTH_DB: db,
    },
  );

  assert.equal(response.status, 200);
  assert.deepEqual(calls, [{ db, runId: "501850-test" }]);
  assert.deepEqual(await response.json(), {
    passed: true,
    mode: "monitoring-live",
    monitoring: {
      passed: true,
      liveOutbound: {
        dispatches: 1,
        outcome: "up",
        statusCode: 200,
      },
    },
  });
});
