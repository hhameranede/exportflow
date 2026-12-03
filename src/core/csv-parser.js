import Papa from "papaparse";

export const CSV_PARSER_VERSION = "5.7.1";
export const CSV_PARSE_LIMITS = Object.freeze({
  maxBytes: 262_144,
  maxRows: 1_000,
  maxColumns: 100,
  maxHeaderCharacters: 256,
});

export class CsvParserError extends Error {
  constructor(code, message, httpStatus = 422) {
    super(message);
    this.name = "CsvParserError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function positiveInteger(value, fallback, maximum, name) {
  const actual = value === undefined ? fallback : value;
  if (!Number.isInteger(actual) || actual < 1 || actual > maximum) {
    throw new CsvParserError("INVALID_CSV_LIMIT", name + " is outside the supported range.", 400);
  }
  return actual;
}


function decodeCsvLexicalCell(text, start, end) {
  const raw = text.slice(start, end);
  if (raw.length >= 2 && raw[0] === '"' && raw[raw.length - 1] === '"') {
    return raw.slice(1, -1).replace(/""/g, '"');
  }
  return raw;
}

function scanCsvLexicalRows(text, delimiter) {
  if (typeof delimiter !== "string" ||
      (delimiter.length !== 1 && !(delimiter.length === 0 && headers.length === 1))) return null;
  const rows = [];
  let cells = [];
  let rowStart = 0;
  let cellStart = 0;
  let quoted = false;

  const pushCell = (end) => {
    cells.push({
      value: decodeCsvLexicalCell(text, cellStart, end),
      start: cellStart,
      end,
    });
  };
  const pushRow = (end) => {
    pushCell(end);
    rows.push({ start: rowStart, end, cells });
    cells = [];
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"') {
      if (quoted && text[index + 1] === '"') {
        index += 1;
        continue;
      }
      quoted = !quoted;
      continue;
    }
    if (!quoted && delimiter && character === delimiter) {
      pushCell(index);
      cellStart = index + 1;
      continue;
    }
    if (!quoted && (character === "\r" || character === "\n")) {
      pushRow(index);
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      rowStart = index + 1;
      cellStart = rowStart;
    }
  }

  if (rowStart < text.length || cells.length > 0 || cellStart < text.length) {
    pushRow(text.length);
  }
  return rows;
}

/**
 * Return exact half-open UTF-8 byte ranges for CSV lexical cells only when a
 * strict UTF-8 round-trip and every parsed header/data cell match PapaParse.
 * Offsets include surrounding CSV quotes/escapes and exclude delimiters and
 * record terminators. Any unsupported/mismatched input yields no spans.
 */
function buildVerifiedCsvCellByteSpans(source, sourceBytes, delimiter, headers, rows, inputBytes) {
  if (!(sourceBytes instanceof Uint8Array) ||
      sourceBytes.byteLength > CSV_PARSE_LIMITS.maxBytes ||
      sourceBytes.byteLength !== inputBytes) return null;

  const hasUtf8Bom = sourceBytes.byteLength >= 3 &&
    sourceBytes[0] === 0xef && sourceBytes[1] === 0xbb && sourceBytes[2] === 0xbf;
  let decodedSource;
  try {
    decodedSource = new TextDecoder("utf-8", { fatal: true }).decode(sourceBytes);
  } catch {
    return null;
  }
  if (decodedSource !== source) return null;

  const byteOffsets = new Uint32Array(source.length + 1);
  let byteOffset = hasUtf8Bom ? 3 : 0;
  byteOffsets[0] = byteOffset;
  for (let index = 0; index < source.length;) {
    const codePoint = source.codePointAt(index);
    const units = codePoint > 0xffff ? 2 : 1;
    if (units === 2) byteOffsets[index + 1] = byteOffset;
    byteOffset += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    index += units;
    byteOffsets[index] = byteOffset;
  }
  if (byteOffset !== sourceBytes.byteLength) return null;

  const scannedRows = scanCsvLexicalRows(source, delimiter);
  if (!scannedRows) return null;
  const nonEmptyRows = scannedRows.filter((record) =>
    !record.cells.every((cell) => cell.value.trim().length === 0)
  );
  if (nonEmptyRows.length < rows.length + 1) return null;

  const headerCells = nonEmptyRows[0].cells;
  if (headerCells.length !== headers.length) return null;
  for (let column = 0; column < headers.length; column += 1) {
    if (headerCells[column].value.trim() !== headers[column]) return null;
  }

  const output = [];
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const record = nonEmptyRows[rowIndex + 1];
    const parsedRow = rows[rowIndex];
    if (!record || record.cells.length > headers.length ||
        parsedRow === null || typeof parsedRow !== "object") return null;

    const spans = [];
    for (let column = 0; column < headers.length; column += 1) {
      const cell = record.cells[column] ?? null;
      const parsedValue = Object.hasOwn(parsedRow, headers[column])
        ? parsedRow[headers[column]]
        : "";
      const lexicalValue = cell ? cell.value : "";
      if (typeof parsedValue !== "string" || lexicalValue !== parsedValue) return null;
      spans.push(cell ? {
        byteStart: byteOffsets[cell.start],
        byteEnd: byteOffsets[cell.end],
      } : null);
    }
    output.push(spans);
  }
  return output;
}

