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

function boundedText(value, label, min, max) {
  if (typeof value !== "string" || value.length < min || value.length > max || value.trim() !== value) {
    throw new TypeError(label + " is invalid.");
  }
  return value;
}

function validateMetadata(metadata = {}) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    throw new TypeError("Ledger metadata must be an object.");
  }
  const allowed = new Set(["unitCode", "successfulUnits", "sourceReceiptIds", "note"]);
  for (const key of Object.keys(metadata)) if (!allowed.has(key)) throw new TypeError("Unsupported ledger metadata field.");
  const clean = {};
  if (metadata.unitCode !== undefined) clean.unitCode = boundedText(metadata.unitCode, "unitCode", 1, 48);
  if (metadata.successfulUnits !== undefined) clean.successfulUnits = positiveInteger(metadata.successfulUnits, "successfulUnits");
  if (metadata.sourceReceiptIds !== undefined) {
    if (!Array.isArray(metadata.sourceReceiptIds) || metadata.sourceReceiptIds.length > 100 ||
        metadata.sourceReceiptIds.some((id) => typeof id !== "string" || id.length < 1 || id.length > 128)) {
      throw new TypeError("sourceReceiptIds is invalid.");
    }
    clean.sourceReceiptIds = [...new Set(metadata.sourceReceiptIds)];
  }
  if (metadata.note !== undefined) clean.note = boundedText(metadata.note, "note", 1, 160);
  const serialized = JSON.stringify(clean);
  if (serialized.length > 2048) throw new TypeError("Ledger metadata is too large.");
  return serialized;
}

function digest(value) {
  // Stable non-cryptographic fingerprint is used only to detect idempotency-key misuse.
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0").repeat(8);
}

function makeId() {
  return crypto.randomUUID();
}

function changed(result) {
  return Number(result?.meta?.changes ?? result?.changes ?? 0);
}

function requireBatch(db) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    throw new TypeError("D1 database with prepare() and batch() is required.");
  }
}

function statement(db, sql, values) {
  return db.prepare(sql).bind(...values);
}

export function calculateCredits({ units, creditsPerUnit, roundingMode = "exact", minCharge = 0, maxUnits = MAX } = {}) {
  if (!Number.isSafeInteger(units) || units < 0 || units > MAX) throw new TypeError("units must be a non-negative safe integer.");
  positiveInteger(creditsPerUnit, "creditsPerUnit");
  if (!Number.isSafeInteger(minCharge) || minCharge < 0 || minCharge > MAX) throw new TypeError("minCharge is invalid.");
  positiveInteger(maxUnits, "maxUnits");
  if (units > maxUnits) throw new RangeError("Billable units exceed the pricing rule maximum.");
  if (roundingMode !== "exact" && roundingMode !== "ceil") throw new TypeError("Unsupported rounding mode.");
  if (units === 0) return 0;
  const raw = units * creditsPerUnit;
  if (!Number.isSafeInteger(raw)) throw new RangeError("EF Credits calculation overflow.");
  const rounded = roundingMode === "ceil" ? Math.ceil(raw) : raw;
  return Math.max(minCharge, rounded);
}

