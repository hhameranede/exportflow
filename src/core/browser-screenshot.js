import { validatePublicHttpUrl } from "./http-fetch.js";

export const SCREENSHOT_LIMITS = Object.freeze({
  maxImageBytes: 5 * 1_024 * 1_024,
  defaultViewport: Object.freeze({ width: 1_280, height: 720 }),
  minViewportWidth: 320,
  maxViewportWidth: 1_920,
  minViewportHeight: 240,
  maxViewportHeight: 1_080,
  navigationTimeoutMs: 12_000,
  sessionIdleTtlMs: 20_000,
  browserDailyBudgetMs: 570_000,
  cacheTtlSec: 600,
});

export class ScreenshotError extends Error {
  constructor(code, message, httpStatus = 400, retryAfterSec = null, details = {}) {
    super(message);
    this.name = "ScreenshotError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.retryAfterSec = Number.isSafeInteger(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec : null;
    this.browserSessionReused = details.browserSessionReused === true;
    this.browserSessionAgeMs = Number.isSafeInteger(details.browserSessionAgeMs) ? details.browserSessionAgeMs : null;
    this.browserSessionBudgetRemainingMs = Number.isSafeInteger(details.browserSessionBudgetRemainingMs)
      ? details.browserSessionBudgetRemainingMs
      : null;
  }
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function validateScreenshotRequest(input) {
  if (!isPlainObject(input) || Object.keys(input).some((key) => !["url", "viewport", "idempotencyKey"].includes(key))) {
    throw new ScreenshotError("INVALID_SCREENSHOT_REQUEST", "Provide only a public URL, an optional bounded viewport, and an optional idempotency key.", 400);
  }
  if (input.idempotencyKey !== undefined &&
      (typeof input.idempotencyKey !== "string" || !/^[A-Za-z0-9._:-]{8,100}$/.test(input.idempotencyKey))) {
    throw new ScreenshotError("INVALID_IDEMPOTENCY_KEY", "idempotencyKey must contain 8 to 100 permitted characters.", 400);
  }

  let target;
  try {
    target = validatePublicHttpUrl(input.url);
  } catch (error) {
    throw new ScreenshotError(typeof error?.code === "string" ? error.code : "URL_NOT_ALLOWED",
      typeof error?.message === "string" ? error.message : "Screenshot URL is not allowed.", 400);
  }

  let viewport = SCREENSHOT_LIMITS.defaultViewport;
  if (input.viewport !== undefined) {
    if (!isPlainObject(input.viewport) || Object.keys(input.viewport).some((key) => !["width", "height"].includes(key))) {
      throw new ScreenshotError("INVALID_SCREENSHOT_VIEWPORT", "Viewport accepts only width and height.", 400);
    }
    const width = input.viewport.width ?? viewport.width;
    const height = input.viewport.height ?? viewport.height;
    if (!Number.isSafeInteger(width) || width < SCREENSHOT_LIMITS.minViewportWidth || width > SCREENSHOT_LIMITS.maxViewportWidth ||
        !Number.isSafeInteger(height) || height < SCREENSHOT_LIMITS.minViewportHeight || height > SCREENSHOT_LIMITS.maxViewportHeight) {
      throw new ScreenshotError("INVALID_SCREENSHOT_VIEWPORT", "Viewport must be between 320×240 and 1920×1080.", 400);
    }
    viewport = { width, height };
  }

  return Object.freeze({ url: target.href, viewport: Object.freeze({ ...viewport }) });
}

function readPngDimensions(bytes) {
  if (!isPngBytes(bytes) || bytes.byteLength < 33) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8, false) !== 13 ||
      bytes[12] !== 0x49 || bytes[13] !== 0x48 ||
      bytes[14] !== 0x44 || bytes[15] !== 0x52) return null;
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (!width || !height ||
      width > SCREENSHOT_LIMITS.maxViewportWidth ||
      height > SCREENSHOT_LIMITS.maxViewportHeight) return null;
  return { width, height };
}

function isPngForViewport(bytes, viewport) {
  const dimensions = readPngDimensions(bytes);
  return Boolean(dimensions && dimensions.width === viewport?.width && dimensions.height === viewport?.height);
}

function isPngBytes(bytes) {
  return bytes instanceof Uint8Array && bytes.byteLength >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e &&
    bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a &&
    bytes[6] === 0x1a && bytes[7] === 0x0a;
}