/**
 * Parses bounded CSV text without coercing values or evaluating spreadsheet formulas.
 * The parser returns source values as strings and never fetches external resources.
 */
export function parseCsvText(csv, options = {}) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new CsvParserError("INVALID_CSV_OPTIONS", "CSV parser options must be an object.", 400);
  }
  const maxBytes = positiveInteger(options.maxBytes, CSV_PARSE_LIMITS.maxBytes, CSV_PARSE_LIMITS.maxBytes, "maxBytes");
  const maxRows = positiveInteger(options.maxRows, CSV_PARSE_LIMITS.maxRows, CSV_PARSE_LIMITS.maxRows, "maxRows");
  const maxColumns = positiveInteger(options.maxColumns, CSV_PARSE_LIMITS.maxColumns, CSV_PARSE_LIMITS.maxColumns, "maxColumns");

  if (typeof csv !== "string" || csv.length === 0) {
    throw new CsvParserError("CSV_HEADER_REQUIRED", "CSV must contain a non-empty header row.");
  }
  const inputBytes = options.inputBytes === undefined
    ? new TextEncoder().encode(csv).byteLength
    : options.inputBytes;
  if (!Number.isSafeInteger(inputBytes) || inputBytes < 0) {
    throw new CsvParserError("INVALID_CSV_INPUT_BYTES", "inputBytes must be a non-negative safe integer.", 400);
  }
  if (inputBytes > maxBytes) {
    throw new CsvParserError("CSV_INPUT_TOO_LARGE", "CSV input exceeds the 256 KiB parser limit.", 413);
  }

  const source = csv.charCodeAt(0) === 0xfeff ? csv.slice(1) : csv;
  const sourceBytes = options.sourceBytes;
  let parsed;
  try {
    parsed = Papa.parse(source, {
      header: true,
      skipEmptyLines: "greedy",
      dynamicTyping: false,
      preview: maxRows + 1,
      transformHeader: (header) => String(header).trim(),
    });
  } catch {
    throw new CsvParserError("CSV_PARSE_FAILED", "CSV parsing failed.");
  }

  const headers = Array.isArray(parsed.meta?.fields) ? parsed.meta.fields : [];
  if (headers.length === 0 || headers.some((header) => typeof header !== "string" || !header.trim())) {
    throw new CsvParserError("CSV_HEADER_REQUIRED", "CSV must contain non-empty header names.");
  }
  if (headers.some((header) => header.length > CSV_PARSE_LIMITS.maxHeaderCharacters)) {
    throw new CsvParserError("CSV_HEADER_TOO_LONG", "A CSV header exceeds the 256-character limit.", 413);
  }
  if (headers.some((header) => /[\u0000-\u001f\u007f]/.test(header))) {
    throw new CsvParserError("CSV_UNSAFE_HEADER", "CSV headers must not contain control characters.");
  }
  if (parsed.meta?.renamedHeaders && Object.keys(parsed.meta.renamedHeaders).length > 0) {
    throw new CsvParserError("CSV_DUPLICATE_HEADER", "CSV header names must be unique after trimming whitespace.");
  }
  if (headers.some((header) => ["__proto__", "constructor", "prototype"].includes(header))) {
    throw new CsvParserError("CSV_UNSAFE_HEADER", "CSV headers must not use reserved JavaScript object property names.");
  }
  if (headers.length > maxColumns) {
    throw new CsvParserError("CSV_TOO_MANY_COLUMNS", "CSV exceeds the configured column limit.", 413);
  }

  const rawParseErrors = Array.isArray(parsed.errors) ? parsed.errors : [];
  // PapaParse emits this diagnostic for valid one-column CSV when no delimiter is needed.
  const parseErrors = headers.length === 1
    ? rawParseErrors.filter((error) => error.code !== "UndetectableDelimiter")
    : rawParseErrors;
  if (parseErrors.some((error) => error.code === "TooManyFields")) {
    throw new CsvParserError("CSV_TOO_MANY_COLUMNS", "A CSV row exceeds its header column count.", 413);
  }
  if (parseErrors.some((error) => error.code === "MissingQuotes")) {
    throw new CsvParserError("CSV_MALFORMED_QUOTES", "CSV contains an unterminated quoted field.");
  }

  const allRows = Array.isArray(parsed.data) ? parsed.data : [];
  const rows = allRows.slice(0, maxRows);
  const errors = parseErrors.slice(0, 20).map((error) => ({
    type: String(error.type || "ParseError").slice(0, 80),
    code: String(error.code || "CSV_PARSE_WARNING").slice(0, 80),
    row: Number.isInteger(error.row) ? error.row : null,
  }));
  const cellByteSpans = buildVerifiedCsvCellByteSpans(
    source, sourceBytes, parsed.meta?.delimiter ?? ",", headers, rows, inputBytes,
  );
  return {
    status: errors.length > 0 ? "partial" : "succeeded",
    method: "papaparse",
    parserVersion: CSV_PARSER_VERSION,
    inputBytes,
    delimiter: parsed.meta?.delimiter ?? ",",
    headers,
    rows,
    ...(cellByteSpans ? { cellByteSpans } : {}),
    rowCount: rows.length,
    truncated: allRows.length > maxRows,
    errors,
    errorsTruncated: parseErrors.length > errors.length,
  };
}
