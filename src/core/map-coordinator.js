import {
  createMapSeedContext,
  fetchMapSitemapDocument,
  serializeRobotsPolicy,
  restoreRobotsPolicy,
  canonicalCrawlUrl,
  MAP_CRAWL_LIMITS,
} from "./map-crawl.js";
import { finalizeDurableMapTask } from "./task-store.js";

const TERMINAL = new Set(["succeeded", "partial", "failed"]);
const LIMITS = Object.freeze({
  retentionMs: 24 * 60 * 60 * 1000,
  alarmDelayMs: 1_000,
  retryBaseMs: 5_000,
  maxAttempts: 3,
  maxSitemapsPerAlarm: 4,
  maxUrlsPerRead: 10,
  maxRequestBytes: 32_768,
  maxSqliteBytes: 1_000_000_000,
  storageHeadroomBytes: 67_108_864,
});
function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}
function safeJson(value, fallback) {
  try { return typeof value === "string" ? JSON.parse(value) : fallback; } catch { return fallback; }
}
function rows(cursor) {
  if (!cursor || typeof cursor.toArray !== "function") throw new TypeError("Durable Object SQL cursor is invalid.");
  return cursor.toArray();
}
function validId(value) { return typeof value === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(value); }
function validTenant(value) { return typeof value === "string" && value.length > 0 && value.length <= 256; }
function parseCursor(value) {
  if (value === undefined || value === null || value === "") return 0;
  if (typeof value !== "string" || !/^m1_[0-9]{1,12}$/.test(value)) return null;
  const number = Number(value.slice(3));
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}
function summary(row) {
  return {
    taskId: row.task_id, state: row.status,
    sitemapCount: Number(row.sitemap_count) || 0,
    pendingSitemaps: Number(row.pending_sitemaps) || 0,
    urlCount: Number(row.url_count) || 0,
    requestsAttempted: Number(row.requests_attempted) || 0,
    responseBytes: Number(row.response_bytes) || 0,
    warnings: safeJson(row.warnings_json, []),
    createdAt: row.created_at, updatedAt: row.updated_at,
    completedAt: row.completed_at || null, expiresAt: row.expires_at,
  };
}

