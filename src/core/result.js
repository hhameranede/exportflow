import {
  CONTENT_INSPECTION_LIMITS,
  createUntrustedFragment,
  UNTRUSTED_CONTENT,
} from "./content-trust.js";

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sourceMediaType(source, fallback = null) {
  const evidence = Array.isArray(source?.evidence) ? source.evidence : [];
  const item = evidence.find((entry) =>
    entry && typeof entry.contentType === "string" && entry.contentType.length > 0
  );
  const value = item?.contentType ?? fallback;
  if (typeof value !== "string" || value.trim().length === 0) return null;
  return value.split(";")[0].trim().toLowerCase() || null;
}

function sourceEvidence(source, type) {
  if (!Array.isArray(source?.evidence)) return null;
  return source.evidence.find((item) => item && item.type === type) ?? null;
}

function buildFragmentProvenance({ source, data, fieldEvidence = null, extractionMethod = null }) {
  const http = sourceEvidence(source, "http_response") ??
    (Array.isArray(source?.evidence)
      ? source.evidence.find((item) => item && typeof item.responseSha256 === "string") ?? null
      : null);
  const parserEvidence = Array.isArray(source?.evidence)
    ? source.evidence.find((item) => item &&
      (typeof item.parser === "string" || typeof item.parserVersion === "string"))
    : null;
  const articleEvidence = sourceEvidence(source, "article_text");
  return {
    httpStatus: http?.status ?? fieldEvidence?.httpStatus ?? data?.httpStatus ?? null,
    responseBytes: http?.bytes ?? fieldEvidence?.responseBytes ?? null,
    responseSha256: http?.responseSha256 ?? http?.sha256 ?? fieldEvidence?.responseSha256 ?? null,
    byteStart: fieldEvidence?.byteStart ?? null,
    byteEnd: fieldEvidence?.byteEnd ?? null,
    extractionMethod: fieldEvidence?.extractionMethod ??
      fieldEvidence?.sourceType ??
      articleEvidence?.method ??
      extractionMethod ??
      null,
    extractionPath: fieldEvidence?.path ?? null,
    parser: parserEvidence?.parser ?? data?.parser ?? null,
    parserVersion: parserEvidence?.parserVersion ?? data?.parserVersion ?? null,
  };
}

function pathForProperty(base, property) {
  if (typeof base !== "string") return null;
  const path = base + "[" + JSON.stringify(property) + "]";
  return path.length <= CONTENT_INSPECTION_LIMITS.maxValuePathCharacters ? path : null;
}

function pathForIndex(base, index) {
  if (typeof base !== "string") return null;
  const path = base + "[" + index + "]";
  return path.length <= CONTENT_INSPECTION_LIMITS.maxValuePathCharacters ? path : null;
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
    : status === "succeeded" && missingFields.length === 0 && missingRequired.length === 0 && data.truncated !== true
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
      truncated: data.truncated === true,
    },
  };
}

