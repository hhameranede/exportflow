import { fetchPublicResource } from "./http-fetch.js";
import { normalizeResult } from "./result.js";
import { CONTENT_INSPECTION_LIMITS } from "./content-trust.js";
import { CSV_PARSE_LIMITS, CSV_PARSER_VERSION, CsvParserError, parseCsvText } from "./csv-parser.js";
import { extractPdfText, PDF_PARSE_LIMITS, PdfParserError } from "./pdf-parser.js";
import { extractOfficeDocument, OFFICE_DOCUMENT_LIMITS, OfficeDocumentParserError, isOfficeZipContainer } from "./office-document-parser.js";

export const EXTRACTION_LIMITS = Object.freeze({
  maxSchemaBytes: 16_384,
  maxProperties: 20,
  maxSourcesPerField: 8,
  maxSourcePathLength: 160,
  maxJsonLdBlocks: 20,
  maxJsonLdBlockBytes: 131_072,
  maxJsonLdNodes: 100,
  maxJsonLdDepth: 12,
  maxJsonLines: 1_000,
});

function attachResponseBytes(error, responseBytes) {
  if (error && typeof error === "object" && Number.isInteger(responseBytes) && responseBytes >= 0) {
    try { error.responseBytes = responseBytes; } catch {}
  }
  return error;
}

export class ExtractionError extends Error {
  constructor(code, message, httpStatus = 400, responseBytes = null) {
    super(message);
    this.name = "ExtractionError";
    this.code = code;
    this.httpStatus = httpStatus;
    if (Number.isInteger(responseBytes) && responseBytes >= 0) this.responseBytes = responseBytes;
  }
}

const SUPPORTED_TYPES = new Set(["string", "number", "integer", "boolean", "object", "array"]);
const CSV_MIME_TYPES = new Set(["text/csv", "text/tab-separated-values", "text/tsv"]);
const PDF_MIME_TYPE = "application/pdf";
const OCTET_STREAM_MIME_TYPE = "application/octet-stream";
const OFFICE_MIME_TYPES = new Map([
  ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx"],
  ["application/vnd.openxmlformats-officedocument.wordprocessingml.template", "docx"],
  ["application/vnd.ms-word.document.macroenabled.12", "docx"],
  ["application/vnd.ms-word.template.macroenabled.12", "docx"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.template", "xlsx"],
  ["application/vnd.ms-excel.sheet.macroenabled.12", "xlsx"],
  ["application/vnd.ms-excel.template.macroenabled.12", "xlsx"],
  ["application/vnd.openxmlformats-officedocument.presentationml.presentation", "pptx"],
  ["application/vnd.openxmlformats-officedocument.presentationml.slideshow", "pptx"],
  ["application/vnd.openxmlformats-officedocument.presentationml.template", "pptx"],
  ["application/vnd.ms-powerpoint.presentation.macroenabled.12", "pptx"],
  ["application/vnd.ms-powerpoint.template.macroenabled.12", "pptx"],
  ["application/vnd.ms-powerpoint.slideshow.macroenabled.12", "pptx"],
  ["application/vnd.oasis.opendocument.text", "odt"],
  ["application/vnd.oasis.opendocument.text-template", "odt"],
  ["application/vnd.oasis.opendocument.spreadsheet", "ods"],
  ["application/vnd.oasis.opendocument.spreadsheet-template", "ods"],
  ["application/vnd.oasis.opendocument.presentation", "odp"],
  ["application/vnd.oasis.opendocument.presentation-template", "odp"],
  ["application/vnd.oasis.opendocument.graphics", "odg"],
  ["application/vnd.oasis.opendocument.graphics-template", "odg"],
  ["application/epub+zip", "epub"],
  ["application/rtf", "rtf"],
  ["text/rtf", "rtf"],
  ["text/markdown", "md"],
  ["text/x-markdown", "md"],
  ["application/x-tex", "tex"],
  ["text/x-tex", "tex"],
  ["application/x-latex", "tex"],
]);
const DEFAULT_SOURCES = Object.freeze({
  title: ["meta:og:title", "meta:twitter:title", "page:title", "page:h1", "jsonld:headline", "jsonld:name"],
  name: ["jsonld:name", "jsonld:headline", "meta:og:site_name", "page:title"],
  headline: ["jsonld:headline", "meta:og:title", "page:title"],
  description: ["jsonld:description", "meta:description", "meta:og:description"],
  url: ["page:canonical", "jsonld:url", "page:url"],
  image: ["meta:og:image", "jsonld:image"],
  price: ["jsonld:offers.price", "jsonld:price"],
  priceCurrency: ["jsonld:offers.priceCurrency", "jsonld:priceCurrency"],
});

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function byteLength(value) {
  return new TextEncoder().encode(value).byteLength;
}

function validateSourcePath(source) {
  if (typeof source !== "string" || source.length < 1 || source.length > EXTRACTION_LIMITS.maxSourcePathLength) {
    throw new ExtractionError("INVALID_SCHEMA", "Each x-source path must be a non-empty bounded string.");
  }
  const colon = source.indexOf(":");
  const prefix = colon > 0 ? source.slice(0, colon).toLowerCase() : "jsonld";
  const path = colon > 0 ? source.slice(colon + 1) : source;
  if (!["jsonld", "meta", "page", "csv", "pdf", "docx", "xlsx", "pptx", "odt", "ods", "odp", "odg", "epub", "rtf", "md", "tex", "json", "jsonl", "xml", "txt"].includes(prefix) || !path) {
    throw new ExtractionError("INVALID_SCHEMA", "x-source must use jsonld:, meta:, page:, csv:, pdf:, document-format:text, json:, jsonl:, xml:, or txt:.");
  }
  if (prefix === "csv") {
    if (path.trim().length === 0 ||
        path.length > EXTRACTION_LIMITS.maxSourcePathLength ||
        /[\u0000-\u001f\u007f]/.test(path) ||
        ["__proto__", "prototype", "constructor"].includes(path.trim())) {
      throw new ExtractionError("INVALID_SCHEMA", "CSV column names must be bounded and safe.");
    }
    return { sourceType: prefix, path: path.trim(), source };
  }
  if (prefix === "pdf") {
    if (path !== "text") {
      throw new ExtractionError("INVALID_SCHEMA", 'PDF x-source must be exactly "pdf:text".');
    }
    return { sourceType: prefix, path, source };
  }
  if (["docx", "xlsx", "pptx", "odt", "ods", "odp", "odg", "epub", "rtf", "md", "tex"].includes(prefix)) {
    if (path !== "text") {
      throw new ExtractionError("INVALID_SCHEMA", prefix.toUpperCase() + ' x-source must be exactly "' + prefix + ':text".');
    }
    return { sourceType: prefix, path, source };
  }
  if (prefix === "txt") {
    if (path !== "text") {
      throw new ExtractionError("INVALID_SCHEMA", 'TXT x-source must be exactly "txt:text".');
    }
    return { sourceType: prefix, path, source };
  }
  if (prefix === "xml" || prefix === "json") {
    const segments = path.split(".");
    const segmentPattern = prefix === "xml"
      ? /^(?:[A-Za-z_][A-Za-z0-9_.:-]{0,63}|@_[A-Za-z_][A-Za-z0-9_.:-]{0,61}|#text)$/
      : /^[A-Za-z_][A-Za-z0-9_.:-]{0,63}$/;
    if (segments.length > 12 || segments.some((part) =>
      !segmentPattern.test(part) || ["__proto__", "prototype", "constructor"].includes(part)
    )) {
      throw new ExtractionError("INVALID_SCHEMA", "x-source contains an invalid or unsafe " + prefix.toUpperCase() + " path segment.");
    }
    return { sourceType: prefix, path, source };
  }
  const segments = path.split(".");
  const segmentPattern = prefix === "meta"
    ? /^[A-Za-z0-9_@:-]{1,64}$/
    : /^[A-Za-z0-9_@-]{1,64}$/;
  if (segments.length > 12 || segments.some((part) =>
    !segmentPattern.test(part) ||
    ["__proto__", "prototype", "constructor"].includes(part)
  )) {
    throw new ExtractionError("INVALID_SCHEMA", "x-source contains an invalid or unsafe path segment.");
  }
  return { sourceType: prefix, path, source };
}

export function validateExtractionSchema(schema) {
  if (!isPlainObject(schema) || schema.type !== "object" || !isPlainObject(schema.properties)) {
    throw new ExtractionError("INVALID_SCHEMA", "Extraction schema must be an object schema with properties.");
  }

  let serialized;
  try {
    serialized = JSON.stringify(schema);
  } catch {
    throw new ExtractionError("INVALID_SCHEMA", "Extraction schema must be JSON-serializable.");
  }
  if (byteLength(serialized) > EXTRACTION_LIMITS.maxSchemaBytes) {
    throw new ExtractionError("INVALID_SCHEMA", "Extraction schema exceeds the configured size limit.");
  }

  const names = Object.keys(schema.properties);
  if (names.length < 1 || names.length > EXTRACTION_LIMITS.maxProperties) {
    throw new ExtractionError("INVALID_SCHEMA", "Schema must define between 1 and 20 properties.");
  }

  const required = schema.required === undefined ? [] : schema.required;
  if (!Array.isArray(required) || required.length > names.length ||
      required.some((name) => typeof name !== "string" || !Object.hasOwn(schema.properties, name))) {
    throw new ExtractionError("INVALID_SCHEMA", "Schema required must reference declared properties.");
  }

  const fields = [];
  for (const name of names) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name)) {
      throw new ExtractionError("INVALID_SCHEMA", "Schema property names must be simple identifiers.");
    }
    const definition = schema.properties[name];
    if (!isPlainObject(definition) || !SUPPORTED_TYPES.has(definition.type)) {
      throw new ExtractionError("INVALID_SCHEMA", "Unsupported type for property: " + name);
    }
    if (definition.type === "array" && definition.items !== undefined &&
        (!isPlainObject(definition.items) || !SUPPORTED_TYPES.has(definition.items.type) ||
         definition.items.type === "array")) {
      throw new ExtractionError("INVALID_SCHEMA", "Array items must use a supported scalar, object, or array-free type.");
    }

    const rawSources = definition["x-source"] === undefined
      ? (DEFAULT_SOURCES[name] || ["jsonld:" + name])
      : definition["x-source"];
    const sources = typeof rawSources === "string" ? [rawSources] : rawSources;
    if (!Array.isArray(sources) || sources.length < 1 ||
        sources.length > EXTRACTION_LIMITS.maxSourcesPerField) {
      throw new ExtractionError("INVALID_SCHEMA", "Each property must define between 1 and 8 source paths.");
    }
    const validatedSources = sources.map(validateSourcePath);
    if (validatedSources.some((source) => source.sourceType === "txt") && definition.type !== "string") {
      throw new ExtractionError("TXT_STRING_FIELD_REQUIRED", "TXT text extraction fields must be declared as strings.", 422);
    }
    fields.push({
      name,
      type: definition.type,
      itemType: definition.items?.type,
      required: required.includes(name),
      explicitSources: definition["x-source"] !== undefined,
      sources: validatedSources,
    });
  }

  return { fields, required: [...required] };
}

