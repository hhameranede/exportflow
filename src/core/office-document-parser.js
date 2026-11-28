import { OfficeParser } from "officeparser/slim";

export const OFFICE_DOCUMENT_PARSER_VERSION = "8.9.0";

export const OFFICE_DOCUMENT_LIMITS = Object.freeze({
  maxInputBytes: 1_048_576,
  maxUncompressedBytes: 8_388_608,
  maxZipEntries: 128,
  maxTableCells: 25_000,
  maxXmlElements: 100_000,
  maxRepeatedContent: 524_288,
  maxRawContentLength: 16_384,
  maxOutputCharacters: 65_536,
  maxParseTimeMs: 5_000,
});

export class OfficeDocumentParserError extends Error {
  constructor(code, message, httpStatus = 422) {
    super(message);
    this.name = "OfficeDocumentParserError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export function isOfficeZipContainer(value) {
  const bytes = value instanceof Uint8Array
    ? value
    : value instanceof ArrayBuffer
      ? new Uint8Array(value)
      : null;
  if (!bytes || bytes.byteLength < 4) return false;
  return bytes[0] === 0x50 && bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) ||
     (bytes[2] === 0x05 && bytes[3] === 0x06) ||
     (bytes[2] === 0x07 && bytes[3] === 0x08));
}

function countSheets(ast) {
  if (!Array.isArray(ast?.content)) return 0;
  const pending = [...ast.content];
  let sheets = 0;
  let visited = 0;
  while (pending.length && visited < OFFICE_DOCUMENT_LIMITS.maxXmlElements) {
    const node = pending.pop();
    visited += 1;
    if (!node || typeof node !== "object") continue;
    if (node.type === "sheet") sheets += 1;
    if (Array.isArray(node.children)) pending.push(...node.children);
  }
  return sheets;
}

function normalizeOfficeFailure(error) {
  const issueCode = error?.officeIssue?.code;
  if (typeof issueCode === "string" && /^[A-Z0-9_]{2,64}$/.test(issueCode)) return issueCode;
  if (error?.name === "AbortError") return "OFFICE_PARSE_ABORTED";
  return "OFFICE_PARSE_FAILED";
}

/**
 * Parse only DOCX/XLSX Open XML packages already fetched through ExportFlow's
 * bounded public HTTP adapter. No paths, URLs, attachments, OCR or HTML output
 * are accepted here; workbook formulas are never evaluated.
 */
