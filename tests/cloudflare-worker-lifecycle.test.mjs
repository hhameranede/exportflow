import assert from "node:assert/strict";
import test from "node:test";

import {
  deleteWorkerWithVerification,
  deployWorkerWithSubdomainRetry,
} from "../scripts/acceptance/cloudflare-worker-lifecycle.mjs";

test("Worker deploy retries only the transient Cloudflare 10007 subdomain race", async () => {
  let attempts = 0;
  const delays = [];
  const result = await deployWorkerWithSubdomainRetry(async () => {
    attempts += 1;
    if (attempts === 1) {
      const error = new Error("wrangler deploy failed");
      error.stderr = "Cloudflare API /workers/scripts/temp/subdomain: This Worker does not exist on your account. [code: 10007]";
      throw error;
    }
    return "deployed";
  }, {
    sleep: async (ms) => delays.push(ms),
    maxAttempts: 3,
  });

  assert.equal(result, "deployed");
  assert.equal(attempts, 2);
  assert.deepEqual(delays, [1500]);
});

test("Worker deploy does not retry unrelated Cloudflare errors", async () => {
  let attempts = 0;
  await assert.rejects(() => deployWorkerWithSubdomainRetry(async () => {
    attempts += 1;
    const error = new Error("wrangler deploy failed");
    error.stderr = "Authentication error: invalid API token [code: 10000]";
    throw error;
  }, {
    sleep: async () => {},
    maxAttempts: 3,
  }), /wrangler deploy failed/);
  assert.equal(attempts, 1);
});

test("Worker cleanup retries through delayed script visibility and confirms absence twice", async () => {
  let exists = true;
  let deletes = 0;
  let reads = 0;
  const calls = [];
  const result = await deleteWorkerWithVerification({
    request: async (method, path) => {
      calls.push([method, path]);
      if (method === "DELETE") {
        deletes += 1;
        exists = false;
        return { deleted: true };
      }
      reads += 1;
      if (reads === 1) return { notFound: true };
      if (reads === 2) {
        exists = true;
        return { notFound: false };
      }
      return { notFound: !exists };
    },
    workerPath: "/accounts/test/workers/scripts/temp",
    sleep: async () => {},
    maxAttempts: 4,
  });

  assert.equal(result.verifiedAbsent, true);
  assert.equal(deletes, 2);
  assert.equal(reads, 4);
  assert.deepEqual(calls.filter(([method]) => method === "DELETE").length, 2);
});