function decodeHtmlEntities(value) {
  return String(value || "").replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match, entity) => {
    const lower = entity.toLowerCase();
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    const number = lower.startsWith("#x")
      ? Number.parseInt(lower.slice(2), 16)
      : Number.parseInt(lower.slice(1), 10);
    return Number.isInteger(number) && number >= 0 && number <= 0x10ffff
      ? String.fromCodePoint(number)
      : match;
  });
}

function parseAttributes(source) {
  const attributes = Object.create(null);
  const regex = /([A-Za-z_:][A-Za-z0-9_:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let match;
  while ((match = regex.exec(source))) {
    attributes[match[1].toLowerCase()] = decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attributes;
}

function parseHtmlMetadataFallback(html) {
  const meta = Object.create(null);
  const jsonLdBlocks = [];
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/<[^>]*>/g, "").trim()) : null;
  const h1Match = /<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/i.exec(html);
  const h1 = h1Match ? decodeHtmlEntities(h1Match[1].replace(/<[^>]*>/g, "").trim()).slice(0, 500) || null : null;
  let canonical = null;

  const metaRegex = /<meta\b([^>]*)>/gi;
  let match;
  while ((match = metaRegex.exec(html))) {
    const attributes = parseAttributes(match[1]);
    const key = (attributes.property || attributes.name || attributes.itemprop || "").toLowerCase();
    if (key && attributes.content !== undefined && meta[key] === undefined) {
      meta[key] = attributes.content;
    }
  }

  const linkRegex = /<link\b([^>]*)>/gi;
  while ((match = linkRegex.exec(html))) {
    const attributes = parseAttributes(match[1]);
    const rel = String(attributes.rel || "").toLowerCase().split(/\s+/);
    if (rel.includes("canonical") && attributes.href) {
      canonical = attributes.href;
      break;
    }
  }

  const scriptRegex = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  while ((match = scriptRegex.exec(html)) && jsonLdBlocks.length < EXTRACTION_LIMITS.maxJsonLdBlocks) {
    const attributes = parseAttributes(match[1]);
    if (String(attributes.type || "").toLowerCase().split(";")[0].trim() === "application/ld+json") {
      jsonLdBlocks.push(match[2]);
    }
  }
  return { title, h1, canonical, meta, jsonLdBlocks };
}

async function parseHtmlMetadata(html) {
  if (typeof HTMLRewriter === "undefined") return parseHtmlMetadataFallback(html);

  const meta = Object.create(null);
  const jsonLdBlocks = [];
  let title = "";
  let h1 = "";
  let h1Started = false;
  let capturingH1 = false;
  let canonical = null;
  const titleHandler = {
    text(chunk) { title += chunk.text; },
  };
  const h1Handler = {
    element(element) {
      if (h1Started) return;
      h1Started = true;
      capturingH1 = true;
      element.onEndTag(() => { capturingH1 = false; });
    },
    text(chunk) {
      if (!capturingH1 || h1.length >= 500) return;
      h1 += chunk.text.slice(0, 500 - h1.length);
    },
  };
  const metaHandler = {
    element(element) {
      const key = (
        element.getAttribute("property") ||
        element.getAttribute("name") ||
        element.getAttribute("itemprop") ||
        ""
      ).toLowerCase();
      const content = element.getAttribute("content");
      if (key && content !== null && meta[key] === undefined) meta[key] = content;
    },
  };
  const linkHandler = {
    element(element) {
      const rel = String(element.getAttribute("rel") || "").toLowerCase().split(/\s+/);
      const href = element.getAttribute("href");
      if (!canonical && rel.includes("canonical") && href) canonical = href;
    },
  };
  let currentBlock = null;
  const jsonLdHandler = {
    element() {
      if (jsonLdBlocks.length >= EXTRACTION_LIMITS.maxJsonLdBlocks) {
        currentBlock = null;
        return;
      }
      currentBlock = { text: "" };
      jsonLdBlocks.push(currentBlock);
    },
    text(chunk) {
      if (currentBlock) currentBlock.text += chunk.text;
    },
  };

  const response = new Response(html, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
  const transformed = new HTMLRewriter()
    .on("title", titleHandler)
    .on("h1", h1Handler)
    .on("meta", metaHandler)
    .on("link[href]", linkHandler)
    .on('script[type="application/ld+json"]', jsonLdHandler)
    .transform(response);
  await transformed.text();

  return {
    title: title.trim() || null,
    h1: h1.trim() || null,
    canonical,
    meta,
    jsonLdBlocks: jsonLdBlocks.map((block) => block.text),
  };
}

export async function extractHtmlPageMetadata(html, pageUrl) {
  const source = typeof html === "string" ? html : "";
  if (!source) return null;

  let parsed;
  try {
    if (typeof HTMLRewriter !== "undefined") {
      const meta = Object.create(null);
      let title = "";
      let heading = "";
      let headingStarted = false;
      let capturingHeading = false;
      let canonical = null;
      const transformed = new HTMLRewriter()
        .on("title", { text(chunk) { if (title.length < 500) title += chunk.text.slice(0, 500 - title.length); } })
        .on("h1", {
          element(element) {
            if (headingStarted) return;
            headingStarted = true;
            capturingHeading = true;
            element.onEndTag(() => { capturingHeading = false; });
          },
          text(chunk) {
            if (capturingHeading && heading.length < 500) heading += chunk.text.slice(0, 500 - heading.length);
          },
        })
        .on("meta", {
          element(element) {
            const key = (element.getAttribute("property") || element.getAttribute("name") ||
              element.getAttribute("itemprop") || "").toLowerCase();
            const content = element.getAttribute("content");
            if (key && content !== null && meta[key] === undefined) meta[key] = content;
          },
        })
        .on("link[href]", {
          element(element) {
            const rel = String(element.getAttribute("rel") || "").toLowerCase().split(/\s+/);
            const href = element.getAttribute("href");
            if (!canonical && rel.includes("canonical") && href) canonical = href;
          },
        })
        .transform(new Response(source, { headers: { "content-type": "text/html; charset=utf-8" } }));
      await transformed.text();
      parsed = { title: title.trim() || null, h1: heading.trim() || null, canonical, meta };
    } else {
      parsed = parseHtmlMetadataFallback(source);
    }
  } catch {
    parsed = parseHtmlMetadataFallback(source);
  }

  const clean = (value, limit = 500) => typeof value === "string"
    ? value.replace(/\s+/g, " ").trim().slice(0, limit) || null
    : null;
  const meta = parsed.meta || {};
  let canonical = null;
  if (typeof parsed.canonical === "string" && parsed.canonical.trim()) {
    try {
      const resolved = new URL(parsed.canonical, pageUrl || "https://invalid.example/");
      if (resolved.protocol === "http:" || resolved.protocol === "https:") canonical = resolved.href;
    } catch {}
  }
  const result = {
    title: clean(parsed.title || meta["og:title"]),
    heading: clean(parsed.h1),
    description: clean(meta.description || meta["og:description"] || meta["twitter:description"], 1_000),
    siteName: clean(meta["og:site_name"], 200),
    canonical,
  };
  return Object.values(result).some((value) => value !== null) ? Object.freeze(result) : null;
}

function collectJsonLdNodes(blocks, warnings) {
  const nodes = [];
  for (let blockIndex = 0; blockIndex < blocks.length &&
       blockIndex < EXTRACTION_LIMITS.maxJsonLdBlocks; blockIndex++) {
    const raw = String(blocks[blockIndex] || "");
    if (!raw.trim()) continue;
    if (byteLength(raw) > EXTRACTION_LIMITS.maxJsonLdBlockBytes) {
      warnings.push("A JSON-LD block exceeded the configured size limit and was skipped.");
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      warnings.push("A JSON-LD block was invalid JSON and was skipped.");
      continue;
    }
    const visit = (value, depth) => {
      if (nodes.length >= EXTRACTION_LIMITS.maxJsonLdNodes ||
          depth > EXTRACTION_LIMITS.maxJsonLdDepth) return;
      if (Array.isArray(value)) {
        for (const item of value) visit(item, depth + 1);
        return;
      }
      if (!isPlainObject(value)) return;
      nodes.push({ value, blockIndex, nodeIndex: nodes.length });
      if (Array.isArray(value["@graph"])) visit(value["@graph"], depth + 1);
    };
    visit(parsed, 0);
  }
  return nodes;
}

function readPath(root, path) {
  const segments = path.split(".");
  const walk = (value, index) => {
    if (index >= segments.length) return value;
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = walk(item, index);
        if (found !== undefined && found !== null) return found;
      }
      return undefined;
    }
    if (!isPlainObject(value) || !Object.hasOwn(value, segments[index])) return undefined;
    return walk(value[segments[index]], index + 1);
  };
  return walk(root, 0);
}