async function screenshotCacheKey(ownerId, request) {
  if (typeof ownerId !== "string" || ownerId.length < 1 || ownerId.length > 256) return null;
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== "function") return null;
  const material = "exportflow:screenshot:v2\0" + ownerId + "\0" + request.url + "\0" +
    request.viewport.width + "x" + request.viewport.height;
  try {
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(material));
    const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    return "s2_" + hex;
  } catch {
    return null;
  }
}

function asUint8Array(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return null;
}

async function readBoundedImage(response, viewport) {
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null &&
      (!/^\d+$/.test(declaredLength) || Number(declaredLength) > SCREENSHOT_LIMITS.maxImageBytes)) {
    try { await response.body?.cancel(); } catch {}
    throw new ScreenshotError("SCREENSHOT_TOO_LARGE", "Screenshot exceeded the 5 MiB image limit.", 413);
  }

  const reader = response.body?.getReader();
  if (!reader) throw new ScreenshotError("INVALID_SCREENSHOT_RESPONSE", "Browser Session returned an empty screenshot.", 502);
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (value.byteLength > SCREENSHOT_LIMITS.maxImageBytes - total) {
        try { await reader.cancel(); } catch {}
        throw new ScreenshotError("SCREENSHOT_TOO_LARGE", "Screenshot exceeded the 5 MiB image limit.", 413);
      }
      total += value.byteLength;
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof ScreenshotError) throw error;
    throw new ScreenshotError("INVALID_SCREENSHOT_RESPONSE", "Browser Session screenshot bytes could not be read.", 502);
  } finally {
    try { reader.releaseLock(); } catch {}
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (!isPngForViewport(bytes, viewport)) {
    throw new ScreenshotError("INVALID_SCREENSHOT_RESPONSE", "Browser Session PNG dimensions did not match the requested viewport.", 502);
  }
  return bytes;
}

async function readScreenshotCache(cache, key, request, nowMs) {
  if (!cache || typeof cache.getWithMetadata !== "function" || !key) return null;
  try {
    const entry = await cache.getWithMetadata(key, "arrayBuffer");
    const metadata = entry?.metadata;
    const bytes = asUint8Array(entry?.value);
    if (!bytes || !isPngForViewport(bytes, request.viewport) || !metadata || metadata.version !== 2 ||
        !Number.isSafeInteger(metadata.createdAtMs) || !Number.isSafeInteger(metadata.expiresAtMs) ||
        metadata.expiresAtMs <= nowMs || metadata.createdAtMs > nowMs ||
        metadata.host !== new URL(request.url).hostname ||
        metadata.viewport?.width !== request.viewport.width ||
        metadata.viewport?.height !== request.viewport.height) return null;

    return Object.freeze({
      bytes,
      contentType: "image/png",
      viewport: request.viewport,
      host: metadata.host,
      browserSessionReused: null,
      browserSessionAgeMs: null,
      browserSessionBudgetRemainingMs: null,
      cached: true,
      cacheAgeMs: Math.max(0, nowMs - metadata.createdAtMs),
      cacheExpiresAtMs: metadata.expiresAtMs,
    });
  } catch {
    return null;
  }
}

async function writeScreenshotCache(cache, key, capture, nowMs) {
  if (!cache || typeof cache.put !== "function" || !key || !isPngForViewport(capture.bytes, capture.viewport)) return false;
  const metadata = {
    version: 2,
    createdAtMs: nowMs,
    expiresAtMs: nowMs + SCREENSHOT_LIMITS.cacheTtlSec * 1_000,
    host: capture.host,
    viewport: capture.viewport,
  };
  try {
    const bytes = capture.bytes;
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    await cache.put(key, buffer, { expirationTtl: SCREENSHOT_LIMITS.cacheTtlSec, metadata });
    return true;
  } catch {
    return false;
  }
}

/**
 * Checks the owner-scoped PNG cache, then delegates a miss to the single shared
 * Browser Session Pool. A fresh BrowserContext is created for each uncached request.
 */
