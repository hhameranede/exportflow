const OPERATIONS = new Set(["fetch", "map", "crawl", "extract", "search"]);
const ACTORS = new Set(["owner", "admin", "payment", "system"]);
const REASONS = /^[A-Z][A-Z0-9_]{1,63}$/;
const MAX = Number.MAX_SAFE_INTEGER;

function positiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX) {
    throw new TypeError(label + " must be a positive safe integer.");
  }
  return value;
}

function textValue(value, label, min, max) {
  if (typeof value !== "string" || value.length < min || value.length > max || value.trim() !== value) {
    throw new TypeError(label + " is invalid.");
  }
  return value;
}

function metadataJson(metadata = {}) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    throw new TypeError("Ledger metadata must be an object.");
  }
  const allowed = new Set(["unitCode", "successfulUnits", "sourceReceiptIds"]);
  for (const key of Object.keys(metadata)) {
    if (!allowed.has(key)) throw new TypeError("Unsupported ledger metadata field.");
  }
  const clean = {};
  if (metadata.unitCode !== undefined) clean.unitCode = textValue(metadata.unitCode, "unitCode", 1, 48);
  if (metadata.successfulUnits !== undefined) {
    if (!Number.isSafeInteger(metadata.successfulUnits) || metadata.successfulUnits <= 0) {
      throw new TypeError("successfulUnits is invalid.");
    }
    clean.successfulUnits = metadata.successfulUnits;
  }
  if (metadata.sourceReceiptIds !== undefined) {
    if (!Array.isArray(metadata.sourceReceiptIds) || metadata.sourceReceiptIds.length > 100 ||
        metadata.sourceReceiptIds.some((id) => typeof id !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(id))) {
      throw new TypeError("sourceReceiptIds is invalid.");
    }
    clean.sourceReceiptIds = [...new Set(metadata.sourceReceiptIds)];
  }
  const value = JSON.stringify(clean);
  if (value.length > 2048) throw new TypeError("Ledger metadata is too large.");
  return value;
}