/** SQLite-backed, tenant/task-scoped recursive sitemap processor for Map. */
export class MapCoordinator {
  constructor(ctx, env) {
    if (!ctx?.storage?.sql || typeof ctx.storage.sql.exec !== "function") {
      throw new TypeError("MapCoordinator requires SQLite-backed Durable Object storage.");
    }
    this.ctx = ctx;
    this.env = env || {};
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS map_state (
        task_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, input_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('seeding','queued','running','succeeded','partial','failed')),
        requested_url TEXT NOT NULL, origin TEXT NOT NULL DEFAULT '',
        robots_json TEXT NOT NULL DEFAULT '{}', homepage_json TEXT NOT NULL DEFAULT '{}',
        sitemap_count INTEGER NOT NULL DEFAULT 0, pending_sitemaps INTEGER NOT NULL DEFAULT 0,
        url_count INTEGER NOT NULL DEFAULT 0, max_urls INTEGER NOT NULL DEFAULT 9007199254740991, requests_attempted INTEGER NOT NULL DEFAULT 0,
        response_bytes INTEGER NOT NULL DEFAULT 0, warnings_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT,
        expires_at TEXT NOT NULL, seed_attempts INTEGER NOT NULL DEFAULT 0,
        seed_lease_until INTEGER NOT NULL DEFAULT 0
      )
    `);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS map_sitemaps (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL UNIQUE,
        state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','done','failed')),
        attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER NOT NULL DEFAULT 0
      )
    `);
    this.sql.exec("CREATE INDEX IF NOT EXISTS idx_map_sitemaps_ready ON map_sitemaps(state,next_attempt_at,seq)");
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS map_urls (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL UNIQUE,
        discovered_by TEXT NOT NULL CHECK(discovered_by IN ('sitemap','link'))
      )
    `);
  }
  one(statement, ...params) { return rows(this.sql.exec(statement, ...params))[0] || null; }
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (url.pathname === "/start") return this.start(request);
    if (url.pathname === "/status") return this.status(request);
    if (url.pathname === "/urls") return this.urls(request);
    return json({ error: "not_found" }, 404);
  }
  async payload(request) {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > LIMITS.maxRequestBytes) throw Object.assign(new Error("request_too_large"), { status: 413 });
    let body;
    try { body = JSON.parse(raw); } catch { throw Object.assign(new Error("invalid_json"), { status: 400 }); }
    if (!validId(body?.taskId) || !validTenant(body?.tenantId)) throw Object.assign(new Error("invalid_task_identity"), { status: 400 });
    return body;
  }
  async start(request) {
    let body;
    try { body = await this.payload(request); } catch (error) { return json({ error: error.message }, error.status || 400); }
    if (!body.input || body.input.operation !== "map" || typeof body.input.url !== "string" ||
        body.input.url.length < 1 || body.input.url.length > 2_048 ||
        (body.input.cacheMode !== undefined && !["default","bypass"].includes(body.input.cacheMode)) ||
        (body.input.maxUrls !== undefined && (!Number.isSafeInteger(body.input.maxUrls) || body.input.maxUrls < 1))) {
      return json({ error: "invalid_map_input" }, 400);
    }
    const input = { operation: "map", url: body.input.url, cacheMode: body.input.cacheMode || "default",
      ...(body.input.maxUrls !== undefined ? { maxUrls: body.input.maxUrls } : {}) };
    const inputJson = JSON.stringify(input);
    const existing = rows(this.sql.exec("SELECT * FROM map_state")).find(row => row.task_id === body.taskId) || null;
    if (existing && existing.task_id !== body.taskId) return json({ error: "task_not_found" }, 404);
    if (existing) {
      if (existing.tenant_id !== body.tenantId) return json({ error: "task_not_found" }, 404);
      if (existing.input_json !== inputJson) return json({ error: "idempotency_conflict" }, 409);
      if (!TERMINAL.has(existing.status)) await this.ctx.storage.setAlarm(Date.now() + LIMITS.alarmDelayMs);
      return json({ accepted: true, replayed: true, status: this.statusFor(body.taskId, body.tenantId) }, 202);
    }
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + LIMITS.retentionMs).toISOString();
    this.sql.exec(
      "INSERT INTO map_state (task_id,tenant_id,input_json,status,requested_url,max_urls,created_at,updated_at,expires_at) VALUES (?,?,?,'seeding',?,?,?,?,?)",
      body.taskId, body.tenantId, inputJson, input.url, body.input.maxUrls ?? Number.MAX_SAFE_INTEGER, createdAt, createdAt, expiresAt,
    );
    await this.ctx.storage.setAlarm(now + LIMITS.alarmDelayMs);
    return json({ accepted: true, replayed: false, status: this.statusFor(body.taskId, body.tenantId) }, 202);
  }
  statusFor(taskId, tenantId) {
    const row = rows(this.sql.exec("SELECT * FROM map_state")).find(item => item.task_id === taskId) || null;
    return row && row.tenant_id === tenantId ? summary(row) : null;
  }
  async status(request) {
    let body;
    try { body = await this.payload(request); } catch (error) { return json({ error: error.message }, error.status || 400); }
    const result = this.statusFor(body.taskId, body.tenantId);
    return result ? json(result) : json({ error: "task_not_found" }, 404);
  }
  async urls(request) {
    let body;
    try { body = await this.payload(request); } catch (error) { return json({ error: error.message }, error.status || 400); }
    const cursor = parseCursor(body.cursor);
    const limit = body.limit === undefined ? 10 : body.limit;
    if (cursor === null || !Number.isInteger(limit) || limit < 1 || limit > LIMITS.maxUrlsPerRead) return json({ error: "invalid_url_cursor_or_limit" }, 400);
    const state = rows(this.sql.exec("SELECT task_id,tenant_id FROM map_state")).find(item => item.task_id === body.taskId) || null;
    if (!state || state.tenant_id !== body.tenantId) return json({ error: "task_not_found" }, 404);
    const found = rows(this.sql.exec("SELECT seq,url,discovered_by AS discoveredBy FROM map_urls WHERE seq>? ORDER BY seq LIMIT ?", cursor, limit + 1));
    const hasMore = found.length > limit;
    const selected = found.slice(0, limit);
    return json({ taskId: body.taskId, urls: selected.map(item => ({ ...item, seq: Number(item.seq) })),
      nextCursor: hasMore ? "m1_" + Number(selected[selected.length - 1].seq) : null, hasMore });
  }
  async seed(state) {
    const now = Date.now();
    const leaseUntil = now + 60_000;
    const claim = this.one("UPDATE map_state SET seed_attempts=seed_attempts+1,seed_lease_until=?,updated_at=? WHERE task_id=? AND status='seeding' AND seed_lease_until<=? RETURNING seed_attempts",
      leaseUntil, new Date(now).toISOString(), state.task_id, now);
    if (!claim) { await this.ctx.storage.setAlarm(Math.max(now + LIMITS.alarmDelayMs, Number(state.seed_lease_until) || now)); return; }
    await this.ctx.storage.setAlarm(leaseUntil);
    let requests = Number(state.requests_attempted) || 0;
    let bytes = Number(state.response_bytes) || 0;
    const observe = receipt => {
      requests += 1;
      if (Number.isSafeInteger(receipt?.responseBodyBytesRead) && receipt.responseBodyBytesRead >= 0) bytes += receipt.responseBodyBytesRead;
      this.sql.exec("UPDATE map_state SET requests_attempted=?,response_bytes=?,updated_at=? WHERE task_id=? AND status='seeding' AND seed_lease_until=?",
        requests, bytes, new Date().toISOString(), state.task_id, leaseUntil);
    };
    try {
      const seed = await createMapSeedContext(safeJson(state.input_json, {}), {
        onUsageReceipt: observe,
        ...(typeof this.env.MAP_FETCH_RESOURCE === "function" ? { fetchResource: this.env.MAP_FETCH_RESOURCE } : {}),
      });
      const sitemapUrls = seed.sitemap.pending || [];
      const warnings = [...(seed.warnings || [])];
      const homepage = {
        url: seed.homepage.finalUrl || seed.requestedUrl,
        status: seed.homepage.status, bytes: seed.homepage.bytes || 0,
        contentType: seed.homepage.contentType || null,
        cacheStatus: seed.homepage.cacheStatus || null,
        responseSha256: seed.homepage.responseSha256 || null,
        retrievedAt: seed.homepage.retrievedAt || new Date().toISOString(),
        ...(seed.homepageMetadata ? { pageMetadata: seed.homepageMetadata } : {}),
      };
      this.ctx.storage.transactionSync(() => {
        this.sql.exec("UPDATE map_state SET status='queued',origin=?,robots_json=?,homepage_json=?,warnings_json=?,requests_attempted=?,response_bytes=?,updated_at=?,seed_lease_until=0 WHERE task_id=? AND status='seeding' AND seed_lease_until=?",
          seed.origin, JSON.stringify({ status: seed.robots.status, unavailable: seed.robots.unavailable,
            allowedRules: seed.robots.policy.rules.length,
            policy: serializeRobotsPolicy(seed.robots.policy, { maxSitemaps: Number.MAX_SAFE_INTEGER }) }),
          JSON.stringify(homepage), JSON.stringify(warnings), requests, bytes, new Date().toISOString(), state.task_id, leaseUntil);
        const homepageUrl = canonicalCrawlUrl(new URL(homepage.url));
        this.sql.exec("INSERT OR IGNORE INTO map_urls (url,discovered_by) VALUES (?,'link')", homepageUrl);
        for (const link of seed.links || []) this.sql.exec("INSERT OR IGNORE INTO map_urls (url,discovered_by) SELECT ?,'link' WHERE (SELECT COUNT(*) FROM map_urls) < (SELECT max_urls FROM map_state WHERE task_id=?)", canonicalCrawlUrl(new URL(link)), state.task_id);
        for (const sitemapUrl of sitemapUrls) this.sql.exec("INSERT OR IGNORE INTO map_sitemaps (url) VALUES (?)", sitemapUrl);
        const counts = this.one("SELECT (SELECT COUNT(*) FROM map_urls) AS urls,(SELECT COUNT(*) FROM map_sitemaps WHERE state='queued') AS pending");
        this.sql.exec("UPDATE map_state SET url_count=?,pending_sitemaps=? WHERE task_id=?", Number(counts.urls), Number(counts.pending), state.task_id);
      });
      await this.ctx.storage.setAlarm(Date.now() + LIMITS.alarmDelayMs);
    } catch (error) {
      if (this.env.MAP_COORDINATOR_TEST_MODE === true) throw error;
      const attempts = Number(claim.seed_attempts) || 1;
      const terminal = attempts >= LIMITS.maxAttempts;
      const warnings = safeJson(state.warnings_json, []);
      if (warnings.length < 100) warnings.push("Map initialization failed during bounded seed retrieval (attempt " + attempts + ").");
      this.sql.exec("UPDATE map_state SET status=?,warnings_json=?,updated_at=?,completed_at=?,seed_lease_until=? WHERE task_id=?",
        terminal ? "failed" : "seeding", JSON.stringify(warnings), new Date().toISOString(),
        terminal ? new Date().toISOString() : null, terminal ? 0 : Date.now() + attempts * LIMITS.retryBaseMs, state.task_id);
      await this.ctx.storage.setAlarm(Date.now() + (terminal ? LIMITS.alarmDelayMs : attempts * LIMITS.retryBaseMs));
    }
  }
  async alarm() {
    const state = this.one("SELECT * FROM map_state LIMIT 1");
    if (!state) return;
    if (Date.parse(state.expires_at) <= Date.now()) {
      this.ctx.storage.transactionSync(() => { this.sql.exec("DELETE FROM map_urls"); this.sql.exec("DELETE FROM map_sitemaps"); this.sql.exec("DELETE FROM map_state"); });
      return;
    }
    if (state.status === "seeding") { await this.seed(state); return; }
    if (TERMINAL.has(state.status)) {
      await this.persistTerminal(state);
      return;
    }
    if (state.status === "queued") {
      this.sql.exec("UPDATE map_state SET status='running',updated_at=? WHERE task_id=? AND status='queued'", new Date().toISOString(), state.task_id);
    }
    const storageBytes = Number(this.ctx.storage.sql.databaseSize) || 0;
    if (storageBytes >= LIMITS.maxSqliteBytes - LIMITS.storageHeadroomBytes) {
      const warnings = safeJson(state.warnings_json, []);
      if (warnings.length < 100) warnings.push("Map paused because its Durable Object is approaching the Cloudflare Free SQLite storage ceiling; persisted URL results remain available.");
      this.sql.exec("UPDATE map_state SET status='partial',warnings_json=?,updated_at=?,completed_at=? WHERE task_id=?",
        JSON.stringify(warnings), new Date().toISOString(), new Date().toISOString(), state.task_id);
      await this.persistTerminal(this.one("SELECT * FROM map_state LIMIT 1"));
      return;
    }
    const batch = rows(this.sql.exec("SELECT seq,url,attempts FROM map_sitemaps WHERE state='queued' AND next_attempt_at<=? ORDER BY seq LIMIT ?",
      Date.now(), LIMITS.maxSitemapsPerAlarm));
    if (batch.length) {
      const policyState = safeJson(state.robots_json, {});
      const policy = restoreRobotsPolicy(policyState.policy, { maxSitemaps: Number.MAX_SAFE_INTEGER });
      let requests = Number(state.requests_attempted) || 0;
      let bytes = Number(state.response_bytes) || 0;
      for (const item of batch) {
        try {
          const result = await fetchMapSitemapDocument({
            sitemapUrl: item.url, origin: state.origin, policy,
            fetchResource: this.env.MAP_FETCH_RESOURCE || undefined,
            onUsageReceipt: receipt => {
              requests += 1;
              if (Number.isSafeInteger(receipt?.responseBodyBytesRead) && receipt.responseBodyBytesRead >= 0) bytes += receipt.responseBodyBytesRead;
              this.sql.exec("UPDATE map_state SET requests_attempted=?,response_bytes=?,updated_at=? WHERE task_id=?",
                requests, bytes, new Date().toISOString(), state.task_id);
            },
          });
          if (result.retryable) {
            const attempts = Number(item.attempts) + 1;
            if (attempts < LIMITS.maxAttempts) {
              this.sql.exec("UPDATE map_sitemaps SET attempts=?,next_attempt_at=? WHERE seq=?", attempts, Date.now() + attempts * LIMITS.retryBaseMs, item.seq);
              continue;
            }
            this.sql.exec("UPDATE map_sitemaps SET state='failed',attempts=? WHERE seq=?", attempts, item.seq);
            const failedWarnings = safeJson(state.warnings_json, []);
            if (failedWarnings.length < 100) failedWarnings.push("A sitemap failed after bounded transient retries.");
            this.sql.exec("UPDATE map_state SET warnings_json=? WHERE task_id=?", JSON.stringify(failedWarnings), state.task_id);
          } else {
            this.ctx.storage.transactionSync(() => {
              this.sql.exec("UPDATE map_sitemaps SET state='done' WHERE seq=?", item.seq);
              for (const child of result.childSitemaps || []) this.sql.exec("INSERT OR IGNORE INTO map_sitemaps (url) VALUES (?)", child);
              for (const url of result.urls || []) this.sql.exec("INSERT OR IGNORE INTO map_urls (url,discovered_by) SELECT ?,'sitemap' WHERE (SELECT COUNT(*) FROM map_urls) < (SELECT max_urls FROM map_state WHERE task_id=?)", canonicalCrawlUrl(new URL(url)), state.task_id);
              const counts = this.one("SELECT (SELECT COUNT(*) FROM map_urls) AS urls,(SELECT COUNT(*) FROM map_sitemaps WHERE state='queued') AS pending");
              this.sql.exec("UPDATE map_state SET sitemap_count=sitemap_count+1,url_count=?,pending_sitemaps=?,updated_at=? WHERE task_id=?",
                Number(counts.urls), Number(counts.pending), new Date().toISOString(), state.task_id);
            });
            const warnings = safeJson(state.warnings_json, []);
            for (const warning of result.warnings || []) if (!warnings.includes(warning) && warnings.length < 100) warnings.push(warning);
            if (warnings.length) this.sql.exec("UPDATE map_state SET warnings_json=? WHERE task_id=?", JSON.stringify(warnings), state.task_id);
          }
        } catch {
          const attempts = Number(item.attempts) + 1;
          if (attempts < LIMITS.maxAttempts) this.sql.exec("UPDATE map_sitemaps SET attempts=?,next_attempt_at=? WHERE seq=?", attempts, Date.now() + attempts * LIMITS.retryBaseMs, item.seq);
          else {
            this.sql.exec("UPDATE map_sitemaps SET state='failed',attempts=? WHERE seq=?", attempts, item.seq);
            const failedWarnings = safeJson(state.warnings_json, []);
            if (failedWarnings.length < 100) failedWarnings.push("A sitemap could not be retrieved after bounded retries.");
            this.sql.exec("UPDATE map_state SET warnings_json=? WHERE task_id=?", JSON.stringify(failedWarnings), state.task_id);
          }
        }
      }
      const counts = this.one("SELECT COUNT(*) AS pending FROM map_sitemaps WHERE state='queued'");
      this.sql.exec("UPDATE map_state SET pending_sitemaps=?,requests_attempted=?,response_bytes=? WHERE task_id=?",
        Number(counts.pending), requests, bytes, state.task_id);
    }
    const remaining = this.one("SELECT COUNT(*) AS count,MIN(next_attempt_at) AS next_at FROM map_sitemaps WHERE state='queued'");
    if (Number(remaining.count) > 0) {
      const nextAt = Number(remaining.next_at) || Date.now();
      await this.ctx.storage.setAlarm(Math.max(LIMITS.alarmDelayMs, nextAt - Date.now()));
      return;
    }
    const counts = this.one("SELECT COUNT(*) AS urls FROM map_urls");
    const warnings = safeJson(state.warnings_json, []);
    const homepage = safeJson(state.homepage_json, {});
    // Preserve Map's established billing/result contract: a valid start page is
    // one successful Map unit even when an individual sitemap is unavailable.
    const terminal = Number(homepage.status) >= 200 && Number(homepage.status) < 300 ? "succeeded" : "failed";
    this.sql.exec("UPDATE map_state SET status=?,url_count=?,updated_at=?,completed_at=? WHERE task_id=?",
      terminal, Number(counts.urls), new Date().toISOString(), new Date().toISOString(), state.task_id);
    await this.persistTerminal(this.one("SELECT * FROM map_state LIMIT 1"));
  }
  async persistTerminal(state) {
    try {
      const homepage = safeJson(state.homepage_json, {});
      const urlsEndpoint = "/api/v1/tasks/" + state.task_id + "/urls";
      const executed = {
        id: state.task_id, goal: "Map public URLs starting at " + state.requested_url,
        requestedUrl: state.requested_url, state: state.status,
        execution: { path: "durable-object", operation: "map", adapterId: "web.map.v1", reason: "Recursive SQLite-backed Durable Object sitemap coordinator" },
        timestamps: { completedAt: state.completed_at || new Date().toISOString() },
        usage: { schemaVersion: 2, requestsAttempted: Number(state.requests_attempted) || 0, responseBytes: Number(state.response_bytes) || 0 },
        errors: state.status === "failed" ? [{ code: "MAP_NO_URLS", message: "No URLs were discovered within the available sitemap scope." }] : [],
        result: {
          status: state.status, data: {
            requestedUrl: state.requested_url, origin: state.origin,
            robots: (() => {
              const value = safeJson(state.robots_json, {});
              return { status: value.status ?? null, unavailable: value.unavailable === true, allowedRules: Number(value.allowedRules) || 0 };
            })(), homepage,
            sitemapCount: Number(state.sitemap_count) || 0,
            urlCount: Number(state.url_count) || 0,
            urls: [], urlsEndpoint, pageSize: LIMITS.maxUrlsPerRead,
          },
          sources: [{
            url: homepage.url, retrievedAt: homepage.retrievedAt, title: homepage.pageMetadata?.title || null,
            evidence: [{ type: "map_start_page", status: homepage.status, contentType: homepage.contentType,
              bytes: homepage.bytes, responseSha256: homepage.responseSha256, cacheStatus: homepage.cacheStatus }],
          }],
          warnings: safeJson(state.warnings_json, []),
        },
      };
      const saved = await finalizeDurableMapTask({
        db: this.env.EXPORTFLOW_AUTH_DB,
        identity: { tenantId: state.tenant_id },
        taskId: state.task_id, executed,
        creditEnv: this.env,
      });
      if (!saved.ok) throw new Error(saved.code || "MAP_FINALIZATION_FAILED");
      await this.ctx.storage.setAlarm(Date.parse(state.expires_at));
    } catch {
      await this.ctx.storage.setAlarm(Date.now() + LIMITS.retryBaseMs);
    }
  }
}
