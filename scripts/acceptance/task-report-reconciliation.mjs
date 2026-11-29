/**
 * Reconciles non-success runtime Tasks against redacted acceptance report rows.
 * A successful runtime Task that fails a runner assertion is intentionally excluded.
 */
export function assertNonSuccessTaskReports(taskRows, reports) {
  const expectedIds = new Set(taskRows.map((row) => row.task_id));
  const reportedCounts = new Map();

  for (const report of reports) {
    if (typeof report?.taskId !== "string" ||
        typeof report.taskState !== "string" ||
        report.taskState === "succeeded") continue;
    reportedCounts.set(report.taskId, (reportedCounts.get(report.taskId) || 0) + 1);
  }

  for (const taskId of expectedIds) {
    const count = reportedCounts.get(taskId) || 0;
    if (count !== 1) {
      throw new Error("Non-success Task " + taskId + " must have exactly one report entry; found " + count + ".");
    }
  }

  for (const taskId of reportedCounts.keys()) {
    if (!expectedIds.has(taskId)) {
      throw new Error("Report contains a non-success Task absent from D1: " + taskId + ".");
    }
  }

  return true;
}
