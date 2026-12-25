import { normalizeResult } from "./result.js";
import { executeAdapter } from "./adapters.js";
import { DEFAULT_EXPORTFLOW_USER_AGENT, validatePublicHttpUrl } from "./http-fetch.js";
import { extractFromStructuredSources, extractStructuredData, validateExtractionSchema } from "./extract.js";

export class ResearchPipelineError extends Error {
  constructor(code, message, httpStatus = 400) {
    super(message);
    this.name = "ResearchPipelineError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export function validateResearchInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ResearchPipelineError("INVALID_INPUT", "Research input must be an object.");
  }
  if (input.query !== undefined || input.source !== undefined || input.limit !== undefined || input.candidateLimit !== undefined) {
    throw new ResearchPipelineError("INVALID_INPUT", "ExportFlow does not search or discover websites. Supply caller-selected public HTTP(S) URLs in urls.");
  }
  if (!Array.isArray(input.urls) || input.urls.length < 1) {
    throw new ResearchPipelineError("INVALID_URLS", "Research requires at least one caller-supplied public HTTP(S) URL. ExportFlow does not discover websites.");
  }
  const seen = new Set();
  const urls = input.urls.map((candidate) => {
    if (typeof candidate !== "string" || candidate.length > 2_048) {
      throw new ResearchPipelineError("INVALID_URLS", "Each Research URL must be a string up to 2048 characters.");
    }
    let normalized;
    try { normalized = validatePublicHttpUrl(candidate).href; }
    catch { throw new ResearchPipelineError("URL_NOT_ALLOWED", "A supplied Research URL is not allowed by the public-web egress policy."); }
    if (seen.has(normalized)) throw new ResearchPipelineError("INVALID_URLS", "Research urls must not contain duplicate destinations.");
    seen.add(normalized);
    return normalized;
  });
  const cacheMode = input.cacheMode === undefined ? "default" : input.cacheMode;
  if (!["default", "bypass"].includes(cacheMode)) {
    throw new ResearchPipelineError("INVALID_CACHE_MODE", "cacheMode must be 'default' or 'bypass'.");
  }
  if (!input.schema || typeof input.schema !== "object" || Array.isArray(input.schema)) {
    throw new ResearchPipelineError("INVALID_SCHEMA", "A structured extraction schema is required.");
  }
  let schema;
  try {
    schema = validateExtractionSchema(input.schema);
  } catch {
    throw new ResearchPipelineError("INVALID_SCHEMA", "Research schema failed validation.", 400);
  }
  return {
    urls,
    discoveryMode: "agent_supplied_urls",
    cacheMode,
    schema,
    rawSchema: input.schema,
  };
}
function responseMime(contentType) {
  return String(contentType || "").split(";")[0].trim().toLowerCase();
}

