import test from "node:test";
import assert from "node:assert/strict";
import { hasTenantScope } from "../src/core/tenant-scope.js";

test("monitor scopes are separate from task wildcard and task scopes", () => {
  assert.equal(hasTenantScope(["tasks:*"], "monitors:read"), false);
  assert.equal(hasTenantScope(["tasks:*"], "monitors:write"), false);
  assert.equal(hasTenantScope(["tasks:fetch"], "monitors:read"), false);
  assert.equal(hasTenantScope(["monitors:read"], "monitors:read"), true);
  assert.equal(hasTenantScope(["monitors:read"], "monitors:write"), false);
  assert.equal(hasTenantScope(["monitors:write"], "monitors:write"), true);
  assert.equal(hasTenantScope(["*"], "monitors:write"), true);
});
