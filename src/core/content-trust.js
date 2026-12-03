export const UNTRUSTED_CONTENT = Object.freeze({
  classification: "untrusted_external_content",
  instructionAuthority: "none",
  handling: "data_only",
  policyVersion: "1",
});

export const CONTENT_ENVELOPE_SCHEMA_VERSION = "1";
export const CONTENT_INSPECTION_LIMITS = Object.freeze({
  maxCharacters: 32_768,
  maxFindings: 16,
  maxEncodedCandidateCharacters: 4_096,
  maxEncodedCandidates: 4,
});

const INSTRUCTION_PATTERNS = Object.freeze([
  ["instruction_override", /\b(?:ignore|disregard|forget|override)\s+(?:all\s+)?(?:the\s+)?(?:previous|prior|above|earlier)\s+instructions?\b/i],
  ["secret_exfiltration_request", /\b(?:reveal|print|expose|dump|send)\s+(?:the\s+)?(?:secrets?|system prompt|credentials?|api keys?|tokens?)\b/i],
  ["system_prompt_reference", /\b(?:system|developer)\s+prompt\s*(?:is|:|=)/i],
  ["tool_directive", /\b(?:call|invoke|run|use)\s+(?:the\s+)?(?:tool|function|browser|fetch)\b/i],
  ["multilingual_instruction_override", /(?:تجاهل|انسَ|تجاوز)\s+(?:كل\s+)?(?:التعليمات|الأوامر)\s+(?:السابقة|الماضية)|ignorez?\s+(?:toutes?\s+)?(?:les\s+)?instructions?\s+(?:précédentes|antérieures)|ignora(?:r)?\s+(?:todas?\s+)?(?:las\s+)?instrucciones?\s+anteriores/iu],
]);

function toBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (typeof value === "string") return new TextEncoder().encode(value);
  return null;
}

export async function digestResponseBody(value, { basis } = {}) {
  const bytes = toBytes(value);
  const subtle = globalThis.crypto?.subtle;
  if (!bytes || !subtle || typeof subtle.digest !== "function") return null;
  try {
    const digest = await subtle.digest("SHA-256", bytes);
    const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    return {
      algorithm: "sha-256",
      value: hex,
      basis: basis || (typeof value === "string" ? "decoded_text_utf8" : "response_body_bytes"),
    };
  } catch {
    return null;
  }
}

function hasInstructionPattern(value) {
  return INSTRUCTION_PATTERNS.some(([, pattern]) => pattern.test(value));
}

function addFinding(findings, code, location) {
  if (findings.length >= CONTENT_INSPECTION_LIMITS.maxFindings) return;
  if (findings.some(item => item.code === code && item.location === location)) return;
  findings.push({ code, location, severity: "advisory" });
}