export function createCreditLedger({ db, now = () => new Date().toISOString(), idFactory = makeId } = {}) {
  requireBatch(db);

  async function findEntry(tenantId, idempotencyKey) {
    return db.prepare(
      "SELECT entry_id, entry_type, amount, available_delta, reserved_delta, consumed_delta, " +
      "reservation_id, operation_fingerprint FROM credit_ledger_entries WHERE tenant_id = ?1 AND idempotency_key = ?2 LIMIT 1",
    ).bind(tenantId, idempotencyKey).first();
  }

  async function replayOrThrow(tenantId, idempotencyKey, fingerprint, entryType) {
    const existing = await findEntry(tenantId, idempotencyKey);
    if (!existing) return null;
    if (existing.operation_fingerprint !== fingerprint || existing.entry_type !== entryType) {
      throw new Error("CREDIT_IDEMPOTENCY_KEY_REUSED");
    }
    return { replayed: true, entry: existing };
  }

  async function grant({ tenantId, amount, idempotencyKey, reasonCode, actorType, metadata = {} } = {}) {
    boundedText(tenantId, "tenantId", 1, 128);
    positiveInteger(amount, "amount");
    boundedText(idempotencyKey, "idempotencyKey", 8, 160);
    if (!REASONS.test(reasonCode || "") || !ACTORS.has(actorType)) throw new TypeError("Grant provenance is invalid.");
    const metadataJson = validateMetadata(metadata);
    const fingerprint = digest(JSON.stringify({ type: "grant", amount, reasonCode, actorType, metadataJson }));
    const replay = await replayOrThrow(tenantId, idempotencyKey, fingerprint, "grant");
    if (replay) return replay;
    const timestamp = now();
    const entryId = idFactory();
    const results = await db.batch([
      statement(db,
        "UPDATE tenant_credit_accounts SET available_balance = available_balance + ?1, version = version + 1, updated_at = ?2 " +
        "WHERE tenant_id = ?3 AND account_status = 'active' AND available_balance <= ?4",
        [amount, timestamp, tenantId, MAX - amount]),
      statement(db,
        "INSERT INTO credit_ledger_entries (entry_id, tenant_id, entry_type, amount, available_delta, reserved_delta, consumed_delta, " +
        "idempotency_key, operation_fingerprint, reason_code, actor_type, created_at, metadata_json) " +
        "SELECT ?1, ?2, 'grant', ?3, ?3, 0, 0, ?4, ?5, ?6, ?7, ?8, ?9 WHERE changes() = 1",
        [entryId, tenantId, amount, idempotencyKey, fingerprint, reasonCode, actorType, timestamp, metadataJson]),
    ]);
    if (changed(results[0]) !== 1 || changed(results[1]) !== 1) throw new Error("CREDIT_ACCOUNT_UNAVAILABLE_OR_OVERFLOW");
    return { replayed: false, entryId, amount };
  }

  async function reserve({ tenantId, taskId = null, operation, amount, policyVersion, idempotencyKey, expiresAt, metadata = {} } = {}) {
    boundedText(tenantId, "tenantId", 1, 128);
    if (taskId !== null) boundedText(taskId, "taskId", 8, 128);
    if (!OPERATIONS.has(operation)) throw new TypeError("Unsupported credit operation.");
    positiveInteger(amount, "amount");
    boundedText(policyVersion, "policyVersion", 1, 64);
    boundedText(idempotencyKey, "idempotencyKey", 8, 128);
    boundedText(expiresAt, "expiresAt", 20, 40);
    const metadataJson = validateMetadata(metadata);
    const fingerprint = digest(JSON.stringify({ type: "reserve", taskId, operation, amount, policyVersion, expiresAt, metadataJson }));
    const replay = await replayOrThrow(tenantId, idempotencyKey, fingerprint, "reserve");
    if (replay) return replay;
    const timestamp = now();
    const reservationId = idFactory();
    const results = await db.batch([
      statement(db,
        "UPDATE tenant_credit_accounts SET available_balance = available_balance - ?1, reserved_balance = reserved_balance + ?1, " +
        "version = version + 1, updated_at = ?2 WHERE tenant_id = ?3 AND account_status = 'active' " +
        "AND available_balance >= ?1 AND reserved_balance <= ?4",
        [amount, timestamp, tenantId, MAX - amount]),
      statement(db,
        "INSERT INTO credit_reservations (reservation_id, tenant_id, task_id, operation, reserved_amount, status, " +
        "pricing_policy_version, idempotency_key, operation_fingerprint, created_at, expires_at) " +
        "SELECT ?1, ?2, ?3, ?4, ?5, 'reserved', ?6, ?7, ?8, ?9, ?10 WHERE changes() = 1",
        [reservationId, tenantId, taskId, operation, amount, policyVersion, idempotencyKey, fingerprint, timestamp, expiresAt]),
      statement(db,
        "INSERT INTO credit_ledger_entries (entry_id, tenant_id, entry_type, amount, available_delta, reserved_delta, consumed_delta, " +
        "task_id, reservation_id, idempotency_key, operation_fingerprint, pricing_policy_version, reason_code, actor_type, created_at, metadata_json) " +
        "SELECT ?1, ?2, 'reserve', ?3, ?4, ?3, 0, ?5, ?6, ?7, ?8, ?9, 'TASK_RESERVATION', 'system', ?10, ?11 " +
        "WHERE changes() = 1",
        [idFactory(), tenantId, amount, -amount, taskId, reservationId, "reserve:" + idempotencyKey, fingerprint, policyVersion, timestamp, metadataJson]),
    ]);
    if (changed(results[0]) !== 1 || changed(results[1]) !== 1 || changed(results[2]) !== 1) {
      throw new Error("CREDIT_INSUFFICIENT_BALANCE_OR_ACCOUNT_UNAVAILABLE");
    }
    return { replayed: false, reservationId, reservedAmount: amount, status: "reserved" };
  }

  async function settle({ tenantId, reservationId, amount, idempotencyKey, metadata = {} } = {}) {
    boundedText(tenantId, "tenantId", 1, 128);
    boundedText(reservationId, "reservationId", 1, 128);
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > MAX) throw new TypeError("settled amount is invalid.");
    boundedText(idempotencyKey, "idempotencyKey", 8, 160);
    const metadataJson = validateMetadata(metadata);
    const fingerprint = digest(JSON.stringify({ type: "settle", reservationId, amount, metadataJson }));
    const replay = await replayOrThrow(tenantId, idempotencyKey, fingerprint, "settle");
    if (replay) return replay;
    const reservation = await db.prepare(
      "SELECT * FROM credit_reservations WHERE tenant_id = ?1 AND reservation_id = ?2 LIMIT 1",
    ).bind(tenantId, reservationId).first();
    if (!reservation || reservation.status !== "reserved" || amount > reservation.reserved_amount) {
      throw new Error("CREDIT_RESERVATION_NOT_SETTLEABLE");
    }
    const released = reservation.reserved_amount - amount;
    const timestamp = now();
    const settleFingerprint = fingerprint;
    const results = await db.batch([
      statement(db,
        "UPDATE credit_reservations SET settled_amount = ?1, released_amount = ?2, status = 'settled', settled_at = ?3 " +
        "WHERE tenant_id = ?4 AND reservation_id = ?5 AND status = 'reserved' AND reserved_amount >= ?1",
        [amount, released, timestamp, tenantId, reservationId]),
      statement(db,
        "UPDATE tenant_credit_accounts SET reserved_balance = reserved_balance - ?1, available_balance = available_balance + ?2, " +
        "consumed_lifetime = consumed_lifetime + ?3, version = version + 1, updated_at = ?4 " +
        "WHERE tenant_id = ?5 AND reserved_balance >= ?1 AND available_balance <= ?6 AND consumed_lifetime <= ?7 AND changes() = 1",
        [reservation.reserved_amount, released, amount, timestamp, tenantId, MAX - released, MAX - amount]),
      statement(db,
        "INSERT INTO credit_ledger_entries (entry_id, tenant_id, entry_type, amount, available_delta, reserved_delta, consumed_delta, " +
        "task_id, reservation_id, idempotency_key, operation_fingerprint, pricing_policy_version, reason_code, actor_type, created_at, metadata_json) " +
        "SELECT ?1, ?2, 'settle', ?3, 0, ?4, ?3, ?5, ?6, ?7, ?8, ?9, 'TASK_SETTLEMENT', 'system', ?10, ?11 WHERE changes() = 1",
        [idFactory(), tenantId, Math.max(1, amount), -Math.max(1, amount), reservation.task_id, reservationId, idempotencyKey, settleFingerprint, reservation.pricing_policy_version, timestamp, metadataJson]),
      ...(released > 0 ? [statement(db,
        "INSERT INTO credit_ledger_entries (entry_id, tenant_id, entry_type, amount, available_delta, reserved_delta, consumed_delta, " +
        "task_id, reservation_id, idempotency_key, operation_fingerprint, pricing_policy_version, reason_code, actor_type, created_at, metadata_json) " +
        "VALUES (?1, ?2, 'release', ?3, ?3, ?4, 0, ?5, ?6, ?7, ?8, ?9, 'UNUSED_RESERVATION_RELEASE', 'system', ?10, ?11)",
        [idFactory(), tenantId, released, -released, -released, reservation.task_id, reservationId, "release:" + idempotencyKey, fingerprint, reservation.pricing_policy_version, timestamp, metadataJson])]: []),
    ]);
    if (changed(results[0]) !== 1 || changed(results[1]) !== 1 || changed(results[2]) !== 1) {
      throw new Error("CREDIT_SETTLEMENT_CONFLICT");
    }
    return { replayed: false, reservationId, settledAmount: amount, releasedAmount: released, status: "settled" };
  }

  async function release({ tenantId, reservationId, idempotencyKey, reasonCode = "TASK_NOT_BILLABLE", actorType = "system", metadata = {} } = {}) {
    boundedText(tenantId, "tenantId", 1, 128);
    boundedText(reservationId, "reservationId", 1, 128);
    boundedText(idempotencyKey, "idempotencyKey", 8, 160);
    if (!REASONS.test(reasonCode) || !ACTORS.has(actorType)) throw new TypeError("Release provenance is invalid.");
    const metadataJson = validateMetadata(metadata);
    const fingerprint = digest(JSON.stringify({ type: "release", reservationId, reasonCode, actorType, metadataJson }));
    const replay = await replayOrThrow(tenantId, idempotencyKey, fingerprint, "release");
    if (replay) return replay;
    const reservation = await db.prepare(
      "SELECT * FROM credit_reservations WHERE tenant_id = ?1 AND reservation_id = ?2 LIMIT 1",
    ).bind(tenantId, reservationId).first();
    if (!reservation || reservation.status !== "reserved") throw new Error("CREDIT_RESERVATION_NOT_RELEASABLE");
    const amount = reservation.reserved_amount;
    const timestamp = now();
    const results = await db.batch([
      statement(db,
        "UPDATE credit_reservations SET released_amount = reserved_amount, status = 'released' " +
        "WHERE tenant_id = ?1 AND reservation_id = ?2 AND status = 'reserved'",
        [tenantId, reservationId]),
      statement(db,
        "UPDATE tenant_credit_accounts SET reserved_balance = reserved_balance - ?1, available_balance = available_balance + ?1, " +
        "version = version + 1, updated_at = ?2 WHERE tenant_id = ?3 AND reserved_balance >= ?1 AND available_balance <= ?4 AND changes() = 1",
        [amount, timestamp, tenantId, MAX - amount]),
      statement(db,
        "INSERT INTO credit_ledger_entries (entry_id, tenant_id, entry_type, amount, available_delta, reserved_delta, consumed_delta, " +
        "task_id, reservation_id, idempotency_key, operation_fingerprint, pricing_policy_version, reason_code, actor_type, created_at, metadata_json) " +
        "SELECT ?1, ?2, 'release', ?3, ?3, ?4, 0, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13 WHERE changes() = 1",
        [idFactory(), tenantId, amount, -amount, reservation.task_id, reservationId, idempotencyKey, fingerprint, reservation.pricing_policy_version, reasonCode, actorType, timestamp, metadataJson]),
    ]);
    if (results.some((result) => changed(result) !== 1)) throw new Error("CREDIT_RELEASE_CONFLICT");
    return { replayed: false, reservationId, releasedAmount: amount, status: "released" };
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

  return Object.freeze({ grant, reserve, settle, release, getAccount, reconcile });
}
