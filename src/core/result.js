import {
  CONTENT_INSPECTION_LIMITS,
  createUntrustedFragment,
  UNTRUSTED_CONTENT,
} from "./content-trust.js";

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sourceMediaType(source, fallback = null) {
  if (typeof fallback === "string" && fallback.length > 0) return fallback;
  const evidence = Array.isArray(source?.evidence) ? source.evidence : [];
  const item = evidence.find((entry) =>
    entry && typeof entry.contentType === "string" && entry.contentType.length > 0
  );
  return item?.contentType ?? null;
}

function pathForProperty(base, property) {
  return base + "[" + JSON.stringify(property) + "]";
}

function buildCallerPolicyAndReceipt(data, status) {
  if (!Array.isArray(data?.schemaProperties)) return {};

  const requestedProperties = data.schemaProperties.filter(
    (item) => typeof item === "string" && item.length > 0
  );
  const fields = isRecord(data.fields) ? data.fields : {};
  const returnedProperties = Object.keys(fields);
  const missingFields = Array.isArray(data.missingFields)
    ? data.missingFields.filter((item) => typeof item === "string")
    : [];
  const missingRequired = Array.isArray(data.missingRequired)
    ? data.missingRequired.filter((item) => typeof item === "string")
    : [];

  const receiptStatus = status === "failed"
    ? "failed"
    : status === "succeeded" && missingFields.length === 0 && data.truncated !== true
      ? "complete"
      : "partial";

  return {
    callerPolicy: {
      type: "caller_supplied_extraction_schema",
      authority: "caller_input",
      properties: requestedProperties,
    },
    validationReceipt: {
      type: "extraction_result_report",
      assessment: "deterministic_extractor_report_only",
      status: receiptStatus,
      requestedProperties,
      returnedProperties,
      missingFields,
      missingRequired,
      truncated: data.truncafunction buildUntrustedContentEnvelope(data, normalizedSources) {
  const fragments = [];
  const sourcesByUrl = new Map(normalizedSources.map((source) => [source.url, source]));
  let remainingCharacters = CONTENT_INSPECTION_LIMITS.maxTotalCharacters;
  let inspectedCharacters = 0;
  let candidateFragments = 0;
  let omittedFragments = 0;
  let coverageTruncated = false;

  const add = ({
    valuePath,
    value,
    url = null,
    retrievedAt = null,
    mediaType = null,
    allowUrlOnly = true,
  }) => {
    if (typeof value !== "string" || value.length === 0) return;
    candidateFragments += 1;
    if (
      fragments.length >= CONTENT_INSPECTION_LIMITS.maxFragments ||
      remainingCharacters < 1
    ) {
      omittedFragments += 1;
      coverageTruncated = true;
      return;
    }
    const matchingSource = typeof url === "string" ? sourcesByUrl.get(url) : null;
    const fallbackSource = !matchingSource && !url && normalizedSources.length === 1
      ? normalizedSources[0]
      : null;
    const source = matchingSource || fallbackSource;
    const sourceUrl = source?.url ?? (allowUrlOnly && typeof url === "string" ? url : null);
    const sourceId = source?.sourceId ?? null;
    const sourceTimestamp = retrievedAt ?? source?.retrievedAt ?? null;
    const sourceType = sourceMediaType(source, mediaType);
    const inspectionMaxCharacters = Math.min(
      CONTENT_INSPECTION_LIMITS.maxCharacters,
      remainingCharacters,
    );
    const fragment = createUntrustedFragment({
      id: "fragment-" + String(fragments.length + 1).padStart(4, "0"),
      valuePath,
      value,
      sourceId,
      sourceUrl,
      retrievedAt: sourceTimestamp,
      mediaType: sourceType,
      provenanceStatus: source
        ? "linked_source_record"
        : sourceUrl
          ? "url_present_without_source_record"
          : "source_missing",
      inspectionMaxCharacters,
    });
    fragments.push(fragment);
    inspectedCharacters += fragment.inspection.inspectedCharacters;
    remainingCharacters -= fragment.inspection.inspectedCharacters;
    if (fragment.inspection.status === "truncated") coverageTruncated = true;
  };

  if (isRecord(data)) {
    if (typeof data.body === "string") {
      add({
        valuePath: "$.data.body",
        value: data.body,
        url: data.finalUrl ?? data.url ?? null,
        mediaType: data.contentType ?? null,
      });
    }

    if (isRecord(data.fields)) {
      const evidence = Array.isArray(data.fieldEvidence) ? data.fieldEvidence : [];
      for (const [field, value] of Object.entries(data.fields)) {
        const fieldEvidence = evidence.find((item) => item?.field === field) ?? null;
        const fieldUrl = fieldEvidence?.url ?? data.url ?? null;
        const fieldMediaType = fieldEvidence?.contentType ?? data.contentType ?? null;
        const basePath = pathForProperty("$.data.fields", field);
        if (typeof value === "string") {
          add({
            valuePath: basePath,
            value,
            url: fieldUrl,
            mediaType: fieldMediaType,
          });
        } else if (Array.isArray(value)) {
          value.forEach((item, index) => {
            if (typeof item !== "string") return;
            add({
              valuePath: basePath + "[" + index + "]",
              value: item,
              url: fieldUrl,
              mediaType: fieldMediaType,
            });
          });
        }
      }
    }

    if (isRecord(data.article) && typeof data.article.textContent === "string") {
      add({
        valuePath: "$.data.article.textContent",
        value: data.article.textContent,
        url: data.url ?? null,
        mediaType: "text/plain",
      });
    }

    if (Array.isArray(data.pages)) {
      data.pages.forEach((page, index) => {
        if (!isRecord(page) || typeof page.body !== "string") return;
        add({
          valuePath: "$.data.pages[" + index + "].body",
          value: page.body,
          url: page.url ?? null,
          retrievedAt: page.retrievedAt ?? null,
          mediaType: page.contentType ?? null,
        });
      });
    }

    if (Array.isArray(data.results)) {
      data.results.forEach((item, index) => {
        if (!isRecord(item)) return;
        for (const property of ["title", "description"]) {
          if (typeof item[property] !== "string" || item[property].length === 0) continue;
          add({
            valuePath: "$.data.results[" + index + "]." + property,
            value: item[property],
            url: item.url ?? null,
          });
        }
      });
    }
  }

  return {
    schemaVersion: 1,
    contentBoundary: UNTRUSTED_CONTENT,
    coverage: {
      status: coverageTruncated ? "truncated" : "complete",
      candidateFragments,
      includedFragments: fragments.length,
      omittedFragments,
      inspectedCharacters,
      maxFragments: CONTENT_INSPECTION_LIMITS.maxFragments,
      maxTotalCharacters: CONTENT_INSPECTION_LIMITS.maxTotalCharacters,
    },
    fragments,
  };
}
NTENT,
    fragments,
  };
}

export function normalizeResult({ data, sources = [], warnings = [], status = "succeeded" }) {
  if (!["succeeded", "partial", "failed"].includes(status)) {
    throw new TypeError("Invalid result status");
  }
  if (!Array.isArray(sources)) throw new TypeError("Sources must be an array.");

  const normalizedSources = sources.map((source, index) => {
    if (
      !source ||
      typeof source.url !== "string" ||
      !URL.canParse(source.url) ||
      !["http:", "https:"].includes(new URL(source.url).protocol)
    ) {
      throw new TypeError("Each source must include a valid HTTP(S) URL");
    }
    return {
      sourceId: "source-" + (index + 1),
      url: source.url,
      retrievedAt: source.retrievedAt || new Date().toISOString(),
      title: source.title || null,
      evidence: Array.isArray(source.evidence) ? source.evidence : [],
    };
  });

  const normalizedData = data ?? null;
  const callerPolicyAndReceipt = buildCallerPolicyAndReceipt(normalizedData, status);
  return {
    status,
    data: normalizedData,
    sources: normalizedSources,
    warnings: [...warnings],
    contentBoundary: UNTRUSTED_CONTENT,
    untrustedContent: buildUntrustedContentEnvelope(normalizedData, normalizedSources),
    ...callerPolicyAndReceipt,
    generatedAt: new Date().toISOString(),
  };
}