export function buildUntrustedContentEnvelope(data, normalizedSources) {
  const fragments = [];
  const sourcesByUrl = new Map();
  const ambiguousSourceUrls = new Set();
  const sourceIndexIncomplete = normalizedSources.length > CONTENT_INSPECTION_LIMITS.maxFragments;
  for (let index = 0; index < normalizedSources.length &&
       index < CONTENT_INSPECTION_LIMITS.maxFragments; index += 1) {
    const source = normalizedSources[index];
    if (sourcesByUrl.has(source.url)) {
      sourcesByUrl.delete(source.url);
      ambiguousSourceUrls.add(source.url);
    } else if (!ambiguousSourceUrls.has(source.url)) {
      sourcesByUrl.set(source.url, source);
    }
  }

  let remainingCharacters = CONTENT_INSPECTION_LIMITS.maxTotalCharacters;
  let inspectedCharacters = 0;
  let candidateFragmentsVisited = 0;
  let traversalStopped = false;
  let coverageTruncated = sourceIndexIncomplete;

  const visitCandidate = () => {
    if (candidateFragmentsVisited >= CONTENT_INSPECTION_LIMITS.maxCandidateValues) {
      traversalStopped = true;
      coverageTruncated = true;
      return false;
    }
    candidateFragmentsVisited += 1;
    return true;
  };

  const visitFieldValue = (value, valuePath, depth, url, mediaType, fieldEvidence = null) => {
    if (!visitCandidate()) return false;
    if (typeof value === "string") {
      if (typeof valuePath !== "string") {
        coverageTruncated = true;
        return true;
      }
      return add({ valuePath, value, url, mediaType, fieldEvidence }, true);
    }
    if (!Array.isArray(value) && !isRecord(value)) return true;
    if (typeof valuePath !== "string" || depth >= CONTENT_INSPECTION_LIMITS.maxValueDepth) {
      coverageTruncated = true;
      return true;
    }

    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        let itemFieldEvidence = fieldEvidence;
        if (isRecord(fieldEvidence?.byteSpansByRow)) {
          const { byteSpansByRow, ...sharedEvidence } = fieldEvidence;
          const byteSpan = byteSpansByRow[String(index)];
          itemFieldEvidence = isRecord(byteSpan)
            ? { ...sharedEvidence, ...byteSpan }
            : sharedEvidence;
        }
        if (!visitFieldValue(
          value[index],
          pathForIndex(valuePath, index),
          depth + 1,
          url,
          mediaType,
          itemFieldEvidence,
        )) {
          return false;
        }
      }
      return true;
    }

    for (const property in value) {
      if (!Object.hasOwn(value, property)) continue;
      if (!visitFieldValue(value[property], pathForProperty(valuePath, property), depth + 1, url, mediaType, fieldEvidence)) {
        return false;
      }
    }
    return true;
  };

  const add = ({
    valuePath,
    value,
    url = null,
    retrievedAt = null,
    mediaType = null,
    fieldEvidence = null,
    extractionMethod = null,
    sourceRecord = null,
  }, candidateAlreadyVisited = false) => {
    if (!candidateAlreadyVisited && !visitCandidate()) return false;
    if (typeof value !== "string" || value.length === 0) return true;
    if (
      fragments.length >= CONTENT_INSPECTION_LIMITS.maxFragments ||
      remainingCharacters < 1
    ) {
      traversalStopped = true;
      coverageTruncated = true;
      return false;
    }

    const matchingSource = typeof url === "string" ? sourcesByUrl.get(url) : null;
    const ambiguousSource = typeof url === "string" && ambiguousSourceUrls.has(url);
    // With a truncated index, no URL can be proven present or absent uniquely.
    const incompleteSourceLookup = typeof url === "string" && sourceIndexIncomplete;
    const fallbackSource = !sourceRecord && !ambiguousSource && !incompleteSourceLookup &&
      !matchingSource && !url && normalizedSources.length === 1
      ? normalizedSources[0]
      : null;
    const source = sourceRecord ?? (
      ambiguousSource || incompleteSourceLookup
        ? null
        : matchingSource ?? fallbackSource
    );
    const sourceUrl = source?.url ?? (typeof url === "string" ? url : null);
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
      provenanceStatus: sourceRecord || source
        ? "linked_source_record"
        : ambiguousSource
          ? "ambiguous_source_records"
          : incompleteSourceLookup
            ? "source_index_incomplete"
            : sourceUrl
              ? "url_present_without_source_record"
              : "source_missing",
      provenance: buildFragmentProvenance({
        source,
        data,
        fieldEvidence,
        extractionMethod,
      }),
      inspectionMaxCharacters,
    });
    fragments.push(fragment);
    inspectedCharacters += fragment.inspection.inspectedCharacters;
    remainingCharacters -= fragment.inspection.inspectedCharacters;
    if (fragment.inspection.status === "truncated") coverageTruncated = true;
    return true;
  };

  if (isRecord(data)) {
    if (typeof data.body === "string") {
      add({
        valuePath: "$.data.body",
        value: data.body,
        url: data.finalUrl ?? data.url ?? null,
        mediaType: data.contentType ?? null,
        extractionMethod: "fetch_body",
      });
    }

    if (!traversalStopped && isRecord(data.fields)) {
      const evidence = Array.isArray(data.fieldEvidence) ? data.fieldEvidence : [];
      const evidenceByField = new Map();
      const evidenceLimit = Math.min(evidence.length, CONTENT_INSPECTION_LIMITS.maxEvidenceEntries);
      for (let index = 0; index < evidenceLimit; index += 1) {
        const item = evidence[index];
        if (typeof item?.field === "string" && !evidenceByField.has(item.field)) {
          evidenceByField.set(item.field, item);
        }
      }
      if (evidence.length > evidenceLimit) coverageTruncated = true;

      for (const field in data.fields) {
        if (!Object.hasOwn(data.fields, field)) continue;
        const fieldEvidence = evidenceByField.get(field) ?? null;
        const fieldUrl = fieldEvidence?.url ?? data.url ?? null;
        const fieldMediaType = fieldEvidence?.contentType ?? data.contentType ?? null;
        const basePath = pathForProperty("$.data.fields", field);
        if (!visitFieldValue(data.fields[field], basePath, 0, fieldUrl, fieldMediaType, fieldEvidence)) break;
        if (traversalStopped) break;
      }
    }

    if (!traversalStopped && isRecord(data.article) &&
        typeof data.article.textContent === "string") {
      add({
        valuePath: "$.data.article.textContent",
        value: data.article.textContent,
        url: data.url ?? null,
        mediaType: "text/plain",
        extractionMethod: data.article.method ?? "article_text",
      });
    }

    if (!traversalStopped && Array.isArray(data.pages)) {
      for (let index = 0; index < data.pages.length; index += 1) {
        if (!visitCandidate()) break;
        const page = data.pages[index];
        if (!isRecord(page) || typeof page.body !== "string") continue;
        if (!add({
          valuePath: "$.data.pages[" + index + "].body",
          value: page.body,
          url: page.url ?? null,
          retrievedAt: page.retrievedAt ?? null,
          mediaType: page.contentType ?? null,
          fieldEvidence: {
            httpStatus: page.status,
            responseBytes: page.bytes,
            responseSha256: page.responseSha256,
          },
          extractionMethod: "crawl_page_body",
        }, true)) break;
      }
    }

    if (!traversalStopped && Array.isArray(data.results)) {
      for (let index = 0; index < data.results.length; index += 1) {
        if (!visitCandidate()) break;
        const item = data.results[index];
        if (!isRecord(item)) continue;
        for (const property of ["title", "description"]) {
          const value = item[property];
          if (typeof value !== "string" || value.length === 0) continue;
          if (!add({
            valuePath: "$.data.results[" + index + "]." + property,
            value,
            url: item.url ?? null,
          })) break;
        }
        if (!traversalStopped && isRecord(item.fields)) {
          const evidence = Array.isArray(item.fieldEvidence) ? item.fieldEvidence : [];
          const evidenceByField = new Map();
          const evidenceLimit = Math.min(evidence.length, CONTENT_INSPECTION_LIMITS.maxEvidenceEntries);
          for (let fieldIndex = 0; fieldIndex < evidenceLimit; fieldIndex += 1) {
            const fieldItem = evidence[fieldIndex];
            if (typeof fieldItem?.field === "string" && !evidenceByField.has(fieldItem.field)) {
              evidenceByField.set(fieldItem.field, fieldItem);
            }
          }
          if (evidence.length > evidenceLimit) coverageTruncated = true;
          for (const field in item.fields) {
            if (!Object.hasOwn(item.fields, field)) continue;
            const fieldEvidence = evidenceByField.get(field) ?? null;
            const fieldUrl = fieldEvidence?.url ?? item.url ?? null;
            const fieldMediaType = fieldEvidence?.contentType ?? item.contentType ?? null;
            const basePath = pathForProperty("$.data.results[" + index + "].fields", field);
            if (!visitFieldValue(item.fields[field], basePath, 0, fieldUrl, fieldMediaType, fieldEvidence)) break;
            if (traversalStopped) break;
          }
        }
        if (traversalStopped) break;
      }
    }
  }

  if (!traversalStopped) {
    for (let index = 0; index < normalizedSources.length; index += 1) {
      const source = normalizedSources[index];
      if (typeof source.title !== "string" || source.title.length === 0) continue;
      if (!add({
        valuePath: "$.sources[" + index + "].title",
        value: source.title,
        url: source.url,
        retrievedAt: source.retrievedAt,
        mediaType: sourceMediaType(source),
        sourceRecord: source,
      })) break;
    }
  }

  return {
    schemaVersion: 1,
    contentBoundary: UNTRUSTED_CONTENT,
    coverage: {
      status: coverageTruncated ? "truncated" : "complete",
      candidateFragmentsVisited,
      includedFragments: fragments.length,
      inspectedCharacters,
      maxFragments: CONTENT_INSPECTION_LIMITS.maxFragments,
      maxCandidateValues: CONTENT_INSPECTION_LIMITS.maxCandidateValues,
      maxEvidenceEntries: CONTENT_INSPECTION_LIMITS.maxEvidenceEntries,
      maxValueDepth: CONTENT_INSPECTION_LIMITS.maxValueDepth,
      maxValuePathCharacters: CONTENT_INSPECTION_LIMITS.maxValuePathCharacters,
      maxTotalCharacters: CONTENT_INSPECTION_LIMITS.maxTotalCharacters,
    },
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