async function extractFetchedContent(fetchResult, validated, url, retrievedAtFallback) {
  const mime = responseMime(fetchResult.data?.contentType);
  const body = fetchResult.data?.body;
  const schema = validated?.schema ?? validated;
  const rawSchema = validated?.rawSchema ?? schema;
  const missingFields = schema.fields.map((field) => field.name);
  if (typeof body !== "string") {
    return {
      status: "failed", data: {}, fieldEvidence: [], missingFields,
      missingRequired: [...schema.required],
      warnings: ["Fetch adapter returned no text body for extraction."],
    };
  }

  // Research reuses the same deterministic format dispatch as Extract. The
  // Fetch adapter intentionally returns text only, so binary PDF/Office
  // payloads remain unsupported here until a byte-preserving path is added.
  // Preserve the established lightweight HTML/JSON path; use Extract's full
  // deterministic parser dispatch for the additional supported text formats.
  if (mime === "application/json" || mime === "application/ld+json" || mime.endsWith("+json")) {
    try {
      const extracted = extractFromStructuredSources({
        json: JSON.parse(body), url, contentType: fetchResult.data.contentType, schema: rawSchema,
      });
      return { ...extracted, format: "json" };
    } catch {
      return {
        status: "failed", data: {}, fieldEvidence: [], missingFields,
        missingRequired: [...schema.required], warnings: ["Fetched JSON could not be parsed for extraction."],
        format: "json",
      };
    }
  }
  if (mime === "text/html" || mime === "application/xhtml+xml") {
    try {
      const extracted = extractFromStructuredSources({
        html: body, url, contentType: fetchResult.data.contentType, schema: rawSchema,
      });
      return { ...extracted, format: mime === "application/xhtml+xml" ? "xhtml" : "html" };
    } catch {
      return {
        status: "failed", data: {}, fieldEvidence: [], missingFields,
        missingRequired: [...schema.required], warnings: ["Fetched HTML could not be parsed for extraction."],
        format: mime === "application/xhtml+xml" ? "xhtml" : "html",
      };
    }
  }

  const supportedText = mime === "text/html" || mime === "application/xhtml+xml" ||
    mime === "application/json" || mime === "application/ld+json" || mime.endsWith("+json") ||
    mime === "application/xml" || mime === "text/xml" ||
    (mime.endsWith("+xml") && mime !== "application/xhtml+xml") ||
    mime === "text/plain" || mime === "text/csv" ||
    mime === "text/tab-separated-values" || mime === "text/tsv" ||
    ["application/x-ndjson", "application/ndjson", "application/jsonl", "text/x-ndjson"].includes(mime);
  if (!supportedText) {
    return {
      status: "failed", data: {}, fieldEvidence: [], missingFields,
      missingRequired: [...schema.required],
      warnings: ["Fetched content type is not supported by the deterministic Research extractor."],
    };
  }

  const bodyBytes = new TextEncoder().encode(body);
  const response = {
    status: Number.isInteger(fetchResult.data?.httpStatus ?? fetchResult.data?.status)
      ? (fetchResult.data.httpStatus ?? fetchResult.data.status) : 200,
    finalUrl: url,
    retrievedAt: fetchResult.sources?.[0]?.retrievedAt || retrievedAtFallback,
    contentType: fetchResult.data.contentType,
    body,
    bodyBytes,
    bytes: Number.isSafeInteger(fetchResult.data?.bytes) ? fetchResult.data.bytes : bodyBytes.byteLength,
    cacheStatus: fetchResult.data?.cacheStatus ?? null,
    responseSha256: fetchResult.data?.responseSha256 ?? null,
  };
  try {
    const extracted = await extractStructuredData(
      { url, schema: rawSchema },
      { fetchResource: async () => response },
    );
    const resultData = extracted.data || {};
    return {
      status: extracted.status,
      data: resultData.fields || {},
      fieldEvidence: resultData.fieldEvidence || [],
      missingFields: resultData.missingFields || missingFields,
      missingRequired: resultData.missingRequired || [...schema.required],
      warnings: Array.isArray(extracted.warnings) ? extracted.warnings : [],
      format: resultData.format || mime,
      parser: resultData.parser || null,
      parserVersion: resultData.parserVersion || null,
      extractionEvidence: (extracted.sources?.[0]?.evidence || [])
        .filter((item) => item && item.type !== "http_response"),
    };
  } catch (error) {
    return {
      status: "failed", data: {}, fieldEvidence: [], missingFields,
      missingRequired: [...schema.required],
      warnings: ["Deterministic extraction failed for the fetched source (" +
        (typeof error?.code === "string" && /^[A-Z0-9_]{2,64}$/.test(error.code)
          ? error.code : "PARSER_ERROR") + ")."],
      format: mime,
      extractionEvidence: [],
    };
  }
}


/**
 * Reassembles independently persisted, one-URL Research executions into the
 * same deterministic aggregate returned by a multi-URL pipeline run. The
 * coordinator uses this only after every source has a terminal outcome.
 */
