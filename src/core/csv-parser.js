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

function isGreedyEmptyCsvRow(source, starts, ends) {
  for (let cellIndex = 0; cellIndex < starts.length; cellIndex += 1) {
    let start = starts[cellIndex];
    let end = ends[cellIndex];
    if (end - start >= 2 && source[start] === '"' && source[end - 1] === '"') {
      start += 1;
      end -= 1;
    }
    for (let index = start; index < end; index += 1) {
      // An escaped quote decodes to a literal quote, which is non-whitespace.
      if (source[index] === '"' && source[index + 1] === '"') return false;
      if (source[index].trim().length > 0) return false;
    }
  }
  return true;
}

/**
 * Derives only the byte spans the bounded result envelope can publish.
 * The scan retains one row of lexical boundaries at a time and at most
 * maxSpanCells completed spans, rather than materializing every CSV cell.
 */
function buildVerifiedCsvCellByteSpans(
  source, sourceBytes, delimiter, headers, rows, inputBytes, options = {},
) {
  if (!(sourceBytes instanceof Uint8Array) ||
      sourceBytes.byteLength > CSV_PARSE_LIMITS.maxBytes ||
      sourceBytes.byteLength !== inputBytes) return null;
  if (typeof delimiter !== "string" ||
      (delimiter.length !== 1 && !(delimiter.length === 0 && headers.length === 1))) return null;

  const hasUtf8Bom = sourceBytes.byteLength >= 3 &&
    sourceBytes[0] === 0xef && sourceBytes[1] === 0xbb && sourceBytes[2] === 0xbf;
  let decodedSource;
  try {
    decodedSource = new TextDecoder("utf-8", { fatal: true }).decode(sourceBytes);
  } catch {
    return null;
  }
  if (decodedSource !== source) return null;

  const requestedGroups = Array.isArray(options.spanColumnGroups)
    ? options.spanColumnGroups
    : (Array.isArray(options.spanColumns) ? options.spanColumns.map((name) => [name]) : headers.map((name) => [name]));
  const requestedColumns = [];
  const seenColumns = new Set();
  for (const group of requestedGroups) {
    if (!Array.isArray(group)) continue;
    let selectedColumn = -1;
    for (const name of group) {
      selectedColumn = headers.indexOf(name);
      if (selectedColumn >= 0) break;
    }
    if (selectedColumn >= 0 && !seenColumns.has(selectedColumn)) {
      seenColumns.add(selectedColumn);
      requestedColumns.push(selectedColumn);
    }
  }
  if (requestedColumns.length === 0 || rows.length === 0) return null;

  const maxSpanCells = options.maxSpanCells === undefined
    ? Number.MAX_SAFE_INTEGER
    : options.maxSpanCells;
  const maxCandidateValues = options.maxCandidateValues === undefined
    ? Number.MAX_SAFE_INTEGER
    : options.maxCandidateValues;
  if (!Number.isSafeInteger(maxSpanCells) || maxSpanCells < 0 ||
      !Number.isSafeInteger(maxCandidateValues) || maxCandidateValues < 0) return null;

  // Match envelope traversal: schema field order, then array row order.
  // Empty strings do not create fragments and therefore do not consume span slots.
  const selectedRowsByColumn = new Map();
  let candidateCount = 0;
  let selectedSpanCount = 0;
  let lastSelectedRowIndex = -1;
  for (const columnIndex of requestedColumns) {
    if (candidateCount >= maxCandidateValues || selectedSpanCount >= maxSpanCells) break;
    candidateCount += 1; // the field array itself is a traversal candidate
    const selectedRows = new Set();
    const columnName = headers[columnIndex];
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      if (candidateCount >= maxCandidateValues || selectedSpanCount >= maxSpanCells) break;
      candidateCount += 1;
      const row = rows[rowIndex];
      const value = row && Object.hasOwn(row, columnName) ? row[columnName] : "";
      if (typeof value === "string" && value.length > 0) {
        selectedRows.add(rowIndex);
        lastSelectedRowIndex = Math.max(lastSelectedRowIndex, rowIndex);
        selectedSpanCount += 1;
      }
    }
    if (selectedRows.size > 0) selectedRowsByColumn.set(columnIndex, selectedRows);
  }
  if (selectedSpanCount === 0 || lastSelectedRowIndex < 0) return null;

  const spans = [];
  const cellStarts = [];
  const cellEnds = [];
  let rowStart = 0;
  let cellStart = 0;
  let quoted = false;
  let headerSeen = false;
  let dataRowIndex = 0;

  const pushCell = (end) => {
    cellStarts.push(cellStart);
    cellEnds.push(end);
  };

  const consumeRow = (end) => {
    pushCell(end);
    // Match PapaParse's skipEmptyLines: "greedy": records made only of
    // empty/whitespace cell values (including delimiter-only lines) do not
    // consume a parsed data-row index.
    if (isGreedyEmptyCsvRow(source, cellStarts, cellEnds)) {
      cellStarts.length = 0;
      cellEnds.length = 0;
      return true;
    }

    if (!headerSeen) {
      if (cellStarts.length !== headers.length) return false;
      for (let columnIndex = 0; columnIndex < headers.length; columnIndex += 1) {
        const header = decodeCsvLexicalCell(source, cellStarts[columnIndex], cellEnds[columnIndex]);
        if (header.trim() !== headers[columnIndex]) return false;
      }
      headerSeen = true;
    } else {
      if (cellStarts.length > headers.length) return false;
      if (dataRowIndex < rows.length) {
        const parsedRow = rows[dataRowIndex];
        if (parsedRow === null || typeof parsedRow !== "object") return false;
        for (const [columnIndex, selectedRows] of selectedRowsByColumn) {
          if (!selectedRows.has(dataRowIndex)) continue;
          const hasCell = columnIndex < cellStarts.length;
          const parsedValue = Object.hasOwn(parsedRow, headers[columnIndex])
            ? parsedRow[headers[columnIndex]]
            : "";
          const lexicalValue = hasCell
            ? decodeCsvLexicalCell(source, cellStarts[columnIndex], cellEnds[columnIndex])
            : "";
          if (typeof parsedValue !== "string" || lexicalValue !== parsedValue || !hasCell) return false;
          spans.push({
            rowIndex: dataRowIndex,
            columnIndex,
            charStart: cellStarts[columnIndex],
            charEnd: cellEnds[columnIndex],
            byteStart: null,
            byteEnd: null,
          });
        }
      }
      dataRowIndex += 1;
    }

    cellStarts.length = 0;
    cellEnds.length = 0;
    return true;
  };

  let selectedRowsScanned = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === '"') {
      if (quoted && source[index + 1] === '"') {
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
      if (!consumeRow(index)) return null;
      if (character === "\r" && source[index + 1] === "\n") index += 1;
      rowStart = index + 1;
      cellStart = rowStart;
      if (headerSeen && dataRowIndex > lastSelectedRowIndex) {
        selectedRowsScanned = true;
        break;
      }
    }
  }

  if (!selectedRowsScanned) {
    if (quoted) return null;
    if (rowStart < source.length || cellStarts.length > 0 || cellStart < source.length) {
      if (!consumeRow(source.length)) return null;
    }
  }
  if (!headerSeen || dataRowIndex <= lastSelectedRowIndex || spans.length !== selectedSpanCount) return null;

  // Convert only selected boundaries from UTF-16 string indices to UTF-8 bytes.
  const byteTargets = [];
  for (const span of spans) {
    byteTargets.push({ charIndex: span.charStart, span, property: "byteStart" });
    byteTargets.push({ charIndex: span.charEnd, span, property: "byteEnd" });
  }
  byteTargets.sort((left, right) => left.charIndex - right.charIndex);
  let charIndex = 0;
  let byteOffset = hasUtf8Bom ? 3 : 0;
  for (const point of byteTargets) {
    while (charIndex < point.charIndex) {
      const codePoint = source.codePointAt(charIndex);
      const codeUnits = codePoint > 0xffff ? 2 : 1;
      if (charIndex + codeUnits > point.charIndex) return null;
      byteOffset += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
      charIndex += codeUnits;
    }
    if (charIndex !== point.charIndex) return null;
    point.span[point.property] = byteOffset;
  }

  const output = Array.from({ length: rows.length }, () => []);
  for (const span of spans) {
    output[span.rowIndex][span.columnIndex] = {
      byteStart: span.byteStart,
      byteEnd: span.byteEnd,
    };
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
    source,
    sourceBytes,
    parsed.meta?.delimiter ?? ",",
    headers,
    rows,
    inputBytes,
    {
      spanColumns: options.spanColumns,
      spanColumnGroups: options.spanColumnGroups,
      maxSpanCells: options.maxSpanCells,
      maxCandidateValues: options.maxCandidateValues,
    },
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
