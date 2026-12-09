const TASK_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const METRICS = Object.freeze({
  rowsRead: "sqliteRowsRead",
  rowsWritten: "sqliteRowsWritten",
  cpuTime: "cpuTimeMicroseconds",
  activeTime: "activeTimeMicroseconds",
  duration: "durationGBSeconds",
  subrequests: "durableObjectSubrequests",
  storageDeletes: "storageDeletes",
  storageReadUnits: "storageReadUnits",
  storageWriteUnits: "storageWriteUnits",
});

function taskIdFromObjectName(name, expectedTenantId) {
  if (typeof name !== "string" || typeof expectedTenantId !== "string" ||
      expectedTenantId.length === 0) return null;
  const expectedPrefix = expectedTenantId + ":";
  if (!name.startsWith(expectedPrefix)) return null;
  const taskId = name.slice(expectedPrefix.length);
  return taskId.includes(":") || !TASK_ID_PATTERN.test(taskId) ? null : taskId;
}

function finiteNumber(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
}

function addMetric(target, seen, key, value) {
  const next = finiteNumber(value);
  if (!seen.has(key)) {
    target[key] = next;
    seen.add(key);
    return;
  }
  if (target[key] === null || next === null) {
    target[key] = null;
    return;
  }
  target[key] += next;
}

/**
 * Collapse Cloudflare durableObjectsPeriodicGroups rows into per-object
 * metrics. CrawlCoordinator objects are named tenantId:taskId, so a valid
 * UUID under the exact expected tenant prefix can be safely attributed to the Task that owns the object.
 *
 * Invocation counts are deliberately not inferred here: Cloudflare's
 * durableObjectsInvocationsAdaptiveGroups data is namespace/time/type scoped,
 * not object-scoped. Keep those totals separate.
 */
export function aggregateCrawlCoordinatorPeriodicGroups(groups, expectedTenantId) {
  if (!Array.isArray(groups)) {
    throw new TypeError("Durable Object periodic groups must be an array.");
  }
  if (typeof expectedTenantId !== "string" || expectedTenantId.length === 0) {
    throw new TypeError("Expected Acceptance tenant ID is required for Task attribution.");
  }

  const objects = new Map();
  const taskIds = new Map();

  for (const group of groups) {
    const dimensions = group?.dimensions || {};
    const objectId = dimensions.objectId;
    const name = dimensions.name;

    if (typeof objectId !== "string" || objectId.length === 0) {
      throw new TypeError("Durable Object periodic group is missing its object ID.");
    }

    let item = objects.get(objectId);
    if (!item) {
      const taskId = taskIdFromObjectName(name, expectedTenantId);
      item = {
        objectId,
        _objectName: name,
        taskId,
        objectNameValid: taskId !== null,
        periodsObserved: 0,
        sqliteRowsRead: null,
        sqliteRowsWritten: null,
        cpuTimeMicroseconds: null,
        activeTimeMicroseconds: null,
        durationGBSeconds: null,
        durableObjectSubrequests: null,
        storageDeletes: null,
        storageReadUnits: null,
        storageWriteUnits: null,
        _metricSeen: new Set(),
      };
      objects.set(objectId, item);
      if (taskId) {
        const previousObjectId = taskIds.get(taskId);
        if (previousObjectId && previousObjectId !== objectId) {
          item.objectNameValid = false;
          const previous = objects.get(previousObjectId);
          if (previous) previous.objectNameValid = false;
        } else {
          taskIds.set(taskId, objectId);
        }
      }
    } else if (item._objectName !== name) {
      throw new Error("A Durable Object ID was associated with inconsistent Task names.");
    }

    item.periodsObserved += 1;
    for (const [sourceKey, targetKey] of Object.entries(METRICS)) {
      addMetric(item, item._metricSeen, targetKey, group?.sum?.[sourceKey]);
    }
  }

  const perObject = [...objects.values()]
    .map(({ _metricSeen, _objectName, ...item }) => ({
      ...item,
      cpuTimeMs: item.cpuTimeMicroseconds === null
        ? null
        : item.cpuTimeMicroseconds / 1_000,
      activeTimeMs: item.activeTimeMicroseconds === null
        ? null
        : item.activeTimeMicroseconds / 1_000,
    }))
    .sort((a, b) => (a.taskId || a.objectId).localeCompare(b.taskId || b.objectId));

  const perTaskPeriodicMetricsAvailable = perObject.length > 0 &&
    perObject.every(item => item.objectNameValid && item.taskId !== null) &&
    new Set(perObject.map(item => item.taskId)).size === perObject.length;

  return {
    perObject,
    perTaskPeriodicMetricsAvailable,
  };
}


/**
 * Verify that every expected Crawl Task has at least one ingested periodic
 * Durable Object metrics group. A single valid object is not evidence that
 * analytics has finished ingesting all Tasks in the acceptance run.
 */
export function hasCompleteCrawlTaskPeriodicMetrics(perObjectUsage, expectedTaskIds) {
  if (!Array.isArray(expectedTaskIds) || expectedTaskIds.length === 0) return false;
  if (!perObjectUsage || perObjectUsage.perTaskPeriodicMetricsAvailable !== true ||
      !Array.isArray(perObjectUsage.perObject)) return false;

  const expected = new Set();
  for (const taskId of expectedTaskIds) {
    if (typeof taskId !== "string" || !TASK_ID_PATTERN.test(taskId)) return false;
    expected.add(taskId);
  }
  if (expected.size !== expectedTaskIds.length) return false;

  const observed = new Set(perObjectUsage.perObject.map(item => item?.taskId).filter(Boolean));
  return observed.size === expected.size &&
    [...expected].every(taskId => observed.has(taskId));
}
