import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

const migration = readFileSync(
  new URL("../auth-migrations/0001_workspace_tables.sql", import.meta.url),
  "utf8",
);

test("Production AUTH_DB Workspace migration creates the expected additive schema", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE user (id TEXT PRIMARY KEY);");
    db.exec(migration);

    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('workspace_api_keys','workspace_executions') ORDER BY name",
    ).all().map((row) => row.name);
    assert.deepEqual(tables, ["workspace_api_keys", "workspace_executions"]);

    const keyColumns = db.prepare("PRAGMA table_info(workspace_api_keys)").all().map((row) => row.name);
    assert.deepEqual(keyColumns, [
      "id", "user_id", "name", "key_prefix", "key_hash", "scopes_json",
      "created_at", "last_used_at", "revoked_at",
    ]);

    const executionColumns = db.prepare("PRAGMA table_info(workspace_executions)").all().map((row) => row.name);
    assert.deepEqual(executionColumns, [
      "id", "user_id", "goal", "requested_url", "operation", "mode", "adapter_id",
      "state", "http_status", "duration_ms", "response_bytes", "final_url",
      "error_code", "created_at",
    ]);

    const indexes = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND name IN ('idx_workspace_api_keys_user','idx_workspace_executions_user') ORDER BY name",
    ).all().map((row) => row.name);
    assert.deepEqual(indexes, ["idx_workspace_api_keys_user", "idx_workspace_executions_user"]);

    db.prepare(
      "INSERT INTO workspace_api_keys (id,user_id,name,key_prefix,key_hash,scopes_json,created_at) VALUES (?,?,?,?,?,?,?)",
    ).run("key-1", "user-1", "QA", "ef_ws_test", "hash", '["tasks:fetch"]', "2026-12-15T00:00:00.000Z");
    db.prepare(
      "INSERT INTO workspace_executions (id,user_id,goal,requested_url,operation,mode,state,created_at) VALUES (?,?,?,?,?,?,?,?)",
    ).run("exec-1", "user-1", "bounded fetch", "https://example.com/", "fetch", "live", "succeeded", "2026-12-15T00:00:00.000Z");

    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM workspace_api_keys").get().count, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM workspace_executions").get().count, 1);

    // Applying the additive migration twice must remain safe.
    db.exec(migration);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM workspace_api_keys").get().count, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM workspace_executions").get().count, 1);
  } finally {
    db.close();
  }
});