async function fingerprint(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function changed(result) {
  return Number(result?.meta?.changes ?? result?.changes ?? 0);
}

function stmt(db, sql, values) {
  return db.prepare(sql).bind(...values);
}

function newId() {
  return crypto.randomUUID();
}

export function calculateCredits({ units, creditsPerUnit, roundingMode = "exact", minCharge = 0, maxUnits = MAX } = {}) {
  if (!Number.isSafeInteger(units) || units < 0 || units > MAX) throw new TypeError("units must be a non-negative safe integer.");
  positiveInteger(creditsPerUnit, "creditsPerUnit");
  if (!Number.isSafeInteger(minCharge) || minCharge < 0 || minCharge > MAX) throw new TypeError("minCharge is invalid.");
  positiveInteger(maxUnits, "maxUnits");
  if (units > maxUnits) throw new RangeError("Billable units exceed the pricing rule maximum.");
  if (roundingMode !== "exact" && roundingMode !== "ceil") throw new TypeError("Unsupported rounding mode.");
  if (units === 0) return 0;
  const total = units * creditsPerUnit;
  if (!Number.isSafeInteger(total)) throw new RangeError("EF Credits calculation overflow.");
  return Math.max(minCharge, roundingMode === "ceil" ? Math.ceil(total) : total);
}

export function createCreditLedger({ db, now = () => new Date().toISOString(), idFactory = newId } = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    throw new TypeError("D1 database with prepare() and batch() is required.");
  }

  async function findEntry(tenantId, key) {
    return db.prepare(
      "SELECT * FROM credit_ledger_entries WHERE tenant_id = ?1 AND idempotency_key = ?2 LIMIT 1",
    ).bind(tenantId, key).first();
  }

  async function replay(tenantId, key, hash, expectedType) {
    const existing = await findEntry(tenantId, key);
    if (!existing) return null;
    if (existing.operation_fingerprint !== hash || existing.entry_type !== expectedType) {
      throw new Error("CREDIT_IDEMPOTENCY_KEY_REUSED");
    }
    return { replayed: true, entry: existing };
  }

  async function executeIdempotentBatch(statements, { tenantId, key, hash, expectedTypes }) {
    try {
      const results = await db.batch(statements);
      if (results.some((result) => changed(result) !== 1)) throw new Error("CREDIT_BATCH_CONFLICT");
      return { replayed: false, results };
    } catch (error) {
      const existing = await findEntry(tenantId, key);
      if (existing) {
        if (existing.operation_fingerprint !== hash || !expectedTypes.includes(existing.entry_type)) {
          throw new Error("CREDIT_IDEMPOTENCY_KEY_REUSED");
        }
        return { replayed: true, entry: existing };
      }
      throw error;
    }
  }

  async function grant({ tenantId, amount, idempotencyKey, reasonCode, actorType, metadata = {} } = {}) {
    textValue(tenantId, "tenantId", 1, 128);
    positiveInteger(amount, "amount");
    textValue(idempotencyKey, "idempotencyKey", 8, 160);
    if (!REASONS.test(reasonCode || "") || !ACTORS.has(actorType)) throw new TypeError("Grant provenance is invalid.");
    const meta = metadataJson(metadata);
    const hash = await fingerprint(JSON.stringify({ type: "grant", amount, reasonCode, actorType, meta }));
    const prior = await replay(tenantId, idempotencyKey, hash, "grant");
    if (prior) return prior;
    const timestamp = now();
    const result = await executeIdempotentBatch([
      stmt(db,
        "UPDATE tenant_credit_accounts SET available_balance = available_balance + ?1, version = version + 1, updated_at = ?2 " +
        "WHERE tenant_id = ?3 AND account_status = 'active' AND available_balance <= ?4",
        [amount, timestamp, tenantId, MAX - amount]),
      stmt(db,
        "INSERT INTO credit_ledger_entries (entry_id, tenant_id, entry_type, amount, available_delta, reserved_delta, consumed_delta, " +
        "idempotency_key, operation_fingerprint, reason_code, actor_type, created_at, metadata_json) " +
        "SELECT ?1, ?2, 'grant', ?3, ?3, 0, 0, ?4, ?5, ?6, ?7, ?8, ?9 WHERE changes() = 1",
        [idFactory(), tenantId, amount, idempotencyKey, hash, reasonCode, actorType, timestamp, meta]),
    ], { tenantId, key: idempotencyKey, hash, expectedTypes: ["grant"] });
    if (result.replayed) return result;
    return { replayed: false, amount };
  }

  async function reserve({ tenantId, taskId = null, operation, units, unitCode, policyVersion, idempotencyKey, expiresAt, metadata = {} } = {}) {
    textValue(tenantId, "tenantId", 1, 128);
    if (taskId !== null) textValue(taskId, "taskId", 8, 128);
    if (!OPERATIONS.has(operation)) throw new TypeError("Unsupported credit operation.");
    positiveInteger(units, "units");
    textValue(unitCode, "unitCode", 1, 48);
    textValue(policyVersion, "policyVersion", 1, 64);
    textValue(idempotencyKey, "idempotencyKey", 8, 128);
    textValue(expiresAt, "expiresAt", 20, 40);
    const rule = await db.prepare(
      "SELECT credits_per_unit, rounding_mode, min_charge, max_units FROM credit_rate_rules " +
      "WHERE policy_version = ?1 AND operation = ?2 AND unit_code = ?3 AND status = 'active' LIMIT 1",
    ).bind(policyVersion, operation, unitCode).first();
    if (!rule) throw new Error("CREDIT_RATE_RULE_NOT_ACTIVE");
    const amount = calculateCredits({
      units, creditsPerUnit: rule.credits_per_unit, roundingMode: rule.rounding_mode,
      minCharge: rule.min_charge, maxUnits: rule.max_units,
    });
    if (amount < 1) throw new Error("CREDIT_RESERVATION_AMOUNT_INVALID");
    const meta = metadataJson({ ...metadata, unitCode, successfulUnits: units });
    const hash = await fingerprint(JSON.stringify({ type: "reserve", taskId, operation, units, unitCode, amount, policyVersion, expiresAt, meta }));
    const prior = await replay(tenantId, idempotencyKey, hash, "reserve");
    if (prior) return prior;
    const timestamp = now();
    const expiresAtMs = Date.parse(expiresAt);
    const timestampMs = Date.parse(timestamp);
    if (!Number.isFinite(expiresAtMs) || !Number.isFinite(timestampMs) ||
        expiresAtMs <= timestampMs || new Date(expiresAtMs).toISOString() !== expiresAt) {
      throw new Error("CREDIT_RESERVATION_EXPIRY_INVALID");
    }
    const policy = await db.prepare(
      "SELECT status FROM credit_rate_policies " +
      "WHERE policy_version = ?1 AND status = 'active' AND effective_at <= ?2 LIMIT 1",
    ).bind(policyVersion, timestamp).first();
    if (!policy) throw new Error("CREDIT_PRICING_POLICY_NOT_ACTIVE");
    // Opportunistically release stale reservations for this tenant before a new hold is placed.
    await expireDue({ tenantId, limit: 100 });
    const reservationId = idFactory();
    let result;
    try {
      result = await executeIdempotentBatch([
        stmt(db,
          "UPDATE tenant_credit_accounts SET available_balance = available_balance - ?1, reserved_balance = reserved_balance + ?1, " +
          "version = version + 1, updated_at = ?2 WHERE tenant_id = ?3 AND account_status = 'active' " +
          "AND available_balance >= ?1 AND reserved_balance <= ?4 " +
          "AND EXISTS (SELECT 1 FROM credit_rate_policies WHERE policy_version = ?5 " +
          "AND status = 'active' AND effective_at <= ?2)",
          [amount, timestamp, tenantId, MAX - amount, policyVersion]),
        stmt(db,
          "INSERT INTO credit_reservations (reservation_id, tenant_id, task_id, operation, reserved_amount, status, " +
          "pricing_policy_version, idempotency_key, operation_fingerprint, created_at, expires_at) " +
          "SELECT ?1, ?2, ?3, ?4, ?5, 'reserved', ?6, ?7, ?8, ?9, ?10 WHERE changes() = 1",
          [reservationId, tenantId, taskId, operation, amount, policyVersion, idempotencyKey, hash, timestamp, expiresAt]),
        stmt(db,
          "INSERT INTO credit_ledger_entries (entry_id, tenant_id, entry_type, amount, available_delta, reserved_delta, consumed_delta, " +
          "task_id, reservation_id, idempotency_key, operation_fingerprint, pricing_policy_version, reason_code, actor_type, created_at, metadata_json) " +
          "SELECT ?1, ?2, 'reserve', ?3, ?4, ?3, 0, ?5, ?6, ?7, ?8, ?9, 'TASK_RESERVATION', 'system', ?10, ?11 WHERE changes() = 1",
          [idFactory(), tenantId, amount, -amount, taskId, reservationId, idempotencyKey, hash, policyVersion, timestamp, meta]),
      ], { tenantId, key: idempotencyKey, hash, expectedTypes: ["reserve"] });
    } catch (error) {
      if (error?.message === "CREDIT_BATCH_CONFLICT") {
        const currentPolicy = await db.prepare(
          "SELECT policy_version FROM credit_rate_policies " +
          "WHERE policy_version = ?1 AND status = 'active' AND effective_at <= ?2 LIMIT 1",
        ).bind(policyVersion, timestamp).first();
        if (!currentPolicy) throw new Error("CREDIT_PRICING_POLICY_NOT_ACTIVE");
        throw new Error("CREDIT_INSUFFICIENT_BALANCE_OR_ACCOUNT_UNAVAILABLE");
      }
      throw error;
    }
    if (result.replayed) return result;
    return { replayed: false, reservationId, reservedAmount: amount, status: "reserved" };
  }

  async function settle({ tenantId, reservationId, amount, idempotencyKey, metadata = {} } = {}) {
    textValue(tenantId, "tenantId", 1, 128);
    textValue(reservationId, "reservationId", 1, 128);
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > MAX) throw new TypeError("settled amount is invalid.");
    textValue(idempotencyKey, "idempotencyKey", 8, 150);
    const meta = metadataJson(metadata);
    const hash = await fingerprint(JSON.stringify({ type: "settle", reservationId, amount, meta }));
    const existing = await findEntry(tenantId, idempotencyKey);
    if (existing) {
      if (existing.operation_fingerprint !== hash || !["settle", "release"].includes(existing.entry_type)) {
        throw new Error("CREDIT_IDEMPOTENCY_KEY_REUSED");
      }
      return { replayed: true, entry: existing };
    }
    const reservation = await db.prepare(
      "SELECT * FROM credit_reservations WHERE tenant_id = ?1 AND reservation_id = ?2 LIMIT 1",
    ).bind(tenantId, reservationId).first();
    if (!reservation || reservation.status !== "reserved" || amount > reservation.reserved_amount) {
      throw new Error("CREDIT_RESERVATION_NOT_SETTLEABLE");
    }
    const released = reservation.reserved_amount - amount;
    const timestamp = now();
    const statements = [
      stmt(db,
        "UPDATE credit_reservations SET settled_amount = ?1, released_amount = ?2, status = ?3, settled_at = ?4 " +
        "WHERE tenant_id = ?5 AND reservation_id = ?6 AND status = 'reserved'",
        [amount, released, amount === 0 ? "released" : "settled", timestamp, tenantId, reservationId]),
      stmt(db,
        "UPDATE tenant_credit_accounts SET reserved_balance = reserved_balance - ?1, available_balance = available_balance + ?2, " +
        "consumed_lifetime = consumed_lifetime + ?3, version = version + 1, updated_at = ?4 " +
        "WHERE tenant_id = ?5 AND reserved_balance >= ?1 AND available_balance <= ?6 AND consumed_lifetime <= ?7 AND changes() = 1",
        [reservation.reserved_amount, released, amount, timestamp, tenantId, MAX - released, MAX - amount]),
    ];
    if (amount > 0) {
      statements.push(stmt(db,
        "INSERT INTO credit_ledger_entries (entry_id, tenant_id, entry_type, amount, available_delta, reserved_delta, consumed_delta, " +
        "task_id, reservation_id, idempotency_key, operation_fingerprint, pricing_policy_version, reason_code, actor_type, created_at, metadata_json) " +
        "SELECT ?1, ?2, 'settle', CASE WHEN changes() = 1 THEN ?3 ELSE 0 END, 0, ?4, ?3, ?5, ?6, ?7, ?8, ?9, 'TASK_SETTLEMENT', 'system', ?10, ?11",
        [idFactory(), tenantId, amount, -amount, reservation.task_id, reservationId, idempotencyKey, hash,
          reservation.pricing_policy_version, timestamp, meta]));
    }
    if (released > 0) {
      statements.push(stmt(db,
        "INSERT INTO credit_ledger_entries (entry_id, tenant_id, entry_type, amount, available_delta, reserved_delta, consumed_delta, " +
        "task_id, reservation_id, idempotency_key, operation_fingerprint, pricing_policy_version, reason_code, actor_type, created_at, metadata_json) " +
        "SELECT ?1, ?2, 'release', CASE WHEN changes() = 1 THEN ?3 ELSE 0 END, ?3, ?4, 0, ?5, ?6, ?7, ?8, ?9, ?10, 'system', ?11, ?12",
        [idFactory(), tenantId, released, -released, reservation.task_id, reservationId,
          amount === 0 ? idempotencyKey : "release:" + idempotencyKey, hash, reservation.pricing_policy_version,
          amount === 0 ? "ZERO_OUTPUT_RELEASE" : "UNUSED_RESERVATION_RELEASE", timestamp, meta]));
    }
    const result = await executeIdempotentBatch(statements, {
      tenantId, key: idempotencyKey, hash,
      expectedTypes: amount === 0 ? ["release"] : ["settle"],
    });
    if (result.replayed) return result;
    return { replayed: false, reservationId, settledAmount: amount, releasedAmount: released, status: amount === 0 ? "released" : "settled" };
  }

  async function release({ tenantId, reservationId, idempotencyKey, reasonCode = "TASK_NOT_BILLABLE", actorType = "system", metadata = {} } = {}) {
    textValue(tenantId, "tenantId", 1, 128);
    textValue(reservationId, "reservationId", 1, 128);
    textValue(idempotencyKey, "idempotencyKey", 8, 150);
    if (!REASONS.test(reasonCode) || !ACTORS.has(actorType)) throw new TypeError("Release provenance is invalid.");
    const meta = metadataJson(metadata);
    const hash = await fingerprint(JSON.stringify({ type: "release", reservationId, reasonCode, actorType, meta }));
    const prior = await replay(tenantId, idempotencyKey, hash, "release");
    if (prior) return prior;
    const reservation = await db.prepare(
      "SELECT * FROM credit_reservations WHERE tenant_id = ?1 AND reservation_id = ?2 LIMIT 1",
    ).bind(tenantId, reservationId).first();
    if (!reservation || reservation.status !== "reserved") throw new Error("CREDIT_RESERVATION_NOT_RELEASABLE");
    const amount = reservation.reserved_amount;
    const timestamp = now();
    const result = await executeIdempotentBatch([
      stmt(db,
        "UPDATE credit_reservations SET released_amount = reserved_amount, status = 'released' " +
        "WHERE tenant_id = ?1 AND reservation_id = ?2 AND status = 'reserved'",
        [tenantId, reservationId]),
      stmt(db,
        "UPDATE tenant_credit_accounts SET reserved_balance = reserved_balance - ?1, available_balance = available_balance + ?1, " +
        "version = version + 1, updated_at = ?2 WHERE tenant_id = ?3 AND reserved_balance >= ?1 " +
        "AND available_balance <= ?4 AND changes() = 1",
        [amount, timestamp, tenantId, MAX - amount]),
      stmt(db,
        "INSERT INTO credit_ledger_entries (entry_id, tenant_id, entry_type, amount, available_delta, reserved_delta, consumed_delta, " +
        "task_id, reservation_id, idempotency_key, operation_fingerprint, pricing_policy_version, reason_code, actor_type, created_at, metadata_json) " +
        "SELECT ?1, ?2, 'release', CASE WHEN changes() = 1 THEN ?3 ELSE 0 END, ?3, ?4, 0, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13",
        [idFactory(), tenantId, amount, -amount, reservation.task_id, reservationId, idempotencyKey, hash,
          reservation.pricing_policy_version, reasonCode, actorType, timestamp, meta]),
    ], { tenantId, key: idempotencyKey, hash, expectedTypes: ["release"] });
    if (result.replayed) return result;
    return { replayed: false, reservationId, releasedAmount: amount, status: "released" };
  }


  async function expireReservation({ tenantId, reservationId } = {}) {
    textValue(tenantId, "tenantId", 1, 128);
    textValue(reservationId, "reservationId", 1, 128);
    const idempotencyKey = "expiry:" + reservationId;
    const hash = await fingerprint(JSON.stringify({ type: "expiry", reservationId }));
    const prior = await replay(tenantId, idempotencyKey, hash, "expiry");
    if (prior) {
      return {
        replayed: true,
        reservationId,
        expiredAmount: Number(prior.entry.amount),
        status: "expired",
      };
    }

    const reservation = await db.prepare(
      "SELECT * FROM credit_reservations WHERE tenant_id = ?1 AND reservation_id = ?2 LIMIT 1",
    ).bind(tenantId, reservationId).first();
    if (!reservation || reservation.status !== "reserved") {
      throw new Error("CREDIT_RESERVATION_NOT_EXPIRABLE");
    }

    const timestamp = now();
    const timestampMs = Date.parse(timestamp);
    const expiresAtMs = Date.parse(reservation.expires_at);
    if (!Number.isFinite(timestampMs) || !Number.isFinite(expiresAtMs) ||
        new Date(expiresAtMs).toISOString() !== reservation.expires_at ||
        expiresAtMs > timestampMs) {
      throw new Error("CREDIT_RESERVATION_NOT_EXPIRED");
    }

    const amount = positiveInteger(Number(reservation.reserved_amount), "reservedAmount");
    try {
      const result = await executeIdempotentBatch([
        stmt(db,
          "UPDATE credit_reservations SET released_amount = reserved_amount, status = 'expired', settled_at = ?1 " +
          "WHERE tenant_id = ?2 AND reservation_id = ?3 AND status = 'reserved' AND expires_at <= ?1",
          [timestamp, tenantId, reservationId]),
        stmt(db,
          "UPDATE tenant_credit_accounts SET reserved_balance = reserved_balance - ?1, available_balance = available_balance + ?1, " +
          "version = version + 1, updated_at = ?2 WHERE tenant_id = ?3 AND reserved_balance >= ?1 " +
          "AND available_balance <= ?4 AND changes() = 1",
          [amount, timestamp, tenantId, MAX - amount]),
        // A zero amount violates the ledger CHECK and forces the whole D1 batch to roll back
        // if either the reservation transition or account restoration did not happen.
        stmt(db,
          "INSERT INTO credit_ledger_entries (entry_id, tenant_id, entry_type, amount, available_delta, reserved_delta, consumed_delta, " +
          "task_id, reservation_id, idempotency_key, operation_fingerprint, pricing_policy_version, reason_code, actor_type, created_at) " +
          "SELECT ?1, ?2, 'expiry', CASE WHEN changes() = 1 THEN ?3 ELSE 0 END, " +
          "CASE WHEN changes() = 1 THEN ?3 ELSE 0 END, CASE WHEN changes() = 1 THEN -?3 ELSE 0 END, 0, " +
          "?4, ?5, ?6, ?7, ?8, 'RESERVATION_EXPIRED', 'system', ?9",
          [idFactory(), tenantId, amount, reservation.task_id, reservationId, idempotencyKey, hash,
            reservation.pricing_policy_version, timestamp]),
      ], { tenantId, key: idempotencyKey, hash, expectedTypes: ["expiry"] });
      if (result.replayed) {
        return {
          replayed: true,
          reservationId,
          expiredAmount: Number(result.entry.amount),
          status: "expired",
        };
      }
      return { replayed: false, reservationId, expiredAmount: amount, status: "expired" };
    } catch (error) {
      // Settlement or manual release may win the race after the initial read.
      // Do not turn that normal race into a failed tenant-wide sweep.
      const current = await db.prepare(
        "SELECT status FROM credit_reservations WHERE tenant_id = ?1 AND reservation_id = ?2 LIMIT 1",
      ).bind(tenantId, reservationId).first();
      if (current && ["released", "settled"].includes(current.status)) {
        return {
          replayed: true,
          skipped: true,
          reservationId,
          expiredAmount: 0,
          status: current.status,
        };
      }
      throw error;
    }
  }

  async function expireDue({ tenantId, limit = 100 } = {}) {
    textValue(tenantId, "tenantId", 1, 128);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new TypeError("limit must be an integer from 1 to 100.");
    }
    const timestamp = now();
    if (!Number.isFinite(Date.parse(timestamp)) ||
        new Date(Date.parse(timestamp)).toISOString() !== timestamp) {
      throw new TypeError("The ledger clock must return a canonical UTC timestamp.");
    }
    const due = await db.prepare(
      "SELECT reservation_id FROM credit_reservations WHERE tenant_id = ?1 AND status = 'reserved' " +
      "AND expires_at <= ?2 ORDER BY expires_at ASC, reservation_id ASC LIMIT ?3",
    ).bind(tenantId, timestamp, limit).all();
    const rows = due?.results || [];
    const outcomes = [];
    for (const row of rows) {
      outcomes.push(await expireReservation({ tenantId, reservationId: row.reservation_id }));
    }
    return {
      scanned: rows.length,
      expired: outcomes.filter((item) => item.status === "expired").length,
      skipped: outcomes.filter((item) => item.skipped === true).length,
      replayed: outcomes.filter((item) => item.replayed === true && item.skipped !== true).length,
    };
  }

  async function refund({ tenantId, reservationId, amount, idempotencyKey, reasonCode = "OWNER_REFUND", actorType = "owner", metadata = {} } = {}) {
    textValue(tenantId, "tenantId", 1, 128);
    textValue(reservationId, "reservationId", 1, 128);
    positiveInteger(amount, "amount");
    textValue(idempotencyKey, "idempotencyKey", 8, 150);
    if (!REASONS.test(reasonCode) || !["owner", "admin"].includes(actorType)) throw new TypeError("Refund provenance is invalid.");
    const meta = metadataJson(metadata);
    const hash = await fingerprint(JSON.stringify({ type: "refund", reservationId, amount, reasonCode, actorType, meta }));
    const prior = await replay(tenantId, idempotencyKey, hash, "refund");
    if (prior) return prior;
    const reservation = await db.prepare(
      "SELECT * FROM credit_reservations WHERE tenant_id = ?1 AND reservation_id = ?2 LIMIT 1",
    ).bind(tenantId, reservationId).first();
    if (!reservation || reservation.status !== "settled" || reservation.settled_amount - reservation.refunded_amount < amount) {
      throw new Error("CREDIT_REFUND_EXCEEDS_SETTLED_AMOUNT");
    }
    const timestamp = now();
    const result = await executeIdempotentBatch([
      stmt(db,
        "UPDATE credit_reservations SET refunded_amount = refunded_amount + ?1 " +
        "WHERE tenant_id = ?2 AND reservation_id = ?3 AND status = 'settled' AND settled_amount - refunded_amount >= ?1",
        [amount, tenantId, reservationId]),
      stmt(db,
        "UPDATE tenant_credit_accounts SET available_balance = available_balance + ?1, consumed_lifetime = consumed_lifetime - ?1, " +
        "version = version + 1, updated_at = ?2 WHERE tenant_id = ?3 AND consumed_lifetime >= ?1 " +
        "AND available_balance <= ?4 AND changes() = 1",
        [amount, timestamp, tenantId, MAX - amount]),
      stmt(db,
        "INSERT INTO credit_ledger_entries (entry_id, tenant_id, entry_type, amount, available_delta, reserved_delta, consumed_delta, " +
        "task_id, reservation_id, idempotency_key, operation_fingerprint, pricing_policy_version, reason_code, actor_type, created_at, metadata_json) " +
        "SELECT ?1, ?2, 'refund', CASE WHEN changes() = 1 THEN ?3 ELSE 0 END, ?3, 0, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13",
        [idFactory(), tenantId, amount, -amount, reservation.task_id, reservationId, idempotencyKey, hash,
          reservation.pricing_policy_version, reasonCode, actorType, timestamp, meta]),
    ], { tenantId, key: idempotencyKey, hash, expectedTypes: ["refund"] });
    if (result.replayed) return result;
    return { replayed: false, reservationId, refundedAmount: amount };
  }

  async function getAccount(tenantId) {
    return db.prepare("SELECT * FROM tenant_credit_accounts WHERE tenant_id = ?1 LIMIT 1").bind(tenantId).first();
  }

  async function reconcile(tenantId) {
    const [account, sums] = await Promise.all([
      getAccount(tenantId),
      db.prepare(
        "SELECT COALESCE(SUM(available_delta), 0) AS available, COALESCE(SUM(reserved_delta), 0) AS reserved, " +
        "COALESCE(SUM(consumed_delta), 0) AS consumed FROM credit_ledger_entries WHERE tenant_id = ?1",
      ).bind(tenantId).first(),
    ]);
    if (!account) throw new Error("CREDIT_ACCOUNT_NOT_FOUND");
    return {
      ok: account.available_balance === sums.available &&
        account.reserved_balance === sums.reserved &&
        account.consumed_lifetime === sums.consumed,
      account: { available: account.available_balance, reserved: account.reserved_balance, consumed: account.consumed_lifetime },
      ledger: { available: sums.available, reserved: sums.reserved, consumed: sums.consumed },
    };
  }

  return Object.freeze({ grant, reserve, settle, release, expireReservation, expireDue, refund, getAccount, reconcile });
}
