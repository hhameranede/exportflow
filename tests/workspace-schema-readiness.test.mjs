import assert from "node:assert/strict";
import test from "node:test";

import { ensureWorkspaceSchema } from "../src/core/workspace-api.js";

test("Workspace schema readiness verifies provisioned D1 tables without running DDL", async () => {
  const prepared = [];
  let execCalls = 0;
  const db = {
    async exec() {
      execCalls += 1;
      throw new Error("D1.exec must not run from a request-time schema check");
    },
    prepare(sql) {
      prepared.push(sql);
      return {
        async first() {
          return { id: 1 };
        },
      };
    },
  };

  assert.equal(await ensureWorkspaceSchema(db), true);
  assert.deepEqual(prepared, [
    "SELECT id FROM workspace_api_keys LIMIT 0",
    "SELECT id FROM workspace_executions LIMIT 0",
  ]);
  assert.equal(execCalls, 0);
});

test("Workspace schema readiness fails closed when a provisioned table is missing", async () => {
  let execCalls = 0;
  const db = {
    async exec() {
      execCalls += 1;
      throw new Error("Request-time DDL must not be attempted");
    },
    prepare() {
      return {
        async first() {
          throw new Error("no such table: workspace_executions");
        },
      };
    },
  };

  assert.equal(await ensureWorkspaceSchema(db), false);
  assert.equal(execCalls, 0);
});
