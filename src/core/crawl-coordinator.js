import { CONTENT_INSPECTION_LIMITS, createUntrustedFragment, UNTRUSTED_CONTENT } from "./content-trust.js";
import { extractHtmlPageMetadata } from "./extract.js";
import { settleTaskCredits, createTaskReceiptSetDigest, getCrawlCreditReservationBudget, reserveCrawlCreditBatch } from "./credit-task-lifecycle.js";
import {
  CRAWL_COORDINATOR_LIMITS as LIMITS,
  createCrawlCoordinatorSeed,
  fetchCrawlCoordinatorPage,
  createMapSeedContext,
  fetchMapSitemapDocument,
  getRobotsPolicy,
  makeSource,
} from "./map-crawl.js";
import { fetchPublicResource } from "./http-fetch.js";
import { finalizeDurableMapTask } from "./task-store.js";
import { createUsageMeter, normalizeUsageMeterElapsedCoverage, recordUsageReceipt, snapshotUsageMeter } from "./usage-metering.js";

const TERMINAL = new Set(["succeeded", "partial", "failed", "cancelled"]);
export function determineCrawlTerminalState({
  pageCount, maxPages, totalBytes, maxTotalBytes, queuedCount, failedCount,
  frontierTruncated = false, seedIncomplete = false,
}) {
  if (pageCount <= 0) return "failed";
  const reachedPageCap = pageCount >= maxPages;
  const reachedByteCap = totalBytes >= maxTotalBytes;
  if (!reachedPageCap && !reachedByteCap && queuedCount > 0) return "partial";
  return failedCount > 0 || frontierTruncated || seedIncomplete ? "partial" : "succeeded";
}


function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

function rows(cursor) {
  if (!cursor || typeof cursor.toArray !== "function") {
    throw new TypeError("Durable Object SQL cursor is invalid.");
  }
  return cursor.toArray();
}

function safeJson(value, fallback) {
  try { return typeof value === "string" ? JSON.parse(value) : fallback; }
  catch { return fallback; }
}

function readUsageMeter(value) {
  const parsed = safeJson(value, null);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
      !parsed.byAdapter || typeof parsed.byAdapter !== "object" || Array.isArray(parsed.byAdapter)) {
    return createUsageMeter();
  }
  return normalizeUsageMeterElapsedCoverage(parsed);
}

function validId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(value);
}

