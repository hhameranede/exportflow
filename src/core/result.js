import {
  UNTRUSTED_CONTENT,
  createUntrustedContentEnvelope,
  inspectUntrustedContent,
} from "./content-trust.js";

function getHttpEvidence(source) {
  return Array.isArray(source?.evidence)
    ? source.evidence.find(item => item?.type === "http_response") || null
    : null;
}

function findSourceForUrl(sources, url) {
  return sources.find(source => source.url === url) || sources[0] || null;
}

function createFieldFragment(evidence, index, data, sources) {
  const source = findSourceForUrl(sources, evidence.url);
  const http = getHttpEvidence(source);
  const id = "field-" + String(index + 1);
  const envelope = createUntrustedContentEnvelope({
    id,
    requestedUrl: http?.requestedUrl || data.requestedUrl || data.originalUrl || source?.url,
    finalUrl: http?.finalUrl || evidence.url || data.finalUrl || source?.url,
    retrievedAt: source?.retrievedAt,
    httpStatus: http?.status ?? data.httpStatus,
    contentType: evidence.contentType || http?.contentType,
    responseBytes: http?.bytes ?? data.bytes ?? data.inputBytes,
    responseDigest: http?.responseDigest || data.responseDigest,
    parser: data.parser || ({ html: "html-metadata-parser", json: "JSON.parse", jsonl: "JSON.parse-per-line", txt: "UTF-8 text decoder" }[data.format] || null),
    parserVersion: data.parserVersion,
    extractionMethod: "schema_field_extraction",
    locator: {
      kind: "field",
      field: evidence.field,
      sourceType: evidence.sourceType,
      path: evidence.path,
      blockIndex: evidence.blockIndex ?? null,
      nodeIndex: evidence.nodeIndex ?? null,
      columnIndex: evidence.columnIndex ?? null,
      pageCount: evidence.pageCount ?? null,
      rowCount: evidence.rowCount ?? null,
    },
  });
  return {
    ...envelope,
    inspection: data.contentInspection || null,
  };
}

function createPageFragment(page, index, data, sources) {
  const source = findSourceForUrl(sources, page.url);
  const http = getHttpEvidence(source);
  const inspection = page.contentInspection || inspectUntrustedContent(page.body || "");
  return createUntrustedContentEnvelope({
    id: "crawl-page-" + String(page.seq ?? index + 1),
    requestedUrl: page.requestedUrl || page.url,
    finalUrl: page.finalUrl || page.url,
    retrievedAt: page.retrievedAt || source?.retrievedAt,
    httpStatus: page.status ?? http?.status,
    contentType: page.contentType || http?.contentType,
    responseBytes: page.bytes ?? http?.bytes,
    responseDigest: page.responseDigest || http?.responseDigest,
    extractionMethod: "crawl_page_body",
    locator: {
      kind: "crawl_page",
      sequence: page.seq ?? index + 1,
      depth: page.depth ?? null,
      discoveredFrom: page.discoveredFrom ?? null,
    },
    inspection,
  });
}

export function normalizeResult({data,sources=[],warnings=[],status="succeeded"}) {
 if (![ "succeeded", "partial", "failed" ].includes(status)) throw new TypeError("Invalid result status");
 const normalizedSources=sources.map(source=>{
  if(!source||typeof source.url!=="string"||!URL.canParse(source.url)||!["http:","https:"].includes(new URL(source.url).protocol))throw new TypeError("Each source must include a valid HTTP(S) URL");
  return {url:source.url,retrievedAt:source.retrievedAt||new Date().toISOString(),title:source.title||null,evidence:source.evidence||[]};
 });
 let normalizedData = data ?? null;
 const contentFragments = [];
 if (normalizedData && typeof normalizedData === "object" && !Array.isArray(normalizedData)) {
  if (Array.isArray(normalizedData.fieldEvidence)) {
   const mappedEvidence = normalizedData.fieldEvidence.map((item, index) => {
    const fragment = createFieldFragment(item, index, normalizedData, normalizedSources);
    contentFragments.push(fragment);
    return { ...item, fragmentId: fragment.id };
   });
   normalizedData = { ...normalizedData, fieldEvidence: mappedEvidence };
  }
  if (typeof normalizedData.body === "string") {
   const source = normalizedSources[0] || null;
   const http = getHttpEvidence(source);
   const inspection = normalizedData.contentInspection || inspectUntrustedContent(normalizedData.body);
   contentFragments.push(createUntrustedContentEnvelope({
    id: "http-body-1",
    requestedUrl: normalizedData.requestedUrl || normalizedData.originalUrl || source?.url,
    finalUrl: normalizedData.finalUrl || source?.url,
    retrievedAt: source?.retrievedAt,
    httpStatus: normalizedData.httpStatus ?? http?.status,
    contentType: normalizedData.contentType || http?.contentType,
    responseBytes: normalizedData.bytes ?? http?.bytes,
    responseDigest: normalizedData.responseDigest || http?.responseDigest,
    extractionMethod: "bounded_http_fetch_body",
    locator: { kind: "http_response_body" },
    inspection,
   }));
  }
  if (Array.isArray(normalizedData.pages)) {
   const pages = normalizedData.pages.map((page, index) => {
    if (!page || typeof page !== "object" || typeof page.body !== "string") return page;
    const fragment = createPageFragment(page, index, normalizedData, normalizedSources);
    contentFragments.push(fragment);
    return { ...page, contentEnvelope: fragment };
   });
   normalizedData = { ...normalizedData, pages };
  }
 }
 return {
  status,
  data:normalizedData,
  sources:normalizedSources,
  warnings:[...warnings],
  contentBoundary:UNTRUSTED_CONTENT,
  ...(contentFragments.length ? { contentFragments } : {}),
  generatedAt:new Date().toISOString(),
 };
}