export function combineResearchSourceResults({ urls, sourceResults, schema } = {}) {
  if (!Array.isArray(urls) || urls.length < 1 || !Array.isArray(sourceResults) ||
      sourceResults.length !== urls.length || !schema || typeof schema !== "object") {
    throw new ResearchPipelineError("INVALID_SOURCE_RESULTS", "Research source results do not match the supplied URL manifest.");
  }
  const validated = validateResearchInput({ urls, schema, cacheMode: "default" });
  const results = [];
  const attempts = [];
  const sources = [];
  const warnings = [];
  let best = null;

  for (let index = 0; index < urls.length; index += 1) {
    const rank = index + 1;
    const execution = sourceResults[index];
    const executionData = execution?.data;
    const executionResults = executionData?.results;
    const executionAttempts = executionData?.attempts;
    const item = executionResults?.[0];
    if (!execution || !["succeeded", "partial", "failed"].includes(execution.status) ||
        executionData?.discoveryMode !== "agent_supplied_urls" ||
        executionData?.candidateCount !== 1 ||
        !Array.isArray(executionResults) || executionResults.length !== 1 ||
        !Array.isArray(executionAttempts) || executionAttempts.length !== 1 ||
        !item || typeof item !== "object" ||
        !["succeeded", "partial", "failed"].includes(item.status) ||
        execution.status !== item.status) {
      throw new ResearchPipelineError(
        "INVALID_SOURCE_RESULTS",
        "Each Research manifest entry must contain exactly one completed, independently executed source result.",
      );
    }
    const ranked = { ...item, rank };
    results.push(ranked);
    const attempt = executionAttempts[0];
    const expectedUrl = validated.urls[index];
    const attemptRequestedUrl = attempt?.requestedUrl || attempt?.url;
    if (!attempt || attemptRequestedUrl !== expectedUrl || attempt.status !== item.status ||
        !["fetch", "fetch-extract"].includes(attempt.stage) ||
        (attempt.stage === "fetch-extract" && typeof attempt.url !== "string")) {
      throw new ResearchPipelineError("INVALID_SOURCE_RESULTS", "A Research execution attempt is not bound to its manifest URL.");
    }
    attempts.push(attempt);
    const source = execution?.sources?.[0];
    const requestedUrlEvidence = Array.isArray(source?.evidence)
      ? source.evidence.find(entry => entry?.type === "agent_supplied_url")
      : null;
    if (source && (
      requestedUrlEvidence?.requestedUrl !== expectedUrl ||
      requestedUrlEvidence?.rank !== 1 ||
      typeof source.url !== "string" ||
      source.url !== item.url ||
      source.url !== attempt.url
    )) {
      throw new ResearchPipelineError("INVALID_SOURCE_RESULTS", "A Research source result is not bound to its manifest and final fetch URL.");
    }
    if (!source && item.url !== expectedUrl) {
      throw new ResearchPipelineError("INVALID_SOURCE_RESULTS", "A failed Research source result does not match its manifest URL.");
    }
    if (source && typeof source.url === "string") {
      const evidence = Array.isArray(source.evidence) ? source.evidence.map(entry =>
        entry?.type === "agent_supplied_url" ? { ...entry, rank } : entry
      ) : [];
      if (!evidence.some(entry => entry?.type === "agent_supplied_url")) {
        evidence.unshift({ type: "agent_supplied_url", rank });
      }
      sources.push({ ...source, evidence });
    }
    for (const warning of Array.isArray(item.warnings) ? item.warnings : []) {
      warnings.push("Source " + rank + ": " + warning);
    }

    const requiredFound = validated.schema.required.length -
      (Array.isArray(item.missingRequired) ? item.missingRequired.length : validated.schema.required.length);
    const bestRequiredFound = best
      ? validated.schema.required.length - (Array.isArray(best.item.missingRequired) ? best.item.missingRequired.length : validated.schema.required.length)
      : -1;
    const fieldsFound = item.fields && typeof item.fields === "object" && !Array.isArray(item.fields)
      ? Object.keys(item.fields).length : 0;
    const bestFieldsFound = best && best.item.fields && typeof best.item.fields === "object" && !Array.isArray(best.item.fields)
      ? Object.keys(best.item.fields).length : -1;
    if (!best || requiredFound > bestRequiredFound ||
        (requiredFound === bestRequiredFound && fieldsFound > bestFieldsFound)) {
      best = { item, execution };
    }
  }

  const fetchedSourceCount = sources.length;
  const successfulSourceCount = results.filter(item =>
    item.status === "succeeded" || item.status === "partial"
  ).length;
  const fullySuccessfulCount = results.filter(item => item.status === "succeeded").length;
  const status = successfulSourceCount === 0 ? "failed"
    : fullySuccessfulCount === urls.length ? "succeeded" : "partial";
  if (!best) warnings.push("No supplied Research URL could be fetched and extracted successfully.");
  else if (Array.isArray(best.item.missingRequired) && best.item.missingRequired.length) {
    warnings.push("Some requested fields were absent from the supplied static sources; JavaScript rendering is not supported.");
  }
  const selectedFields = best?.item.fields && typeof best.item.fields === "object" && !Array.isArray(best.item.fields)
    ? best.item.fields : {};
  const selectedEvidence = Array.isArray(best?.item.fieldEvidence) ? best.item.fieldEvidence : [];
  const missingFields = Array.isArray(best?.item.missingFields)
    ? best.item.missingFields : validated.schema.fields.map(field => field.name);
  const missingRequired = Array.isArray(best?.item.missingRequired)
    ? best.item.missingRequired : [...validated.schema.required];
  const selectedSource = best?.execution?.sources?.[0];

  return normalizeResult({
    status,
    data: {
      discoveryMode: "agent_supplied_urls",
      candidateCount: urls.length,
      successfulSourceCount,
      fetchedSourceCount,
      selectedUrl: best?.item.url || null,
      selectedTitle: selectedSource?.title || null,
      fetchStatus: best?.item.httpStatus || null,
      fields: selectedFields,
      fieldEvidence: selectedEvidence,
      missingFields,
      missingRequired,
      results,
      attempts,
      rendering: "static-http-only",
    },
    sources,
    warnings,
  });
}


