import assert from "node:assert/strict";
import test from "node:test";
import { aggregateCrawlCoordinatorPeriodicGroups, hasCompleteCrawlTaskPeriodicMetrics } from "../scripts/acceptance/durable-object-usage-aggregate.mjs";

const TASK_ONE = "65557b4c-cbc9-4bf0-b013-61d493a91384";
const TASK_TWO = "1ecc25f4-cb75-4cb9-8641-3593df744c29";
const TENANT_ID = "qa_task_crawl_48257465502";

function group(objectId, taskId, sum, datetime = "2026-12-09T08:07:40Z") {
  return {
    dimensions: {
      datetime,
      name: TENANT_ID + ":" + taskId,
      objectId,
    },
    sum,
  };
}

test("aggregates SQLite, CPU and GB-second metrics by the Task-owned Durable Object", () => {
  const result = aggregateCrawlCoordinatorPeriodicGroups([
    group("object-one", TASK_ONE, {
      rowsRead: 768,
      rowsWritten: 465,
      cpuTime: 105_000,
      activeTime: 2_600_000,
      duration: 0.3,
      subrequests: 30,
      storageDeletes: 0,
      storageReadUnits: 0,
      storageWriteUnits: 0,
    }),
    group("object-one", TASK_ONE, {
      rowsRead: 2,
      rowsWritten: 3,
      cpuTime: 941,
      activeTime: 17_889,
      duration: 0.035089792,
      subrequests: 21,
      storageDeletes: 0,
      storageReadUnits: 0,
      storageWriteUnits: 0,
    }, "2026-12-09T08:07:50Z"),
    group("object-two", TASK_TWO, {
      rowsRead: 767,
      rowsWritten: 466,
      cpuTime: 91_505,
      activeTime: 1_499_257,
      duration: 0.191904896,
      subrequests: 51,
      storageDeletes: 0,
      storageReadUnits: 0,
      storageWriteUnits: 0,
    }, "2026-12-09T08:08:07Z"),
  ], TENANT_ID);

  assert.equal(result.perTaskPeriodicMetricsAvailable, true);
  assert.equal(result.perObject.length, 2);

  const first = result.perObject.find(item => item.taskId === TASK_ONE);
  assert.equal(first.objectId, "object-one");
  assert.equal(first.periodsObserved, 2);
  assert.equal(first.sqliteRowsRead, 770);
  assert.equal(first.sqliteRowsWritten, 468);
  assert.equal(first.cpuTimeMicroseconds, 105_941);
  assert.equal(first.cpuTimeMs, 105.941);
  assert.equal(first.activeTimeMicroseconds, 2_617_889);
  assert.equal(first.durationGBSeconds, 0.335089792);
  assert.equal(first.durableObjectSubrequests, 51);

  const second = result.perObject.find(item => item.taskId === TASK_TWO);
  assert.equal(second.cpuTimeMs, 91.505);
  assert.equal(second.sqliteRowsRead, 767);
  assert.equal(second.sqliteRowsWritten, 466);
});

test("does not claim per-Task allocation for names without a UUID Task suffix", () => {
  const result = aggregateCrawlCoordinatorPeriodicGroups([{
    dimensions: { name: "unknown-object-name", objectId: "object-unknown" },
    sum: { cpuTime: 1_000, rowsRead: 2, rowsWritten: 3 },
  }], TENANT_ID);

  assert.equal(result.perTaskPeriodicMetricsAvailable, false);
  assert.equal(result.perObject[0].taskId, null);
  assert.equal(result.perObject[0].cpuTimeMs, 1);
});

test("preserves unavailable metrics as null instead of fabricating zero", () => {
  const result = aggregateCrawlCoordinatorPeriodicGroups([
    group("object-one", TASK_ONE, { rowsRead: 3, cpuTime: null }),
    group("object-one", TASK_ONE, { rowsRead: 4, cpuTime: 5_000 }),
  ], TENANT_ID);

  assert.equal(result.perTaskPeriodicMetricsAvailable, true);
  assert.equal(result.perObject[0].sqliteRowsRead, 7);
  assert.equal(result.perObject[0].cpuTimeMicroseconds, null);
  assert.equal(result.perObject[0].cpuTimeMs, null);
});

test("rejects one Durable Object ID associated with inconsistent Task names", () => {
  assert.throws(() => aggregateCrawlCoordinatorPeriodicGroups([
    group("same-object", TASK_ONE, { cpuTime: 1 }),
    group("same-object", TASK_TWO, { cpuTime: 2 }),
  ], TENANT_ID), /inconsistent Task names/);
});

