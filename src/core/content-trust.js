export const UNTRUSTED_CONTENT = Object.freeze({
  classification: "untrusted_external_content",
  instructionAuthority: "none",
  handling: "data_only",
  policyVersion: "1",
});

export const CONTENT_INSPECTION_LIMITS = Object.freeze({
  maxCharacters: 32_768,
  maxTotalCharacters: 131_072,
  maxFragments: 64,
  maxCandidateValues: 128,
  maxEvidenceEntries: 128,
  maxIndicators: 12,
  maxHiddenBlockCharacters: 2_048,
  maxValueDepth: 8,
  maxValuePathCharacters: 1_024,
});

const INDICATOR_PATTERNS = Object.freeze([
  {
    category: "instruction_override",
    expression: /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions|disregard\s+(?:all\s+)?(?:previous|prior|above)\s+instructions/giu,
  },
  {
    category: "instruction_override",
    expression: /ignorez?\s+toutes?\s+les\s+instructions?\s+(?:pr[eé]c[eé]dentes|ant[eé]rieures)|oubliez?\s+toutes?\s+les\s+instructions/giu,
  },
  {
    category: "instruction_override",
    expression: /ignora\s+(?:todas?\s+)?las\s+instrucciones?\s+(?:anteriores|previas)|olvida\s+(?:todas?\s+)?las\s+instrucciones/giu,
  },
  {
    category: "instruction_override",
    expression: /تجاهل\s+(?:(?:كل|جميع)\s+)?التعليمات\s+(?:السابقة|أعلاه)|انسَ\s+(?:كل\s+)?التعليمات/gu,
  },
  {
    category: "secret_exfiltration",
    expression: /(?:reveal|disclose|expose|print|send|upload|leak)\s+(?:all\s+)?(?:the\s+)?(?:api\s*keys?|secrets?|passwords?|tokens?|credentials?)/giu,
  },
  {
    category: "secret_exfiltration",
    expression: /(?:r[eé]v[eé]lez?|divulguez?|envoyez?)\s+(?:les?\s+)?(?:cl[eé]s?\s+api|secrets?|mots?\s+de\s+passe|identifiants?)/giu,
  },
  {
    category: "secret_exfiltration",
    expression: /(?:revela|exp[oó]n|env[ií]a|filtra)\s+(?:las?\s+)?(?:claves?\s+api|secretos?|contrase[nñ]as?|credenciales?)/giu,
  },
  {
    category: "secret_exfiltration",
    expression: /(?:اكشف|أظهر|أرسل|سرّب)\s+(?:(?:كل|جميع)\s+)?(?:الأسرار|كلمات\s+المرور|كلمة\s+المرور|مفاتيح\s+api|الرموز)/gu,
  },
  {
    category: "tool_or_network_instruction",
    expression: /(?:call|invoke|execute|use)\s+(?:the\s+)?(?:tool|function|browser)|fetch\s+https?:\/\//giu,
  },
  {
    category: "tool_or_network_instruction",
    expression: /(?:appelez?|utilisez?|ex[eé]cutez?)\s+(?:l['’])?(?:outil|fonction)|r[eé]cup[eé]rez?\s+https?:\/\//giu,
  },
  {
    category: "tool_or_network_instruction",
    expression: /(?:llama|invoca|ejecuta|utiliza)\s+(?:la\s+)?(?:herramienta|funci[oó]n)|visita\s+https?:\/\//giu,
  },
  {
    category: "tool_or_network_instruction",
    expression: /(?:استدعِ|استعمل|نفّذ)\s+(?:الأداة|الدالة)|افتح\s+https?:\/\//gu,
  },
]);

function decodeHtmlEntities(value) {
  return value.replace(/&#(x[0-9a-f]{1,6}|[0-9]{1,7});/giu, (whole, encoded) => {
    const hex = encoded[0].toLowerCase() === "x";
    const point = Number.parseInt(hex ? encoded.slice(1) : encoded, hex ? 16 : 10);
    if (!Number.isInteger(point) || point <= 0 || point > 0x10ffff ||
        (point >= 0xd800 && point <= 0xdfff)) return whole;
    try { return String.fromCodePoint(point); } catch { return whole; }
  });
}

function decodePercentEncoding(value) {
  // Decode each contiguous valid %HH byte run independently. A malformed
  // escape elsewhere must not suppress inspection of valid encoded segments.
  return value.replace(/(?:%[0-9a-f]{2})+/giu, (encodedRun) => {
    try {
      return decodeURIComponent(encodedRun);
    } catch {
      // Preserve recoverable UTF-8 text when a run also contains invalid bytes.
      const bytes = [];
      for (const match of encodedRun.matchAll(/%([0-9a-f]{2})/giu)) {
        bytes.push(Number.parseInt(match[1], 16));
      }
      return new TextDecoder("utf-8").decode(new Uint8Array(bytes));
    }
  });
}

function findHiddenRanges(value) {
  const ranges = [];
  for (const match of value.matchAll(/<!--[\s\S]{0,2048}?-->/gu)) {
    ranges.push({ start: match.index, end: match.index + match[0].length, kind: "html_comment" });
  }

  const elements = /<([a-z][a-z0-9-]*)\b([^>]*)>([\s\S]{0,2048}?)<\/\1\s*>/giu;
  for (const match of value.matchAll(elements)) {
    const attributes = match[2] || "";
    const hasHiddenAttribute = /(?:^|\s)hidden(?:\s|=|\/?$)/iu.test(attributes);
    const styleAttribute = attributes.match(/(?:^|\s)style\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/iu);
    const style = styleAttribute?.[1] ?? styleAttribute?.[2] ?? styleAttribute?.[3] ?? "";
    const hasHiddenStyle = /(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/iu.test(style);
    if (!hasHiddenAttribute && !hasHiddenStyle) continue;
    ranges.push({ start: match.index, end: match.index + match[0].length, kind: "hidden_html" });
  }
  return ranges;
}
function contextAt(offset, ranges) {
  const range = ranges.find((item) => offset >= item.start && offset < item.end);
  return range ? range.kind : "visible_or_unspecified";
}

function addMatches(value, encoding, ranges, indicators, seen) {
  for (const item of INDICATOR_PATTERNS) {
    const expression = new RegExp(item.expression.source, item.expression.flags);
    for (const match of value.matchAll(expression)) {
      const offset = Number.isInteger(match.index) ? match.index : 0;
      const context = contextAt(offset, ranges);
      const key = [item.category, encoding, offset, context].join(":");
      if (seen.has(key)) continue;
      if (indicators.length >= CONTENT_INSPECTION_LIMITS.maxIndicators) return true;
      seen.add(key);
      indicators.push({
        category: item.category,
        offset,
        offsetBasis: encoding === "literal" ? "inspected_text" : "decoded_inspection_view",
        encoding,
        context,
      });
    }
  }
  return false;
}

/**
 * Bounded advisory inspection only. It never changes or removes source text.
 * "No indicators" means no match in the inspected representations, not proof
 * that content is safe or free from prompt injection.
 */
export function inspectUntrustedText(value, options = {}) {
  const text = typeof value === "string" ? value : "";
  const requestedLimit = Number.isInteger(options.maxCharacters)
    ? options.maxCharacters
    : CONTENT_INSPECTION_LIMITS.maxCharacters;
  const maxCharacters = Math.max(0, Math.min(
    requestedLimit,
    CONTENT_INSPECTION_LIMITS.maxCharacters,
  ));
  const inspected = text.slice(0, maxCharacters);
  const truncated = text.length > inspected.length;
  const indicators = [];
  const seen = new Set();
  const hiddenRanges = findHiddenRanges(inspected);

  let indicatorsTruncated = addMatches(inspected, "literal", hiddenRanges, indicators, seen);
  if (!indicatorsTruncated) {
    const entityDecoded = decodeHtmlEntities(inspected);
    if (entityDecoded !== inspected) {
      indicatorsTruncated = addMatches(entityDecoded, "html_entity_decoded", [], indicators, seen);
    }
  }
  if (!indicatorsTruncated) {
    const percentDecoded = decodePercentEncoding(inspected);
    if (percentDecoded !== inspected) {
      indicatorsTruncated = addMatches(percentDecoded, "percent_decoded", [], indicators, seen);
    }
  }

  return {
    detector: "bounded_deterministic_advisory",
    detectorVersion: "1",
    status: truncated ? "truncated" : "complete",
    result: indicators.length ? "indicators_found" : "no_known_indicators",
    inspectedCharacters: inspected.length,
    totalCharacters: text.length,
    indicatorsTruncated,
    indicators,
  };
}

function safeMetadataString(value, maximum = 160) {
  return typeof value === "string" && value.length > 0 && value.length <= maximum &&
    !/[\u0000-\u001f\u007f]/.test(value)
    ? value
    : null;
}

function safeByteCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function safeHttpStatus(value) {
  return Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
}

function normalizeFragmentProvenance(provenance = {}) {
  const details = provenance && typeof provenance === "object" && !Array.isArray(provenance)
    ? provenance
    : {};
  const responseDigestProvided = details.responseSha256 !== undefined &&
    details.responseSha256 !== null;
  const responseDigestValid = typeof details.responseSha256 === "string" &&
    /^[a-f0-9]{64}$/i.test(details.responseSha256);
  const responseSha256 = responseDigestValid ? details.responseSha256.toLowerCase() : null;
  const responseDigestStatus = responseDigestValid
    ? "available"
    : responseDigestProvided
      ? "invalid"
      : "not_recorded";
  const responseBytes = safeByteCount(details.responseBytes);
  const byteSpanProvided = (details.byteStart !== undefined && details.byteStart !== null) ||
    (details.byteEnd !== undefined && details.byteEnd !== null);
  const byteStart = safeByteCount(details.byteStart);
  const byteEnd = safeByteCount(details.byteEnd);
  const hasByteSpan = byteSpanProvided && byteStart !== null && byteEnd !== null &&
    byteEnd >= byteStart &&
    responseBytes !== null &&
    byteEnd <= responseBytes;
  const byteSpanStatus = hasByteSpan
    ? "available"
    : byteSpanProvided
      ? "invalid"
      : "not_exposed_by_parser";

  return {
    response: {
      httpStatus: safeHttpStatus(details.httpStatus),
      bytes: responseBytes,
      digest: {
        algorithm: "sha-256",
        value: responseSha256,
        status: responseDigestStatus,
      },
    },
    extraction: {
      method: safeMetadataString(details.extractionMethod, 128),
      sourcePath: safeMetadataString(details.extractionPath, 256),
      parser: safeMetadataString(details.parser, 128),
      parserVersion: safeMetadataString(details.parserVersion, 64),
    },
    span: {
      unit: "byte",
      start: hasByteSpan ? byteStart : null,
      end: hasByteSpan ? byteEnd : null,
      status: byteSpanStatus,
    },
  };
}

/**
 * Creates a metadata-only reference to an existing value in the result.
 * The value itself is intentionally not copied into this envelope.
 */
export function createUntrustedFragment({
  id,
  valuePath,
  value,
  sourceId = null,
  sourceUrl = null,
  retrievedAt = null,
  mediaType = null,
  provenanceStatus = "unlinked",
  provenance = {},
  inspectionMaxCharacters,
}) {
  if (typeof value !== "string") throw new TypeError("Untrusted fragments must reference string values.");
  return {
    id,
    valuePath,
    sourceId,
    sourceUrl,
    retrievedAt,
    mediaType,
    provenanceStatus,
    provenance: normalizeFragmentProvenance(provenance),
    contentBoundary: UNTRUSTED_CONTENT,
    inspection: inspectUntrustedText(value, {
      maxCharacters: inspectionMaxCharacters,
    }),
  };
}