function coerceScalar(value, expectedType) {
  if (expectedType === "string" && isPlainObject(value)) {
    const candidate = value.name ?? value.url ?? value.contentUrl;
    if (typeof candidate === "string") return candidate;
  }
  if (expectedType === "number" || expectedType === "integer") {
    if (typeof value === "string" && value.trim() !== "" &&
        /^-?(?:\d+\.?\d*|\.\d+)$/.test(value.trim())) {
      value = Number(value);
    }
  }
  if (expectedType === "boolean" && typeof value === "string") {
    if (value.trim().toLowerCase() === "true") value = true;
    else if (value.trim().toLowerCase() === "false") value = false;
  }
  if (expectedType === "array" && !Array.isArray(value)) return undefined;
  if (expectedType === "object" && !isPlainObject(value)) return undefined;
  if (expectedType === "string" && typeof value !== "string") return undefined;
  if (expectedType === "number" && (typeof value !== "number" || !Number.isFinite(value))) return undefined;
  if (expectedType === "integer" && (typeof value !== "number" || !Number.isSafeInteger(value))) return undefined;
  if (expectedType === "boolean" && typeof value !== "boolean") return undefined;
  return value;
}

function normalizeArray(value, itemType) {
  if (!Array.isArray(value)) return undefined;
  if (!itemType) return value;
  const output = [];
  for (const item of value) {
    const normalized = coerceScalar(item, itemType);
    if (normalized === undefined) return undefined;
    output.push(normalized);
  }
  return output;
}