export async function extractOfficeDocument(input, options = {}) {
  const bytes = input instanceof Uint8Array
    ? input
    : input instanceof ArrayBuffer
      ? new Uint8Array(input)
      : null;
  if (!bytes) throw new OfficeDocumentParserError("OFFICE_INVALID_INPUT", "Office parser input must be a Uint8Array or ArrayBuffer.", 400);
  if (bytes.byteLength < 1) throw new OfficeDocumentParserError("OFFICE_EMPTY_INPUT", "Office document is empty.", 422);
  if (bytes.byteLength > OFFICE_DOCUMENT_LIMITS.maxInputBytes) {
    throw new OfficeDocumentParserError("OFFICE_INPUT_TOO_LARGE", "Office document exceeds the configured input size limit.", 413);
  }
  if (!isOfficeZipContainer(bytes)) {
    throw new OfficeDocumentParserError("OFFICE_INVALID_PACKAGE", "DOCX and XLSX inputs must be ZIP-based Open XML packages.", 422);
  }
  const expectedFormat = options.expectedFormat ?? null;
  if (expectedFormat !== null && !["docx", "xlsx"].includes(expectedFormat)) {
    throw new OfficeDocumentParserError("OFFICE_INVALID_OPTIONS", "Expected Office format must be docx, xlsx, or null.", 400);
  }
  if (options.signal?.aborted) throw new OfficeDocumentParserError("TASK_CANCELLED", "Task was cancelled.", 499);

  const controller = new AbortController();
  let timedOut = false;
  let callerCancelled = false;
  const onCallerAbort = () => {
    callerCancelled = true;
    controller.abort();
  };
  if (options.signal) options.signal.addEventListener("abort", onCallerAbort, { once: true });
  const startedAt = globalThis.performance?.now?.() ?? Date.now();
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, OFFICE_DOCUMENT_LIMITS.maxParseTimeMs);

  try {
    const ast = await OfficeParser.parseOffice(bytes, {
      extractAttachments: false,
      ocr: false,
      includeRawContent: false,
      serializeRawContent: false,
      ignoreInternalLinks: true,
      ignorePageGeometry: true,
      abortSignal: controller.signal,
      decompressionLimits: {
        maxUncompressedBytes: OFFICE_DOCUMENT_LIMITS.maxUncompressedBytes,
        maxZipEntries: OFFICE_DOCUMENT_LIMITS.maxZipEntries,
        maxTableCells: OFFICE_DOCUMENT_LIMITS.maxTableCells,
        maxXmlElements: OFFICE_DOCUMENT_LIMITS.maxXmlElements,
        maxRepeatedContent: OFFICE_DOCUMENT_LIMITS.maxRepeatedContent,
        maxRawContentLength: OFFICE_DOCUMENT_LIMITS.maxRawContentLength,
      },
    });
    if (callerCancelled) throw new OfficeDocumentParserError("TASK_CANCELLED", "Task was cancelled.", 499);
    if (timedOut) throw new OfficeDocumentParserError("OFFICE_PARSE_TIMEOUT", "Office document parsing exceeded the configured time limit.", 504);
    const elapsed = (globalThis.performance?.now?.() ?? Date.now()) - startedAt;
    if (elapsed > OFFICE_DOCUMENT_LIMITS.maxParseTimeMs) {
      throw new OfficeDocumentParserError("OFFICE_PARSE_TIMEOUT", "Office document parsing exceeded the configured time limit.", 504);
    }
    const format = ast?.type;
    if (format !== "docx" && format !== "xlsx") {
      throw new OfficeDocumentParserError("UNSUPPORTED_OFFICE_FORMAT", "Only DOCX and XLSX Open XML documents are supported.", 415);
    }
    if (expectedFormat && format !== expectedFormat) {
      throw new OfficeDocumentParserError("OFFICE_FORMAT_MISMATCH", "The document content does not match its declared DOCX or XLSX media type.", 415);
    }
    const rendered = await ast.to("text", {
      includeImages: false,
      textConfig: { preserveLayout: false, renderNotes: true },
    });
    const rawText = typeof rendered?.value === "string" ? rendered.value : "";
    if (!rawText.trim()) {
      throw new OfficeDocumentParserError("OFFICE_NO_TEXT", "No extractable text was found in the Office document.", 422);
    }
    return {
      format,
      parser: "officeparser",
      parserVersion: OFFICE_DOCUMENT_PARSER_VERSION,
      text: rawText.slice(0, OFFICE_DOCUMENT_LIMITS.maxOutputCharacters),
      characters: rawText.length,
      truncated: rawText.length > OFFICE_DOCUMENT_LIMITS.maxOutputCharacters,
      sheetCount: format === "xlsx" ? countSheets(ast) : null,
      warningCount: Array.isArray(ast.warnings) ? ast.warnings.length : 0,
    };
  } catch (error) {
    if (error instanceof OfficeDocumentParserError) throw error;
    if (callerCancelled) throw new OfficeDocumentParserError("TASK_CANCELLED", "Task was cancelled.", 499);
    if (timedOut) throw new OfficeDocumentParserError("OFFICE_PARSE_TIMEOUT", "Office document parsing exceeded the configured time limit.", 504);
    const code = normalizeOfficeFailure(error);
    throw new OfficeDocumentParserError(code, "The Office document could not be parsed safely.", 422);
  } finally {
    clearTimeout(timer);
    if (options.signal) options.signal.removeEventListener("abort", onCallerAbort);
  }
}