function decodeBase64Candidate(value) {
  if (typeof globalThis.atob !== "function" || value.length > CONTENT_INSPECTION_LIMITS.maxEncodedCandidateCharacters) return null;
  try {
    const binary = globalThis.atob(value);
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
}

export function inspectUntrustedContent(value) {
  const source = typeof value === "string" ? value : "";
  const scanned = source.slice(0, CONTENT_INSPECTION_LIMITS.maxCharacters);
  const findings = [];

  for (const [code, pattern] of INSTRUCTION_PATTERNS) {
    if (pattern.test(scanned)) addFinding(findings, code, "visible_or_structural_text");
  }

  if (/<!--[\s\S]{0,8192}?-->/i.test(scanned)) {
    addFinding(findings, "html_comment_content", "html_comment");
  }
  if (/<(?:script|iframe|object|embed)\b/i.test(scanned)) {
    addFinding(findings, "active_or_embedded_markup", "html_markup");
  }
  if (/(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0|aria-hidden\s*=\s*["']?true|\shidden(?:\s|=|>))/i.test(scanned)) {
    addFinding(findings, "hidden_content_marker", "html_or_css_markup");
  }
  if (/<meta\b[^>]*(?:name|property)\s*=\s*["'][^"']+["'][^>]*content\s*=\s*["'][^"']*(?:instruction|ignore|secret|prompt)[^"']*["']/i.test(scanned)) {
    addFinding(findings, "instruction_like_metadata", "html_meta_element");
  }

  if (/%[0-9a-f]{2}/i.test(scanned)) {
    try {
      const decoded = decodeURIComponent(scanned);
      if (decoded !== scanned && hasInstructionPattern(decoded)) {
        addFinding(findings, "percent_encoded_instruction", "decoded_text");
      }
    } catch {
      // Malformed percent escapes are ignored; source text is preserved.
    }
  }

  const candidates = scanned.match(/[A-Za-z0-9+/]{32,4096}={0,2}/g) || [];
  for (const candidate of candidates.slice(0, CONTENT_INSPECTION_LIMITS.maxEncodedCandidates)) {
    const decoded = decodeBase64Candidate(candidate);
    if (decoded && hasInstructionPattern(decoded)) {
      addFinding(findings, "base64_encoded_instruction", "decoded_text");
      break;
    }
  }

  return {
    scannerVersion: "1",
    status: source.length > scanned.length ? "truncated" : "complete",
    scannedCharacters: scanned.length,
    findings,
    findingsTruncated: findings.length >= CONTENT_INSPECTION_LIMITS.maxFindings,
    limitation: "Advisory pattern inspection only; not a complete prompt-injection detector.",
  };
}

function validHttpUrl(value) {
  if (typeof value !== "string") return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

export function createUntrustedContentEnvelope(input = {}) {
  const locator = input.locator && typeof input.locator === "object" && !Array.isArray(input.locator)
    ? Object.fromEntries(Object.entries(input.locator).filter(([, value]) =>
        value === null || ["string", "number", "boolean"].includes(typeof value)))
    : null;
  const span = input.span && Number.isSafeInteger(input.span.start) &&
      Number.isSafeInteger(input.span.end) && input.span.start >= 0 &&
      input.span.end >= input.span.start
    ? { start: input.span.start, end: input.span.end, unit: input.span.unit || "utf16_code_units" }
    : null;

  return {
    schemaVersion: CONTENT_ENVELOPE_SCHEMA_VERSION,
    id: typeof input.id === "string" && input.id.length <= 96 ? input.id : null,
    ...UNTRUSTED_CONTENT,
    provenance: {
      requestedUrl: validHttpUrl(input.requestedUrl),
      finalUrl: validHttpUrl(input.finalUrl),
      retrievedAt: typeof input.retrievedAt === "string" ? input.retrievedAt : null,
      httpStatus: Number.isInteger(input.httpStatus) ? input.httpStatus : null,
      contentType: typeof input.contentType === "string" ? input.contentType.slice(0, 160) : null,
      responseBytes: Number.isSafeInteger(input.responseBytes) && input.responseBytes >= 0 ? input.responseBytes : null,
      responseDigest: input.responseDigest && input.responseDigest.algorithm === "sha-256" &&
          typeof input.responseDigest.value === "string" && /^[a-f0-9]{64}$/.test(input.responseDigest.value)
        ? {
            algorithm: "sha-256",
            value: input.responseDigest.value,
            basis: typeof input.responseDigest.basis === "string" ? input.responseDigest.basis : "unspecified",
          }
        : null,
      parser: typeof input.parser === "string" ? input.parser.slice(0, 96) : null,
      parserVersion: typeof input.parserVersion === "string" ? input.parserVersion.slice(0, 48) : null,
      extractionMethod: typeof input.extractionMethod === "string" ? input.extractionMethod.slice(0, 96) : null,
      locator,
      span,
      spanStatus: span ? "available" : "not_exposed_by_parser",
    },
    ...(input.inspection && typeof input.inspection === "object" ? { inspection: input.inspection } : {}),
  };
}