function resolveFieldValue(field, nodes, metadata, page) {
  for (const source of field.sources) {
    let value;
    let evidence;
    if (source.sourceType === "json" || source.sourceType === "jsonl") {
      value = readPath(metadata.jsonDocument, source.path);
      if (value !== undefined && value !== null) {
        evidence = { field: field.name, sourceType: source.sourceType, path: source.path };
      }
    } else if (source.sourceType === "xml") {
      value = readPath(metadata.xmlDocument, source.path);
      if (value !== undefined && value !== null) {
        evidence = { field: field.name, sourceType: "xml", path: source.path };
      }
    } else if (source.sourceType === "txt") {
      value = source.path === "text" ? metadata.textDocument : undefined;
      if (value !== undefined && value !== null) {
        evidence = { field: field.name, sourceType: "txt", path: "text" };
      }
    } else if (source.sourceType === "jsonld") {
      for (const node of nodes) {
        value = readPath(node.value, source.path);
        if (value === undefined || value === null) continue;
        evidence = {
          field: field.name,
          sourceType: "jsonld",
          path: source.path,
          blockIndex: node.blockIndex,
          nodeIndex: node.nodeIndex,
        };
        break;
      }
    } else if (source.sourceType === "meta") {
      value = metadata.meta[source.path.toLowerCase()];
      if (value !== undefined && value !== null) {
        evidence = { field: field.name, sourceType: "meta", path: source.path };
      }
    } else {
      value = page[source.path.toLowerCase()];
      if (value !== undefined && value !== null) {
        evidence = { field: field.name, sourceType: "page", path: source.path };
      }
    }

    if (value === undefined || value === null) continue;
    const normalized = field.type === "array"
      ? normalizeArray(value, field.itemType)
      : coerceScalar(value, field.type);
    if (normalized === undefined) continue;
    return { value: normalized, evidence };
  }
  return null;
}

function buildExtracted({ metadata, nodes, url, contentType, schema, warnings = [] }) {
  const checkedSchema = validateExtractionSchema(schema);
  const data = {};
  const fieldEvidence = [];
  const missingFields = [];
  const missingRequired = [];
  const page = {
    title: metadata.title,
    h1: metadata.h1,
    canonical: metadata.canonical ? safeCanonical(metadata.canonical, url) : null,
    url,
    description: metadata.meta.description || metadata.meta["og:description"] || null,
  };

  for (const field of checkedSchema.fields) {
    const resolved = resolveFieldValue(field, nodes, metadata, page);
    if (!resolved) {
      missingFields.push(field.name);
      if (field.required) missingRequired.push(field.name);
      continue;
    }
    data[field.name] = resolved.value;
    fieldEvidence.push({
      ...resolved.evidence,
      url,
      contentType: contentType || null,
    });
  }

  const status = Object.keys(data).length === 0
    ? "failed"
    : (missingFields.length || missingRequired.length ? "partial" : "succeeded");
  const outputWarnings = [...warnings];
  if (missingFields.length) {
    outputWarnings.push("Some schema fields could not be extracted: " + missingFields.join(", ") + ".");
  }
  if (missingRequired.length) {
    outputWarnings.push("Required schema fields are missing: " + missingRequired.join(", ") + ".");
  }

  return {
    status,
    data,
    fieldEvidence,
    missingFields,
    missingRequired,
    warnings: outputWarnings,
    schemaProperties: checkedSchema.fields.map((field) => field.name),
  };
}


function buildCsvExtracted({ parsed, url, contentType, schema, checkedSchema: validatedSchema }) {
  const checkedSchema = validatedSchema ?? validateExtractionSchema(schema);
  const data = {};
  const fieldEvidence = [];
  const missingFields = [];
  const missingRequired = [];
  const warnings = parsed.errors.map((error) =>
    "CSV parser reported " + error.code +
    (Number.isInteger(error.row) ? " at row index " + error.row : "") + "."
  );
  const headerIndexes = new Map(parsed.headers.map((header, index) => [header, index]));

  for (const field of checkedSchema.fields) {
    const csvSources = field.sources.filter((source) => source.sourceType === "csv");
    const usesCsvMapping = csvSources.length > 0 || !field.explicitSources;
    if (usesCsvMapping && (field.type !== "array" || field.itemType !== "string")) {
      throw new ExtractionError(
        "CSV_ARRAY_FIELD_REQUIRED",
        "CSV schema fields must be arrays of strings to preserve source values.",
        422,
      );
    }

    const selectedSource = csvSources.find((source) => headerIndexes.has(source.path));
    const columnName = selectedSource?.path ?? (!field.explicitSources ? field.name : null);
    const columnIndex = columnName === null ? undefined : headerIndexes.get(columnName);

    if (!columnName || columnIndex === undefined) {
      missingFields.push(field.name);
      if (field.required) missingRequired.push(field.name);
      continue;
    }

    const values = parsed.rows.map((row) =>
      Object.hasOwn(row, columnName) && typeof row[columnName] === "string"
        ? row[columnName]
        : ""
    );
    data[field.name] = values;
    const byteSpansByRow = Object.create(null);
    const cellByteSpans = Array.isArray(parsed.cellByteSpans) ? parsed.cellByteSpans : null;
    if (cellByteSpans) {
      for (let rowIndex = 0; rowIndex < values.length; rowIndex += 1) {
        const span = cellByteSpans[rowIndex]?.[columnIndex];
        if (span) byteSpansByRow[String(rowIndex)] = {
          byteStart: span.byteStart,
          byteEnd: span.byteEnd,
        };
      }
    }
    fieldEvidence.push({
      field: field.name,
      sourceType: "csv",
      path: columnName,
      columnIndex,
      rowCount: values.length,
      ...(Object.keys(byteSpansByRow).length ? { byteSpansByRow } : {}),
      url,
      contentType: contentType || null,
    });
  }

  if (parsed.truncated) warnings.push("CSV row output was truncated at the configured row limit.");
  if (missingFields.length) warnings.push("Some CSV columns were not found: " + missingFields.join(", ") + ".");
  if (missingRequired.length) warnings.push("Required CSV columns are missing: " + missingRequired.join(", ") + ".");

  const status = Object.keys(data).length === 0
    ? "failed"
    : (missingFields.length || missingRequired.length || parsed.status === "partial" || parsed.truncated
      ? "partial"
      : "succeeded");

  return {
    status,
    data,
    inputBytes: parsed.inputBytes,
    delimiter: parsed.delimiter,
    headers: parsed.headers,
    rowCount: parsed.rowCount,
    truncated: parsed.truncated,
    parseErrors: parsed.errors,
    fieldEvidence,
    missingFields,
    missingRequired,
    warnings,
    schemaProperties: checkedSchema.fields.map((field) => field.name),
  };
}

