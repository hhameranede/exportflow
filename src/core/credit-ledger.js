const OPERATIONS = new Set(["fetch", "map", "crawl", "extract", "search", "research", "screenshot"]);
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

function planReservationAllocations(rows, settledAmount, timestamp) {
  let remaining = settledAmount;
  const plan = [];
  for (const row of rows) {
    const reservedAmount = Number(row.reserved_amount);
    const settled = Math.min(remaining, reservedAmount);
    remaining -= settled;
    const released = reservedAmount - settled;
    const isExpired = row.expires_at !== null && row.expires_at <= timestamp;
    const expired = isExpired ? released : 0;
    plan.push({
      grantEntryId: row.grant_entry_id,
      reservedAmount,
      settledAmount: settled,
      availableRelease: released - expired,
      expiredAmount: expired,
    });
  }
  if (remaining !== 0) throw new Error("CREDIT_RESERVATION_ALLOCATION_MISMATCH");
  return plan;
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

  async function grant({ tenantId, amount, idempotencyKey, reasonCode, actorType, metadata = {}, expiresAt = null } = {}) {
    textValue(tenantId, "tenantId", 1, 128);
    positiveInteger(amount, "amount");
    textValue(idempotencyKey, "idempotencyKey", 8, 160);
    if (!REASONS.test(reasonCode || "") || !ACTORS.has(actorType)) throw new TypeError("Grant provenance is invalid.");
    if (expiresAt !== null && (typeof expiresAt !== "string" || !Number.isFinite(Date.parse(expiresAt)) ||
        new Date(Date.parse(expiresAt)).toISOString() !== expiresAt)) {
      throw new Error("CREDIT_GRANT_EXPIRY_TIMESTAMP_INVALID");
    }
    const meta = metadataJson(metadata);
    const hash = await fingerprint(JSON.stringify({ type: "grant", amount, reasonCode, actorType, meta, expiresAt }));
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
      stmt(db,
        "INSERT INTO credit_grant_lots (grant_entry_id, tenant_id, source_type, amount, available_amount, reserved_amount, " +
        "consumed_amount, expired_amount, reversed_amount, expires_at, status, created_at) " +
        "SELECT entry_id, tenant_id, 'ledger_grant', amount, amount, 0, 0, 0, 0, ?1, 'active', ?2 " +
        "FROM credit_ledger_entries WHERE tenant_id = ?3 AND idempotency_key = ?4 AND entry_type = 'grant' AND changes() = 1",
        [expiresAt, timestamp, tenantId, idempotencyKey]),
    ], { tenantId, key: idempotencyKey, hash, expectedTypes: ["grant"] });
    if (result.replayed) return result;
    return { replayed: false, amount };
  }

  async function reverseGrant({ tenantId, grantIdempotencyKey, amount, idempotencyKey, reasonCode, actorType = "payment", metadata = {} } = {}) {
    textValue(tenantId, "tenantId", 1, 128);
    textValue(grantIdempotencyKey, "grantIdempotencyKey", 8, 160);
    positiveInteger(amount, "amount");
    textValue(idempotencyKey, "idempotencyKey", 8, 160);
    if (!REASONS.test(reasonCode || "") || !["payment", "admin"].includes(actorType)) {
      throw new TypeError("Grant reversal provenance is invalid.");
    }
    await expireGrantLots({ tenantId, limit: 100 });
    const grantEntry = await findEntry(tenantId, grantIdempotencyKey);
    if (!grantEntry || grantEntry.entry_type !== "grant" || grantEntry.amount <= 0 ||
        grantEntry.available_delta !== grantEntry.amount || grantEntry.reserved_delta !== 0 ||
        grantEntry.consumed_delta !== 0 || amount > grantEntry.amount) {
      throw new Error("CREDIT_GRANT_REVERSAL_SOURCE_INVALID");
    }

    const meta = metadataJson(metadata);
    const hash = await fingerprint(JSON.stringify({
      type: "grant-reversal",
      grantEntryId: grantEntry.entry_id,
      amount,
      reasonCode,
      actorType,
      meta,
    }));
    const prior = await findEntry(tenantId, idempotencyKey);
    if (prior) {
      if (prior.entry_type !== "adjustment" || prior.related_entry_id !== grantEntry.entry_id ||
          prior.operation_fingerprint !== hash) {
        throw new Error("CREDIT_IDEMPOTENCY_KEY_REUSED");
      }
      return { replayed: true, entry: prior };
    }

    const timestamp = now();
    try {
      const result = await executeIdempotentBatch([
        stmt(db,
          "UPDATE tenant_credit_accounts SET available_balance = available_balance - ?1, " +
          "version = version + 1, updated_at = ?2 WHERE tenant_id = ?3 AND available_balance >= ?1 " +
          "AND EXISTS (SELECT 1 FROM credit_ledger_entries WHERE entry_id = ?4 AND tenant_id = ?3 " +
          "AND entry_type = 'grant' AND amount > 0) " +
          "AND (SELECT COALESCE(SUM(-amount), 0) FROM credit_ledger_entries " +
          "WHERE related_entry_id = ?4 AND entry_type = 'adjustment') <= ?5",
          [amount, timestamp, tenantId, grantEntry.entry_id, grantEntry.amount - amount]),
        stmt(db,
          "UPDATE credit_grant_lots SET available_amount = available_amount - ?1, reversed_amount = reversed_amount + ?1, " +
          "status = CASE WHEN available_amount - ?1 = 0 AND reserved_amount = 0 THEN 'depleted' ELSE status END " +
          "WHERE grant_entry_id = ?2 AND tenant_id = ?3 AND available_amount >= ?1 " +
          "AND (expires_at IS NULL OR expires_at > ?4) AND changes() = 1",
          [amount, grantEntry.entry_id, tenantId, timestamp]),
        stmt(db,
          "INSERT INTO credit_ledger_entries (entry_id, tenant_id, entry_type, amount, available_delta, reserved_delta, " +
          "consumed_delta, related_entry_id, idempotency_key, operation_fingerprint, reason_code, actor_type, created_at, metadata_json) " +
          "SELECT ?1, ?2, 'adjustment', CASE WHEN changes() = 1 THEN ?3 ELSE 0 END, ?3, 0, 0, ?4, ?5, ?6, ?7, ?8, ?9, ?10",
          [idFactory(), tenantId, -amount, grantEntry.entry_id, idempotencyKey, hash, reasonCode, actorType, timestamp, meta]),
      ], { tenantId, key: idempotencyKey, hash, expectedTypes: ["adjustment"] });
      if (result.replayed) {
        const replayEntry = await findEntry(tenantId, idempotencyKey);
        if (!replayEntry || replayEntry.related_entry_id !== grantEntry.entry_id) {
          throw new Error("CREDIT_IDEMPOTENCY_KEY_REUSED");
        }
        return { replayed: true, entry: replayEntry };
      }
      return { replayed: false, sourceGrantEntryId: grantEntry.entry_id, reversedAmount: amount };
    } catch (error) {
      if (error?.message === "CREDIT_BATCH_CONFLICT" || error?.message === "CREDIT_GRANT_REVERSAL_SHAPE_INVALID" || /constraint failed/i.test(String(error?.message || ""))) {
        throw new Error("CREDIT_GRANT_REVERSAL_NOT_ALLOWED");
      }
      throw error;
    }
  }

  async function reserve({
    tenantId, taskId = null, operation, units, unitCode, policyVersion, idempotencyKey,
    expiresAt, metadata = {}, allowRetiredPolicy = false,
  } = {}) {
    textValue(tenantId, "tenantId", 1, 128);
    if (taskId !== null) textValue(taskId, "taskId", 8, 128);
    if (!OPERATIONS.has(operation)) throw new TypeError("Unsupported credit operation.");
    positiveInteger(units, "units");
    textValue(unitCode, "unitCode", 1, 48);
    textValue(policyVersion, "policyVersion", 1, 64);
    textValue(idempotencyKey, "idempotencyKey", 8, 128);
    textValue(expiresAt, "expiresAt", 20, 40);
    if (typeof allowRetiredPolicy !== "boolean") throw new TypeError("allowRetiredPolicy must be a boolean.");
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
        new Date(timestampMs).toISOString() !== timestamp ||
        expiresAtMs <= timestampMs || new Date(expiresAtMs).toISOString() !== expiresAt) {
      throw new Error("CREDIT_RESERVATION_EXPIRY_INVALID");
    }
    const policy = await db.prepare(
      "SELECT status FROM credit_rate_policies WHERE policy_version = ?1 AND effective_at <= ?2 " +
      "AND (status = 'active' OR (?3 = 1 AND status = 'retired' AND EXISTS (" +
      "SELECT 1 FROM credit_reservations WHERE tenant_id = ?4 AND task_id = ?5 AND operation = ?6 " +
      "AND pricing_policy_version = ?1 AND status = 'reserved'))) LIMIT 1",
    ).bind(policyVersion, timestamp, allowRetiredPolicy ? 1 : 0, tenantId, taskId, operation).first();
    if (!policy) throw new Error("CREDIT_PRICING_POLICY_NOT_ACTIVE");
    // Release stale Task holds and expire due grant lots before selecting spendable credits.
    await expire({ tenantId, limit: 100 });
    const eligibleResult = await db.prepare(
      "SELECT grant_entry_id, available_amount FROM credit_grant_lots " +
      "WHERE tenant_id = ?1 AND status = 'active' AND available_amount > 0 " +
      "AND (expires_at IS NULL OR expires_at > ?2) " +
      "ORDER BY CASE WHEN expires_at IS NULL THEN 1 ELSE 0 END, expires_at ASC, created_at ASC, grant_entry_id ASC",
    ).bind(tenantId, timestamp).all();
    let remainingToAllocate = amount;
    const allocations = [];
    for (const lot of eligibleResult?.results || []) {
      if (remainingToAllocate <= 0) break;
      const allocationAmount = Math.min(remainingToAllocate, Number(lot.available_amount));
      if (allocationAmount > 0) {
        allocations.push({ grantEntryId: lot.grant_entry_id, amount: allocationAmount });
        remainingToAllocate -= allocationAmount;
      }
    }
    if (remainingToAllocate !== 0) throw new Error("CREDIT_INSUFFICIENT_BALANCE_OR_ACCOUNT_UNAVAILABLE");

    const reservationId = idFactory();
    let result;
    try {
      const statements = [
        stmt(db,
          "UPDATE tenant_credit_accounts SET available_balance = available_balance - ?1, reserved_balance = reserved_balance + ?1, " +
          "version = version + 1, updated_at = ?2 WHERE tenant_id = ?3 AND account_status = 'active' " +
          "AND available_balance >= ?1 AND reserved_balance <= ?4 " +
          "AND EXISTS (SELECT 1 FROM credit_rate_policies WHERE policy_version = ?5 " +
          "AND effective_at <= ?2 AND (status = 'active' OR (?6 = 1 AND status = 'retired' AND EXISTS (" +
          "SELECT 1 FROM credit_reservations WHERE tenant_id = ?3 AND task_id = ?7 AND operation = ?8 " +
          "AND pricing_policy_version = ?5 AND status = 'reserved'))))",
          [amount, timestamp, tenantId, MAX - amount, policyVersion, allowRetiredPolicy ? 1 : 0, taskId, operation]),
        stmt(db,
          "INSERT INTO credit_reservations (reservation_id, tenant_id, task_id, operation, reserved_amount, status, " +
          "pricing_policy_version, idempotency_key, operation_fingerprint, created_at, expires_at) " +
          "SELECT ?1, ?2, ?3, ?4, ?5, 'reserved', ?6, ?7, ?8, ?9, ?10 WHERE changes() = 1",
          [reservationId, tenantId, taskId, operation, amount, policyVersion, idempotencyKey, hash, timestamp, expiresAt]),
      ];
      for (const allocation of allocations) {
        statements.push(stmt(db,
          "UPDATE credit_grant_lots SET available_amount = available_amount - ?1, reserved_amount = reserved_amount + ?1 " +
          "WHERE grant_entry_id = ?2 AND tenant_id = ?3 AND status = 'active' AND available_amount >= ?1 " +
          "AND (expires_at IS NULL OR expires_at > ?4) AND changes() = 1",
          [allocation.amount, allocation.grantEntryId, tenantId, timestamp]));
        statements.push(stmt(db,
          "INSERT INTO credit_reservation_allocations (reservation_id, grant_entry_id, reserved_amount) " +
          "SELECT ?1, ?2, ?3 WHERE changes() = 1 " +
          "AND EXISTS (SELECT 1 FROM credit_reservations WHERE reservation_id = ?1 AND status = 'reserved' " +
          "AND tenant_id = (SELECT tenant_id FROM credit_grant_lots WHERE grant_entry_id = ?2)) " +
          "AND EXISTS (SELECT 1 FROM credit_grant_lots WHERE grant_entry_id = ?2 AND tenant_id = ?4)",
          [reservationId, allocation.grantEntryId, allocation.amount, tenantId]));
      }
      statements.push(stmt(db,
        "INSERT INTO credit_ledger_entries (entry_id, tenant_id, entry_type, amount, available_delta, reserved_delta, consumed_delta, " +
        "task_id, reservation_id, idempotency_key, operation_fingerprint, pricing_policy_version, reason_code, actor_type, created_at, metadata_json) " +
        "SELECT ?1, ?2, 'reserve', CASE WHEN changes() = 1 THEN ?3 ELSE 0 END, ?4, ?3, 0, ?5, ?6, ?7, ?8, ?9, 'TASK_RESERVATION', 'system', ?10, ?11",
        [idFactory(), tenantId, amount, -amount, taskId, reservationId, idempotencyKey, hash, policyVersion, timestamp, meta]));
      result = await executeIdempotentBatch(statements, { tenantId, key: idempotencyKey, hash, expectedTypes: ["reserve"] });
    } catch (error) {
      const currentPolicy = await db.prepare(
        "SELECT policy_version FROM credit_rate_policies " +
        "WHERE policy_version = ?1 AND status = 'active' AND effective_at <= ?2 LIMIT 1",
      ).bind(policyVersion, timestamp).first();
      if (!currentPolicy) throw new Error("CREDIT_PRICING_POLICY_NOT_ACTIVE");
      if (error?.message === "CREDIT_BATCH_CONFLICT" || /constraint failed/i.test(String(error?.message || ""))) {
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
    await expire({ tenantId, limit: 100 });
    const reservation = await db.prepare(
      "SELECT * FROM credit_reservations WHERE tenant_id = ?1 AND reservation_id = ?2 LIMIT 1",
    ).bind(tenantId, reservationId).first();
    if (!reservation || reservation.status !== "reserved" || amount > reservation.reserved_amount) {
      throw new Error("CREDIT_RESERVATION_NOT_SETTLEABLE");
    }
    const released = reservation.reserved_amount - amount;
    const timestamp = now();
    const allocationResult = await db.prepare(
      "SELECT a.grant_entry_id, a.reserved_amount, l.expires_at FROM credit_reservation_allocations AS a " +
      "JOIN credit_grant_lots AS l ON l.grant_entry_id = a.grant_entry_id " +
      "WHERE a.reservation_id = ?1 ORDER BY CASE WHEN l.expires_at IS NULL THEN 1 ELSE 0 END, " +
      "l.expires_at ASC, l.created_at ASC, a.grant_entry_id ASC",
    ).bind(reservationId).all();
    const allocationPlan = planReservationAllocations(allocationResult?.results || [], amount, timestamp);
    if (allocationPlan.reduce((sum, item) => sum + item.reservedAmount, 0) !== reservation.reserved_amount) {
      throw new Error("CREDIT_RESERVATION_ALLOCATION_MISMATCH");
    }
    const availableRelease = allocationPlan.reduce((sum, item) => sum + item.availableRelease, 0);
    const expiredRelease = allocationPlan.reduce((sum, item) => sum + item.expiredAmount, 0);
    const statements = [
      stmt(db,
        "UPDATE credit_reservations SET settled_amount = ?1, released_amount = ?2, status = ?3, settled_at = ?4 " +
        "WHERE tenant_id = ?5 AND reservation_id = ?6 AND status = 'reserved'",
        [amount, released, amount === 0 ? "released" : "settled", timestamp, tenantId, reservationId]),
      stmt(db,
        "UPDATE tenant_credit_accounts SET reserved_balance = reserved_balance - ?1, available_balance = available_balance + ?2, " +
        "consumed_lifetime = consumed_lifetime + ?3, version = version + 1, updated_at = ?4 " +
        "WHERE tenant_id = ?5 AND reserved_balance >= ?1 AND available_balance <= ?6 AND consumed_lifetime <= ?7 AND changes() = 1",
        [reservation.reserved_amount, availableRelease, amount, timestamp, tenantId, MAX - availableRelease, MAX - amount]),
    ];
    for (const allocation of allocationPlan) {
      statements.push(stmt(db,
        "UPDATE credit_grant_lots SET reserved_amount = reserved_amount - ?1, consumed_amount = consumed_amount + ?2, " +
        "available_amount = available_amount + ?3, expired_amount = expired_amount + ?4, " +
        "status = CASE WHEN expires_at IS NOT NULL AND expires_at <= ?5 THEN 'expired' " +
        "WHEN available_amount + ?3 = 0 AND reserved_amount - ?1 = 0 THEN 'depleted' ELSE status END " +
        "WHERE grant_entry_id = ?6 AND tenant_id = ?7 AND reserved_amount >= ?1 AND changes() = 1",
        [allocation.reservedAmount, allocation.settledAmount, allocation.availableRelease, allocation.expiredAmount,
          timestamp, allocation.grantEntryId, tenantId]));
      statements.push(stmt(db,
        "UPDATE credit_reservation_allocations SET settled_amount = ?1, released_amount = ?2, expired_amount = ?3 " +
        "WHERE reservation_id = ?4 AND grant_entry_id = ?5 AND reserved_amount = ?6 " +
        "AND settled_amount = 0 AND released_amount = 0 AND expired_amount = 0 AND changes() = 1",
        [allocation.settledAmount, allocation.availableRelease, allocation.expiredAmount,
          reservationId, allocation.grantEntryId, allocation.reservedAmount]));
    }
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
        "SELECT ?1, ?2, 'release', CASE WHEN changes() = 1 THEN ?3 ELSE 0 END, ?5, ?4, 0, ?6, ?7, ?8, ?9, ?10, ?11, 'system', ?12, ?13",
        [idFactory(), tenantId, released, -released, availableRelease, reservation.task_id, reservationId,
          amount === 0 ? idempotencyKey : "release:" + idempotencyKey, hash, reservation.pricing_policy_version,
          amount === 0 ? "ZERO_OUTPUT_RELEASE" : "UNUSED_RESERVATION_RELEASE", timestamp, meta]));
    }
    const result = await executeIdempotentBatch(statements, {
      tenantId, key: idempotencyKey, hash,
      expectedTypes: amount === 0 ? ["release"] : ["settle"],
    });
    if (result.replayed) return result;
    return { replayed: false, reservationId, settledAmount: amount, releasedAmount: availableRelease, expiredAmount: expiredRelease, status: amount === 0 ? "released" : "settled" };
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
    await expire({ tenantId, limit: 100 });
    const reservation = await db.prepare(
      "SELECT * FROM credit_reservations WHERE tenant_id = ?1 AND reservation_id = ?2 LIMIT 1",
    ).bind(tenantId, reservationId).first();
    if (!reservation || reservation.status !== "reserved") throw new Error("CREDIT_RESERVATION_NOT_RELEASABLE");
    const amount = reservation.reserved_amount;
    const timestamp = now();
    const allocationResult = await db.prepare(
      "SELECT a.grant_entry_id, a.reserved_amount, l.expires_at FROM credit_reservation_allocations AS a " +
      "JOIN credit_grant_lots AS l ON l.grant_entry_id = a.grant_entry_id " +
      "WHERE a.reservation_id = ?1 ORDER BY CASE WHEN l.expires_at IS NULL THEN 1 ELSE 0 END, " +
      "l.expires_at ASC, l.created_at ASC, a.grant_entry_id ASC",
    ).bind(reservationId).all();
    const allocationPlan = planReservationAllocations(allocationResult?.results || [], 0, timestamp);
    if (allocationPlan.reduce((sum, item) => sum + item.reservedAmount, 0) !== amount) {
      throw new Error("CREDIT_RESERVATION_ALLOCATION_MISMATCH");
    }
    const availableRelease = allocationPlan.reduce((sum, item) => sum + item.availableRelease, 0);
    const expiredRelease = allocationPlan.reduce((sum, item) => sum + item.expiredAmount, 0);
    const statements = [
      stmt(db,
        "UPDATE credit_reservations SET released_amount = reserved_amount, status = 'released' " +
        "WHERE tenant_id = ?1 AND reservation_id = ?2 AND status = 'reserved'",
        [tenantId, reservationId]),
      stmt(db,
        "UPDATE tenant_credit_accounts SET reserved_balance = reserved_balance - ?1, available_balance = available_balance + ?2, " +
        "version = version + 1, updated_at = ?3 WHERE tenant_id = ?4 AND reserved_balance >= ?1 " +
        "AND available_balance <= ?5 AND changes() = 1",
        [amount, availableRelease, timestamp, tenantId, MAX - availableRelease]),
    ];
    for (const allocation of allocationPlan) {
      statements.push(stmt(db,
        "UPDATE credit_grant_lots SET reserved_amount = reserved_amount - ?1, " +
        "available_amount = available_amount + ?2, expired_amount = expired_amount + ?3, " +
        "status = CASE WHEN expires_at IS NOT NULL AND expires_at <= ?4 THEN 'expired' " +
        "WHEN available_amount + ?2 = 0 AND reserved_amount - ?1 = 0 THEN 'depleted' ELSE status END " +
        "WHERE grant_entry_id = ?5 AND tenant_id = ?6 AND reserved_amount >= ?1 AND changes() = 1",
        [allocation.reservedAmount, allocation.availableRelease, allocation.expiredAmount,
          timestamp, allocation.grantEntryId, tenantId]));
      statements.push(stmt(db,
        "UPDATE credit_reservation_allocations SET released_amount = ?1, expired_amount = ?2 " +
        "WHERE reservation_id = ?3 AND grant_entry_id = ?4 AND reserved_amount = ?5 " +
        "AND settled_amount = 0 AND released_amount = 0 AND expired_amount = 0 AND changes() = 1",
        [allocation.availableRelease, allocation.expiredAmount, reservationId,
          allocation.grantEntryId, allocation.reservedAmount]));
    }
    statements.push(stmt(db,
      "INSERT INTO credit_ledger_entries (entry_id, tenant_id, entry_type, amount, available_delta, reserved_delta, consumed_delta, " +
      "task_id, reservation_id, idempotency_key, operation_fingerprint, pricing_policy_version, reason_code, actor_type, created_at, metadata_json) " +
      "SELECT ?1, ?2, 'release', CASE WHEN changes() = 1 THEN ?3 ELSE 0 END, ?4, ?5, 0, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14",
      [idFactory(), tenantId, amount, availableRelease, -amount, reservation.task_id, reservationId,
        idempotencyKey, hash, reservation.pricing_policy_version, reasonCode, actorType, timestamp, meta]));
    const result = await executeIdempotentBatch(statements, { tenantId, key: idempotencyKey, hash, expectedTypes: ["release"] });
    if (result.replayed) return result;
    return { replayed: false, reservationId, releasedAmount: availableRelease, expiredAmount: expiredRelease, status: "released" };
  }

  async function expireGrantLots({ tenantId, limit = 100 } = {}) {
    textValue(tenantId, "tenantId", 1, 128);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new TypeError("grant lot expiry limit must be an integer from 1 to 100.");
    }
    const timestamp = now();
    const timestampMs = typeof timestamp === "string" ? Date.parse(timestamp) : Number.NaN;
    if (!Number.isFinite(timestampMs) || new Date(timestampMs).toISOString() !== timestamp) {
      throw new Error("CREDIT_EXPIRY_TIMESTAMP_INVALID");
    }
    const result = await db.prepare(
      "SELECT grant_entry_id, available_amount FROM credit_grant_lots " +
      "WHERE tenant_id = ?1 AND status = 'active' AND expires_at IS NOT NULL " +
      "AND expires_at <= ?2 AND available_amount > 0 " +
      "ORDER BY expires_at ASC, created_at ASC, grant_entry_id ASC LIMIT ?3",
    ).bind(tenantId, timestamp, limit).all();
    let expired = 0;
    let replayed = 0;
    let expiredAmount = 0;
    for (const lot of result?.results || []) {
      const amount = positiveInteger(Number(lot.available_amount), "grant lot available amount");
      const idempotencyKey = "grant-expiry:" + lot.grant_entry_id;
      const hash = await fingerprint(JSON.stringify({
        type: "grant-lot-expiry",
        grantEntryId: lot.grant_entry_id,
        amount,
      }));
      const prior = await replay(tenantId, idempotencyKey, hash, "expiry");
      if (prior) {
        replayed += 1;
        continue;
      }
      const batch = await executeIdempotentBatch([
        stmt(db,
          "UPDATE credit_grant_lots SET available_amount = available_amount - ?1, " +
          "expired_amount = expired_amount + ?1, status = 'expired' " +
          "WHERE grant_entry_id = ?2 AND tenant_id = ?3 AND status = 'active' " +
          "AND expires_at IS NOT NULL AND expires_at <= ?4 AND available_amount >= ?1",
          [amount, lot.grant_entry_id, tenantId, timestamp]),
        stmt(db,
          "UPDATE tenant_credit_accounts SET available_balance = available_balance - ?1, " +
          "version = version + 1, updated_at = ?2 WHERE tenant_id = ?3 " +
          "AND available_balance >= ?1 AND changes() = 1",
          [amount, timestamp, tenantId]),
        stmt(db,
          "INSERT INTO credit_ledger_entries (entry_id, tenant_id, entry_type, amount, available_delta, reserved_delta, " +
          "consumed_delta, idempotency_key, operation_fingerprint, reason_code, actor_type, created_at, metadata_json) " +
          "SELECT ?1, ?2, 'expiry', CASE WHEN changes() = 1 THEN ?3 ELSE 0 END, ?4, 0, 0, ?5, ?6, 'MONTHLY_GRANT_EXPIRED', 'system', ?7, ?8",
          [idFactory(), tenantId, amount, -amount, idempotencyKey, hash, timestamp,
            JSON.stringify({ sourceReceiptIds: [lot.grant_entry_id] })]),
      ], { tenantId, key: idempotencyKey, hash, expectedTypes: ["expiry"] });
      if (batch.replayed) replayed += 1;
      else {
        expired += 1;
        expiredAmount += amount;
      }
    }
    return { examined: result?.results?.length || 0, expired, replayed, expiredAmount, limit };
  }

  async function expireDueGrantLots({ tenantLimit = 100, limit = 100 } = {}) {
    if (!Number.isSafeInteger(tenantLimit) || tenantLimit < 1 || tenantLimit > 1000 ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new TypeError("grant lot expiry sweep bounds are invalid.");
    }
    const timestamp = now();
    const timestampMs = typeof timestamp === "string" ? Date.parse(timestamp) : Number.NaN;
    if (!Number.isFinite(timestampMs) || new Date(timestampMs).toISOString() !== timestamp) {
      throw new Error("CREDIT_EXPIRY_TIMESTAMP_INVALID");
    }
    const due = await db.prepare(
      "SELECT tenant_id FROM (" +
      "SELECT tenant_id, expires_at AS due_at FROM credit_grant_lots WHERE status = 'active' " +
      "AND expires_at IS NOT NULL AND expires_at <= ?1 AND available_amount > 0 " +
      "UNION ALL " +
      "SELECT tenant_id, expires_at AS due_at FROM credit_reservations WHERE status = 'reserved' AND expires_at <= ?1" +
      ") GROUP BY tenant_id ORDER BY MIN(due_at) ASC, tenant_id ASC LIMIT ?2",
    ).bind(timestamp, tenantLimit).all();
    const totals = {
      tenantsExamined: 0, lotsExamined: 0, expired: 0, replayed: 0, expiredAmount: 0,
      reservationsExamined: 0, reservationsExpired: 0, releasedAmount: 0, tenantLimit, limit,
    };
    for (const row of due?.results || []) {
      const grantLots = await expireGrantLots({ tenantId: row.tenant_id, limit });
      const reservations = await expire({ tenantId: row.tenant_id, limit });
      totals.tenantsExamined += 1;
      totals.lotsExamined += grantLots.examined;
      totals.expired += grantLots.expired;
      totals.replayed += grantLots.replayed + reservations.replayed;
      totals.expiredAmount += grantLots.expiredAmount;
      totals.reservationsExamined += reservations.examined;
      totals.reservationsExpired += reservations.expired;
      totals.releasedAmount += reservations.releasedAmount;
    }
    return totals;
  }

  async function expire({ tenantId, limit = 100 } = {}) {
    textValue(tenantId, "tenantId", 1, 128);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new TypeError("expiry limit must be an integer from 1 to 100.");
    }
    const timestamp = now();
    const timestampMs = typeof timestamp === "string" ? Date.parse(timestamp) : Number.NaN;
    if (!Number.isFinite(timestampMs) || new Date(timestampMs).toISOString() !== timestamp) {
      throw new Error("CREDIT_EXPIRY_TIMESTAMP_INVALID");
    }
    await expireGrantLots({ tenantId, limit });
    const result = await db.prepare(
      "SELECT reservation_id,task_id,reserved_amount,pricing_policy_version FROM credit_reservations " +
      "WHERE tenant_id=?1 AND status='reserved' AND expires_at<=?2 " +
      "ORDER BY expires_at ASC,reservation_id ASC LIMIT ?3",
    ).bind(tenantId, timestamp, limit).all();
    const reservations = result?.results || [];
    let expired = 0;
    let replayed = 0;
    let releasedAmount = 0;

    for (const reservation of reservations) {
      const reservationId = textValue(reservation.reservation_id, "reservationId", 1, 128);
      const amount = positiveInteger(Number(reservation.reserved_amount), "reserved amount");
      const idempotencyKey = "expiry:" + reservationId;
      const hash = await fingerprint(JSON.stringify({
        type: "expiry",
        reservationId,
        amount,
        policyVersion: reservation.pricing_policy_version,
      }));
      const prior = await replay(tenantId, idempotencyKey, hash, "expiry");
      if (prior) {
        replayed += 1;
        continue;
      }

      try {
        const allocationResult = await db.prepare(
          "SELECT a.grant_entry_id, a.reserved_amount, l.expires_at FROM credit_reservation_allocations AS a " +
          "JOIN credit_grant_lots AS l ON l.grant_entry_id = a.grant_entry_id " +
          "WHERE a.reservation_id = ?1 ORDER BY CASE WHEN l.expires_at IS NULL THEN 1 ELSE 0 END, " +
          "l.expires_at ASC, l.created_at ASC, a.grant_entry_id ASC",
        ).bind(reservationId).all();
        const allocationPlan = planReservationAllocations(allocationResult?.results || [], 0, timestamp);
        if (allocationPlan.reduce((sum, item) => sum + item.reservedAmount, 0) !== amount) {
          throw new Error("CREDIT_RESERVATION_ALLOCATION_MISMATCH");
        }
        const availableRelease = allocationPlan.reduce((sum, item) => sum + item.availableRelease, 0);
        const expiredAmount = allocationPlan.reduce((sum, item) => sum + item.expiredAmount, 0);
        const statements = [
          stmt(db,
            "UPDATE credit_reservations SET released_amount=reserved_amount,status='expired' " +
            "WHERE tenant_id=?1 AND reservation_id=?2 AND status='reserved' AND expires_at<=?3",
            [tenantId, reservationId, timestamp]),
          stmt(db,
            "UPDATE tenant_credit_accounts SET reserved_balance=reserved_balance-?1, " +
            "available_balance=available_balance+?2, version=version+1, updated_at=?3 " +
            "WHERE tenant_id=?4 AND reserved_balance>=?1 AND available_balance<=?5 AND changes()=1",
            [amount, availableRelease, timestamp, tenantId, MAX - availableRelease]),
        ];
        for (const allocation of allocationPlan) {
          statements.push(stmt(db,
            "UPDATE credit_grant_lots SET reserved_amount=reserved_amount-?1, " +
            "available_amount=available_amount+?2, expired_amount=expired_amount+?3, " +
            "status=CASE WHEN expires_at IS NOT NULL AND expires_at<=?4 THEN 'expired' " +
            "WHEN available_amount+?2=0 AND reserved_amount-?1=0 THEN 'depleted' ELSE status END " +
            "WHERE grant_entry_id=?5 AND tenant_id=?6 AND reserved_amount>=?1 AND changes()=1",
            [allocation.reservedAmount, allocation.availableRelease, allocation.expiredAmount,
              timestamp, allocation.grantEntryId, tenantId]));
          statements.push(stmt(db,
            "UPDATE credit_reservation_allocations SET released_amount=?1, expired_amount=?2 " +
            "WHERE reservation_id=?3 AND grant_entry_id=?4 AND reserved_amount=?5 " +
            "AND settled_amount=0 AND released_amount=0 AND expired_amount=0 AND changes()=1",
            [allocation.availableRelease, allocation.expiredAmount, reservationId,
              allocation.grantEntryId, allocation.reservedAmount]));
        }
        statements.push(stmt(db,
          "INSERT INTO credit_ledger_entries (entry_id,tenant_id,entry_type,amount,available_delta,reserved_delta,consumed_delta, " +
          "task_id,reservation_id,idempotency_key,operation_fingerprint,pricing_policy_version,reason_code,actor_type,created_at,metadata_json) " +
          "SELECT ?1,?2,'expiry',CASE WHEN changes()=1 THEN ?3 ELSE 0 END,?4,?5,0, " +
          "?6,?7,?8,?9,?10,'RESERVATION_EXPIRED','system',?11,'{}'",
          [idFactory(), tenantId, amount, availableRelease, -amount, reservation.task_id, reservationId,
            idempotencyKey, hash, reservation.pricing_policy_version, timestamp]));
        const batch = await executeIdempotentBatch(statements, {
          tenantId,
          key: idempotencyKey,
          hash,
          expectedTypes: ["expiry"],
        });
        if (batch.replayed) {
          replayed += 1;
        } else {
          expired += 1;
          releasedAmount += availableRelease;
        }
      } catch (error) {
        // A second sweeper may have completed the same expiry after our replay read.
        const concurrentExpiry = await replay(tenantId, idempotencyKey, hash, "expiry");
        if (concurrentExpiry) {
          replayed += 1;
          continue;
        }
        // Settlement or manual release may win instead; do not fail the remaining sweep.
        const current = await db.prepare(
          "SELECT status FROM credit_reservations WHERE tenant_id=?1 AND reservation_id=?2 LIMIT 1",
        ).bind(tenantId, reservationId).first();
        if (current && ["released", "settled"].includes(current.status)) continue;
        throw error;
      }
    }

    return { examined: reservations.length, expired, replayed, releasedAmount, limit };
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
    await expireGrantLots({ tenantId, limit: 100 });
    const allocationResult = await db.prepare(
      "SELECT a.grant_entry_id, a.settled_amount, a.refunded_amount, l.expires_at " +
      "FROM credit_reservation_allocations AS a JOIN credit_grant_lots AS l ON l.grant_entry_id = a.grant_entry_id " +
      "WHERE a.reservation_id = ?1 ORDER BY CASE WHEN l.expires_at IS NULL THEN 1 ELSE 0 END, " +
      "l.expires_at ASC, l.created_at ASC, a.grant_entry_id ASC",
    ).bind(reservationId).all();
    let remainingRefund = amount;
    const refundPlan = [];
    for (const row of allocationResult?.results || []) {
      if (remainingRefund <= 0) break;
      const refundable = Number(row.settled_amount) - Number(row.refunded_amount);
      const refundAmount = Math.min(remainingRefund, refundable);
      if (refundAmount <= 0) continue;
      const expired = row.expires_at !== null && row.expires_at <= timestamp ? refundAmount : 0;
      refundPlan.push({
        grantEntryId: row.grant_entry_id,
        amount: refundAmount,
        availableAmount: refundAmount - expired,
        expiredAmount: expired,
      });
      remainingRefund -= refundAmount;
    }
    if (remainingRefund !== 0) throw new Error("CREDIT_REFUND_ALLOCATION_MISMATCH");
    const availableRefund = refundPlan.reduce((sum, item) => sum + item.availableAmount, 0);
    const statements = [
      stmt(db,
        "UPDATE credit_reservations SET refunded_amount = refunded_amount + ?1 " +
        "WHERE tenant_id = ?2 AND reservation_id = ?3 AND status = 'settled' AND settled_amount - refunded_amount >= ?1",
        [amount, tenantId, reservationId]),
      stmt(db,
        "UPDATE tenant_credit_accounts SET available_balance = available_balance + ?1, consumed_lifetime = consumed_lifetime - ?2, " +
        "version = version + 1, updated_at = ?3 WHERE tenant_id = ?4 AND consumed_lifetime >= ?2 " +
        "AND available_balance <= ?5 AND changes() = 1",
        [availableRefund, amount, timestamp, tenantId, MAX - availableRefund]),
    ];
    for (const item of refundPlan) {
      statements.push(stmt(db,
        "UPDATE credit_grant_lots SET consumed_amount = consumed_amount - ?1, " +
        "available_amount = available_amount + ?2, expired_amount = expired_amount + ?3, " +
        "status = CASE WHEN expires_at IS NOT NULL AND expires_at <= ?4 THEN 'expired' " +
        "WHEN available_amount + ?2 > 0 OR reserved_amount > 0 THEN 'active' ELSE 'depleted' END " +
        "WHERE grant_entry_id = ?5 AND tenant_id = ?6 AND consumed_amount >= ?1 AND changes() = 1",
        [item.amount, item.availableAmount, item.expiredAmount, timestamp, item.grantEntryId, tenantId]));
      statements.push(stmt(db,
        "UPDATE credit_reservation_allocations SET refunded_amount = refunded_amount + ?1 " +
        "WHERE reservation_id = ?2 AND grant_entry_id = ?3 AND settled_amount - refunded_amount >= ?1 AND changes() = 1",
        [item.amount, reservationId, item.grantEntryId]));
    }
    statements.push(stmt(db,
      "INSERT INTO credit_ledger_entries (entry_id, tenant_id, entry_type, amount, available_delta, reserved_delta, consumed_delta, " +
      "task_id, reservation_id, idempotency_key, operation_fingerprint, pricing_policy_version, reason_code, actor_type, created_at, metadata_json) " +
      "SELECT ?1, ?2, 'refund', CASE WHEN changes() = 1 THEN ?3 ELSE 0 END, ?4, 0, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14",
      [idFactory(), tenantId, amount, availableRefund, -amount, reservation.task_id, reservationId, idempotencyKey, hash,
        reservation.pricing_policy_version, reasonCode, actorType, timestamp, meta]));
    const result = await executeIdempotentBatch(statements, { tenantId, key: idempotencyKey, hash, expectedTypes: ["refund"] });
    if (result.replayed) return result;
    return { replayed: false, reservationId, refundedAmount: amount, restoredAvailableAmount: availableRefund, expiredRefundAmount: amount - availableRefund };
  }

  async function getAccount(tenantId) {
    textValue(tenantId, "tenantId", 1, 128);
    for (let sweep = 0; sweep < 10; sweep += 1) {
      const result = await expireGrantLots({ tenantId, limit: 100 });
      if (result.examined < 100) break;
    }
    return db.prepare("SELECT * FROM tenant_credit_accounts WHERE tenant_id = ?1 LIMIT 1").bind(tenantId).first();
  }

  async function reconcile(tenantId) {
    const [account, sums, lots, allocationMismatches] = await Promise.all([
      db.prepare("SELECT * FROM tenant_credit_accounts WHERE tenant_id = ?1 LIMIT 1").bind(tenantId).first(),
      db.prepare(
        "SELECT COALESCE(SUM(available_delta), 0) AS available, COALESCE(SUM(reserved_delta), 0) AS reserved, " +
        "COALESCE(SUM(consumed_delta), 0) AS consumed FROM credit_ledger_entries WHERE tenant_id = ?1",
      ).bind(tenantId).first(),
      db.prepare(
        "SELECT COALESCE(SUM(available_amount), 0) AS available, COALESCE(SUM(reserved_amount), 0) AS reserved, " +
        "COALESCE(SUM(consumed_amount), 0) AS consumed, COALESCE(SUM(expired_amount), 0) AS expired, " +
        "COALESCE(SUM(reversed_amount), 0) AS reversed FROM credit_grant_lots WHERE tenant_id = ?1",
      ).bind(tenantId).first(),
      db.prepare(
        "SELECT COUNT(*) AS count FROM credit_reservations AS r WHERE r.tenant_id = ?1 AND (" +
        "(r.status = 'reserved' AND (SELECT COALESCE(SUM(a.reserved_amount), 0) FROM credit_reservation_allocations AS a WHERE a.reservation_id = r.reservation_id) <> r.reserved_amount) " +
        "OR (r.status <> 'reserved' AND (SELECT COALESCE(SUM(a.settled_amount + a.released_amount + a.expired_amount), 0) FROM credit_reservation_allocations AS a WHERE a.reservation_id = r.reservation_id) <> r.reserved_amount))",
      ).bind(tenantId).first(),
    ]);
    if (!account) throw new Error("CREDIT_ACCOUNT_NOT_FOUND");
    const ledgerOk = account.available_balance === sums.available &&
      account.reserved_balance === sums.reserved &&
      account.consumed_lifetime === sums.consumed;
    const lotsOk = account.available_balance === lots.available &&
      account.reserved_balance === lots.reserved &&
      account.consumed_lifetime === lots.consumed &&
      Number(allocationMismatches?.count || 0) === 0;
    return {
      ok: ledgerOk && lotsOk,
      account: { available: account.available_balance, reserved: account.reserved_balance, consumed: account.consumed_lifetime },
      ledger: { available: sums.available, reserved: sums.reserved, consumed: sums.consumed },
      grantLots: { available: lots.available, reserved: lots.reserved, consumed: lots.consumed, expired: lots.expired, reversed: lots.reversed },
      allocationMismatches: Number(allocationMismatches?.count || 0),
    };
  }

  return Object.freeze({ grant, reverseGrant, reserve, settle, release, expire, expireGrantLots, expireDueGrantLots, refund, getAccount, reconcile });
}
