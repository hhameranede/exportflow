/**
 * Captures Cloudflare D1 per-statement metadata inside one Worker request.
 *
 * D1PreparedStatement.first() does not return metadata. The Task API's current
 * first() call sites are bounded by LIMIT 1, a unique key, or a single-row
 * RETURNING predicate, so this adapter uses all() to retain D1Result.meta and
 * returns only the first row to preserve the first() contract.
 *
 * Query text, bound values, tenant identifiers and result data are never kept.
 */
function isNonNegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function createD1UsageScope(database) {
  if (!database || typeof database.prepare !== "function") {
    throw new TypeError("A D1 database binding is required.");
  }

  const totals = {
    queryCount: 0,
    completedQueryCount: 0,
    failedQueryCount: 0,
    methodCalls: { first: 0, all: 0, run: 0, raw: 0, batch: 0, exec: 0 },
    rowsReadObserved: 0,
    rowsReadKnownQueryCount: 0,
    rowsReadUnknownQueryCount: 0,
    rowsWrittenObserved: 0,
    rowsWrittenKnownQueryCount: 0,
    rowsWrittenUnknownQueryCount: 0,
  };
  const unwrappedStatements = new WeakMap();

  function beginQuery(method) {
    totals.queryCount += 1;
    totals.methodCalls[method] += 1;
  }

  function recordUnknownMetadata() {
    totals.rowsReadUnknownQueryCount += 1;
    totals.rowsWrittenUnknownQueryCount += 1;
  }

  function recordMetadata(meta) {
    if (isNonNegativeInteger(meta?.rows_read)) {
      totals.rowsReadObserved += meta.rows_read;
      totals.rowsReadKnownQueryCount += 1;
    } else {
      totals.rowsReadUnknownQueryCount += 1;
    }

    if (isNonNegativeInteger(meta?.rows_written)) {
      totals.rowsWrittenObserved += meta.rows_written;
      totals.rowsWrittenKnownQueryCount += 1;
    } else {
      totals.rowsWrittenUnknownQueryCount += 1;
    }
  }

  function recordResult(result) {
    totals.completedQueryCount += 1;
    if (result?.success === false) totals.failedQueryCount += 1;
    recordMetadata(result?.meta);
    return result;
  }

  function recordFailure() {
    totals.failedQueryCount += 1;
    recordUnknownMetadata();
  }

  async function execute(method, callback, { hasMetadata = true } = {}) {
    beginQuery(method);
    let result;
    try {
      result = await callback();
    } catch (error) {
      recordFailure();
      throw error;
    }

    if (hasMetadata) {
      recordResult(result);
    } else {
      totals.completedQueryCount += 1;
      recordUnknownMetadata();
    }
    return result;
  }

  function wrapStatement(statement) {
    const wrapped = {
      bind(...values) {
        return wrapStatement(statement.bind(...values));
      },

      async first(columnName) {
        if (typeof statement.all !== "function") {
          return execute("first", () => statement.first(columnName), { hasMetadata: false });
        }

        const result = await execute("first", () => statement.all());
        const firstRow = Array.isArray(result?.results) ? (result.results[0] ?? null) : null;
        if (columnName === undefined || firstRow === null) return firstRow;
        if (!Object.prototype.hasOwnProperty.call(firstRow, columnName)) {
          const error = new Error("D1 first() column was not returned by the query.");
          error.name = "D1_ERROR";
          throw error;
        }
        return firstRow[columnName];
      },

      all() {
        return execute("all", () => statement.all());
      },

      run() {
        return execute("run", () => statement.run());
      },

      raw(...args) {
        return execute("raw", () => statement.raw(...args), { hasMetadata: false });
      },
    };

    unwrappedStatements.set(wrapped, statement);
    return wrapped;
  }

  function wrapDatabase(target) {
    const wrapped = {
      prepare(query) {
        return wrapStatement(target.prepare(query));
      },
    };

    if (typeof target.batch === "function") {
      wrapped.batch = async (statements) => {
        const list = Array.isArray(statements) ? statements : [];
        totals.methodCalls.batch += 1;
        totals.queryCount += list.length;
        const nativeStatements = list.map((statement) =>
          unwrappedStatements.get(statement) || statement
        );

        try {
          const results = await target.batch(nativeStatements);
          if (!Array.isArray(results)) {
            totals.completedQueryCount += list.length;
            for (let index = 0; index < list.length; index += 1) recordUnknownMetadata();
            return results;
          }

          for (let index = 0; index < results.length; index += 1) {
            recordResult(results[index]);
          }

          const missingResults = Math.max(0, list.length - results.length);
          if (missingResults > 0) {
            for (let index = 0; index < missingResults; index += 1) {
              totals.completedQueryCount += 1;
              recordUnknownMetadata();
            }
          }
          return results;
        } catch (error) {
          for (let index = 0; index < list.length; index += 1) recordFailure();
          throw error;
        }
      };
    }

    if (typeof target.withSession === "function") {
      wrapped.withSession = (...args) => wrapDatabase(target.withSession(...args));
    }

    // D1DatabaseSession exposes getBookmark(); preserve it when wrapping a session.
    if (typeof target.getBookmark === "function") {
      wrapped.getBookmark = (...args) => target.getBookmark(...args);
    }

    if (typeof target.exec === "function") {
      wrapped.exec = (query) =>
        execute("exec", () => target.exec(query), { hasMetadata: false });
    }

    return wrapped;
  }

  return Object.freeze({
    db: wrapDatabase(database),
    snapshot() {
      return {
        schemaVersion: 1,
        billingStatus: "observational_not_billable",
        queryCount: totals.queryCount,
        completedQueryCount: totals.completedQueryCount,
        failedQueryCount: totals.failedQueryCount,
        methodCalls: { ...totals.methodCalls },
        rowsRead: totals.rowsReadUnknownQueryCount === 0 ? totals.rowsReadObserved : null,
        rowsReadObserved: totals.rowsReadObserved,
        rowsReadKnownQueryCount: totals.rowsReadKnownQueryCount,
        rowsReadUnknownQueryCount: totals.rowsReadUnknownQueryCount,
        rowsReadCoverageComplete: totals.rowsReadUnknownQueryCount === 0,
        rowsWritten: totals.rowsWrittenUnknownQueryCount === 0 ? totals.rowsWrittenObserved : null,
        rowsWrittenObserved: totals.rowsWrittenObserved,
        rowsWrittenKnownQueryCount: totals.rowsWrittenKnownQueryCount,
        rowsWrittenUnknownQueryCount: totals.rowsWrittenUnknownQueryCount,
        rowsWrittenCoverageComplete: totals.rowsWrittenUnknownQueryCount === 0,
      };
    },
  });
}
