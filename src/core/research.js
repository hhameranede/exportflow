import { normalizeResult } from "./result.js";
import { executeAdapter } from "./adapters.js";
import { DEFAULT_EXPORTFLOW_USER_AGENT, validatePublicHttpUrl } from "./http-fetch.js";
import { extractFromStructuredSources, validateExtractionSchema } from "./extract.js";

export const RESEARCH_PIPELINE_LIMITS = Object.freeze({
  maxCandidates: 25,
  defaultCandidates: 2,
});

export class ResearchPipelineError extends Error {
  constructor(code, message, httpStatus = 400) {
    super(message);
    this.name = "ResearchPipelineError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function validateInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ResearchPipelineError("INVALID_INPUT", "Research input must be an object.");
  }
  if (input.query !== undefined || input.source !== undefined || input.limit !== undefined || input.candidateLimit !== undefined) {
    throw new ResearchPipelineError("INVALID_INPUT", "ExportFlow does not search or discover websites. Supply 1 to 25 public HTTP(S) URLs in urls.");
  }
  if (!Array.isArray(input.urls) || input.urls.length < 1 ||
      input.urls.length > RESEARCH_PIPELINE_LIMITS.maxCandidates) {
    throw new ResearchPipelineError("INVALID_URLS", "Research requires 1 to 25 caller-supplied public HTTP(S) URLs. ExportFlow does not discover websites.");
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
    candidateLimit: urls.length,
    schema,
    rawSchema: input.schema,
  };
}
function responseMime(contentType) {
  return String(contentType || "").split(";")[0].trim().toLowerCase();
}

function extractFetchedContent(fetchResult, schema, url) {
  const mime = responseMime(fetchResult.data?.contentType);
  const body = fetchResult.data?.body;
  if (typeof body !== "string") {
    return {
      status: "failed",
      data: {},
      fieldEvidence: [],
      missingFields: schema.fields.map((field) => field.name),
      missingRequired: schema.required,
      warnings: ["Fetch adapter returned no text body for extraction."],
    };
  }
  if (mime === "application/json" || mime === "application/ld+json" || mime.endsWith("+json")) {
    try {
      return extractFromStructuredSources({
        json: JSON.parse(body),
        url,
        contentType: fetchResult.data.contentType,
        schema: schema.rawSchema,
      });
    } catch {
      return {
        status: "failed",
        data: {},
        fieldEvidence: [],
        missingFields: schema.fields.map((field) => field.name),
        missingRequired: schema.required,
        warnings: ["Fetched JSON could not be parsed for extraction."],
      };
    }
  }
  if (mime === "text/html" || mime === "application/xhtml+xml") {
    try {
      return extractFromStructuredSources({
        html: body,
        url,
        contentType: fetchResult.data.contentType,
        schema: schema.rawSchema,
      });
    } catch {
      return {
        status: "failed",
        data: {},
        fieldEvidence: [],
        missingFields: schema.fields.map((field) => field.name),
        missingRequired: schema.required,
        warnings: ["Fetched HTML could not be parsed for extraction."],
      };
    }
  }
  return {
    status: "failed",
    data: {},
    fieldEvidence: [],
    missingFields: schema.fields.map((field) => field.name),
    missingRequired: schema.required,
    warnings: ["Fetched content type is not supported by the deterministic extractor."],
  };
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
    limits: {
      maxCandidates: RESEARCH_PIPELINE_LIMITS.maxCandidates,
    },
    restrictions: [
      "caller-supplied-urls-only",
      "no-website-discovery",
      "bounded-candidates",
      "supplied-urls-revalidated",
      "no-LLM-inference",
      "static-http-only",
      "no-browser-runtime",
    ],
    async execute(input = {}) {
      const validated = validateInput(input);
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

        const extracted = extractFetchedContent(fetched, validated, finalUrl);
        const sourceWarnings = [
          ...(Array.isArray(fetched.warnings) ? fetched.warnings : []),
          ...(Array.isArray(extracted.warnings) ? extracted.warnings : []),
        ];
        results.push({
          rank, url: finalUrl, status: extracted.status,
          httpStatus: Number.isInteger(fetched.data.httpStatus ?? fetched.data.status)
            ? (fetched.data.httpStatus ?? fetched.data.status) : null,
          contentType: fetched.data.contentType || null,
          bytes: Number.isSafeInteger(fetched.data.bytes) ? fetched.data.bytes : null,
          fields: extracted.data, fieldEvidence: extracted.fieldEvidence,
          missingFields: extracted.missingFields, missingRequired: extracted.missingRequired,
          warnings: sourceWarnings,
        });
        attempts.push({
          url: finalUrl, stage: "fetch-extract", status: extracted.status,
          fieldsFound: Object.keys(extracted.data).length,
          missingRequired: [...extracted.missingRequired],
        });

        const evidence = [
          { type: "agent_supplied_url", rank },
          ...(fetched.sources?.[0]?.evidence || []),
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
          selectedTitle: best?.candidate.title || null, fetchStatus: best?.fetched.data.status || null,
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
