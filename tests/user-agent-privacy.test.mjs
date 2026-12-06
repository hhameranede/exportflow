import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_EXPORTFLOW_USER_AGENT } from "../src/core/http-fetch.js";

test("default outbound User-Agent identifies ExportFlow without exposing a personal email", () => {
  assert.equal(DEFAULT_EXPORTFLOW_USER_AGENT, "ExportFlow/0.6 (+https://exportflow.me)");
  assert.doesNotMatch(DEFAULT_EXPORTFLOW_USER_AGENT, /mailto:|[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/i);
});