function buildPdfExtracted({ parsed, url, contentType, schema }) {
  const checkedSchema = validateExtractionSchema(schema);
  const data = {};
  const fieldEvidence = [];
  const missingFields = [];
  const missingRequired = [];

  for (const field of checkedSchema.fields) {
    const selectedSource = field.sources.find((source) => source.sourceType === "pdf");
    if (!selectedSource) {
      missingFields.push(field.name);
      if (field.required) missingRequired.push(field.name);
      continue;
    }
    if (field.type !== "string") {
      throw new ExtractionError(
        "PDF_STRING_FIELD_REQUIRED",
        "PDF text extraction fields must be declared as strings.",
        422,
      );
    }
    data[field.name] = parsed.text;
    fieldEvidence.push({
      field: field.name,
      sourceType: "pdf",
      path: "text",
      pageCount: parsed.totalPages,
      characters: parsed.text.length,
      truncated: parsed.truncated,
      url,
      contentType: contentType || null,
    });
  }

  const warnings = [];
  if (missingFields.length) warnings.push("PDF text was not mapped to these fields: " + missingFields.join(", ") + ".");
  if (missingRequired.length) warnings.push("Required PDF fields are missing: " + missingRequired.join(", ") + ".");
  if (parsed.truncated) warnings.push("PDF text was truncated at the configured output limit.");
  const status = Object.keys(data).length === 0
    ? "failed"
    : (missingFields.length || missingRequired.length || parsed.truncated ? "partial" : "succeeded");

  return {
    status,
    data,
    fieldEvidence,
    missingFields,
    missingRequired,
    warnings,
    schemaProperties: checkedSchema.fields.map((field) => field.name),
  };
}

function buildOfficeExtracted({ parsed, url, contentType, schema }) {
  const checkedSchema = validateExtractionSchema(schema);
  const data = {};
  const fieldEvidence = [];
  const missingFields = [];
  const missingRequired = [];

  for (const field of checkedSchema.fields) {
    const selectedSource = field.sources.find((source) => source.sourceType === parsed.format);
    if (!selectedSource) {
      missingFields.push(field.name);
      if (field.required) missingRequired.push(field.name);
      continue;
    }
    if (field.type !== "string") {
      throw new ExtractionError(
        "OFFICE_STRING_FIELD_REQUIRED",
        "Document text extraction fields must be declared as strings.",
        422,
      );
    }
    data[field.name] = parsed.text;
    fieldEvidence.push({
      field: field.name,
      sourceType: parsed.format,
      path: "text",
      characters: parsed.text.length,
      truncated: parsed.truncated,
      ...(parsed.sheetCount !== null ? { sheetCount: parsed.sheetCount } : {}),
      url,
      contentType: contentType || null,
    });
  }

  const warnings = [];
  if (missingFields.length) warnings.push("Office document text was not mapped to these fields: " + missingFields.join(", ") + ".");
  if (missingRequired.length) warnings.push("Required Office document fields are missing: " + missingRequired.join(", ") + ".");
  if (parsed.truncated) warnings.push("Office document text was truncated at the configured output limit.");
  if (parsed.warningCount > 0) warnings.push("The Office parser reported " + parsed.warningCount + " non-fatal document issue(s).");
  const status = Object.keys(data).length === 0
    ? "failed"
    : (missingFields.length || missingRequired.length || parsed.truncated || parsed.warningCount > 0
      ? "partial"
      : "succeeded");

  return {
    status, data, fieldEvidence, missingFields, missingRequired, warnings,
    schemaProperties: checkedSchema.fields.map((field) => field.name),
  };
}