function validTenant(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

function normalizeInput(input) {
  return {
    operation: "crawl",
    url: input.url,
    ...(input.maxPages !== undefined ? { maxPages: input.maxPages } : {}),
    ...(input.maxDepth !== undefined ? { maxDepth: input.maxDepth } : {}),
    cacheMode: input.cacheMode || "default",
  };
}

function normalizeMapInput(input) {
  return {
    operation: "map",
    url: input.url,
    ...(input.maxUrls !== undefined ? { maxUrls: input.maxUrls } : {}),
    cacheMode: input.cacheMode || "default",
  };
}

function validMapInput(input) {
  return Boolean(input && typeof input === "object" && !Array.isArray(input) &&
    input.operation === "map" &&
    typeof input.url === "string" && input.url.length > 0 && input.url.length <= 2_048 &&
    (input.maxUrls === undefined || (Number.isSafeInteger(input.maxUrls) && input.maxUrls >= 1)) &&
    (input.cacheMode === undefined || ["default", "bypass"].includes(input.cacheMode)));
}

function parseMapCursor(value) {
  if (value === undefined || value === null || value === "") return 0;
  if (typeof value !== "string" || !/^m1_[0-9]{1,12}$/.test(value)) return null;
  const number = Number(value.slice(3));
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function mapSummary(row) {
  return {
    taskId: row.task_id,
    status: row.status,
    urlCount: Number(row.url_count) || 0,
    queuedSitemaps: Number(row.queued_sitemaps) || 0,
    fetchedSitemaps: Number(row.fetched_sitemaps) || 0,
    failedSitemaps: Number(row.failed_sitemaps) || 0,
    requestsAttempted: Number(row.requests_attempted) || 0,
    responseBytes: Number(row.response_bytes) || 0,
    maxUrls: Number(row.max_urls) || Number.MAX_SAFE_INTEGER,
    warnings: safeJson(row.warnings_json, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at || null,
    expiresAt: row.expires_at,
  };
}

function validInput(input) {
  return Boolean(input && typeof input === "object" && !Array.isArray(input) &&
    input.operation === "crawl" &&
    typeof input.url === "string" && input.url.length > 0 && input.url.length <= 2_048 &&
    (input.maxPages === undefined || (Number.isSafeInteger(input.maxPages) && input.maxPages >= 1)) &&
    (input.maxDepth === undefined || (Number.isSafeInteger(input.maxDepth) && input.maxDepth >= 0)) &&
    (input.cacheMode === undefined || ["default", "bypass"].includes(input.cacheMode)));
}

function parseCursor(value) {
  if (value === undefined || value === null || value === "") return 0;
  if (typeof value !== "string" || !/^c1_[0-9]{1,12}$/.test(value)) return null;
  const number = Number(value.slice(3));
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function toSummary(row) {
  return {
    taskId: row.task_id,
    state: row.status,
    pageCount: Number(row.page_count) || 0,
    queuedCount: Number(row.queued_count) || 0,
    failedCount: Number(row.failed_count) || 0,
    totalBytes: Number(row.total_bytes) || 0,
    requestsAttempted: Number(row.requests_attempted) || 0,
    responseBytes: Number(row.response_bytes) || 0,
    maxPages: Number(row.max_pages) || LIMITS.defaultPages,
    maxDepth: Number(row.max_depth) || 0,
    maxUrls: Number(row.max_urls) || LIMITS.maxUrls,
    warnings: safeJson(row.warnings_json, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at || null,
    expiresAt: row.expires_at,
    pagesAvailable: Number(row.page_count) > 0,
  };
}

/**
 * One SQLite-backed Durable Object per tenant Task. D1 stores the Task record;
 * the frontier and page bodies stay in this object until the 24-hour expiry.
 */
export class CrawlCoordinator {
  constructor(ctx, env) {
    if (!ctx?.storage?.sql || typeof ctx.storage.sql.exec !== "function") {
      throw new TypeError("CrawlCoordinator requires SQLite-backed Durable Object storage.");
    }
    this.ctx = ctx;
    this.env = env || {};
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS crawl_state (
        task_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        input_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('seeding','queued','running','succeeded','partial','failed','cancelled')),
        origin TEXT NOT NULL,
        requested_url TEXT NOT NULL,
        robots_json TEXT NOT NULL,
        max_pages INTEGER NOT NULL,
        max_depth INTEGER NOT NULL,
        max_urls INTEGER NOT NULL,
        url_count INTEGER NOT NULL DEFAULT 1,
        queued_count INTEGER NOT NULL DEFAULT 0,
        max_page_bytes INTEGER NOT NULL,
        max_total_bytes INTEGER NOT NULL,
        page_count INTEGER NOT NULL DEFAULT 0,
        failed_count INTEGER NOT NULL DEFAULT 0,
        total_bytes INTEGER NOT NULL DEFAULT 0,
        requests_attempted INTEGER NOT NULL DEFAULT 0,
        response_bytes INTEGER NOT NULL DEFAULT 0,
        warnings_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT,
        expires_at TEXT NOT NULL,
        seed_attempts INTEGER NOT NULL DEFAULT 0,
        seed_lease_until INTEGER NOT NULL DEFAULT 0,
        usage_meter_json TEXT NOT NULL DEFAULT '{}'
      )
    `);
    const crawlStateColumns = rows(this.sql.exec("PRAGMA table_info(crawl_state)"));
    if (!crawlStateColumns.some(column => column.name === "usage_meter_json")) {
      this.sql.exec("ALTER TABLE crawl_state ADD COLUMN usage_meter_json TEXT NOT NULL DEFAULT '{}'");
    }
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS crawl_urls (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        url TEXT NOT NULL UNIQUE,
        depth INTEGER NOT NULL,
        discovered_from TEXT,
        state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','done','failed')),
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER NOT NULL DEFAULT 0
      )
    `);
    this.sql.exec("CREATE INDEX IF NOT EXISTS idx_crawl_urls_ready ON crawl_urls(state,next_attempt_at,seq)");
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS crawl_pages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        url TEXT NOT NULL UNIQUE,
        status INTEGER NOT NULL,
        content_type TEXT,
        bytes INTEGER NOT NULL,
        cache_status TEXT,
        depth INTEGER NOT NULL,
        discovered_from TEXT,
        retrieved_at TEXT,
        body TEXT NOT NULL,
        response_sha256 TEXT
      )
    `);
    const crawlPageColumns = rows(this.sql.exec("PRAGMA table_info(crawl_pages)"));
    if (!crawlPageColumns.some(column => column.name === "response_sha256")) {
      this.sql.exec("ALTER TABLE crawl_pages ADD COLUMN response_sha256 TEXT");
    }

    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS map_state (
        task_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        input_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('seeding','running','settling','succeeded','partial','failed')),
        requested_url TEXT NOT NULL,
        origin TEXT,
        homepage_json TEXT,
        homepage_metadata_json TEXT,
        robots_json TEXT,
        max_urls INTEGER NOT NULL,
        url_count INTEGER NOT NULL DEFAULT 0,
        queued_sitemaps INTEGER NOT NULL DEFAULT 0,
        fetched_sitemaps INTEGER NOT NULL DEFAULT 0,
        failed_sitemaps INTEGER NOT NULL DEFAULT 0,
        requests_attempted INTEGER NOT NULL DEFAULT 0,
        response_bytes INTEGER NOT NULL DEFAULT 0,
        warnings_json TEXT NOT NULL DEFAULT '[]',
        final_result_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT,
        expires_at TEXT NOT NULL,
        seed_attempts INTEGER NOT NULL DEFAULT 0,
        seed_lease_until INTEGER NOT NULL DEFAULT 0
      )
    `);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS map_sitemaps (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        url TEXT NOT NULL UNIQUE,
        depth INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','done','failed')),
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER NOT NULL DEFAULT 0,
        fetched_status INTEGER,
        fetched_bytes INTEGER NOT NULL DEFAULT 0,
        retrieved_at TEXT
      )
    `);
    this.sql.exec("CREATE INDEX IF NOT EXISTS idx_map_sitemaps_ready ON map_sitemaps(state,next_attempt_at,seq)");
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS map_urls (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        url TEXT NOT NULL UNIQUE,
        discovered_by TEXT NOT NULL CHECK (discovered_by IN ('link','sitemap')),
        source_sitemap TEXT
      )
    `);
  }

  one(statement, ...params) {
    return rows(this.sql.exec(statement, ...params))[0] || null;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (url.pathname === "/start") return this.start(request);
    if (url.pathname === "/status") return this.status(request);
    if (url.pathname === "/pages") return this.pages(request);
    if (url.pathname === "/map/start") return this.startMap(request);
    if (url.pathname === "/map/status") return this.mapStatus(request);
    if (url.pathname === "/map/urls") return this.mapUrls(request);
    return json({ error: "not_found" }, 404);
  }

  async startMap(request) {
    let body;
    try { body = await this.payload(request); }
    catch (error) { return json({ error: error.message }, error.status || 400); }
    if (!validMapInput(body.input)) return json({ error: "invalid_map_input" }, 400);
    const input = normalizeMapInput(body.input);
    const inputJson = JSON.stringify(input);
    const existing = this.one("SELECT * FROM map_state WHERE task_id=? LIMIT 1", body.taskId);
    if (existing) {
      if (existing.tenant_id !== body.tenantId) return json({ error: "task_not_found" }, 404);
      if (existing.input_json !== inputJson) return json({ error: "idempotency_conflict" }, 409);
      if (!TERMINAL.has(existing.status)) {
        const leaseUntil = Number(existing.seed_lease_until) || 0;
        await this.ctx.storage.setAlarm(
          existing.status === "seeding" && leaseUntil > Date.now()
            ? leaseUntil
            : Date.now() + LIMITS.alarmDelayMs,
        );
      }
      return json({ accepted: true, replayed: true, status: this.mapStatusFor(body.taskId, body.tenantId) }, 202);
    }

    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + 24 * 60 * 60 * 1000).toISOString();
    const maxUrls = input.maxUrls ?? Number.MAX_SAFE_INTEGER;
    this.sql.exec(
      "INSERT INTO map_state(task_id,tenant_id,input_json,status,requested_url,max_urls,url_count,queued_sitemaps,fetched_sitemaps,failed_sitemaps,requests_attempted,response_bytes,warnings_json,created_at,updated_at,expires_at) " +
      "VALUES(?,?,?,'seeding',?,?,0,0,0,0,0,0,'[]',?,?,?)",
      body.taskId, body.tenantId, inputJson, input.url, maxUrls, createdAt, createdAt, expiresAt,
    );
    await this.ctx.storage.setAlarm(now + LIMITS.alarmDelayMs);
    return json({ accepted: true, replayed: false, status: this.mapStatusFor(body.taskId, body.tenantId) }, 202);
  }

  mapStatusFor(taskId, tenantId) {
    const row = this.one(
      "SELECT * FROM map_state WHERE task_id=? AND tenant_id=? LIMIT 1",
      taskId, tenantId,
    );
    return row ? mapSummary(row) : null;
  }

  async mapStatus(request) {
    let body;
    try { body = await this.payload(request); }
    catch (error) { return json({ error: error.message }, error.status || 400); }
    const value = this.mapStatusFor(body.taskId, body.tenantId);
    return value ? json(value) : json({ error: "task_not_found" }, 404);
  }

  async mapUrls(request) {
    let body;
    try { body = await this.payload(request); }
    catch (error) { return json({ error: error.message }, error.status || 400); }
    const cursor = parseMapCursor(body.cursor);
    const limit = body.limit === undefined ? 10 : body.limit;
    if (cursor === null || !Number.isInteger(limit) || limit < 1 || limit > 10) {
      return json({ error: "invalid_url_cursor_or_limit" }, 400);
    }
    const state = this.one(
      "SELECT task_id,url_count,status FROM map_state WHERE task_id=? AND tenant_id=? LIMIT 1",
      body.taskId, body.tenantId,
    );
    if (!state) return json({ error: "task_not_found" }, 404);
    const candidates = rows(this.sql.exec(
      "SELECT seq,url,discovered_by AS discoveredBy,source_sitemap AS sourceSitemap " +
      "FROM map_urls WHERE seq>? ORDER BY seq LIMIT ?",
      cursor, limit + 1,
    ));
    const hasMore = candidates.length > limit;
    const items = candidates.slice(0, limit);
    const last = items.length ? Number(items[items.length - 1].seq) : cursor;
    return json({
      taskId: body.taskId,
      operation: "map",
      items: items.map(item => ({
        url: item.url,
        discoveredBy: item.discoveredBy,
        ...(item.sourceSitemap ? { sourceSitemap: item.sourceSitemap } : {}),
      })),
      page: {
        limit,
        nextCursor: hasMore && items.length ? "m1_" + last : null,
        hasMore,
      },
      status: state.status,
      totalUrls: Number(state.url_count) || 0,
    });
  }

  async payload(request) {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 32_768) {
      throw Object.assign(new Error("request_too_large"), { status: 413 });
    }
    let body;
    try { body = JSON.parse(raw); }
    catch { throw Object.assign(new Error("invalid_json"), { status: 400 }); }
    if (!validId(body?.taskId) || !validTenant(body?.tenantId)) {
      throw Object.assign(new Error("invalid_task_identity"), { status: 400 });
    }
    return body;
  }

  async start(request) {
    let body;
    try { body = await this.payload(request); }
    catch (error) { return json({ error: error.message }, error.status || 400); }
    if (!validInput(body.input)) return json({ error: "invalid_crawl_input" }, 400);

    const input = normalizeInput(body.input);
    const inputJson = JSON.stringify(input);
    const existing = this.one("SELECT * FROM crawl_state WHERE task_id=? LIMIT 1", body.taskId);
    if (existing) {
      if (existing.tenant_id !== body.tenantId) return json({ error: "task_not_found" }, 404);
      if (existing.input_json !== inputJson) return json({ error: "idempotency_conflict" }, 409);
      if (!TERMINAL.has(existing.status)) {
        const leaseUntil = Number(existing.seed_lease_until) || 0;
        await this.ctx.storage.setAlarm(
          existing.status === "seeding" && leaseUntil > Date.now()
            ? leaseUntil
            : Date.now() + LIMITS.alarmDelayMs,
        );
      }
      return json({
        accepted: true,
        replayed: true,
        status: this.statusFor(body.taskId, body.tenantId),
      }, 202);
    }

    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + LIMITS.retentionMs).toISOString();
    const maxPages = input.maxPages ?? Number.MAX_SAFE_INTEGER;
    const maxDepth = input.maxDepth ?? Number.MAX_SAFE_INTEGER;
    const maxUrls = Number.MAX_SAFE_INTEGER;
    this.sql.exec(
      "INSERT INTO crawl_state (task_id,tenant_id,input_json,status,origin,requested_url,robots_json,max_pages,max_depth,max_urls,url_count,queued_count,max_page_bytes,max_total_bytes,page_count,failed_count,total_bytes,requests_attempted,response_bytes,warnings_json,created_at,updated_at,completed_at,expires_at,seed_attempts,seed_lease_until) " +
      "VALUES (?1,?2,?3,'seeding',?4,?5,'{}',?6,?7,?8,1,0,?9,?10,0,0,0,0,0,'[]',?11,?11,NULL,?12,0,0)",
      body.taskId,
      body.tenantId,
      inputJson,
      input.url,
      input.url,
      maxPages,
      maxDepth,
      maxUrls,
      LIMITS.maxPageBytes,
      LIMITS.maxTotalBytes,
      createdAt,
      expiresAt,
    );
    await this.ctx.storage.setAlarm(now + LIMITS.alarmDelayMs);
    return json({
      accepted: true,
      replayed: false,
      status: this.statusFor(body.taskId, body.tenantId),
    }, 202);
  }

  async initializeSeed(state) {
    const now = Date.now();
    const leaseUntil = now + 60_000;
    const claimed = this.one(
      "UPDATE crawl_state SET seed_attempts=seed_attempts+1,seed_lease_until=?,updated_at=? WHERE task_id=? AND status='seeding' AND seed_lease_until<=? RETURNING seed_attempts",
      leaseUntil,
      new Date(now).toISOString(),
      state.task_id,
      now,
    );
    if (!claimed) {
      const current = this.one("SELECT seed_lease_until FROM crawl_state WHERE task_id=? LIMIT 1", state.task_id);
      await this.ctx.storage.setAlarm(Math.max(Date.now() + LIMITS.alarmDelayMs, Number(current?.seed_lease_until) || Date.now()));
      return;
    }

    // Persist a recovery alarm before the outbound seed requests begin.
    await this.ctx.storage.setAlarm(leaseUntil);
    const usage = {
      requests: Number(state.requests_attempted) || 0,
      bytes: Number(state.response_bytes) || 0,
    };
    const usageMeter = readUsageMeter(state.usage_meter_json);
    const observe = receipt => {
      usage.requests += 1;
      if (Number.isSafeInteger(receipt?.responseBodyBytesRead) && receipt.responseBodyBytesRead >= 0) {
        usage.bytes += receipt.responseBodyBytesRead;
      }
      recordUsageReceipt(usageMeter, receipt, "web.crawl.v1");
      const snapshot = snapshotUsageMeter(usageMeter);
      usage.requests = Math.max(usage.requests, snapshot.requestsAttempted);
      usage.bytes = Math.max(usage.bytes, snapshot.responseBytes);
      this.sql.exec(
        "UPDATE crawl_state SET usage_meter_json=? WHERE task_id=? AND status='seeding' AND seed_lease_until=?",
        JSON.stringify(usageMeter),
        state.task_id,
        leaseUntil,
      );
    };

    try {
      const seed = await createCrawlCoordinatorSeed(safeJson(state.input_json, {}), {
        onUsageReceipt: observe,
        ...(typeof this.env.CRAWL_FETCH_RESOURCE === "function"
          ? { fetchResource: this.env.CRAWL_FETCH_RESOURCE }
          : {}),
      });
      const current = this.one(
        "SELECT status,seed_lease_until FROM crawl_state WHERE task_id=? LIMIT 1",
        state.task_id,
      );
      if (!current || current.status !== "seeding" || Number(current.seed_lease_until) !== leaseUntil) return;

      const updatedAt = new Date().toISOString();
      const warnings = [...(seed.warnings || [])];
      this.ctx.storage.transactionSync(() => {
        if (seed.initialPage) {
          const page = seed.initialPage;
          this.sql.exec(
            "INSERT INTO crawl_pages (url,status,content_type,bytes,cache_status,depth,discovered_from,retrieved_at,body,response_sha256) VALUES (?,?,?,?,?,0,NULL,?,?,?) ON CONFLICT(url) DO NOTHING",
            page.url,
            page.status,
            page.contentType || null,
            page.bytes || 0,
            page.cacheStatus || null,
            page.retrievedAt || updatedAt,
            page.body || "",
            page.responseSha256 || null,
          );
        }
        this.sql.exec(
          "INSERT INTO crawl_urls (url,depth,state) VALUES (?,0,'done') ON CONFLICT(url) DO NOTHING",
          seed.homepageUrl,
        );
        for (const item of seed.queue) {
          this.sql.exec(
            "INSERT INTO crawl_urls (url,depth,discovered_from) VALUES (?,?,?) ON CONFLICT(url) DO NOTHING",
            item.url,
            item.depth,
            item.discoveredFrom || null,
          );
        }
        this.sql.exec(
          "UPDATE crawl_state SET status='queued',origin=?,robots_json=?,max_pages=?,max_depth=?,max_urls=?,url_count=?,queued_count=?,max_page_bytes=?,max_total_bytes=?,page_count=?,total_bytes=?,requests_attempted=?,response_bytes=?,warnings_json=?,updated_at=?,seed_lease_until=0 WHERE task_id=? AND status='seeding' AND seed_lease_until=?",
          seed.origin,
          JSON.stringify(seed.robots || {}),
          seed.maxPages,
          seed.maxDepth,
          seed.maxUrls,
          seed.queue.length + 1,
          seed.queue.length,
          Math.min(seed.maxPageBytes, LIMITS.maxPageBytes),
          Math.min(seed.maxTotalBytes, LIMITS.maxTotalBytes),
          seed.initialPage ? 1 : 0,
          seed.initialPage?.bytes || 0,
          usage.requests,
          usage.bytes,
          JSON.stringify(warnings),
          updatedAt,
          state.task_id,
          leaseUntil,
        );
      });
      await this.ctx.storage.setAlarm(Date.now() + LIMITS.alarmDelayMs);
    } catch {
      const attempts = Number(claimed.seed_attempts) || 1;
      const warning = "Crawl initialization failed during bounded seed retrieval (attempt " + attempts + ").";
      const warnings = safeJson(state.warnings_json, []);
      if (!warnings.includes(warning) && warnings.length < 100) warnings.push(warning);
      const terminal = attempts >= LIMITS.maxAttempts;
      const retryAt = Date.now() + Math.max(LIMITS.alarmDelayMs, attempts * 5_000);
      this.sql.exec(
        "UPDATE crawl_state SET status=?,requests_attempted=?,response_bytes=?,warnings_json=?,updated_at=?,completed_at=?,seed_lease_until=? WHERE task_id=? AND status='seeding' AND seed_lease_until=?",
        terminal ? "failed" : "seeding",
        usage.requests,
        usage.bytes,
        JSON.stringify(warnings),
        new Date().toISOString(),
        terminal ? new Date().toISOString() : null,
        terminal ? 0 : retryAt,
        state.task_id,
        leaseUntil,
      );
      if (terminal) {
        const failed = this.one("SELECT * FROM crawl_state WHERE task_id=? LIMIT 1", state.task_id);
        if (failed) await this.persistTerminalWithRetry(state.task_id, failed);
        else await this.ctx.storage.setAlarm(Date.parse(state.expires_at));
      } else {
        await this.ctx.storage.setAlarm(retryAt);
      }
    }
  }

  statusFor(taskId, tenantId) {
    const row = this.one(
      "SELECT * FROM crawl_state WHERE task_id=? AND tenant_id=? LIMIT 1",
      taskId,
      tenantId,
    );
    return row ? toSummary(row) : null;
  }

  async status(request) {
    let body;
    try { body = await this.payload(request); }
    catch (error) { return json({ error: error.message }, error.status || 400); }
    const value = this.statusFor(body.taskId, body.tenantId);
    return value ? json(value) : json({ error: "task_not_found" }, 404);
  }

  async pages(request) {
    let body;
    try { body = await this.payload(request); }
    catch (error) { return json({ error: error.message }, error.status || 400); }
    const cursor = parseCursor(body.cursor);
    const limit = body.limit === undefined ? 10 : body.limit;
    if (cursor === null || !Number.isInteger(limit) || limit < 1 || limit > LIMITS.maxPageRead) {
      return json({ error: "invalid_page_cursor_or_limit" }, 400);
    }
    if (!this.one(
      "SELECT task_id FROM crawl_state WHERE task_id=? AND tenant_id=? LIMIT 1",
      body.taskId,
      body.tenantId,
    )) return json({ error: "task_not_found" }, 404);

    const found = rows(this.sql.exec(
      "SELECT seq,url,status,content_type AS contentType,bytes,cache_status AS cacheStatus,depth,discovered_from AS discoveredFrom,retrieved_at AS retrievedAt,body,response_sha256 AS responseSha256 FROM crawl_pages WHERE seq>? ORDER BY seq LIMIT ?",
      cursor,
      limit + 1,
    ));
    const hasMore = found.length > limit;
    const selected = found.slice(0, limit);
    const lastSeq = selected.length ? Number(selected[selected.length - 1].seq) : cursor;
    const pages = await Promise.all(selected.map(async page => {
      const pageMetadata = /^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(String(page.contentType || ""))
        ? await extractHtmlPageMetadata(page.body, page.url)
        : null;
      return {
        ...page,
        seq: Number(page.seq),
        bytes: Number(page.bytes),
        depth: Number(page.depth),
        ...(pageMetadata ? { title: pageMetadata.title, pageMetadata } : {}),
        contentBoundary: UNTRUSTED_CONTENT,
        contentFragmentId: "crawl-page-" + Number(page.seq),
      };
    }));
    const perPageInspectionBudget = Math.min(
      CONTENT_INSPECTION_LIMITS.maxCharacters,
      Math.floor(CONTENT_INSPECTION_LIMITS.maxTotalCharacters / Math.max(1, pages.length)),
    );
    const fragments = pages.map((page, index) => createUntrustedFragment({
      id: page.contentFragmentId,
      valuePath: "$.pages[" + index + "].body",
      value: typeof page.body === "string" ? page.body : "",
      sourceId: page.contentFragmentId,
      sourceUrl: page.url,
      retrievedAt: page.retrievedAt || null,
      mediaType: page.contentType || null,
      provenanceStatus: "page_record",
      provenance: {
        httpStatus: page.status,
        responseBytes: page.bytes,
        responseSha256: page.responseSha256,
        extractionMethod: "crawl_page_body",
      },
      inspectionMaxCharacters: perPageInspectionBudget,
    }));
    const inspectedCharacters = fragments.reduce(
      (total, fragment) => total + fragment.inspection.inspectedCharacters,
      0,
    );
    const inspectionTruncated = fragments.some(
      (fragment) => fragment.inspection.status === "truncated",
    );
    return json({
      taskId: body.taskId,
      contentBoundary: UNTRUSTED_CONTENT,
      untrustedContent: {
        schemaVersion: 1,
        contentBoundary: UNTRUSTED_CONTENT,
        coverage: {
          status: inspectionTruncated ? "truncated" : "complete",
          candidateFragments: fragments.length,
          includedFragments: fragments.length,
          omittedFragments: 0,
          inspectedCharacters,
          maxFragments: CONTENT_INSPECTION_LIMITS.maxFragments,
          maxTotalCharacters: CONTENT_INSPECTION_LIMITS.maxTotalCharacters,
        },
        fragments,
      },
      pages,
      nextCursor: hasMore ? "c1_" + lastSeq : null,
      hasMore,
    });
  }

  async alarm() {
    const state = this.one("SELECT * FROM crawl_state LIMIT 1");
    if (!state) return;

    if (Date.parse(state.expires_at) <= Date.now()) {
      // Do not discard a terminal result while D1 still needs reconciliation.
      // Keep the DO state and retry until the task is persisted or no longer running.
      if (TERMINAL.has(state.status)) {
        const reconciled = await this.persistTerminalWithRetry(state.task_id, state, {
          scheduleExpiry: false,
        });
        if (!reconciled) return;
      }
      this.ctx.storage.transactionSync(() => {
        this.sql.exec("DELETE FROM crawl_pages");
        this.sql.exec("DELETE FROM crawl_urls");
        this.sql.exec("DELETE FROM crawl_state");
      });
      return;
    }

    if (state.status === "seeding") {
      await this.initializeSeed(state);
      return;
    }

    if (TERMINAL.has(state.status)) {
      await this.persistTerminalWithRetry(state.task_id, state);
      return;
    }

    const warnings = safeJson(state.warnings_json, []);
    let pageCount = Number(state.page_count) || 0;
    let queuedCount = Number(state.queued_count) || 0;
    let urlCount = Number(state.url_count) || 0;
    let totalBytes = Number(state.total_bytes) || 0;
    let requestsAttempted = Number(state.requests_attempted) || 0;
    let responseBytes = Number(state.response_bytes) || 0;
    let failedCount = Number(state.failed_count) || 0;
    const usageMeter = readUsageMeter(state.usage_meter_json);

    const session = {
      origin: state.origin,
      requestedUrl: state.requested_url,
      robots: safeJson(state.robots_json, {}),
      maxDepth: Number(state.max_depth),
      maxPageBytes: Number(state.max_page_bytes),
      maxTotalBytes: Number(state.max_total_bytes),
      totalBytes,
      cacheMode: safeJson(state.input_json, {}).cacheMode || "default",
    };
    // Storage-aware backpressure replaces a per-task aggregate-byte/frontier
    // quota. Stop before another batch when this SQLite DO approaches the
    // documented 1 GiB Workers Free per-object ceiling, preserving headroom
    // for terminal receipts, alarms, indexes and cleanup.
    const storage = this.one("PRAGMA page_count") || {};
    const pageSize = Number(this.one("PRAGMA page_size")?.page_size) || 4096;
    const storageBytes = (Number(storage.page_count) || 0) * pageSize;
    const maxSqliteBytes = 1_000_000_000;
    const storageHeadroomBytes = 67_108_864;
    if (storageBytes >= maxSqliteBytes - storageHeadroomBytes) {
      const warning = "Crawl paused because its Durable Object is approaching the Cloudflare Free SQLite storage ceiling; persisted pages remain available.";
      if (!warnings.includes(warning) && warnings.length < 100) warnings.push(warning);
      const updatedAt = new Date().toISOString();
      this.sql.exec(
        "UPDATE crawl_state SET status='partial',warnings_json=?,updated_at=?,completed_at=? WHERE task_id=?",
        JSON.stringify(warnings), updatedAt, updatedAt, state.task_id,
      );
      const finalRow = this.one("SELECT * FROM crawl_state WHERE task_id=? LIMIT 1", state.task_id);
      await this.persistTerminalWithRetry(state.task_id, finalRow);
      return;
    }

    const batch = rows(this.sql.exec(
      "SELECT seq,url,depth,discovered_from AS discoveredFrom,attempts FROM crawl_urls WHERE state='queued' AND next_attempt_at<=? ORDER BY seq LIMIT ?",
      Date.now(),
      LIMITS.batchSize,
    ));

    // EF Credits are reserved in small durable batches, not against a fixed
    // task-wide page maximum. The reservation ledger is the restart-safe
    // source of truth; never begin a batch that is not fully reserved.
    if (batch.length > 0 && this.env.EF_CREDITS_BILLING_ENABLED === "true") {
      if (!this.env.EXPORTFLOW_AUTH_DB) {
        // Billing-enabled Tasks must never make outbound requests without a
        // durable reservation ledger. Missing D1 is a retryable service fault.
        await this.ctx.storage.setAlarm(Date.now() + 10_000);
        return;
      }
      const reservationBudget = await getCrawlCreditReservationBudget({
        db: this.env.EXPORTFLOW_AUTH_DB,
        tenantId: state.tenant_id,
        taskId: state.task_id,
      });
      const reservedRemaining = Math.max(0, reservationBudget.reservedUnits - pageCount);
      const requestedRemaining = Math.max(0, Number(state.max_pages) - pageCount);
      const batchUnits = Math.min(batch.length, requestedRemaining);
      const additionalUnits = Math.max(0, batchUnits - reservedRemaining);
      if (additionalUnits > 0) {
        try {
          await reserveCrawlCreditBatch({
            env: this.env,
            db: this.env.EXPORTFLOW_AUTH_DB,
            tenantId: state.tenant_id,
            taskId: state.task_id,
            sequence: reservationBudget.reservationCount,
            units: additionalUnits,
            expiresAt: state.expires_at,
            now: () => new Date().toISOString(),
          });
        } catch (error) {
          const code = typeof error?.code === "string" ? error.code : error?.message;
          if (code === "CREDIT_INSUFFICIENT_BALANCE_OR_ACCOUNT_UNAVAILABLE") {
            const warning = "Crawl paused: available EF Credits cannot reserve the next page batch. Successful pages remain available and only verified pages will be charged.";
            if (!warnings.includes(warning) && warnings.length < 100) warnings.push(warning);
            const updatedAt = new Date().toISOString();
            this.sql.exec(
              "UPDATE crawl_state SET status='partial',warnings_json=?,updated_at=?,completed_at=? WHERE task_id=?",
              JSON.stringify(warnings), updatedAt, updatedAt, state.task_id,
            );
            const finalRow = this.one("SELECT * FROM crawl_state WHERE task_id=? LIMIT 1", state.task_id);
            await this.persistTerminalWithRetry(state.task_id, finalRow);
            return;
          }
          // D1/billing infrastructure errors are transient: keep the frontier,
          // schedule a retry and do not fetch a source without its EF hold.
          await this.ctx.storage.setAlarm(Date.now() + 10_000);
          return;
        }
      }
    }

    for (const item of batch) {
      if (pageCount >= Number(state.max_pages)) break;
      try {
        const result = await fetchCrawlCoordinatorPage(item, { ...session, totalBytes }, {
          ...(typeof this.env.CRAWL_FETCH_RESOURCE === "function"
            ? { fetchResource: this.env.CRAWL_FETCH_RESOURCE }
            : {}),
          onUsageReceipt: receipt => {
            requestsAttempted += 1;
            if (Number.isSafeInteger(receipt?.responseBodyBytesRead) && receipt.responseBodyBytesRead >= 0) {
              responseBytes += receipt.responseBodyBytesRead;
            }
            recordUsageReceipt(usageMeter, receipt, "web.crawl.v1");
            this.sql.exec(
              "UPDATE crawl_state SET usage_meter_json=?,requests_attempted=?,response_bytes=?,updated_at=? WHERE task_id=?",
              JSON.stringify(usageMeter),
              requestsAttempted,
              responseBytes,
              new Date().toISOString(),
              state.task_id,
            );
          },
        });

        if (result.retryable) {
          const attempts = Number(item.attempts) + 1;
          if (attempts >= LIMITS.maxAttempts) {
            failedCount += 1;
            queuedCount = Math.max(0, queuedCount - 1);
            if (warnings.length < 100) warnings.push("A page returned a transient HTTP error after bounded retries.");
            this.ctx.storage.transactionSync(() => {
              this.sql.exec("UPDATE crawl_urls SET state='failed',attempts=? WHERE seq=?", attempts, item.seq);
              this.sql.exec(
                "UPDATE crawl_state SET failed_count=?,queued_count=?,requests_attempted=?,response_bytes=?,warnings_json=?,updated_at=? WHERE task_id=?",
                failedCount, queuedCount, requestsAttempted, responseBytes,
                JSON.stringify(warnings), new Date().toISOString(), state.task_id,
              );
            });
          } else {
            this.sql.exec(
              "UPDATE crawl_urls SET attempts=?,next_attempt_at=? WHERE seq=?",
              attempts, Date.now() + attempts * 5_000, item.seq,
            );
            this.sql.exec(
              "UPDATE crawl_state SET requests_attempted=?,response_bytes=?,updated_at=? WHERE task_id=?",
              requestsAttempted, responseBytes, new Date().toISOString(), state.task_id,
            );
          }
          continue;
        }

        const nextWarnings = [...warnings];
        for (const warning of result.warnings || []) {
          if (!nextWarnings.includes(warning) && nextWarnings.length < 100) nextWarnings.push(warning);
        }
        if (!result.page) {
          if ((result.warnings || []).length > 0) failedCount += 1;
          queuedCount = Math.max(0, queuedCount - 1);
          warnings.splice(0, warnings.length, ...nextWarnings);
          this.ctx.storage.transactionSync(() => {
            this.sql.exec(
              "UPDATE crawl_urls SET state='done',attempts=attempts+1 WHERE seq=?",
              item.seq,
            );
            this.sql.exec(
              "UPDATE crawl_state SET failed_count=?,queued_count=?,requests_attempted=?,response_bytes=?,warnings_json=?,updated_at=? WHERE task_id=?",
              failedCount, queuedCount, requestsAttempted, responseBytes,
              JSON.stringify(warnings), new Date().toISOString(), state.task_id,
            );
          });
          continue;
        }

        const page = result.page;
        const remaining = Number(state.max_total_bytes) - totalBytes;
        if (page.bytes > remaining) {
          queuedCount = Math.max(0, queuedCount - 1);
          totalBytes = Number(state.max_total_bytes);
          if (warnings.length < 100) warnings.push("Crawl stopped at the total response byte limit.");
          this.ctx.storage.transactionSync(() => {
            this.sql.exec("UPDATE crawl_urls SET state='done' WHERE seq=?", item.seq);
            this.sql.exec(
              "UPDATE crawl_state SET queued_count=?,total_bytes=?,requests_attempted=?,response_bytes=?,warnings_json=?,updated_at=? WHERE task_id=?",
              queuedCount, totalBytes, requestsAttempted, responseBytes,
              JSON.stringify(warnings), new Date().toISOString(), state.task_id,
            );
          });
          break;
        }

        const links = result.links || [];
        let nextUrlCount = urlCount;
        let nextQueuedCount = Math.max(0, queuedCount - 1);
        let frontierTruncated = result.linksTruncated === true;
        let insertedPage = false;
        this.ctx.storage.transactionSync(() => {
          insertedPage = Boolean(this.one(
            "INSERT INTO crawl_pages (url,status,content_type,bytes,cache_status,depth,discovered_from,retrieved_at,body,response_sha256) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(url) DO NOTHING RETURNING seq",
            page.url,
            page.status,
            page.contentType || null,
            page.bytes || 0,
            page.cacheStatus || null,
            page.depth,
            page.discoveredFrom || null,
            page.retrievedAt || new Date().toISOString(),
            page.body || "",
            page.responseSha256 || null,
          ));
          this.sql.exec("UPDATE crawl_urls SET state='done',attempts=attempts+1 WHERE seq=?", item.seq);
          if (insertedPage) {
            for (const discovered of links) {
              const insertedUrl = this.one(
                "INSERT INTO crawl_urls (url,depth,discovered_from) VALUES (?,?,?) ON CONFLICT(url) DO NOTHING RETURNING seq",
                discovered,
                page.depth + 1,
                page.url,
              );
              if (insertedUrl) {
                nextUrlCount += 1;
                nextQueuedCount += 1;
              }
            }
          }
          if (frontierTruncated && !nextWarnings.includes("Crawl URL frontier reached its configured bound.")) {
            nextWarnings.push("Crawl URL frontier reached its configured bound.");
          }
          if (insertedPage) pageCount += 1;
          totalBytes += insertedPage ? (page.bytes || 0) : 0;
          urlCount = nextUrlCount;
          queuedCount = nextQueuedCount;
          warnings.splice(0, warnings.length, ...nextWarnings);
          this.sql.exec(
            "UPDATE crawl_state SET page_count=?,url_count=?,queued_count=?,total_bytes=?,requests_attempted=?,response_bytes=?,warnings_json=?,updated_at=? WHERE task_id=?",
            pageCount, urlCount, queuedCount, totalBytes, requestsAttempted, responseBytes,
            JSON.stringify(warnings), new Date().toISOString(), state.task_id,
          );
        });
      } catch (error) {
        const retryable = ["UPSTREAM_TIMEOUT", "UPSTREAM_FETCH_FAILED"].includes(error?.code);
        const attempts = retryable
          ? Number(item.attempts) + 1
          : LIMITS.maxAttempts;
        if (!retryable || attempts >= LIMITS.maxAttempts) {
          failedCount += 1;
          queuedCount = Math.max(0, queuedCount - 1);
          const warning = error?.code === "RESPONSE_TOO_LARGE"
            ? "A discovered page exceeded the configured response-size limit and was skipped."
            : error?.code === "UNSUPPORTED_CONTENT_TYPE"
              ? "A discovered page used an unsupported content type and was skipped."
              : retryable
                ? "A discovered page failed after bounded retries."
                : "A discovered page failed with a non-retryable response and was skipped.";
          if (warnings.length < 100 && !warnings.includes(warning)) warnings.push(warning);
          this.ctx.storage.transactionSync(() => {
            this.sql.exec("UPDATE crawl_urls SET state='failed',attempts=? WHERE seq=?", attempts, item.seq);
            this.sql.exec(
              "UPDATE crawl_state SET failed_count=?,queued_count=?,requests_attempted=?,response_bytes=?,warnings_json=?,updated_at=? WHERE task_id=?",
              failedCount, queuedCount, requestsAttempted, responseBytes,
              JSON.stringify(warnings), new Date().toISOString(), state.task_id,
            );
          });
        } else {
          this.sql.exec(
            "UPDATE crawl_urls SET attempts=?,next_attempt_at=? WHERE seq=?",
            attempts, Date.now() + attempts * 5_000, item.seq,
          );
          this.sql.exec(
            "UPDATE crawl_state SET requests_attempted=?,response_bytes=?,updated_at=? WHERE task_id=?",
            requestsAttempted, responseBytes, new Date().toISOString(), state.task_id,
          );
        }
      }
    }

    const dueCount = Number(this.one(
      "SELECT COUNT(*) AS count FROM crawl_urls WHERE state='queued' AND next_attempt_at<=?",
      Date.now(),
    )?.count) || 0;
    const terminal = queuedCount === 0 || pageCount >= Number(state.max_pages);
    const frontierTruncated = warnings.some(warning => /frontier|total response byte limit/i.test(warning));
    const seedIncomplete = warnings.some(warning => /^Starting page returned HTTP /i.test(warning));
    // Remaining URLs are intentionally out of scope once the requested
    // page/byte ceiling is reached; only actual failures or truncation degrade
    // a bounded completion to partial.
    const finalState = terminal
      ? determineCrawlTerminalState({
          pageCount, maxPages: Number(state.max_pages),
          totalBytes, maxTotalBytes: Number(state.max_total_bytes),
          queuedCount, failedCount, frontierTruncated, seedIncomplete,
        })
      : "running";
    const updatedAt = new Date().toISOString();
    this.sql.exec(
      "UPDATE crawl_state SET status=?,page_count=?,queued_count=?,url_count=?,failed_count=?,total_bytes=?,requests_attempted=?,response_bytes=?,warnings_json=?,updated_at=?,completed_at=? WHERE task_id=?",
      finalState, pageCount, queuedCount, urlCount, failedCount, totalBytes,
      requestsAttempted, responseBytes, JSON.stringify(warnings), updatedAt,
      terminal ? updatedAt : null, state.task_id,
    );
    const finalRow = this.one("SELECT * FROM crawl_state WHERE task_id=? LIMIT 1", state.task_id);
    if (terminal) {
      await this.persistTerminalWithRetry(state.task_id, finalRow);
    } else {
      const nextAttempt = this.one(
        "SELECT MIN(next_attempt_at) AS at FROM crawl_urls WHERE state='queued'",
      )?.at;
      const wait = dueCount > 0
        ? LIMITS.alarmDelayMs
        : Math.max(LIMITS.alarmDelayMs, (Number(nextAttempt) || Date.now()) - Date.now());
      await this.ctx.storage.setAlarm(Date.now() + wait);
    }
  }

  async persistTerminalWithRetry(taskId, state, { scheduleExpiry = true } = {}) {
    try {
      await this.persistTerminal(taskId, state);
      if (scheduleExpiry) await this.ctx.storage.setAlarm(Date.parse(state.expires_at));
      return true;
    } catch {
      // D1 may be temporarily unavailable after the DO has already completed.
      // Keep the terminal state in SQLite and retry with bounded exponential backoff.
      const completedAt = Date.parse(state.completed_at || state.updated_at);
      const elapsed = Number.isFinite(completedAt) ? Math.max(0, Date.now() - completedAt) : 0;
      const exponent = Math.min(4, Math.floor(elapsed / 5_000));
      const retryDelayMs = Math.min(60_000, 5_000 * (2 ** exponent));
      await this.ctx.storage.setAlarm(Date.now() + retryDelayMs);
      return false;
    }
  }

  async persistPageOutputReceipts(taskId, state, db) {
    const pages = rows(this.sql.exec(
      "SELECT seq,status,bytes,retrieved_at,response_sha256 FROM crawl_pages ORDER BY seq",
    ));
    const receipts = [];
    const statements = [];
    for (const page of pages) {
      const status = Number(page.status);
      const responseBytes = Number(page.bytes);
      const digest = page.response_sha256;
      if (!Number.isInteger(status) || status < 200 || status >= 300 ||
          !Number.isSafeInteger(responseBytes) || responseBytes < 0 ||
          typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) continue;
      const receiptId = taskId + ":crawl:page:" + Number(page.seq);
      const createdAt = page.retrieved_at || state.completed_at || state.updated_at;
      receipts.push({
        receiptId,
        digest,
        status,
        responseBytes,
        createdAt,
      });
      statements.push(db.prepare(
        "INSERT OR IGNORE INTO task_output_receipts " +
        "(receipt_id,tenant_id,task_id,operation,unit_code,successful_units,source_digest,source_status,response_bytes,billing_status,created_at) " +
        "VALUES (?1,?2,?3,'crawl','successful_crawl_page',1,?4,?5,?6,'candidate_not_billable',?7)",
      ).bind(
        receiptId,
        state.tenant_id,
        taskId,
        digest,
        status,
        responseBytes,
        createdAt,
      ));
    }
    // D1 batches are chunked so large Crawls stay below per-batch statement
    // and binding limits. A failed later chunk is safe: earlier chunks replay
    // through the same immutable receipt IDs on the next Durable Object alarm.
    const batchSize = 100;
    for (let offset = 0; offset < statements.length; offset += batchSize) {
      const receiptChunk = receipts.slice(offset, offset + batchSize);
      await db.batch(statements.slice(offset, offset + batchSize));
      // Keep readback within D1's 100-bound-parameter limit: tenant plus
      // the receipt ID list are passed as two parameters via json_each().
      const stored = await db.prepare(
        "SELECT receipt_id,task_id,operation,unit_code,successful_units,source_digest,source_status,response_bytes,billing_status,created_at " +
        "FROM task_output_receipts WHERE tenant_id=?1 " +
        "AND receipt_id IN (SELECT value FROM json_each(?2))",
      ).bind(state.tenant_id, JSON.stringify(receiptChunk.map(receipt => receipt.receiptId))).all();
      const byId = new Map((stored?.results || []).map(row => [row.receipt_id, row]));
      for (const receipt of receiptChunk) {
        const persisted = byId.get(receipt.receiptId);
        if (!persisted || persisted.task_id !== taskId || persisted.operation !== "crawl" ||
            persisted.unit_code !== "successful_crawl_page" || Number(persisted.successful_units) !== 1 ||
            persisted.source_digest !== receipt.digest || Number(persisted.source_status) !== receipt.status ||
            Number(persisted.response_bytes) !== receipt.responseBytes ||
            persisted.billing_status !== "candidate_not_billable" ||
            persisted.created_at !== receipt.createdAt) {
          throw new Error("CRAWL_OUTPUT_RECEIPT_RECONCILIATION_CONFLICT");
        }
      }
    }
    return receipts;
  }

  async persistTerminal(taskId, state) {
    const db = this.env?.EXPORTFLOW_AUTH_DB;
    if (!db || typeof db.prepare !== "function") {
      throw new Error("Crawl terminal Task storage is unavailable.");
    }
    const task = await db.prepare(
      "SELECT created_at,started_at,expires_at,state,usage_json FROM tasks WHERE tenant_id=?1 AND task_id=?2 LIMIT 1",
    ).bind(state.tenant_id, taskId).first();
    if (!task) return;
    if (task.state !== "running") {
      if (task.state === state.status) {
        await settleTaskCredits({
          env: this.env, db, tenantId: state.tenant_id, taskId, now: () => state.completed_at || new Date().toISOString(),
        });
      }
      return;
    }

    const completedAt = state.completed_at || new Date().toISOString();
    const sourceReceipts = await this.persistPageOutputReceipts(taskId, {
      ...state,
      completed_at: completedAt,
    }, db);
    const sourceReceiptIds = sourceReceipts.map(receipt => receipt.receiptId);
    const receiptSetSha256 = sourceReceipts.length > 0
      ? await createTaskReceiptSetDigest(sourceReceipts)
      : null;
    const started = Date.parse(task.started_at || task.created_at);
    const ended = Date.parse(completedAt);
    const stateValue = state.status;
    const receipts = snapshotUsageMeter(readUsageMeter(state.usage_meter_json));
    const usage = {
      schemaVersion: 2,
      durationMs: Number.isFinite(started) && Number.isFinite(ended) ? Math.max(0, ended - started) : 0,
      requestsAttempted: Number(state.requests_attempted) || 0,
      responseBytes: Number(state.response_bytes) || 0,
      receipts,
      resourceMetrics: {
        workerCpuMs: null,
        d1RowsRead: null,
        d1RowsWritten: null,
        durableObjectRequests: null,
        durableObjectDurationGbSeconds: null,
        providerTokenUsage: receipts.providerTokenUsage,
        providerInvoiceCostUsd: null,
      },
      cost: null,
      ...(sourceReceiptIds.length > 0 ? {
        billableOutput: {
          schemaVersion: 1,
          billingStatus: "candidate_not_billable",
          reasonCode: "BILLING_POLICY_NOT_EVALUATED_AT_OUTPUT_CAPTURE",
          operation: "crawl",
          unitCode: "successful_crawl_page",
          successfulUnits: sourceReceiptIds.length,
          sourceReceiptIds,
          receiptCount: sourceReceiptIds.length,
          receiptSetSha256,
        },
      } : {}),
    };
    const result = {
      status: stateValue,
      contentBoundary: UNTRUSTED_CONTENT,
      data: {
        requestedUrl: state.requested_url,
        origin: state.origin,
        pageCount: Number(state.page_count) || 0,
        totalBytes: Number(state.total_bytes) || 0,
        pagesAvailable: Number(state.page_count) > 0,
        pagesEndpoint: "/api/v1/tasks/" + taskId + "/pages",
        pageSize: LIMITS.maxPageRead,
        maxPages: Number(state.max_pages),
        maxDepth: Number(state.max_depth),
      },
      sources: [],
      warnings: safeJson(state.warnings_json, []),
    };
    const execution = {
      path: "durable-object",
      operation: "crawl",
      adapterId: "web.crawl.v1",
      reason: "Resumable SQLite-backed Durable Object coordinator",
    };
    const response = {
      id: taskId,
      goal: "Crawl public pages starting at " + state.requested_url,
      requestedUrl: state.requested_url,
      state: stateValue,
      execution,
      timestamps: {
        createdAt: task.created_at,
        startedAt: task.started_at || task.created_at,
        completedAt,
      },
      usage,
      events: [],
      errors: stateValue === "failed"
        ? [{ code: "CRAWL_NO_PAGES", message: "No pages were retrieved within the bounded Crawl scope." }]
        : [],
      result,
      persistence: {
        resultAvailable: true,
        expiresAt: task.expires_at,
        retentionHours: 24,
      },
    };
    const completion = await db.prepare(
      "UPDATE tasks SET state=?1,completed_at=?2,updated_at=?2,lease_expires_at=NULL,response_json=?3,result_available=1,error_code=?4,usage_json=?5,execution_json=?6,revision=revision+1 WHERE tenant_id=?7 AND task_id=?8 AND state='running'",
    ).bind(
      stateValue,
      completedAt,
      JSON.stringify(response),
      stateValue === "failed" ? "CRAWL_NO_PAGES" : null,
      JSON.stringify(usage),
      JSON.stringify(execution),
      state.tenant_id,
      taskId,
    ).run();
    if (Number(completion?.meta?.changes) !== 1) {
      throw new Error("CRAWL_TERMINAL_TASK_UPDATE_NOT_APPLIED");
    }
    const persistedTask = await db.prepare(
      "SELECT state,response_json,usage_json FROM tasks WHERE tenant_id=?1 AND task_id=?2 LIMIT 1",
    ).bind(state.tenant_id, taskId).first();
    const persistedResponse = safeJson(persistedTask?.response_json);
    const persistedUsage = safeJson(persistedTask?.usage_json);
    if (!persistedTask || persistedTask.state !== stateValue ||
        persistedResponse?.state !== stateValue ||
        JSON.stringify(persistedUsage?.billableOutput?.sourceReceiptIds || []) !== JSON.stringify(sourceReceiptIds) ||
        JSON.stringify(persistedResponse?.usage?.billableOutput?.sourceReceiptIds || []) !== JSON.stringify(sourceReceiptIds)) {
      throw new Error("CRAWL_TERMINAL_TASK_RECEIPT_READBACK_CONFLICT");
    }
    await settleTaskCredits({
      env: this.env, db, tenantId: state.tenant_id, taskId, now: () => completedAt,
    });
  }
}