test("rejects a Task-owned object whose tenant-qualified name changes", () => {
  assert.throws(() => aggregateCrawlCoordinatorPeriodicGroups([
    {
      dimensions: { name: "tenant_one:" + TASK_ONE, objectId: "same-object" },
      sum: { cpuTime: 1_000 },
    },
    {
      dimensions: { name: "tenant_two:" + TASK_ONE, objectId: "same-object" },
      sum: { cpuTime: 2_000 },
    },
  ], TENANT_ID), /inconsistent Task names/);
});

test("waits until every expected Crawl Task has an ingested periodic metrics group", () => {
  const firstOnly = aggregateCrawlCoordinatorPeriodicGroups([
    group("object-one", TASK_ONE, { rowsRead: 3, rowsWritten: 2, cpuTime: 5_000 }),
  ], TENANT_ID);
  assert.equal(firstOnly.perTaskPeriodicMetricsAvailable, true);
  assert.equal(hasCompleteCrawlTaskPeriodicMetrics(firstOnly, [TASK_ONE, TASK_TWO]), false);

  const bothTasks = aggregateCrawlCoordinatorPeriodicGroups([
    group("object-one", TASK_ONE, { rowsRead: 3, rowsWritten: 2, cpuTime: 5_000 }),
    group("object-two", TASK_TWO, { rowsRead: 4, rowsWritten: 3, cpuTime: 7_000 }),
  ], TENANT_ID);
  assert.equal(hasCompleteCrawlTaskPeriodicMetrics(bothTasks, [TASK_ONE, TASK_TWO]), true);
});

test("rejects incomplete or invalid expected Crawl Task inventories", () => {
  const usage = aggregateCrawlCoordinatorPeriodicGroups([
    group("object-one", TASK_ONE, { rowsRead: 3, rowsWritten: 2, cpuTime: 5_000 }),
  ], TENANT_ID);
  assert.equal(hasCompleteCrawlTaskPeriodicMetrics(usage, []), false);
  assert.equal(hasCompleteCrawlTaskPeriodicMetrics(usage, [TASK_ONE, TASK_ONE]), false);
  assert.equal(hasCompleteCrawlTaskPeriodicMetrics(usage, ["not-a-task-id"]), false);
  assert.equal(hasCompleteCrawlTaskPeriodicMetrics(usage, [TASK_ONE, TASK_TWO]), false);

  const withUnexpectedTask = aggregateCrawlCoordinatorPeriodicGroups([
    group("object-one", TASK_ONE, { rowsRead: 3, rowsWritten: 2, cpuTime: 5_000 }),
    group("object-two", TASK_TWO, { rowsRead: 4, rowsWritten: 3, cpuTime: 7_000 }),
    group("object-extra", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", { rowsRead: 1, rowsWritten: 1, cpuTime: 1_000 }),
  ], TENANT_ID);
  assert.equal(hasCompleteCrawlTaskPeriodicMetrics(withUnexpectedTask, [TASK_ONE, TASK_TWO]), false);
});

test("does not claim allocation if a Task suffix is duplicated across distinct objects", () => {
  const result = aggregateCrawlCoordinatorPeriodicGroups([
    group("object-one", TASK_ONE, { cpuTime: 1_000 }),
    group("object-two", TASK_ONE, { cpuTime: 2_000 }),
  ], TENANT_ID);

  assert.equal(result.perTaskPeriodicMetricsAvailable, false);
  assert.equal(result.perObject.every(item => item.objectNameValid === false), true);
});

test("empty analytics windows do not imply zero-cost Task samples", () => {
  const result = aggregateCrawlCoordinatorPeriodicGroups([], TENANT_ID);

  assert.equal(result.perTaskPeriodicMetricsAvailable, false);
  assert.deepEqual(result.perObject, []);
});


test("rejects a Task UUID with a different tenant prefix", () => {
  const result = aggregateCrawlCoordinatorPeriodicGroups([{
    dimensions: { name: "another_tenant:" + TASK_ONE, objectId: "cross-tenant-object" },
    sum: { cpuTime: 1_000, rowsRead: 2, rowsWritten: 3 },
  }], TENANT_ID);

  assert.equal(result.perTaskPeriodicMetricsAvailable, false);
  assert.equal(result.perObject[0].taskId, null);
  assert.equal(result.perObject[0].objectNameValid, false);
});
