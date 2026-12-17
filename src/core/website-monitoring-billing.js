const MONITORING_EF_PER_DISPATCHED_PROBE = 1;
export const WEBSITE_MONITORING_BILLING_POLICY_VERSION = "monitoring-ef-v1-2026-12-17";
const MAX = Number.MAX_SAFE_INTEGER;
const OUTCOMES = new Set(["up", "http_error", "timeout", "network_error", "blocked_destination", "redirect_error"]);

function textValue(value, label, min, max) {
  if (typeof value !== "string" || value.length < min || value.length > max || value.trim() !== value) {
    throw new TypeError(label + " is invalid.");
  }
  return value;
}

function timestampValue(value) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value)) ||
      new Date(Date.parse(value)).toISOString() !== value) {
    throw new TypeError("Monitoring billing timestamp is invalid.");
  }
  return value;
}

async function fingerprint(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function statement(db, sql, values) {
  return db.prepare(sql).bind(...values);
}

function changes(result) {
  return Number(result?.meta?.changes ?? result?.changes ?? 0);
}

function validateIdentity({ tenantId, monitorId, checkId, leaseToken } = {}) {
  textValue(tenantId, "tenantId", 1, 128);
  textValue(monitorId, "monitorId", 8, 64);
  textValue(checkId, "checkId", 8, 64);
  textValue(leaseToken, "leaseToken", 8, 128);
}

function receiptView(row) {
  if (!row) return null;
  return {
    receiptId: row.receipt_id,
    reservationId: row.reservation_id,
    ledgerEntryId: row.ledger_entry_id,
    tenantId: row.tenant_id,
    monitorId: row.monitor_id,
    checkId: row.logical_check_id,
    amount: Number(row.amount),
    policyVersion: row.policy_version,
    outcome: row.outcome,
    statusCode: row.status_code === null ? null : Number(row.status_code),
    latencyMs: Number(row.latency_ms),
    errorCode: row.error_code,
    dispatchedAt: row.dispatched_at,
    settledAt: row.settled_at,
  };
}

/**
 * Dedicated Monitoring metering. It shares tenant EF balances, grant lots and
 * the append-only credit ledger without pretending a monitor is a Task operation.
 * A reservation is held before dispatch; dispatching reservations are settled
 * during recovery so an interrupted Worker cannot make a dispatched probe free.
 */
export function createWebsiteMonitoringBilling({
  db,
  now = () => new Date().toISOString(),
  idFactory = () => crypto.randomUUID(),
} = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    throw new TypeError("D1 database with prepare() and batch() is required.");
  }

  async function getReceipt({ tenantId, monitorId, checkId }) {
    const row = await db.prepare(
      "SELECT * FROM monitor_probe_receipts WHERE tenant_id=?1 AND monitor_id=?2 AND logical_check_id=?3 LIMIT 1",
    ).bind(tenantId, monitorId, checkId).first();
    return receiptView(row);
  }

  async function reserve({ tenantId, monitorId, checkId, leaseToken } = {}) {
    validateIdentity({ tenantId, monitorId, checkId, leaseToken });
    const timestamp = timestampValue(now());
    const expiresAt = new Date(Date.parse(timestamp) + 120_000).toISOString();
    const prior = await db.prepare(
      "SELECT * FROM monitor_probe_reservations WHERE tenant_id=?1 AND monitor_id=?2 AND logical_check_id=?3 " +
      "AND status IN ('reserved','dispatching','settled') ORDER BY created_at DESC,reservation_id DESC LIMIT 1",
    ).bind(tenantId, monitorId, checkId).first();

    if (prior?.status === "settled") {
      const receipt = await getReceipt({ tenantId, monitorId, checkId });
      if (!receipt) throw new Error("MONITOR_PROBE_SETTLED_RECEIPT_MISSING");
      return { status: "settled", replayed: true, reservationId: prior.reservation_id, receipt };
    }
    if (prior?.status === "dispatching") {
      return { status: "dispatching", replayed: true, reservationId: prior.reservation_id };
    }
    if (prior?.status === "reserved" && prior.expires_at > timestamp) {
      await db.prepare(
        "UPDATE monitor_probe_reservations SET lease_token=?1,expires_at=?2 " +
        "WHERE reservation_id=?3 AND tenant_id=?4 AND status='reserved' AND EXISTS (" +
        "SELECT 1 FROM monitors AS active WHERE active.monitor_id=monitor_probe_reservations.monitor_id " +
        "AND active.tenant_id=?4 AND active.lease_token=?1 AND active.enabled=1 AND active.lease_expires_at>?5)",
      ).bind(leaseToken, expiresAt, prior.reservation_id, tenantId, timestamp).run();
      const current = await db.prepare(
        "SELECT reservation.status,reservation.lease_token,EXISTS (" +
        "SELECT 1 FROM monitors AS active WHERE active.monitor_id=reservation.monitor_id " +
        "AND active.tenant_id=reservation.tenant_id AND active.lease_token=?2 " +
        "AND active.enabled=1 AND active.lease_expires_at>?3) AS lease_active " +
        "FROM monitor_probe_reservations AS reservation WHERE reservation.reservation_id=?1",
      ).bind(prior.reservation_id, leaseToken, timestamp).first();
      if (current?.status === "reserved" && current.lease_token === leaseToken && Number(current.lease_active) === 1) {
        return { status: "reserved", replayed: true, reservationId: prior.reservation_id };
      }
      return {
        status: current?.status === "reserved" ? "lease_lost" : current?.status || "unavailable",
        replayed: true,
        reservationId: prior.reservation_id,
      };
    }
    if (prior?.status === "reserved" && prior.expires_at <= timestamp) {
      await release({ tenantId, reservationId: prior.reservation_id, reasonCode: "MONITORING_PROBE_NOT_DISPATCHED" });
    }

    const lot = await db.prepare(
      "SELECT grant_entry_id FROM credit_grant_lots WHERE tenant_id=?1 AND status='active' " +
      "AND available_amount>=?2 AND (expires_at IS NULL OR expires_at>?3) " +
      "ORDER BY CASE WHEN expires_at IS NULL THEN 1 ELSE 0 END,expires_at ASC,created_at ASC,grant_entry_id ASC LIMIT 1",
    ).bind(tenantId, MONITORING_EF_PER_DISPATCHED_PROBE, timestamp).first();
    if (!lot) throw new Error("CREDIT_INSUFFICIENT_BALANCE_OR_ACCOUNT_UNAVAILABLE");

    const reservationId = textValue(idFactory(), "reservationId", 8, 128);
    const reserveKey = "monitor-reserve:" + reservationId;
    const hash = await fingerprint(JSON.stringify({
      type: "website-monitoring-reserve",
      tenantId, monitorId, checkId, grantEntryId: lot.grant_entry_id,
      amount: MONITORING_EF_PER_DISPATCHED_PROBE,
      policyVersion: WEBSITE_MONITORING_BILLING_POLICY_VERSION,
    }));
    const metadata = JSON.stringify({
      unitCode: "monitor_probe",
    });
    const entryId = textValue(idFactory(), "ledgerEntryId", 8, 128);
    const results = await db.batch([
      statement(db,
        "UPDATE credit_grant_lots SET available_amount=available_amount-1,reserved_amount=reserved_amount+1 " +
        "WHERE grant_entry_id=?1 AND tenant_id=?2 AND status='active' AND available_amount>=1 " +
        "AND (expires_at IS NULL OR expires_at>?3) AND reserved_amount<?4 " +
        "AND EXISTS (SELECT 1 FROM tenant_credit_accounts WHERE tenant_id=?2 AND account_status='active' " +
        "AND available_balance>=1 AND reserved_balance<?4)",
        [lot.grant_entry_id, tenantId, timestamp, MAX]),
      statement(db,
        "UPDATE tenant_credit_accounts SET available_balance=available_balance-1,reserved_balance=reserved_balance+1," +
        "version=version+1,updated_at=?1 WHERE tenant_id=?2 AND account_status='active' AND available_balance>=1 " +
        "AND reserved_balance<?3 AND changes()=1 " +
        "AND EXISTS (SELECT 1 FROM credit_grant_lots WHERE grant_entry_id=?4 AND tenant_id=?2 AND reserved_amount>=1)",
        [timestamp, tenantId, MAX, lot.grant_entry_id]),
      statement(db,
        "INSERT INTO monitor_probe_reservations (reservation_id,tenant_id,monitor_id,logical_check_id,lease_token," +
        "grant_entry_id,amount,status,policy_version,operation_fingerprint,created_at,expires_at) " +
        "SELECT ?1,?2,?3,?4,?5,?6,1,'reserved',?7,?8,?9,?10 WHERE changes()=1",
        [reservationId, tenantId, monitorId, checkId, leaseToken, lot.grant_entry_id,
          WEBSITE_MONITORING_BILLING_POLICY_VERSION, hash, timestamp, expiresAt]),
      statement(db,
        "INSERT INTO credit_ledger_entries (entry_id,tenant_id,entry_type,amount,available_delta,reserved_delta," +
        "consumed_delta,idempotency_key,operation_fingerprint,reason_code,actor_type,created_at,metadata_json) " +
        "SELECT ?1,?2,'reserve',1,-1,1,0,?3,?4,'MONITORING_PROBE_RESERVE','system',?5,?6 WHERE changes()=1",
        [entryId, tenantId, reserveKey, hash, timestamp, metadata]),
    ]);
    if (results.some((result) => changes(result) !== 1)) {
      const after = await db.prepare(
        "SELECT status FROM monitor_probe_reservations WHERE reservation_id=?1",
      ).bind(reservationId).first();
      if (after) return { status: after.status, replayed: true, reservationId };
      throw new Error("CREDIT_INSUFFICIENT_BALANCE_OR_ACCOUNT_UNAVAILABLE");
    }
    return { status: "reserved", replayed: false, reservationId };
  }

  async function markDispatched({ tenantId, reservationId, leaseToken } = {}) {
    textValue(tenantId, "tenantId", 1, 128);
    textValue(reservationId, "reservationId", 8, 128);
    textValue(leaseToken, "leaseToken", 8, 128);
    const timestamp = timestampValue(now());
    const result = await db.prepare(
      "UPDATE monitor_probe_reservations SET status='dispatching',dispatched_at=?1 " +
      "WHERE tenant_id=?2 AND reservation_id=?3 AND lease_token=?4 AND status='reserved' AND expires_at>?1 " +
      "AND EXISTS (SELECT 1 FROM monitors AS active WHERE active.monitor_id=monitor_probe_reservations.monitor_id " +
      "AND active.tenant_id=?2 AND active.lease_token=?4 AND active.enabled=1 AND active.lease_expires_at>?1)",
    ).bind(timestamp, tenantId, reservationId, leaseToken).run();
    if (changes(result) === 1) return { dispatched: true, replayed: false };
    const current = await db.prepare(
      "SELECT status,lease_token,monitor_id FROM monitor_probe_reservations WHERE tenant_id=?1 AND reservation_id=?2 LIMIT 1",
    ).bind(tenantId, reservationId).first();
    if (current?.status === "dispatching" && current.lease_token === leaseToken) {
      const activeLease = await db.prepare(
        "SELECT monitor_id FROM monitors WHERE monitor_id=?1 AND tenant_id=?2 AND lease_token=?3 " +
        "AND enabled=1 AND lease_expires_at>?4 LIMIT 1",
      ).bind(current.monitor_id, tenantId, leaseToken, timestamp).first();
      if (activeLease) return { dispatched: true, replayed: true };
      return { dispatched: false, reason: "lease_lost" };
    }
    return { dispatched: false, reason: current?.status || "reservation_not_found" };
  }

  async function settle({ tenantId, reservationId, outcome, statusCode = null, latencyMs = 0, errorCode = null } = {}) {
    textValue(tenantId, "tenantId", 1, 128);
    textValue(reservationId, "reservationId", 8, 128);
    if (!OUTCOMES.has(outcome) || (statusCode !== null && (!Number.isSafeInteger(statusCode) || statusCode < 100 || statusCode > 599)) ||
        !Number.isSafeInteger(latencyMs) || latencyMs < 0 ||
        (errorCode !== null && (typeof errorCode !== "string" || errorCode.length > 96))) {
      throw new TypeError("Monitoring probe settlement data is invalid.");
    }
    const existing = await db.prepare(
      "SELECT * FROM monitor_probe_reservations WHERE tenant_id=?1 AND reservation_id=?2 LIMIT 1",
    ).bind(tenantId, reservationId).first();
    if (!existing) throw new Error("MONITOR_PROBE_RESERVATION_NOT_FOUND");
    if (existing.status === "settled") {
      const receipt = await getReceipt({ tenantId, monitorId: existing.monitor_id, checkId: existing.logical_check_id });
      if (!receipt) throw new Error("MONITOR_PROBE_SETTLED_RECEIPT_MISSING");
      return { replayed: true, receipt };
    }
    if (existing.status !== "dispatching" || !existing.dispatched_at) {
      throw new Error("MONITOR_PROBE_NOT_DISPATCHED");
    }
    const timestamp = timestampValue(now());
    const entryId = textValue(idFactory(), "ledgerEntryId", 8, 128);
    const settleKey = "monitor-settle:" + reservationId;
    const hash = await fingerprint(JSON.stringify({
      type: "website-monitoring-settlement", reservationId, outcome, statusCode, latencyMs, errorCode,
    }));
    const metadata = JSON.stringify({
      unitCode: "monitor_probe",
      sourceReceiptIds: [reservationId],
    });
    const results = await db.batch([
      statement(db,
        "UPDATE tenant_credit_accounts SET reserved_balance=reserved_balance-1,consumed_lifetime=consumed_lifetime+1," +
        "version=version+1,updated_at=?1 WHERE tenant_id=?2 AND reserved_balance>=1 AND consumed_lifetime<?3 " +
        "AND EXISTS (SELECT 1 FROM monitor_probe_reservations WHERE reservation_id=?4 AND tenant_id=?2 AND status='dispatching') " +
        "AND EXISTS (SELECT 1 FROM credit_grant_lots WHERE grant_entry_id=?5 AND tenant_id=?2 AND reserved_amount>=1)",
        [timestamp, tenantId, MAX, reservationId, existing.grant_entry_id]),
      statement(db,
        "UPDATE credit_grant_lots SET reserved_amount=reserved_amount-1,consumed_amount=consumed_amount+1 " +
        "WHERE grant_entry_id=?1 AND tenant_id=?2 AND reserved_amount>=1 AND changes()=1",
        [existing.grant_entry_id, tenantId]),
      statement(db,
        "UPDATE monitor_probe_reservations SET status='settled',settled_at=?1,outcome=?2,status_code=?3,latency_ms=?4,error_code=?5 " +
        "WHERE tenant_id=?6 AND reservation_id=?7 AND status='dispatching' AND changes()=1",
        [timestamp, outcome, statusCode, latencyMs, errorCode, tenantId, reservationId]),
      statement(db,
        "INSERT INTO credit_ledger_entries (entry_id,tenant_id,entry_type,amount,available_delta,reserved_delta," +
        "consumed_delta,reservation_id,idempotency_key,operation_fingerprint,reason_code,actor_type,created_at,metadata_json) " +
        "SELECT ?1,?2,'settle',1,0,-1,1,NULL,?3,?4,'MONITORING_PROBE_SETTLEMENT','system',?5,?6 WHERE changes()=1",
        [entryId, tenantId, settleKey, hash, timestamp, metadata]),
      statement(db,
        "INSERT INTO monitor_probe_receipts (receipt_id,tenant_id,monitor_id,logical_check_id,reservation_id,ledger_entry_id," +
        "amount,policy_version,outcome,status_code,latency_ms,error_code,dispatched_at,settled_at) " +
        "SELECT ?1,?2,?3,?4,?5,?6,1,?7,?8,?9,?10,?11,?12,?13 WHERE changes()=1",
        [reservationId, tenantId, existing.monitor_id, existing.logical_check_id, reservationId, entryId,
          existing.policy_version, outcome, statusCode, latencyMs, errorCode, existing.dispatched_at, timestamp]),
    ]);
    if (results.some((result) => changes(result) !== 1)) {
      const receipt = await getReceipt({ tenantId, monitorId: existing.monitor_id, checkId: existing.logical_check_id });
      if (receipt) return { replayed: true, receipt };
      throw new Error("MONITOR_PROBE_SETTLEMENT_CONFLICT");
    }
    return {
      replayed: false,
      receipt: {
        receiptId: reservationId, reservationId, ledgerEntryId: entryId, tenantId,
        monitorId: existing.monitor_id, checkId: existing.logical_check_id,
        amount: MONITORING_EF_PER_DISPATCHED_PROBE, policyVersion: existing.policy_version,
        outcome, statusCode, latencyMs, errorCode, dispatchedAt: existing.dispatched_at, settledAt: timestamp,
      },
    };
  }

  async function release({ tenantId, reservationId, leaseToken, reasonCode = "MONITORING_PROBE_NOT_DISPATCHED" } = {}) {
    textValue(tenantId, "tenantId", 1, 128);
    textValue(reservationId, "reservationId", 8, 128);
    if (leaseToken !== undefined) textValue(leaseToken, "leaseToken", 8, 128);
    if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(reasonCode)) throw new TypeError("Release reason code is invalid.");
    const existing = await db.prepare(
      "SELECT * FROM monitor_probe_reservations WHERE tenant_id=?1 AND reservation_id=?2 LIMIT 1",
    ).bind(tenantId, reservationId).first();
    if (!existing) throw new Error("MONITOR_PROBE_RESERVATION_NOT_FOUND");
    if (existing.status === "released") return { replayed: true, status: "released" };
    if (existing.status !== "reserved") throw new Error("MONITOR_PROBE_RESERVATION_NOT_RELEASABLE");
    if (leaseToken !== undefined && existing.lease_token !== leaseToken) {
      throw new Error("MONITOR_PROBE_LEASE_MISMATCH");
    }
    const timestamp = timestampValue(now());
    const lot = await db.prepare(
      "SELECT expires_at FROM credit_grant_lots WHERE grant_entry_id=?1 AND tenant_id=?2 LIMIT 1",
    ).bind(existing.grant_entry_id, tenantId).first();
    if (!lot) throw new Error("MONITOR_PROBE_GRANT_LOT_NOT_FOUND");
    const expired = lot.expires_at !== null && lot.expires_at <= timestamp;
    const availableRelease = expired ? 0 : 1;
    const entryId = textValue(idFactory(), "ledgerEntryId", 8, 128);
    const releaseKey = "monitor-release:" + reservationId;
    const hash = await fingerprint(JSON.stringify({
      type: "website-monitoring-release", reservationId, reasonCode, expired,
    }));
    const metadata = JSON.stringify({
      unitCode: "monitor_probe",
    });
    const results = await db.batch([
      statement(db,
        "UPDATE tenant_credit_accounts SET reserved_balance=reserved_balance-1," +
        "available_balance=available_balance+?1,version=version+1,updated_at=?2 " +
        "WHERE tenant_id=?3 AND reserved_balance>=1 AND available_balance<=?4 " +
        "AND EXISTS (SELECT 1 FROM monitor_probe_reservations WHERE reservation_id=?5 AND tenant_id=?3 AND status='reserved' " +
        "AND (?7 IS NULL OR lease_token=?7)) " +
        "AND EXISTS (SELECT 1 FROM credit_grant_lots WHERE grant_entry_id=?6 AND tenant_id=?3 AND reserved_amount>=1)",
        [availableRelease, timestamp, tenantId, MAX - availableRelease, reservationId, existing.grant_entry_id, leaseToken ?? null]),
      statement(db,
        "UPDATE credit_grant_lots SET reserved_amount=reserved_amount-1,available_amount=available_amount+?1," +
        "expired_amount=expired_amount+?2,status=CASE WHEN ?2=1 THEN 'expired' WHEN available_amount+?1=0 AND reserved_amount-1=0 THEN 'depleted' ELSE status END " +
        "WHERE grant_entry_id=?3 AND tenant_id=?4 AND reserved_amount>=1 AND changes()=1",
        [availableRelease, expired ? 1 : 0, existing.grant_entry_id, tenantId]),
      statement(db,
        "UPDATE monitor_probe_reservations SET status='released',released_at=?1 " +
        "WHERE tenant_id=?2 AND reservation_id=?3 AND status='reserved' " +
        "AND (?4 IS NULL OR lease_token=?4) AND changes()=1",
        [timestamp, tenantId, reservationId, leaseToken ?? null]),
      statement(db,
        "INSERT INTO credit_ledger_entries (entry_id,tenant_id,entry_type,amount,available_delta,reserved_delta," +
        "consumed_delta,idempotency_key,operation_fingerprint,reason_code,actor_type,created_at,metadata_json) " +
        "SELECT ?1,?2,'release',1,?3,-1,0,?4,?5,?6,'system',?7,?8 WHERE changes()=1",
        [entryId, tenantId, availableRelease, releaseKey, hash, reasonCode, timestamp, metadata]),
    ]);
    if (results.some((result) => changes(result) !== 1)) {
      const current = await db.prepare(
        "SELECT status FROM monitor_probe_reservations WHERE tenant_id=?1 AND reservation_id=?2",
      ).bind(tenantId, reservationId).first();
      if (current?.status === "released") return { replayed: true, status: "released" };
      throw new Error("MONITOR_PROBE_RELEASE_CONFLICT");
    }
    return { replayed: false, status: "released", releasedAmount: availableRelease, expiredAmount: expired ? 1 : 0 };
  }

  async function getState({ tenantId, monitorId, checkId }) {
    textValue(tenantId, "tenantId", 1, 128);
    textValue(monitorId, "monitorId", 8, 64);
    textValue(checkId, "checkId", 8, 64);
    return db.prepare(
      "SELECT status,reservation_id FROM monitor_probe_reservations WHERE tenant_id=?1 AND monitor_id=?2 AND logical_check_id=?3 " +
      "ORDER BY created_at DESC,reservation_id DESC LIMIT 1",
    ).bind(tenantId, monitorId, checkId).first();
  }

  async function reconcile({ limit = 100 } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new TypeError("Reconciliation limit is invalid.");
    const timestamp = timestampValue(now());
    const cutoff = new Date(Date.parse(timestamp) - 75_000).toISOString();
    const dispatching = await db.prepare(
      "SELECT reservation_id,tenant_id FROM monitor_probe_reservations WHERE status='dispatching' " +
      "AND dispatched_at<=?1 ORDER BY dispatched_at,reservation_id LIMIT ?2",
    ).bind(cutoff, limit).all();
    let recoveredDispatched = 0;
    for (const row of dispatching?.results || []) {
      const result = await settle({
        tenantId: row.tenant_id,
        reservationId: row.reservation_id,
        outcome: "network_error",
        statusCode: null,
        latencyMs: 0,
        errorCode: "MONITOR_DISPATCH_INTERRUPTED",
      });
      if (!result.replayed) recoveredDispatched += 1;
    }
    const remaining = Math.max(0, limit - (dispatching?.results?.length || 0));
    const stale = await db.prepare(
      "SELECT reservation_id,tenant_id FROM monitor_probe_reservations WHERE status='reserved' " +
      "AND expires_at<=?1 ORDER BY expires_at,reservation_id LIMIT ?2",
    ).bind(timestamp, remaining).all();
    let releasedUndispatched = 0;
    for (const row of stale?.results || []) {
      const result = await release({
        tenantId: row.tenant_id,
        reservationId: row.reservation_id,
        reasonCode: "MONITORING_PROBE_NOT_DISPATCHED",
      });
      if (!result.replayed) releasedUndispatched += 1;
    }
    return {
      dispatchingExamined: dispatching?.results?.length || 0,
      recoveredDispatched,
      undispatchedExamined: stale?.results?.length || 0,
      releasedUndispatched,
      limit,
    };
  }

  return Object.freeze({ reserve, markDispatched, settle, release, getReceipt, getState, reconcile });
}
