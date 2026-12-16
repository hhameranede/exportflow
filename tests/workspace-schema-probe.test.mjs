import assert from "node:assert/strict";
import test from "node:test";

import { ensureWorkspaceSchema } from "../src/core/workspace-schema.js";

test("Workspace readiness probes are read-only even when D1 exec exists", async () => {
  const statements = [];
  let execCalls = 0;
  const db = {
    exec() {
      execCalls += 1;
      throw new Error("Request-time DDL must not run.");
    },
    prepare(sql) {
      return {
        async first() {
          statements.push(sql);
          return null;
        },
      };
    },
  };

  assert.equal(await ensureWorkspaceSchema(db), true);
  assert.equal(execCalls, 0);
  assert.deepEqual(statements, [
    "SELECT id FROM workspace_api_keys LIMIT 0",
    "SELECT id FROM workspace_executions LIMIT 0",
  ]);
});

test("Workspace readiness fails closed when a provisioned table is missing", async () => {
  const db = {
    exec() {
      throw new Error("Request-time DDL must not run.");
    },
    prepare(sql) {
      return {
        async first() {
          if (sql.includes("workspace_executions")) {
            throw new Error("no such table: workspace_executions");
          }
          return null;
        },
      };
    },
  };

  assert.equal(await ensureWorkspaceSchema(db), false);
});

test("Workspace readiness fails closed without a D1 database binding", async () => {
  assert.equal(await ensureWorkspaceSchema(undefined), false);
  assert.equal(await ensureWorkspaceSchema({}), false);
});
