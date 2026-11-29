import test from "node:test";
import assert from "node:assert/strict";
import { assertNonSuccessTaskReports } from "../scripts/acceptance/task-report-reconciliation.mjs";

test("does not confuse a successful Task assertion failure with a runtime Task failure", () => {
  const tasks = [{ task_id: "runtime-failed-1" }, { task_id: "runtime-failed-2" }];
  const reports = [
    { taskId: "assertion-failed-but-runtime-succeeded", taskState: "succeeded", status: "assertion_failed" },
    { taskId: "runtime-failed-1", taskState: "failed", status: "upstream_rate_limited" },
    { taskId: "runtime-failed-2", taskState: "failed", status: "provider_failed" },
  ];

  assert.equal(assertNonSuccessTaskReports(tasks, reports), true);
});

test("requires exactly one report entry for each non-success runtime Task", () => {
  const tasks = [{ task_id: "runtime-failed-1" }];

  assert.throws(
    () => assertNonSuccessTaskReports(tasks, []),
    /must have exactly one report entry; found 0/,
  );
  assert.throws(
    () => assertNonSuccessTaskReports(tasks, [
      { taskId: "runtime-failed-1", taskState: "failed" },
      { taskId: "runtime-failed-1", taskState: "failed" },
    ]),
    /must have exactly one report entry; found 2/,
  );
});

test("rejects failure reports that do not correspond to D1 runtime Tasks", () => {
  assert.throws(
    () => assertNonSuccessTaskReports([], [
      { taskId: "orphaned-failure", taskState: "failed" },
    ]),
    /absent from D1/,
  );
});