export async function getOrCapturePublicScreenshot({
  sessionPoolNamespace,
  ownerId,
  url,
  viewport,
  cache,
  capture = capturePublicScreenshot,
  now = () => Date.now(),
} = {}) {
  const request = validateScreenshotRequest({ url, ...(viewport ? { viewport } : {}) });
  const nowMs = now();
  const cacheKey = await screenshotCacheKey(ownerId, request);
  const cached = await readScreenshotCache(cache, cacheKey, request, nowMs);
  if (cached) return cached;

  let captured;
  try {
    captured = await capture({
      sessionPoolNamespace,
      url: request.url,
      viewport: request.viewport,
    });
  } catch (error) {
    if (error instanceof ScreenshotError) throw error;
    throw new ScreenshotError("BROWSER_SESSION_CAPTURE_FAILED", "Cloudflare Browser Session could not capture this page.", 502);
  }

  if (!captured || !isPngForViewport(captured.bytes, request.viewport)) {
    throw new ScreenshotError("INVALID_SCREENSHOT_RESPONSE", "Browser Session did not return a valid PNG image.", 502);
  }

  const result = {
    ...captured,
    host: captured.host || new URL(request.url).hostname,
    contentType: "image/png",
    viewport: request.viewport,
    cached: false,
    cacheAgeMs: null,
    cacheExpiresAtMs: nowMs + SCREENSHOT_LIMITS.cacheTtlSec * 1_000,
  };
  await writeScreenshotCache(cache, cacheKey, result, now());
  return Object.freeze(result);
}

export async function capturePublicScreenshot({ sessionPoolNamespace, url, viewport } = {}) {
  const request = validateScreenshotRequest({ url, ...(viewport ? { viewport } : {}) });
  if (!sessionPoolNamespace || typeof sessionPoolNamespace.idFromName !== "function" ||
      typeof sessionPoolNamespace.get !== "function") {
    throw new ScreenshotError("BROWSER_SESSION_POOL_NOT_CONFIGURED", "Browser Session Pool is not configured.", 503);
  }

  let stub;
  try {
    const id = sessionPoolNamespace.idFromName("exportflow-browser-session-pool-v1");
    stub = sessionPoolNamespace.get(id);
  } catch {
    throw new ScreenshotError("BROWSER_SESSION_POOL_NOT_CONFIGURED", "Browser Session Pool is not configured.", 503);
  }
  if (!stub || typeof stub.fetch !== "function") {
    throw new ScreenshotError("BROWSER_SESSION_POOL_NOT_CONFIGURED", "Browser Session Pool is not configured.", 503);
  }

  let response;
  try {
    response = await stub.fetch(new Request("https://browser-session-pool.internal/capture", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: request.url, viewport: request.viewport }),
    }));
  } catch {
    throw new ScreenshotError("BROWSER_SESSION_POOL_UNAVAILABLE", "Browser Session Pool is temporarily unavailable.", 503);
  }

  if (!response || !response.ok) {
    let body = {};
    try {
      const text = await response.text();
      if (text.length <= 1_024) body = JSON.parse(text);
    } catch {}
    const code = typeof body?.error === "string" ? body.error : "BROWSER_SESSION_CAPTURE_FAILED";
    const retryRaw = response?.headers?.get?.("retry-after");
    const retryAfter = retryRaw && /^\d+$/.test(retryRaw) ? Number(retryRaw) : null;
    const status = response?.status === 429 ? 429 : response?.status === 400 ? 400 : 502;
    const message = code === "BROWSER_SESSION_DAILY_BUDGET_EXHAUSTED"
      ? "ExportFlow's daily Browser Session time budget has been reached."
      : code === "BROWSER_SESSION_RATE_LIMITED"
        ? "Cloudflare is limiting new Browser Sessions. Reuse the warm session or retry after the indicated interval."
        : code === "URL_NOT_ALLOWED"
          ? "Screenshot URL is not allowed."
          : "Browser Session could not capture this page.";
    throw new ScreenshotError(code, message, status, retryAfter);
  }

  const contentType = String(response.headers?.get?.("content-type") || "").split(";")[0].trim().toLowerCase();
  if (contentType !== "image/png") {
    try { await response.body?.cancel(); } catch {}
    throw new ScreenshotError("INVALID_SCREENSHOT_RESPONSE", "Browser Session returned an unexpected content type.", 502);
  }
  const bytes = await readBoundedImage(response, request.viewport);
  const numberHeader = (name) => {
    const raw = response.headers.get(name);
    if (!raw || !/^\d+$/.test(raw)) return null;
    const value = Number(raw);
    return Number.isSafeInteger(value) ? value : null;
  };

  return Object.freeze({
    bytes,
    contentType: "image/png",
    viewport: request.viewport,
    host: new URL(request.url).hostname,
    browserSessionReused: response.headers.get("x-exportflow-browser-session-reused") === "true",
    browserSessionAgeMs: numberHeader("x-exportflow-browser-session-age-ms"),
    browserSessionBudgetRemainingMs: numberHeader("x-exportflow-browser-session-budget-remaining-ms"),
  });
}