/**
 * Creates a bounded Research workflow for caller-supplied public URLs only.
 *
 * ExportFlow does not discover websites or perform general web search. Every
 * supplied candidate is revalidated before bounded HTTP Fetch and extraction.
 * JavaScript rendering and browser escalation are excluded.
 */
export function createResearchPipeline({
  runAdapter = executeAdapter,
  now = () => new Date().toISOString(),
} = {}) {
  return Object.freeze({
    id: "web.research.v1",
    family: "web",
    capabilities: ["caller-supplied-urls", "fetch", "extract", "source-evidence"],
    authMode: "injected-internal-adapters",
    restrictions: [
      "caller-supplied-urls-only",
      "no-website-discovery",
      "supplied-urls-revalidated",
      "no-LLM-inference",
      "static-http-only",
      "no-browser-runtime",
    ],
    async execute(input = {}) {
      const validated = validateResearchInput(input);
      const signal = input.signal;
      const throwIfCancelled = () => {
        if (signal?.aborted) throw Object.assign(new Error("Task was cancelled."), { code: "TASK_CANCELLED" });
      };
      throwIfCancelled();
      const candidates = validated.urls.map((url) => ({ url, title: null }));
      const attempts = [];
      const results = [];
      const sources = [];
      const warnings = [];
      let best = null;

      for (let index = 0; index < candidates.length; index += 1) {
        throwIfCancelled();
        const candidate = candidates[index];
        const rank = index + 1;
        let target;
        try { target = validatePublicHttpUrl(candidate.url); }
        catch {
          const missingFields = validated.schema.fields.map((field) => field.name);
          attempts.push({ url: null, stage: "fetch", status: "rejected", reason: "URL_NOT_ALLOWED" });
          results.push({ rank, url: candidate.url, status: "failed", reason: "URL_NOT_ALLOWED",
            fields: {}, fieldEvidence: [], missingFields, missingRequired: [...validated.schema.required], warnings: [] });
          continue;
        }

        let fetched;
        try {
          fetched = await runAdapter("http.fetch.v1", {
            url: target.href, cacheMode: validated.cacheMode,
          }, { ...(signal ? { signal } : {}), userAgent: DEFAULT_EXPORTFLOW_USER_AGENT });
          throwIfCancelled();
        } catch (error) {
          if (error?.code === "TASK_CANCELLED" || signal?.aborted) {
            throw Object.assign(new Error("Task was cancelled."), { code: "TASK_CANCELLED" });
          }
          const httpStatus = Number.isInteger(error?.httpStatus) ? error.httpStatus : null;
          const warning = "A supplied Research URL could not be fetched.";
          attempts.push({ url: target.href, stage: "fetch", status: "failed", reason: "UPSTREAM_FETCH_FAILED", httpStatus });
          results.push({ rank, url: target.href, status: "failed", reason: "UPSTREAM_FETCH_FAILED", httpStatus,
            fields: {}, fieldEvidence: [], missingFields: validated.schema.fields.map((field) => field.name),
            missingRequired: [...validated.schema.required], warnings: [warning] });
          warnings.push("Source " + rank + ": " + warning);
          continue;
        }

        if (!fetched || fetched.status !== "succeeded" || !fetched.data) {
          const statusValue = fetched?.data?.httpStatus ?? fetched?.data?.status;
          const httpStatus = Number.isInteger(statusValue) ? statusValue : null;
          const warning = "Fetch did not complete successfully for a supplied Research URL.";
          attempts.push({ url: target.href, stage: "fetch", status: "failed", reason: "FETCH_NOT_SUCCESSFUL", httpStatus });
          results.push({ rank, url: target.href, status: "failed", reason: "FETCH_NOT_SUCCESSFUL", httpStatus,
            fields: {}, fieldEvidence: [], missingFields: validated.schema.fields.map((field) => field.name),
            missingRequired: [...validated.schema.required], warnings: [warning] });
          warnings.push("Source " + rank + ": " + warning);
          continue;
        }

        let finalUrl;
        try { finalUrl = validatePublicHttpUrl(fetched.data.finalUrl || target.href).href; }
        catch {
          const warning = "The final URL was rejected by the public-web egress policy.";
          attempts.push({ url: target.href, stage: "fetch", status: "rejected", reason: "FINAL_URL_NOT_ALLOWED" });
          results.push({ rank, url: target.href, status: "failed", reason: "FINAL_URL_NOT_ALLOWED",
            fields: {}, fieldEvidence: [], missingFields: validated.schema.fields.map((field) => field.name),
            missingRequired: [...validated.schema.required], warnings: [warning] });
          warnings.push("Source " + rank + ": " + warning);
          continue;
        }

        const extracted = await extractFetchedContent(fetched, validated, finalUrl, now());
        const sourceWarnings = [
          ...(Array.isArray(fetched.warnings) ? fetched.warnings : []),
          ...(Array.isArray(extracted.warnings) ? extracted.warnings : []),
        ];
        results.push({
          rank, url: finalUrl, status: extracted.status,
          httpStatus: Number.isInteger(fetched.data.httpStatus ?? fetched.data.status)
            ? (fetched.data.httpStatus ?? fetched.data.status) : null,
          contentType: fetched.data.contentType || null,
          title: fetched.sources?.[0]?.title || null,
          bytes: Number.isSafeInteger(fetched.data.bytes) ? fetched.data.bytes : null,
          format: extracted.format || null,
          parser: extracted.parser || null,
          parserVersion: extracted.parserVersion || null,
          fields: extracted.data, fieldEvidence: extracted.fieldEvidence,
          missingFields: extracted.missingFields, missingRequired: extracted.missingRequired,
          extractionEvidence: extracted.extractionEvidence || [],
          warnings: sourceWarnings,
        });
        attempts.push({
          url: finalUrl, requestedUrl: target.href, stage: "fetch-extract", status: extracted.status,
          fieldsFound: Object.keys(extracted.data).length,
          missingRequired: [...extracted.missingRequired],
        });

        const evidence = [
          { type: "agent_supplied_url", rank, requestedUrl: target.href },
          ...(fetched.sources?.[0]?.evidence || []),
          ...(extracted.extractionEvidence || []),
          ...extracted.fieldEvidence.map((field) => ({
            type: "extracted_field", field: field.field, sourceType: field.sourceType,
            path: field.path, blockIndex: field.blockIndex, nodeIndex: field.nodeIndex,
          })),
        ];
        sources.push({
          url: finalUrl, retrievedAt: fetched.sources?.[0]?.retrievedAt || now(),
          title: fetched.sources?.[0]?.title || null, evidence,
        });
        for (const warning of sourceWarnings) warnings.push("Source " + rank + ": " + warning);

        const requiredFound = validated.schema.required.length - extracted.missingRequired.length;
        const bestRequiredFound = best ? validated.schema.required.length - best.extracted.missingRequired.length : -1;
        const fieldsFound = Object.keys(extracted.data).length;
        const bestFieldsFound = best ? Object.keys(best.extracted.data).length : -1;
        if (!best || requiredFound > bestRequiredFound ||
            (requiredFound === bestRequiredFound && fieldsFound > bestFieldsFound)) {
          best = { candidate, finalUrl, fetched, extracted };
        }
      }

      const fetchedSourceCount = sources.length;
      const successfulSourceCount = results.filter((item) =>
        item.status === "succeeded" || item.status === "partial"
      ).length;
      const fullySuccessfulCount = results.filter((item) => item.status === "succeeded").length;
      const status = successfulSourceCount === 0 ? "failed"
        : (fullySuccessfulCount === candidates.length ? "succeeded" : "partial");
      if (!best) warnings.push("No supplied Research URL could be fetched and extracted successfully.");
      else if (best.extracted.missingRequired.length) {
        warnings.push("Some requested fields were absent from static HTML/JSON; JavaScript rendering is not supported.");
      }

      return normalizeResult({
        status,
        data: {
          discoveryMode: validated.discoveryMode, candidateCount: candidates.length,
          successfulSourceCount, fetchedSourceCount, selectedUrl: best?.finalUrl || null,
          selectedTitle: best?.fetched.sources?.[0]?.title || best?.candidate.title || null, fetchStatus: best?.fetched.data.status || null,
          fields: best?.extracted.data || {}, fieldEvidence: best?.extracted.fieldEvidence || [],
          missingFields: best?.extracted.missingFields || validated.schema.fields.map((field) => field.name),
          missingRequired: best?.extracted.missingRequired || [...validated.schema.required],
          results, attempts, rendering: "static-http-only",
        },
        sources, warnings,
      });
    },

  });
}
