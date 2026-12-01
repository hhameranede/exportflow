import {
  createResumableCrawlSeed,
  discoverResumableCrawlLinks,
  isResumableCrawlUrlAllowed,
  RESUMABLE_CRAWL_LIMITS,
} from "./map-crawl.js";
import { fetchPublicResource, validatePublicHttpUrl } from "./http-fetch.js";
import { normalizeResult } from "./result.js";

export const CRAWL_COORDINATOR_LIMITS = Object.freeze({
  maxPages: RESUMABLE_CRAWL_LIMITS.maxPages,
  maxDepth: RESUMABLE_CRAWL_LIMITS.maxDepth,
  maxUrls: RESUMABLE_CRAWL_LIMITS.maxUrls,
  maxPageBytes: RESUMABLE_CRAWL_LIMITS.maxPageBytes,
  maxTotalBytes: RESUMABLE_CRAWL_LIMITS.maxTotalBytes,
  pagesPerAlarm: 4,
  resultPageSize: 10,
  retentionMs: 24 * 60 * 60 * 1000,
  maxWarnings: 20,
  maxRequestBodyBytes: 16_384,
});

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

function validTaskId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(value);
}

function safeCode(error) {
  const code = error?.code;
  return typeof code === "string" && /^[A-Z0-9_]{2,64}$/.test(code)
    ? code
    : "CRAWL_EXECUTION_FAILED";
}

function safeMessage(code) {
  if (code === "ROBOTS_DISALLOWED_TARGET") return "The requested page is disallowed by robots.txt.";
  if (code === "URL_NOT_ALLOWED") return "The destination URL is not allowed by the public egress policy.";
  if (code === "ROBOTS_UNREACHABLE") return "The site robots policy could not be retrieved safely.";
  return "The Crawl task could not be completed.";
}

function nowIso() {
  return new Date().toISOString();
}

function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(value);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function normalizeWarnings(warnings) {
  const result = [];
  const seen = new Set();
  for (const warning of Array.isArray(warnings) ? warnings : []) {
    const value = String(warning || "").slice(0, 240);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
    if (result.length >= CRAWL_COORDINATOR_LIMITS.maxWarnings) break;
  }
  return result;
}

function isTerminal(state) {
  return ["succeeded", "partial", "failed", "cancelled", "expired", "unsupported"].includes(state);
}

