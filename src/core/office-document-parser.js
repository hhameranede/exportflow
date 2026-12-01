export const OFFICE_DOCUMENT_PARSER_VERSION = "8.9.0";

export const OFFICE_SUPPORTED_FORMATS = Object.freeze([
  "docx", "xlsx", "pptx", "odt", "ods", "odp", "odg", "epub", "rtf", "md", "tex",
]);

const ZIP_BASED_FORMATS = new Set([
  "docx", "xlsx", "pptx", "odt", "ods", "odp", "odg", "epub",
]);

// Keep the specifier variable-based so Wrangler can leave the large parser
// as an external module. Node resolves from this source file; Workerd's module
// registry exposes uploaded Worker modules under the /bundle URL root.
const OFFICE_PARSER_MODULE_SPECIFIER =
  typeof globalThis.WebSocketPair === "function"
    ? "/bundle/node_modules/officeparser/dist/officeparser.browser.slim.mjs"
    : "../../node_modules/officeparser/dist/officeparser.browser.slim.mjs";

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
  constructor(code, message, httpStatus = 422, cause = null) {
    super(message);
    this.name = "OfficeDocumentParserError";
    this.code = code;
    this.httpStatus = httpStatus;
    if (cause) this.cause = cause;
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

function getSheetNames(ast) {
  if (!Array.isArray(ast?.content)) return [];
  const pending = [...ast.content].reverse();
  const names = [];
  let visited = 0;
  while (pending.length && visited < OFFICE_DOCUMENT_LIMITS.maxXmlElements) {
    const node = pending.pop();
    visited += 1;
    if (!node || typeof node !== "object") continue;
    if (node.type === "sheet" && typeof node.metadata?.sheetName === "string" && node.metadata.sheetName.trim()) {
      names.push(node.metadata.sheetName.trim());
    }
    if (Array.isArray(node.children)) {
      for (let index = node.children.length - 1; index >= 0; index -= 1) pending.push(node.children[index]);
    }
  }
  return [...new Set(names)];
}

function normalizeOfficeFailure(error) {
  const pending = [error];
  const seen = new Set();
  while (pending.length && seen.size < 16) {
    const current = pending.shift();
    if (!current || (typeof current !== "object" && typeof current !== "function") || seen.has(current)) continue;
    seen.add(current);
    const message = [
      typeof current.message === "string" ? current.message : "",
      typeof current.stack === "string" ? current.stack : "",
      typeof current.officeIssue?.message === "string" ? current.officeIssue.message : "",
    ].join(" ").toLowerCase();
    if (
      (message.includes("word/document.xml") || message.includes("xl/workbook.xml")) &&
      (message.includes("missing") || message.includes("required"))
    ) {
      return "OFFICE_FORMAT_MISMATCH";
    }
    if (message.includes("currently supports docx") || message.includes("supports docx, pptx")) {
      return "UNSUPPORTED_OFFICE_FORMAT";
    }
    if (message.includes("zip_truncated") || message.includes("unexpected end of zip") ||
        message.includes("truncated zip") || message.includes("end of central directory")) {
      return "ZIP_TRUNCATED";
    }
    if (message.includes("zip_no_entries_found") || message.includes("no entries found")) {
      return "ZIP_NO_ENTRIES_FOUND";
    }
    const knownIssueCode = current.officeIssue?.code ?? current.code;
    if (knownIssueCode === "REQUIRED_PART_MISSING") {
      return "OFFICE_FORMAT_MISMATCH";
    }
    if (typeof knownIssueCode === "string" &&
        /^(ZIP_|REQUIRED_PART_|UNSUPPORTED_|INVALID_|XML_)[A-Z0-9_]{2,64}$/.test(knownIssueCode)) {
      return knownIssueCode;
    }
    if (current.name === "AbortError") return "OFFICE_PARSE_ABORTED";
    if (current.cause) pending.push(current.cause);
    if (current.originalError) pending.push(current.originalError);
    if (Array.isArray(current.errors)) pending.push(...current.errors);
  }
  return "OFFICE_PARSE_FAILED";
}

/**
 * Parse bounded public document bytes through the already-installed officeparser
 * runtime. Only text output is returned: attachments and OCR stay disabled,
 * spreadsheet formulas are never evaluated, and no filesystem paths are accepted.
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
  const expectedFormat = options.expectedFormat ?? null;
  if (expectedFormat !== null && !OFFICE_SUPPORTED_FORMATS.includes(expectedFormat)) {
    throw new OfficeDocumentParserError(
      "OFFICE_INVALID_OPTIONS",
      "Expected format must be one of the supported Office/document formats.",
      400,
    );
  }
  if ((expectedFormat === null || ZIP_BASED_FORMATS.has(expectedFormat)) && !isOfficeZipContainer(bytes)) {
    throw new OfficeDocumentParserError(
      "OFFICE_INVALID_PACKAGE",
      "This document format requires a valid bounded ZIP-based package.",
      422,
    );
  }
  if (options.signal?.aborted) throw new OfficeDocumentParserError("TASK_CANCELLED", "Task was cancelled.", 499);

  const controller = new AbortController();
  let timedOut = false;
  let callerCancelled = false;
  let rejectTimeout;
  let rejectCancellation;
  const timeoutPromise = new Promise((_, reject) => { rejectTimeout = reject; });
  const cancellationPromise = new Promise((_, reject) => { rejectCancellation = reject; });
  const onCallerAbort = () => {
    callerCancelled = true;
    controller.abort();
    rejectCancellation(new OfficeDocumentParserError("TASK_CANCELLED", "Task was cancelled.", 499));
  };
  if (options.signal) options.signal.addEventListener("abort", onCallerAbort, { once: true });
  const startedAt = globalThis.performance?.now?.() ?? Date.now();
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
    rejectTimeout(new OfficeDocumentParserError(
      "OFFICE_PARSE_TIMEOUT",
      "Office document parsing exceeded the configured time limit.",
      504,
    ));
  }, OFFICE_DOCUMENT_LIMITS.maxParseTimeMs);

  try {
    // Load the document parser only for formats routed to this adapter. A static
    // import would execute its dependency graph during unrelated extraction tasks.
    const officeParserModule = options.officeParser
      ? Promise.resolve(options.officeParser)
      : import(OFFICE_PARSER_MODULE_SPECIFIER);
    const parsePromise = officeParserModule.then(({ OfficeParser }) => {
      if (callerCancelled) {
        throw new OfficeDocumentParserError("TASK_CANCELLED", "Task was cancelled.", 499);
      }
      if (timedOut) {
        throw new OfficeDocumentParserError("OFFICE_PARSE_TIMEOUT", "Office document parsing exceeded the configured time limit.", 504);
      }
      if (typeof OfficeParser?.parseOffice !== "function") {
        throw new Error("officeparser/slim did not expose OfficeParser.parseOffice.");
      }
      return OfficeParser.parseOffice(bytes, {
        ...(expectedFormat ? { fileType: expectedFormat } : {}),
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
    });
    const ast = await Promise.race([
      parsePromise,
      timeoutPromise,
      cancellationPromise,
    ]);
    if (callerCancelled) throw new OfficeDocumentParserError("TASK_CANCELLED", "Task was cancelled.", 499);
    if (timedOut) throw new OfficeDocumentParserError("OFFICE_PARSE_TIMEOUT", "Office document parsing exceeded the configured time limit.", 504);
    const elapsed = (globalThis.performance?.now?.() ?? Date.now()) - startedAt;
    if (elapsed > OFFICE_DOCUMENT_LIMITS.maxParseTimeMs) {
      throw new OfficeDocumentParserError("OFFICE_PARSE_TIMEOUT", "Office document parsing exceeded the configured time limit.", 504);
    }
    const format = ast?.type;
    if (!OFFICE_SUPPORTED_FORMATS.includes(format)) {
      throw new OfficeDocumentParserError(
        "UNSUPPORTED_OFFICE_FORMAT",
        "The document format is not supported by the configured parser.",
        415,
      );
    }
    if (expectedFormat && format !== expectedFormat) {
      throw new OfficeDocumentParserError("OFFICE_FORMAT_MISMATCH", "The document content does not match its declared format.", 415);
    }
    const rendered = await Promise.race([
      ast.to("text", {
        includeImages: false,
        textConfig: { preserveLayout: false, renderNotes: true },
      }),
      timeoutPromise,
      cancellationPromise,
    ]);
    if (callerCancelled) throw new OfficeDocumentParserError("TASK_CANCELLED", "Task was cancelled.", 499);
    if (timedOut) throw new OfficeDocumentParserError("OFFICE_PARSE_TIMEOUT", "Office document parsing exceeded the configured time limit.", 504);
    const elapsedAfterRender = (globalThis.performance?.now?.() ?? Date.now()) - startedAt;
    if (elapsedAfterRender > OFFICE_DOCUMENT_LIMITS.maxParseTimeMs) {
      throw new OfficeDocumentParserError("OFFICE_PARSE_TIMEOUT", "Office document parsing exceeded the configured time limit.", 504);
    }
    const renderedText = typeof rendered?.value === "string" ? rendered.value : "";
    const sheetNames = format === "xlsx" || format === "ods" ? getSheetNames(ast) : [];
    const rawText = (format === "xlsx" || format === "ods") && sheetNames.length
      ? "Sheets: " + sheetNames.join(", ") + "\n" + renderedText
      : renderedText;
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
      sheetCount: format === "xlsx" || format === "ods" ? sheetNames.length : null,
      warningCount: Array.isArray(ast.warnings) ? ast.warnings.length : 0,
    };
  } catch (error) {
    if (error instanceof OfficeDocumentParserError) throw error;
    if (callerCancelled) throw new OfficeDocumentParserError("TASK_CANCELLED", "Task was cancelled.", 499);
    if (timedOut) throw new OfficeDocumentParserError("OFFICE_PARSE_TIMEOUT", "Office document parsing exceeded the configured time limit.", 504);
    const directCause = error?.cause ?? error?.originalError ?? null;
    const directDiagnostic = [
      typeof error?.message === "string" ? error.message : "",
      typeof error?.stack === "string" ? error.stack : "",
      typeof directCause?.message === "string" ? directCause.message : "",
      typeof directCause?.stack === "string" ? directCause.stack : "",
    ].join(" ").toLowerCase();
    const missingRequiredPart =
      (directDiagnostic.includes("word/document.xml") || directDiagnostic.includes("xl/workbook.xml")) &&
      (directDiagnostic.includes("missing") || directDiagnostic.includes("required"));
    const code = missingRequiredPart ? "OFFICE_FORMAT_MISMATCH" : normalizeOfficeFailure(error);
    const httpStatus = code === "OFFICE_FORMAT_MISMATCH" ? 415 : 422;
    throw new OfficeDocumentParserError(code, "The Office document could not be parsed safely.", httpStatus, error);
  } finally {
    clearTimeout(timer);
    if (options.signal) options.signal.removeEventListener("abort", onCallerAbort);
  }
}