function safeCanonical(canonical, baseUrl) {
  try {
    const url = new URL(canonical, baseUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function extractFromStructuredSources({ html, json, url, contentType, schema }) {
  const metadata = typeof html === "string"
    ? parseHtmlMetadataFallback(html)
    : { title: null, canonical: null, meta: {}, jsonLdBlocks: [] };
  if (json !== undefined) metadata.jsonDocument = json;
  const blocks = metadata.jsonLdBlocks.slice();
  if (json !== undefined) blocks.push(JSON.stringify(json));
  const warnings = [];
  const nodes = collectJsonLdNodes(blocks, warnings);
  return buildExtracted({ metadata, nodes, url, contentType, schema, warnings });
}

export async function extractStructuredData(input, options = {}) {
  if (!isPlainObject(input)) {
    throw new ExtractionError("INVALID_INPUT", "Extraction input must be an object.");
  }
  const url = input.url;
  const schema = validateExtractionSchema(input.schema);
  if (input.includeArticle !== undefined && typeof input.includeArticle !== "boolean") {
    throw new ExtractionError("INVALID_INCLUDE_ARTICLE", "includeArticle must be a boolean.");
  }
  const includeArticle = input.includeArticle === true;
  const fetchResource = options.fetchResource || fetchPublicResource;
  const response = await fetchResource(url, {
    maxBytes: options.maxBytes ?? PDF_PARSE_LIMITS.maxInputBytes,
    timeoutMs: options.timeoutMs ?? 8_000,
    maxRedirects: options.maxRedirects ?? 3,
    responseMode: "extract",
    cacheMode: input.cacheMode ?? options.cacheMode ?? "default",
    ...(typeof options.fetchImpl === "function" ? { fetchImpl: options.fetchImpl } : {}),
    ...(typeof options.userAgent === "string" ? { userAgent: options.userAgent } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(typeof options.onUsageReceipt === "function" ? { onUsageReceipt: options.onUsageReceipt } : {}),
  });
  try {
  if (response.status < 200 || response.status >= 300) {
    return normalizeResult({
      status: "failed",
      data: {
        url: response.finalUrl || url,
        httpStatus: response.status,
        bytes: response.bytes,
        cacheStatus: response.cacheStatus ?? null,
        fields: {},
        missingFields: schema.fields.map((field) => field.name),
        fieldEvidence: [],
      },
      sources: [{
        url: response.finalUrl || url,
        retrievedAt: response.retrievedAt,
        title: null,
        evidence: [{
          type: "http_response",
          status: response.status,
          contentType: response.contentType,
          bytes: response.bytes ?? null,
          responseSha256: response.responseSha256 ?? null,
          cacheStatus: response.cacheStatus ?? null,
        }],
      }],
      warnings: ["Source returned HTTP " + response.status + "; extraction was not attempted."],
    });
  }

  const mime = String(response.contentType || "").split(";")[0].trim().toLowerCase();
  const responseBodyBytes = response.bodyBytes instanceof Uint8Array
    ? response.bodyBytes
    : response.bodyBytes instanceof ArrayBuffer
      ? new Uint8Array(response.bodyBytes)
      : null;
  const hasPdfSignature = responseBodyBytes?.byteLength >= 5 &&
    responseBodyBytes[0] === 0x25 && responseBodyBytes[1] === 0x50 &&
    responseBodyBytes[2] === 0x44 && responseBodyBytes[3] === 0x46 &&
    responseBodyBytes[4] === 0x2d;
  const isPdfPayload = mime === PDF_MIME_TYPE ||
    (mime === OCTET_STREAM_MIME_TYPE && hasPdfSignature);
  if (isPdfPayload) {
    if (mime === OCTET_STREAM_MIME_TYPE && !responseBodyBytes) {
      throw new ExtractionError(
        "UNSUPPORTED_CONTENT_TYPE",
        "Generic binary responses are not accepted as PDFs without a signature-checkable byte body.",
        415,
      );
    }
    let parsedPdf;
    try {
      parsedPdf = await extractPdfText(responseBodyBytes, { contentType: mime });
    } catch (error) {
      if (error instanceof PdfParserError) {
        throw new ExtractionError(error.code, error.message, error.httpStatus, response.bytes);
      }
      throw attachResponseBytes(error, response.bytes);
    }
    let extractedPdf;
    try {
      extractedPdf = buildPdfExtracted({
        parsed: parsedPdf,
        url: response.finalUrl || url,
        contentType: response.contentType,
        schema: input.schema,
      });
    } catch (error) {
      throw attachResponseBytes(error, response.bytes);
    }
    const pdfSource = {
      url: response.finalUrl || url,
      retrievedAt: response.retrievedAt,
      title: null,
      evidence: [
        {
          type: "http_response",
          status: response.status,
          contentType: response.contentType,
          bytes: response.bytes,
          responseSha256: response.responseSha256 ?? null,
          cacheStatus: response.cacheStatus ?? null,
        },
        {
          type: "pdf_document",
          parser: parsedPdf.parser,
          parserVersion: parsedPdf.parserVersion,
          totalPages: parsedPdf.totalPages,
          characters: parsedPdf.text.length,
          truncated: parsedPdf.truncated,
        },
        ...extractedPdf.fieldEvidence.map((item) => ({
          type: "extracted_field",
          field: item.field,
          sourceType: item.sourceType,
          path: item.path,
          pageCount: item.pageCount,
          characters: item.characters,
          truncated: item.truncated,
        })),
      ],
    };
    return normalizeResult({
      status: extractedPdf.status,
      data: {
        url: response.finalUrl || url,
        httpStatus: response.status,
        cacheStatus: response.cacheStatus ?? null,
        format: "pdf",
        parser: parsedPdf.parser,
        parserVersion: parsedPdf.parserVersion,
        inputBytes: response.bytes,
        totalPages: parsedPdf.totalPages,
        characters: parsedPdf.text.length,
        truncated: parsedPdf.truncated,
        fields: extractedPdf.data,
        fieldEvidence: extractedPdf.fieldEvidence,
        missingFields: extractedPdf.missingFields,
        missingRequired: extractedPdf.missingRequired,
        schemaProperties: extractedPdf.schemaProperties,
        ...(includeArticle ? { article: { status: "not_applicable", method: "mozilla-readability" } } : {}),
      },
      sources: [pdfSource],
      warnings: extractedPdf.warnings,
    });
  }


  const expectedOfficeFormat = OFFICE_MIME_TYPES.get(mime) || null;
  const isZipContainerMime = mime === OCTET_STREAM_MIME_TYPE ||
    mime === "application/zip" || mime === "application/x-zip-compressed";
  const isOfficeCandidate = Boolean(expectedOfficeFormat) ||
    (isZipContainerMime && isOfficeZipContainer(responseBodyBytes));
  if (isOfficeCandidate) {
    const officeInputBytes = responseBodyBytes || new TextEncoder().encode(String(response.body || ""));
    if (!officeInputBytes.byteLength) {
      throw new ExtractionError(
        "OFFICE_INVALID_INPUT",
        "The document response did not contain a readable body.",
        415,
        response.bytes,
      );
    }
    let parsedOffice;
    try {
      parsedOffice = await extractOfficeDocument(officeInputBytes, {
        expectedFormat: expectedOfficeFormat,
        signal: options.signal,
        officeParser: options.officeParser,
      });
    } catch (error) {
      if (error instanceof OfficeDocumentParserError) {
        throw new ExtractionError(error.code, error.message, error.httpStatus, response.bytes);
      }
      throw attachResponseBytes(error, response.bytes);
    }
    let extractedOffice;
    try {
      extractedOffice = buildOfficeExtracted({
        parsed: parsedOffice,
        url: response.finalUrl || url,
        contentType: response.contentType,
        schema: input.schema,
      });
    } catch (error) {
      throw attachResponseBytes(error, response.bytes);
    }
    const officeSource = {
      url: response.finalUrl || url,
      retrievedAt: response.retrievedAt,
      title: null,
      evidence: [
        {
          type: "http_response",
          status: response.status,
          contentType: response.contentType,
          bytes: response.bytes,
          responseSha256: response.responseSha256 ?? null,
          cacheStatus: response.cacheStatus ?? null,
        },
        {
          type: "office_document",
          format: parsedOffice.format,
          parser: parsedOffice.parser,
          parserVersion: parsedOffice.parserVersion,
          characters: parsedOffice.characters,
          truncated: parsedOffice.truncated,
          ...(parsedOffice.sheetCount !== null ? { sheetCount: parsedOffice.sheetCount } : {}),
          warningCount: parsedOffice.warningCount,
        },
        ...extractedOffice.fieldEvidence.map((item) => ({
          type: "extracted_field",
          field: item.field,
          sourceType: item.sourceType,
          path: item.path,
          characters: item.characters,
          truncated: item.truncated,
        })),
      ],
    };
    return normalizeResult({
      status: extractedOffice.status,
      data: {
        url: response.finalUrl || url,
        httpStatus: response.status,
        cacheStatus: response.cacheStatus ?? null,
        format: parsedOffice.format,
        parser: parsedOffice.parser,
        parserVersion: parsedOffice.parserVersion,
        inputBytes: response.bytes,
        characters: parsedOffice.characters,
        truncated: parsedOffice.truncated,
        ...(parsedOffice.sheetCount !== null ? { sheetCount: parsedOffice.sheetCount } : {}),
        fields: extractedOffice.data,
        fieldEvidence: extractedOffice.fieldEvidence,
        missingFields: extractedOffice.missingFields,
        missingRequired: extractedOffice.missingRequired,
        schemaProperties: extractedOffice.schemaProperties,
        ...(includeArticle ? { article: { status: "not_applicable", method: "mozilla-readability" } } : {}),
      },
      sources: [officeSource],
      warnings: extractedOffice.warnings,
    });
  }

  if (CSV_MIME_TYPES.has(mime)) {
    const checkedCsvSchema = validateExtractionSchema(input.schema);
    const csvSpanColumnGroups = [];
    for (const field of checkedCsvSchema.fields) {
      const csvSources = field.sources.filter((source) => source.sourceType === "csv");
      if (csvSources.length > 0) {
        csvSpanColumnGroups.push(csvSources.map((source) => source.path));
      } else if (!field.explicitSources) {
        csvSpanColumnGroups.push([field.name]);
      }
    }
    let parsedCsv;
    try {
      parsedCsv = parseCsvText(response.body, {
        ...(Number.isInteger(response.bytes) ? { inputBytes: response.bytes } : {}),
        ...(response.bodyBytes instanceof Uint8Array ? {
          sourceBytes: response.bodyBytes,
          spanColumnGroups: csvSpanColumnGroups,
          maxSpanCells: CONTENT_INSPECTION_LIMITS.maxFragments,
          maxCandidateValues: CONTENT_INSPECTION_LIMITS.maxCandidateValues,
        } : {}),
      });
    } catch (error) {
      if (error instanceof CsvParserError) {
        throw new ExtractionError(error.code, error.message, error.httpStatus);
      }
      throw error;
    }
    const extractedCsv = buildCsvExtracted({
      parsed: parsedCsv,
      url: response.finalUrl || url,
      contentType: response.contentType,
      schema: input.schema,
      checkedSchema: checkedCsvSchema,
    });
    const csvSource = {
      url: response.finalUrl || url,
      retrievedAt: response.retrievedAt,
      title: null,
      evidence: [
        {
          type: "http_response",
          status: response.status,
          contentType: response.contentType,
          bytes: response.bytes,
          responseSha256: response.responseSha256 ?? null,
          cacheStatus: response.cacheStatus ?? null,
        },
        {
          type: "csv_table",
          parser: parsedCsv.method,
          parserVersion: CSV_PARSER_VERSION,
          headers: parsedCsv.headers,
          rowCount: parsedCsv.rowCount,
          truncated: parsedCsv.truncated,
        },
        ...extractedCsv.fieldEvidence.map((item) => ({
          type: "extracted_field",
          field: item.field,
          sourceType: item.sourceType,
          path: item.path,
          columnIndex: item.columnIndex,
          rowCount: item.rowCount,
        })),
      ],
    };
    return normalizeResult({
      status: extractedCsv.status,
      data: {
        url: response.finalUrl || url,
        httpStatus: response.status,
        cacheStatus: response.cacheStatus ?? null,
        format: mime === "text/tab-separated-values" || mime === "text/tsv" ? "tsv" : "csv",
        parser: parsedCsv.method,
        parserVersion: CSV_PARSER_VERSION,
        inputBytes: extractedCsv.inputBytes,
        delimiter: extractedCsv.delimiter,
        headers: extractedCsv.headers,
        rowCount: extractedCsv.rowCount,
        truncated: extractedCsv.truncated,
        parseErrors: extractedCsv.parseErrors,
        fields: extractedCsv.data,
        fieldEvidence: extractedCsv.fieldEvidence,
        missingFields: extractedCsv.missingFields,
        missingRequired: extractedCsv.missingRequired,
        schemaProperties: extractedCsv.schemaProperties,
        ...(includeArticle ? { article: { status: "not_applicable", method: "mozilla-readability" } } : {}),
      },
      sources: [csvSource],
      warnings: extractedCsv.warnings,
    });
  }

  const isJsonLinesDocument = ["application/x-ndjson", "application/ndjson", "application/jsonl", "text/x-ndjson"].includes(mime);
  const isJsonDocument = mime === "application/json" || mime === "application/ld+json" || mime.endsWith("+json");
  const isXmlDocument = mime === "application/xml" || mime === "text/xml" ||
    (mime.endsWith("+xml") && mime !== "application/xhtml+xml");
  const isPlainTextDocument = mime === "text/plain";
  const isHtmlDocument = mime === "text/html" || mime === "application/xhtml+xml";
  if (!isHtmlDocument && !isJsonDocument && !isJsonLinesDocument && !isXmlDocument && !isPlainTextDocument) {
    throw new ExtractionError("UNSUPPORTED_CONTENT_TYPE", "Structured extraction supports HTML, JSON, XML, TXT and the supported document formats.", 415);
  }

  let metadata;
  let format = "html";
  const warnings = [];
  if (isJsonLinesDocument) {
    const lines = String(response.body || "").split(/\r?\n/).filter((line) => line.trim().length > 0);
    if (lines.length > EXTRACTION_LIMITS.maxJsonLines) {
      throw new ExtractionError("JSONL_TOO_MANY_RECORDS", "JSONL input exceeds the 1,000-record extraction limit.", 413, response.bytes);
    }
    const records = [];
    for (let index = 0; index < lines.length; index += 1) {
      try {
        records.push(JSON.parse(lines[index]));
      } catch {
        throw new ExtractionError("INVALID_JSONL_SOURCE", "JSONL contains an invalid JSON record at line " + (index + 1) + ".", 502, response.bytes);
      }
    }
    format = "jsonl";
    metadata = {
      title: null,
      canonical: null,
      meta: {},
      jsonDocument: { records },
      jsonLdBlocks: [],
    };
  } else if (isJsonDocument) {
    let parsed;
    try {
      parsed = JSON.parse(response.body);
    } catch {
      throw new ExtractionError("INVALID_JSON_SOURCE", "The source response was not valid JSON.", 502);
    }
    format = "json";
    metadata = {
      title: null,
      canonical: null,
      meta: {},
      jsonDocument: parsed,
      jsonLdBlocks: [JSON.stringify(parsed)],
    };
  } else if (isXmlDocument) {
    try {
      const { parseXmlDocument } = await import("./xml-document-parser.js");
      const parsed = parseXmlDocument(response.body);
      format = "xml";
      metadata = {
        title: null,
        canonical: null,
        meta: {},
        xmlDocument: parsed.document,
        jsonLdBlocks: [],
        xmlParse: parsed,
      };
    } catch (error) {
      if (error?.code === "XML_DTD_UNSUPPORTED" ||
          error?.code === "XML_INVALID_DOCUMENT" ||
          error?.code === "XML_INPUT_TOO_LARGE" ||
          error?.code === "XML_NODE_LIMIT" ||
          error?.code === "XML_DEPTH_LIMIT" ||
          error?.code === "XML_OUTPUT_TOO_LARGE") {
        throw new ExtractionError(error.code, error.message, error.httpStatus || 422, response.bytes);
      }
      throw attachResponseBytes(error, response.bytes);
    }
  } else if (isPlainTextDocument) {
    format = "txt";
    const text = String(response.body || "");
    const maxTextCharacters = 65_536;
    metadata = {
      title: null,
      canonical: null,
      meta: {},
      jsonLdBlocks: [],
      textDocument: text.slice(0, maxTextCharacters),
      textTruncated: text.length > maxTextCharacters,
    };
    if (metadata.textTruncated) warnings.push("TXT content was truncated at the 65,536-character extraction limit.");
  } else {
    metadata = await parseHtmlMetadata(response.body);
  }
  const nodes = collectJsonLdNodes(metadata.jsonLdBlocks, warnings);
  const extracted = buildExtracted({
    metadata,
    nodes,
    url: response.finalUrl || url,
    contentType: response.contentType,
    schema: input.schema,
    warnings,
  });

  const resultWarnings = [...extracted.warnings];
  const sourceEvidence = [
    {
      type: "http_response",
      status: response.status,
      contentType: response.contentType,
      bytes: response.bytes,
      responseSha256: response.responseSha256 ?? null,
      cacheStatus: response.cacheStatus ?? null,
    },
    ...extracted.fieldEvidence.map((item) => ({
      type: "extracted_field",
      field: item.field,
      sourceType: item.sourceType,
      path: item.path,
      blockIndex: item.blockIndex,
      nodeIndex: item.nodeIndex,
    })),
  ];
  let article;
  if (includeArticle) {
    if (isHtmlDocument) {
      try {
        const { extractReadableArticle } = await import("./readability-article.js");
        const parsedArticle = extractReadableArticle(response.body, {
          url: response.finalUrl || url,
          maxTextCharacters: 20_000,
        });
        article = {
          status: parsedArticle.status,
          method: parsedArticle.method,
          title: parsedArticle.title,
          textContent: parsedArticle.textContent,
          length: parsedArticle.length,
          excerpt: parsedArticle.excerpt,
          byline: parsedArticle.byline,
          siteName: parsedArticle.siteName,
          language: parsedArticle.language,
          truncated: parsedArticle.truncated,
        };
        sourceEvidence.push({
          type: "article_text",
          method: parsedArticle.method,
          status: parsedArticle.status,
          characters: parsedArticle.textContent.length,
          truncated: parsedArticle.truncated,
        });
        if (parsedArticle.status === "no_article") {
          resultWarnings.push("No main article text was found in the source HTML.");
        }
      } catch (error) {
        article = {
          status: "unavailable",
          method: "mozilla-readability",
          code: typeof error?.code === "string" && /^[A-Z0-9_]{2,64}$/.test(error.code)
            ? error.code
            : "ARTICLE_EXTRACTION_FAILED",
        };
        resultWarnings.push("Article text was unavailable; structured field extraction still completed.");
      }
    } else {
      article = { status: "not_applicable", method: "mozilla-readability" };
    }
  }

  const source = {
    url: response.finalUrl || url,
    retrievedAt: response.retrievedAt,
    title: typeof article?.title === "string" ? article.title : null,
    evidence: sourceEvidence,
  };
  return normalizeResult({
    status: extracted.status,
    data: {
      url: response.finalUrl || url,
      httpStatus: response.status,
      bytes: response.bytes,
      cacheStatus: response.cacheStatus ?? null,
      format,
      ...(metadata.xmlParse ? { parser: "saxes+linkedom", rootElement: metadata.xmlParse.rootName, xmlNodes: metadata.xmlParse.nodeCount } : {}),
      ...(metadata.textTruncated ? { truncated: true } : {}),
      fields: extracted.data,
      fieldEvidence: extracted.fieldEvidence,
      missingFields: extracted.missingFields,
      missingRequired: extracted.missingRequired,
      schemaProperties: extracted.schemaProperties,
      ...(includeArticle ? { article } : {}),
    },
    sources: [source],
    warnings: resultWarnings,
  });
  } catch (error) {
    throw attachResponseBytes(error, response.bytes);
  }
}

export const extractAdapter = Object.freeze({
  id: "web.extract.v1",
  family: "web",
  capabilities: [
    "structured-extraction", "jsonld", "metadata",
    "html-document", "xhtml-document", "json-document", "jsonl", "xml-document", "svg-document", "txt-text",
    "csv", "tsv", "pdf-text",
    "docx-text", "xlsx-text", "pptx-text", "odt-text", "ods-text", "odp-text", "odg-text",
    "rtf-text", "markdown-text", "epub-text", "latex-text",
    "readability-article-text", "field-evidence",
  ],
  authMode: "none",
  limits: {
    maxSchemaBytes: EXTRACTION_LIMITS.maxSchemaBytes,
    maxProperties: EXTRACTION_LIMITS.maxProperties,
    maxJsonLdBlocks: EXTRACTION_LIMITS.maxJsonLdBlocks,
    maxJsonLdBlockBytes: EXTRACTION_LIMITS.maxJsonLdBlockBytes,
    maxCsvBytes: CSV_PARSE_LIMITS.maxBytes,
    maxCsvRows: CSV_PARSE_LIMITS.maxRows,
    maxCsvColumns: CSV_PARSE_LIMITS.maxColumns,
    maxCsvHeaderCharacters: CSV_PARSE_LIMITS.maxHeaderCharacters,
    maxPdfInputBytes: PDF_PARSE_LIMITS.maxInputBytes,
    maxPdfPages: PDF_PARSE_LIMITS.maxPages,
    maxPdfOutputCharacters: PDF_PARSE_LIMITS.maxOutputCharacters,
    maxPdfParseTimeMs: PDF_PARSE_LIMITS.maxParseTimeMs,
    maxOfficeInputBytes: OFFICE_DOCUMENT_LIMITS.maxInputBytes,
    maxOfficeUncompressedBytes: OFFICE_DOCUMENT_LIMITS.maxUncompressedBytes,
    maxOfficeZipEntries: OFFICE_DOCUMENT_LIMITS.maxZipEntries,
    maxOfficeTableCells: OFFICE_DOCUMENT_LIMITS.maxTableCells,
    maxOfficeXmlElements: OFFICE_DOCUMENT_LIMITS.maxXmlElements,
    maxOfficeOutputCharacters: OFFICE_DOCUMENT_LIMITS.maxOutputCharacters,
    maxOfficeParseTimeMs: OFFICE_DOCUMENT_LIMITS.maxParseTimeMs,
  },
  restrictions: [
    "schema-driven-deterministic-extraction",
    "html-json-xml-txt-csv-pdf-and-docx-xlsx-text-only",
    "office-openxml-only-no-macros-ocr-or-attachments",
    "office-spreadsheet-formulas-are-never-executed",
    "pdf-text-only-no-ocr",
    "optional-readability-article-text-for-html-only",
    "csv-values-preserved-as-strings",
    "csv-formulas-never-executed",
    "no-LLM-inference",
    "untrusted-source-content",
    "field-level-evidence",
    "bounded-input-schema",
  ],
  async execute(input = {}, options = {}) {
    return extractStructuredData(input, options);
  },
});