export class CrawlCoordinator {
  constructor(state, env) {
    const storage = state?.storage;
    if (!storage?.sql || typeof storage.sql.exec !== "function" ||
        typeof storage.setAlarm !== "function") {
      throw new TypeError("CrawlCoordinator requires SQLite-backed Durable Object storage and alarms.");
    }
    this.state = state;
    this.storage = storage;
    this.sql = storage.sql;
    this.env = env;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS crawl_state (
        singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
        tenant_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        input_json TEXT NOT NULL,
        status TEXT NOT NULL,
        requested_url TEXT,
        origin TEXT,
        robots_json TEXT,
        robots_status TEXT,
        sitemap_json TEXT,
        max_pages INTEGER NOT NULL,
        max_depth INTEGER NOT NULL,
        cache_mode TEXT NOT NULL,
        page_count INTEGER NOT NULL DEFAULT 0,
        total_bytes INTEGER NOT NULL DEFAULT 0,
        requests_attempted INTEGER NOT NULL DEFAULT 0,
        response_bytes INTEGER NOT NULL DEFAULT 0,
        warnings_json TEXT NOT NULL DEFAULT '[]',
        error_code TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      )
    `);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS crawl_urls (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        url TEXT NOT NULL UNIQUE,
        depth INTEGER NOT NULL CHECK (depth >= 0),
        discovered_from TEXT,
        status TEXT NOT NULL CHECK (status IN ('queued', 'fetching', 'done', 'skipped', 'failed')),
        attempts INTEGER NOT NULL DEFAULT 0
      )
    `);
    this.sql.exec("CREATE INDEX IF NOT EXISTS idx_crawl_urls_state_sequence ON crawl_urls(status, sequence)");
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS crawl_pages (
        page_index INTEGER PRIMARY KEY NOT NULL,
        url TEXT NOT NULL UNIQUE,
        page_json TEXT NOT NULL,
        body_text TEXT NOT NULL,
        created_at TEXT NOT NULL
      )
    `);
  }

  rows(sql, ...values) {
    return this.sql.exec(sql, ...values).toArray();
  }

  run(sql, ...values) {
    this.sql.exec(sql, ...values);
  }

  getState() {
    const row = this.rows("SELECT * FROM crawl_state WHERE singleton = 1 LIMIT 1")[0];
    if (!row) return null;
    return {
      ...row,
      input: parseJson(row.input_json, null),
      robots: parseJson(row.robots_json, null),
      sitemap: parseJson(row.sitemap_json, { urls: [] }),
      warnings: parseJson(row.warnings_json, []),
    };
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/start") {
      if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
      return this.start(request);
    }
    if (url.pathname === "/status") {
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
      return this.status(url);
    }
    if (url.pathname === "/pages") {
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
      return this.pages(url);
    }
    return json({ error: "not_found" }, 404);
  }

  async readStartBody(request) {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > CRAWL_COORDINATOR_LIMITS.maxRequestBodyBytes) {
      throw Object.assign(new Error("Crawl coordinator start request is too large."), { code: "REQUEST_TOO_LARGE" });
    }
    let body;
    try { body = JSON.parse(raw); }
    catch { throw Object.assign(new Error("Crawl coordinator start request is invalid JSON."), { code: "INVALID_TASK" }); }
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        typeof body.tenantId !== "string" || !body.tenantId ||
        !validTaskId(body.taskId) || !body.input || body.input.operation !== "crawl") {
      throw Object.assign(new Error("Crawl coordinator start payload is invalid."), { code: "INVALID_TASK" });
    }
    return body;
  }

  async start(request) {
    let body;
    try { body = await this.readStartBody(request); }
    catch (error) { return json({ error: safeCode(error), message: error.message }, error.code === "REQUEST_TOO_LARGE" ? 413 : 400); }

    const db = this.env?.EXPORTFLOW_AUTH_DB;
    if (!db || typeof db.prepare !== "function") {
      return json({ error: "TASK_STORE_UNAVAILABLE", message: "Crawl task storage is not configured." }, 503);
    }
    let task;
    try {
      task = await db.prepare(
        "SELECT operation, state, expires_at FROM tasks WHERE tenant_id = ?1 AND task_id = ?2 LIMIT 1",
      ).bind(body.tenantId, body.taskId).first();
    } catch {
      return json({ error: "TASK_STORE_UNAVAILABLE", message: "Crawl task storage is temporarily unavailable." }, 503);
    }
    if (!task || task.operation !== "crawl" || !["accepted", "running"].includes(task.state)) {
      return json({ error: "TASK_NOT_STARTABLE", message: "The Crawl task is not available for execution." }, 409);
    }
    if (Date.parse(task.expires_at) <= Date.now()) {
      return json({ error: "TASK_EXPIRED", message: "The Crawl task has expired." }, 410);
    }

    let seedUrl;
    try { seedUrl = validatePublicHttpUrl(body.input.url).href; }
    catch { return json({ error: "URL_NOT_ALLOWED", message: "The Crawl seed URL is not allowed." }, 400); }
    if (body.input.url !== seedUrl) body.input.url = seedUrl;

    const existing = this.getState();
    if (existing && (existing.tenant_id !== body.tenantId || existing.task_id !== body.taskId)) {
      return json({ error: "CRAWL_COORDINATOR_IDENTITY_MISMATCH", message: "The Crawl coordinator identity does not match." }, 404);
    }
    if (!existing) {
      const createdAt = nowIso();
      const maxPages = Math.min(CRAWL_COORDINATOR_LIMITS.maxPages, Math.max(1, Number(body.input.maxPages) || 100));
      const maxDepth = Math.min(CRAWL_COORDINATOR_LIMITS.maxDepth, Math.max(0, Number(body.input.maxDepth) || 0));
      this.run(
        "INSERT OR IGNORE INTO crawl_state (singleton, tenant_id, task_id, input_json, status, max_pages, max_depth, cache_mode, created_at, updated_at, expires_at) VALUES (1, ?1, ?2, ?3, 'accepted', ?4, ?5, ?6, ?7, ?7, ?8)",
        body.tenantId,
        body.taskId,
        JSON.stringify({ ...body.input, url: seedUrl }),
        maxPages,
        maxDepth,
        body.input.cacheMode || "default",
        createdAt,
        task.expires_at,
      );
    }

    try {
      const at = nowIso();
      await db.prepare(
        "UPDATE tasks SET state = 'running', started_at = COALESCE(started_at, ?1), lease_expires_at = expires_at, " +
        "attempt_count = CASE WHEN state = 'accepted' THEN attempt_count + 1 ELSE attempt_count END, " +
        "revision = revision + 1, updated_at = ?1 WHERE tenant_id = ?2 AND task_id = ?3 AND state IN ('accepted', 'running')",
      ).bind(at, body.tenantId, body.taskId).run();
    } catch {
      return json({ error: "TASK_STORE_UNAVAILABLE", message: "The Crawl task could not be activated." }, 503);
    }

    const alarmAt = await this.storage.getAlarm();
    if (alarmAt === null || alarmAt === undefined) await this.storage.setAlarm(Date.now() + 25);
    const progress = this.getState();
    return json({
      taskId: body.taskId,
      state: progress?.status === "accepted" ? "accepted" : progress?.status || "running",
      execution: "durable-object-alarm",
    }, 202);
  }

  async status(url) {
    const tenantId = url.searchParams.get("tenantId");
    const state = this.getState();
    if (!state || !tenantId || state.tenant_id !== tenantId) return json({ error: "TASK_NOT_FOUND" }, 404);
    const queued = this.rows("SELECT COUNT(*) AS count FROM crawl_urls WHERE status IN ('queued', 'fetching')")[0]?.count || 0;
    return json({
      taskId: state.task_id,
      state: state.status,
      pagesCompleted: Number(state.page_count),
      pagesRequested: Number(state.max_pages),
      pagesRemaining: Math.max(0, Number(state.max_pages) - Number(state.page_count)),
      totalBytes: Number(state.total_bytes),
      queuedUrls: Number(queued),
      warnings: state.warnings,
      errorCode: state.error_code || null,
      updatedAt: state.updated_at,
      pagesUrl: "/api/v1/tasks/" + state.task_id + "/pages",
      resultPageSize: CRAWL_COORDINATOR_LIMITS.resultPageSize,
    });
  }

  async pages(url) {
    const tenantId = url.searchParams.get("tenantId");
    const state = this.getState();
    if (!state || !tenantId || state.tenant_id !== tenantId) return json({ error: "TASK_NOT_FOUND" }, 404);
    const cursorText = url.searchParams.get("cursor") || "0";
    const limitText = url.searchParams.get("limit") || String(CRAWL_COORDINATOR_LIMITS.resultPageSize);
    if (!/^\d{1,8}$/.test(cursorText) || !/^\d{1,2}$/.test(limitText)) {
      return json({ error: "INVALID_CURSOR", message: "Crawl result cursor or limit is invalid." }, 400);
    }
    const cursor = Number(cursorText);
    const requestedLimit = Number(limitText);
    if (!Number.isSafeInteger(cursor) || cursor < 0 || !Number.isInteger(requestedLimit) ||
        requestedLimit < 1 || requestedLimit > CRAWL_COORDINATOR_LIMITS.resultPageSize) {
      return json({ error: "INVALID_CURSOR", message: "Crawl result cursor or limit is outside the supported range." }, 400);
    }
    const rows = this.rows(
      "SELECT page_index, page_json, body_text FROM crawl_pages WHERE page_index >= ?1 ORDER BY page_index ASC LIMIT ?2",
      cursor,
      requestedLimit + 1,
    );
    const hasMore = rows.length > requestedLimit;
    const selected = rows.slice(0, requestedLimit).map((row) => ({
      ...parseJson(row.page_json, {}),
      body: row.body_text,
    }));
    return json({
      taskId: state.task_id,
      state: state.status,
      pages: selected,
      nextCursor: hasMore ? String(Number(rows[requestedLimit - 1].page_index) + 1) : null,
      hasMore,
      pageCount: Number(state.page_count),
    });
  }

  async alarm() {
    const state = this.getState();
    if (!state) return;
    if (Date.parse(state.expires_at) <= Date.now()) {
      this.run("DELETE FROM crawl_pages");
      this.run("DELETE FROM crawl_urls");
      this.run("DELETE FROM crawl_state");
      return;
    }
    if (isTerminal(state.status)) {
      return;
    }

    try {
      if (state.status === "accepted") {
        await this.initialize(state);
      }
      const current = this.getState();
      if (!current || isTerminal(current.status)) return;
      await this.processBatch(current);
    } catch (error) {
      await this.finalize("partial", safeCode(error), [safeMessage(safeCode(error))]);
    }
  }

  async initialize(state) {
    const usage = { requestsAttempted: 0, responseBytes: 0 };
    const observe = (receipt) => {
      usage.requestsAttempted += 1;
      const bytes = receipt?.responseBodyBytesRead;
      if (Number.isSafeInteger(bytes) && bytes >= 0) usage.responseBytes += bytes;
    };
    const seed = await createResumableCrawlSeed(state.input, {
      fetchResource: this.getFetchResource(),
      onUsageReceipt: observe,
    });
    const at = nowIso();
    const warnings = normalizeWarnings(seed.warnings);
    const queueStats = { count: Number(this.rows("SELECT COUNT(*) AS count FROM crawl_urls")[0]?.count) || 0 };
    let pageCount = 0;
    let totalBytes = 0;

    const homepage = seed.homepage;
    this.storage.transactionSync(() => {
      this.run(
        "INSERT OR IGNORE INTO crawl_urls (url, depth, discovered_from, status, attempts) VALUES (?1, 0, NULL, ?2, 1)",
        seed.requestedUrl,
        homepage.status >= 200 && homepage.status < 300 ? "done" : "failed",
      );
      if (homepage.status >= 200 && homepage.status < 300) {
        const page = {
          url: homepage.finalUrl,
          status: homepage.status,
          contentType: homepage.contentType,
          bytes: homepage.bytes,
          cacheStatus: homepage.cacheStatus ?? null,
          depth: 0,
          discoveredFrom: null,
          retrievedAt: homepage.retrievedAt,
        };
        this.run(
          "INSERT OR IGNORE INTO crawl_pages (page_index, url, page_json, body_text, created_at) VALUES (0, ?1, ?2, ?3, ?4)",
          page.url,
          JSON.stringify(page),
          String(homepage.body || ""),
          at,
        );
        pageCount = 1;
        totalBytes = Number(homepage.bytes) || 0;
      } else {
        warnings.push("Starting page returned HTTP " + homepage.status + ".");
      }

      for (const sitemapUrl of seed.sitemap.urls || []) {
        if (sitemapUrl === seed.requestedUrl) continue;
        this.queueUrl(sitemapUrl, 1, "sitemap", warnings, queueStats);
      }
      this.run(
        "UPDATE crawl_state SET status = 'running', requested_url = ?1, origin = ?2, robots_json = ?3, robots_status = ?4, sitemap_json = ?5, page_count = ?6, total_bytes = ?7, requests_attempted = ?8, response_bytes = ?9, warnings_json = ?10, updated_at = ?11 WHERE singleton = 1",
        seed.requestedUrl,
        seed.origin,
        JSON.stringify(seed.robots.policy),
        seed.robots.status,
        JSON.stringify({ urls: seed.sitemap.urls || [], count: seed.sitemap.count || 0 }),
        pageCount,
        totalBytes,
        Number(seed.usage?.requestsAttempted) || usage.requestsAttempted,
        Number(seed.usage?.responseBytes) || usage.responseBytes,
        JSON.stringify(warnings),
        at,
      );
    });

    if (pageCount > 0 && String(homepage.contentType || "").toLowerCase().includes("text/html")) {
      const links = await discoverResumableCrawlLinks(homepage.body, homepage.finalUrl, seed.origin, seed.robots.policy);
      this.storage.transactionSync(() => {
        const nextWarnings = this.loadWarnings();
        for (const href of links) this.queueUrl(href, 1, homepage.finalUrl, nextWarnings, queueStats);
        this.run("UPDATE crawl_state SET warnings_json = ?1, updated_at = ?2 WHERE singleton = 1", JSON.stringify(nextWarnings), nowIso());
      });
    }

    const current = this.getState();
    if (!current || Number(current.page_count) >= Number(current.max_pages)) {
      await this.finalize("partial", null, ["Crawl reached its requested page limit during initialization."]);
    }
  }

  getFetchResource() {
    if (typeof this.env?.CRAWL_FETCH_TEST === "function") return this.env.CRAWL_FETCH_TEST;
    return fetchPublicResource;
  }

  loadWarnings() {
    const row = this.rows("SELECT warnings_json FROM crawl_state WHERE singleton = 1 LIMIT 1")[0];
    return normalizeWarnings(parseJson(row?.warnings_json, []));
  }

  queueUrl(url, depth, discoveredFrom, warnings, queueStats) {
    const state = this.getState();
    if (!state || depth > Number(state.max_depth)) return false;
    let normalized;
    try { normalized = validatePublicHttpUrl(url).href; }
    catch { return false; }
    if (new URL(normalized).origin !== state.origin) return false;
    const stats = queueStats || {
      count: Number(this.rows("SELECT COUNT(*) AS count FROM crawl_urls")[0]?.count) || 0,
    };
    if (stats.count >= CRAWL_COORDINATOR_LIMITS.maxUrls) {
      if (!warnings.includes("Crawl stopped discovering URLs at the 10,000 URL frontier limit.")) {
        warnings.push("Crawl stopped discovering URLs at the 10,000 URL frontier limit.");
      }
      return false;
    }
    this.run(
      "INSERT OR IGNORE INTO crawl_urls (url, depth, discovered_from, status, attempts) VALUES (?1, ?2, ?3, 'queued', 0)",
      normalized,
      depth,
      discoveredFrom || null,
    );
    const inserted = Number(this.rows("SELECT changes() AS changes")[0]?.changes) || 0;
    stats.count += inserted;
    return inserted > 0;
  }

  async processBatch(state) {
    const fetchResource = this.getFetchResource();
    const batchStarted = Date.now();
    let processed = 0;
    let pageCount = Number(state.page_count);
    let totalBytes = Number(state.total_bytes);
    let requestsAttempted = Number(state.requests_attempted);
    let responseBytes = Number(state.response_bytes);
    let warnings = normalizeWarnings(state.warnings);
    const queueStats = { count: Number(this.rows("SELECT COUNT(*) AS count FROM crawl_urls")[0]?.count) || 0 };
    const policy = state.robots;

    while (processed < CRAWL_COORDINATOR_LIMITS.pagesPerAlarm) {
      if (pageCount >= Number(state.max_pages)) {
        await this.finalize("partial", null, ["Crawl stopped at the requested page limit."]);
        return;
      }
      if (totalBytes >= CRAWL_COORDINATOR_LIMITS.maxTotalBytes) {
        await this.finalize("partial", null, ["Crawl stopped at the total response byte limit."]);
        return;
      }
      const item = this.rows(
        "SELECT sequence, url, depth, discovered_from, attempts FROM crawl_urls WHERE status = 'queued' ORDER BY sequence ASC LIMIT 1",
      )[0];
      if (!item) {
        await this.finalize(warnings.length && pageCount > 0 ? "partial" : pageCount > 0 ? "succeeded" : "failed", null, []);
        return;
      }
      this.run("UPDATE crawl_urls SET status = 'fetching', attempts = attempts + 1 WHERE sequence = ?1 AND status = 'queued'", item.sequence);

      if (!isResumableCrawlUrlAllowed(item.url, policy)) {
        this.run("UPDATE crawl_urls SET status = 'skipped' WHERE sequence = ?1", item.sequence);
        warnings = normalizeWarnings([...warnings, "A discovered page was blocked by robots.txt."]);
        continue;
      }

      let response;
      let pageReceiptBytes = 0;
      try {
        requestsAttempted += 1;
        response = await fetchResource(item.url, {
          cacheMode: state.cache_mode || "default",
          maxBytes: Math.min(CRAWL_COORDINATOR_LIMITS.maxPageBytes, CRAWL_COORDINATOR_LIMITS.maxTotalBytes - totalBytes),
          timeoutMs: 5_000,
          maxRedirects: 3,
          userAgent: "ExportFlowBot/0.1 (+https://exportflow.me)",
          allowedOrigin: state.origin,
          onUsageReceipt: receipt => {
            const bytes = receipt?.responseBodyBytesRead;
            if (Number.isSafeInteger(bytes) && bytes >= 0) pageReceiptBytes += bytes;
          },
        });
      } catch (error) {
        if (Number(item.attempts) < 1) {
          this.run("UPDATE crawl_urls SET status = 'queued' WHERE sequence = ?1", item.sequence);
        } else {
          this.run("UPDATE crawl_urls SET status = 'failed' WHERE sequence = ?1", item.sequence);
          warnings = normalizeWarnings([...warnings, "A discovered page could not be retrieved after retry."]);
        }
        responseBytes += pageReceiptBytes;
        this.updateProgress({ pageCount, totalBytes, requestsAttempted, responseBytes, warnings });
        if (Date.now() - batchStarted > 20_000) break;
        continue;
      }
      responseBytes += pageReceiptBytes || Number(response.bytes) || 0;

      if (response.status < 200 || response.status >= 300) {
        this.run("UPDATE crawl_urls SET status = 'failed' WHERE sequence = ?1", item.sequence);
        warnings = normalizeWarnings([...warnings, "A page returned HTTP " + response.status + "."]);
        this.updateProgress({ pageCount, totalBytes, requestsAttempted, responseBytes, warnings });
        processed += 1;
        continue;
      }

      let finalUrl;
      try { finalUrl = validatePublicHttpUrl(response.finalUrl || item.url); }
      catch {
        this.run("UPDATE crawl_urls SET status = 'skipped' WHERE sequence = ?1", item.sequence);
        warnings = normalizeWarnings([...warnings, "A discovered page redirected to an invalid destination and was ignored."]);
        this.updateProgress({ pageCount, totalBytes, requestsAttempted, responseBytes, warnings });
        processed += 1;
        continue;
      }
      if (finalUrl.origin !== state.origin) {
        this.run("UPDATE crawl_urls SET status = 'skipped' WHERE sequence = ?1", item.sequence);
        warnings = normalizeWarnings([...warnings, "A page redirected outside the requested origin and was ignored."]);
        this.updateProgress({ pageCount, totalBytes, requestsAttempted, responseBytes, warnings });
        processed += 1;
        continue;
      }

      const pageBytes = Number(response.bytes) || 0;
      if (pageBytes > CRAWL_COORDINATOR_LIMITS.maxTotalBytes - totalBytes) {
        this.run("UPDATE crawl_urls SET status = 'skipped' WHERE sequence = ?1", item.sequence);
        await this.finalize("partial", null, ["Crawl stopped at the total response byte limit."]);
        return;
      }

      const page = {
        url: finalUrl.href,
        status: response.status,
        contentType: response.contentType,
        bytes: pageBytes,
        cacheStatus: response.cacheStatus ?? null,
        depth: Number(item.depth),
        discoveredFrom: item.discovered_from,
        retrievedAt: response.retrievedAt || nowIso(),
      };
      const body = String(response.body || "");
      const pageIndex = pageCount;
      let links = [];
      if (Number(item.depth) < Number(state.max_depth) &&
          String(response.contentType || "").toLowerCase().includes("text/html")) {
        try {
          links = await discoverResumableCrawlLinks(body, finalUrl.href, state.origin, policy);
        } catch {
          warnings = normalizeWarnings([...warnings, "Links on a page could not be parsed."]);
        }
      }

      this.storage.transactionSync(() => {
        this.run(
          "INSERT OR IGNORE INTO crawl_pages (page_index, url, page_json, body_text, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
          pageIndex,
          page.url,
          JSON.stringify(page),
          body,
          nowIso(),
        );
        this.run("UPDATE crawl_urls SET status = 'done' WHERE sequence = ?1", item.sequence);
        for (const href of links) this.queueUrl(href, Number(item.depth) + 1, page.url, warnings, queueStats);
        pageCount += 1;
        totalBytes += pageBytes;
        this.run(
          "UPDATE crawl_state SET page_count = ?1, total_bytes = ?2, requests_attempted = ?3, response_bytes = ?4, warnings_json = ?5, updated_at = ?6 WHERE singleton = 1",
          pageCount,
          totalBytes,
          requestsAttempted,
          responseBytes,
          JSON.stringify(normalizeWarnings(warnings)),
          nowIso(),
        );
      });
      processed += 1;
      if (Date.now() - batchStarted > 20_000) break;
    }

    this.updateProgress({ pageCount, totalBytes, requestsAttempted, responseBytes, warnings });
    const current = this.getState();
    if (!current) return;
    const remaining = Number(this.rows("SELECT COUNT(*) AS count FROM crawl_urls WHERE status IN ('queued', 'fetching')")[0]?.count) || 0;
    if (Number(current.page_count) >= Number(current.max_pages)) {
      await this.finalize(remaining > 0 ? "partial" : "succeeded", null,
        remaining > 0 ? ["Crawl stopped at the requested page limit."] : []);
      return;
    }
    if (remaining === 0) {
      const failed = Number(this.rows("SELECT COUNT(*) AS count FROM crawl_urls WHERE status IN ('failed', 'skipped')")[0]?.count) || 0;
      await this.finalize(failed > 0 && pageCount > 0 ? "partial" : pageCount > 0 ? "succeeded" : "failed", null, []);
      return;
    }
    await this.storage.setAlarm(Date.now() + 1_000);
  }

  updateProgress({ pageCount, totalBytes, requestsAttempted, responseBytes, warnings }) {
    this.run(
      "UPDATE crawl_state SET page_count = ?1, total_bytes = ?2, requests_attempted = ?3, response_bytes = ?4, warnings_json = ?5, updated_at = ?6 WHERE singleton = 1",
      pageCount,
      totalBytes,
      requestsAttempted,
      responseBytes,
      JSON.stringify(normalizeWarnings(warnings)),
      nowIso(),
    );
  }

  async finalize(state, errorCode, extraWarnings) {
    const current = this.getState();
    if (!current || isTerminal(current.status)) return;
    const warnings = normalizeWarnings([...current.warnings, ...(extraWarnings || [])]);
    const pageCount = Number(current.page_count);
    const finalState = pageCount > 0 ? (state === "partial" ? "partial" : "succeeded") : "failed";
    const completedAt = nowIso();
    const db = this.env?.EXPORTFLOW_AUTH_DB;
    if (!db || typeof db.prepare !== "function") {
      this.run("UPDATE crawl_state SET status = 'failed', error_code = 'TASK_STORE_UNAVAILABLE', updated_at = ?1 WHERE singleton = 1", completedAt);
      return;
    }

    const taskRow = await db.prepare(
      "SELECT * FROM tasks WHERE tenant_id = ?1 AND task_id = ?2 LIMIT 1",
    ).bind(current.tenant_id, current.task_id).first();
    if (!taskRow) {
      this.run("UPDATE crawl_state SET status = 'failed', error_code = 'TASK_NOT_FOUND', updated_at = ?1 WHERE singleton = 1", completedAt);
      return;
    }
    if (isTerminal(taskRow.state)) {
      this.run("UPDATE crawl_state SET status = ?1, updated_at = ?2 WHERE singleton = 1", taskRow.state, completedAt);
      return;
    }

    const startAt = Date.parse(taskRow.started_at || taskRow.created_at);
    const endAt = Date.parse(completedAt);
    const usage = {
      durationMs: Number.isFinite(startAt) && Number.isFinite(endAt) ? Math.max(0, endAt - startAt) : 0,
      requestsAttempted: Number(current.requests_attempted) || 0,
      responseBytes: Number(current.response_bytes) || 0,
      cost: null,
    };
    const execution = {
      path: "durable_object_alarm",
      operation: "crawl",
      adapterId: "web.crawl.v1",
      reason: "SQLite-backed Durable Object coordinator with bounded alarm batches",
    };
    const result = normalizeResult({
      status: finalState === "succeeded" ? "succeeded" : finalState,
      data: {
        requestedUrl: current.requested_url,
        origin: current.origin,
        robots: {
          status: current.robots_status,
          unavailable: current.robots_status === "unavailable",
        },
        pageCount,
        totalBytes: Number(current.total_bytes) || 0,
        pagesUrl: "/api/v1/tasks/" + current.task_id + "/pages",
        pageResultsAvailable: true,
        resultPageSize: CRAWL_COORDINATOR_LIMITS.resultPageSize,
        ...(errorCode ? { errorCode } : {}),
      },
      sources: [],
      warnings,
    });
    const task = {
      id: current.task_id,
      state: finalState,
      execution,
      timestamps: {
        createdAt: taskRow.created_at,
        startedAt: taskRow.started_at || completedAt,
        completedAt,
      },
      usage,
      errors: finalState === "failed"
        ? [{ code: errorCode || "CRAWL_NO_PAGES", message: safeMessage(errorCode || "CRAWL_NO_PAGES") }]
        : errorCode ? [{ code: errorCode, message: safeMessage(errorCode) }] : [],
      result,
      quota: {
        period: taskRow.quota_period,
        limit: Number(taskRow.quota_limit),
        used: Number(taskRow.quota_used),
        remaining: Number(taskRow.quota_remaining),
        resetAt: taskRow.quota_reset_at,
        windowId: taskRow.quota_window_id,
      },
      persistence: {
        resultAvailable: true,
        expiresAt: taskRow.expires_at,
        retentionHours: 24,
      },
    };
    const responseJson = JSON.stringify(task);
    const eventId = current.task_id + ":crawl:completed";
    try {
      await db.batch([
        db.prepare(
          "UPDATE tasks SET state = ?1, completed_at = ?2, updated_at = ?2, lease_expires_at = NULL, response_json = ?3, result_available = 1, error_code = ?4, usage_json = ?5, execution_json = ?6, revision = revision + 1 WHERE tenant_id = ?7 AND task_id = ?8 AND state IN ('accepted', 'running')",
        ).bind(finalState, completedAt, responseJson, errorCode || task.errors[0]?.code || null,
          JSON.stringify(usage), JSON.stringify(execution), current.tenant_id, current.task_id),
        db.prepare(
          "INSERT INTO task_events (event_id, task_id, tenant_id, revision, event_type, occurred_at, details_json) " +
          "SELECT ?1, task_id, tenant_id, revision, 'task.completed', ?2, ?3 FROM tasks WHERE tenant_id = ?4 AND task_id = ?5 " +
          "ON CONFLICT (event_id) DO NOTHING",
        ).bind(eventId, completedAt, JSON.stringify({ state: finalState, pageCount, totalBytes: current.total_bytes }), current.tenant_id, current.task_id),
      ]);
      this.run("UPDATE crawl_state SET status = ?1, error_code = ?2, warnings_json = ?3, updated_at = ?4 WHERE singleton = 1",
        finalState, errorCode || null, JSON.stringify(warnings), completedAt);
      await this.storage.setAlarm(Math.max(Date.now() + 1, Math.min(Date.now() + CRAWL_COORDINATOR_LIMITS.retentionMs, Date.parse(current.expires_at))));
    } catch {
      this.run("UPDATE crawl_state SET status = 'failed', error_code = 'TASK_COMPLETION_PERSIST_FAILED', updated_at = ?1 WHERE singleton = 1", completedAt);
      await this.storage.setAlarm(Date.now() + CRAWL_COORDINATOR_LIMITS.retentionMs);
    }
  }
}

export async function ensureCrawlCoordinator(binding, { tenantId, taskId, input } = {}) {
  if (!binding || typeof binding.idFromName !== "function" || typeof binding.get !== "function") {
    throw Object.assign(new Error("Crawl coordinator binding is unavailable."), { code: "CRAWL_COORDINATOR_UNAVAILABLE" });
  }
  if (typeof tenantId !== "string" || !tenantId || !validTaskId(taskId) ||
      !input || input.operation !== "crawl") {
    throw Object.assign(new Error("Crawl coordinator input is invalid."), { code: "INVALID_TASK" });
  }
  const id = binding.idFromName("crawl-v1-" + taskId);
  const stub = binding.get(id);
  if (!stub || typeof stub.fetch !== "function") {
    throw Object.assign(new Error("Crawl coordinator returned an invalid stub."), { code: "CRAWL_COORDINATOR_UNAVAILABLE" });
  }
  const response = await stub.fetch(new Request("https://crawl.internal/start", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ tenantId, taskId, input }),
  }));
  if (!response?.ok) {
    const error = new Error("Crawl coordinator could not accept the task.");
    error.code = "CRAWL_COORDINATOR_START_FAILED";
    throw error;
  }
  return response.json();
}

export async function readCrawlCoordinator(binding, { tenantId, taskId, endpoint = "status", cursor, limit } = {}) {
  if (!binding || typeof binding.idFromName !== "function" || typeof binding.get !== "function" ||
      typeof tenantId !== "string" || !tenantId || !validTaskId(taskId)) return null;
  const id = binding.idFromName("crawl-v1-" + taskId);
  const stub = binding.get(id);
  if (!stub || typeof stub.fetch !== "function") return null;
  const params = new URLSearchParams({ tenantId });
  if (endpoint === "pages") {
    if (cursor !== undefined && cursor !== null) params.set("cursor", String(cursor));
    if (limit !== undefined && limit !== null) params.set("limit", String(limit));
  }
  const response = await stub.fetch(new Request("https://crawl.internal/" + endpoint + "?" + params.toString()));
  if (!response?.ok) return null;
  return response.json();
}
