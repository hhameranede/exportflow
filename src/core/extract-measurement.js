const DIGEST = /^[a-f0-9]{64}$/;

const FORMAT_PARSERS = Object.freeze({
  pdf: "unpdf",
  csv: "papaparse",
  tsv: "papaparse",
  docx: "officeparser",
  xlsx: "officeparser",
  pptx: "officeparser",
  odt: "officeparser",
  ods: "officeparser",
  odp: "officeparser",
  odg: "officeparser",
  epub: "officeparser",
  rtf: "officeparser",
  md: "officeparser",
  tex: "officeparser",
});

function isSafeIntegerInRange(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function matchingEvidence(source, type) {
  if (!Array.isArray(source?.evidence)) return null;
  const matches = source.evidence.filter((item) => item?.type === type);
  return matches.length === 1 ? matches[0] : null;
}

/**
 * Build a deterministic, non-billable measurement from the trusted Extract
 * result envelope. This helper deliberately does not calculate EF Credits,
 * choose a pricing policy, or replace the existing immutable receipt path.
 *
 * Unsupported formats, partial/truncated results, missing provenance, and
 * parser/data disagreement fail closed by returning null.
 */
export function buildExtractMeasurement({ result } = {}) {
  if (!result || result.status !== "succeeded" ||
      !result.data || typeof result.data !== "object" || Array.isArray(result.data) ||
      result.data.truncated !== false ||
      !result.data.fields || typeof result.data.fields !== "object" ||
      Array.isArray(result.data.fields) ||
      !Array.isArray(result.data.fieldEvidence) || result.data.fieldEvidence.length < 1 ||
      !Array.isArray(result.sources) || result.sources.length !== 1) return null;

  const data = result.data;
  const source = result.sources[0];
  if (typeof data.url !== "string" || !data.url || source?.url !== data.url) return null;
  const format = data.format;
  const expectedParser = FORMAT_PARSERS[format];
  if (!expectedParser || data.parser !== expectedParser ||
      typeof data.parserVersion !== "string" || !data.parserVersion.trim()) return null;

  const response = matchingEvidence(source, "http_response");
  const maxInputBytes = format === "csv" || format === "tsv" ? 262_144 : 1_048_576;
  if (!response || !Number.isInteger(response.status) || response.status < 200 || response.status >= 300 ||
      !isSafeIntegerInRange(response.bytes, 1, maxInputBytes) ||
      typeof response.responseSha256 !== "string" || !DIGEST.test(response.responseSha256) ||
      data.httpStatus !== response.status || data.inputBytes !== response.bytes) return null;

  const base = {
    schemaVersion: 1,
    measurementStatus: "measurement_only",
    format,
    parser: data.parser,
    parserVersion: data.parserVersion,
    sourceStatus: response.status,
    sourceBytes: response.bytes,
    sourceSha256: response.responseSha256,
    truncated: false,
  };

  if (format === "pdf") {
    const evidence = matchingEvidence(source, "pdf_document");
    if (!evidence || evidence.parser !== data.parser || evidence.parserVersion !== data.parserVersion ||
        evidence.totalPages !== data.totalPages || evidence.characters !== data.characters ||
        evidence.truncated !== false ||
        !isSafeIntegerInRange(data.totalPages, 1, 10) ||
        !isSafeIntegerInRange(data.characters, 1, 65_536)) return null;
    return Object.freeze({ ...base, outputCharacters: data.characters, counters: Object.freeze({ pages: data.totalPages }) });
  }

  if (format === "csv" || format === "tsv") {
    const evidence = matchingEvidence(source, "csv_table");
    if (!evidence || evidence.parser !== data.parser || evidence.parserVersion !== data.parserVersion ||
        evidence.rowCount !== data.rowCount || evidence.truncated !== false ||
        !Array.isArray(evidence.headers) || !Array.isArray(data.headers) ||
        evidence.headers.length !== data.headers.length ||
        evidence.headers.some((header, index) => header !== data.headers[index]) ||
        !isSafeIntegerInRange(data.rowCount, 0, 1_000) ||
        !isSafeIntegerInRange(data.headers.length, 1, 100)) return null;
    return Object.freeze({
      ...base,
      counters: Object.freeze({ dataRows: data.rowCount, columns: data.headers.length }),
    });
  }

  const evidence = matchingEvidence(source, "office_document");
  if (!evidence || evidence.format !== format || evidence.parser !== data.parser ||
      evidence.parserVersion !== data.parserVersion || evidence.characters !== data.characters ||
      evidence.truncated !== false ||
      !isSafeIntegerInRange(data.characters, 1, 65_536)) return null;

  const counters = { outputCharacters: data.characters };
  if (["xlsx", "ods"].includes(format)) {
    if (!isSafeIntegerInRange(data.sheetCount, 1, 128) ||
        evidence.sheetCount !== data.sheetCount) return null;
    counters.sheets = data.sheetCount;
  } else if (data.sheetCount !== undefined || evidence.sheetCount !== undefined) {
    return null;
  }

  return Object.freeze({ ...base, outputCharacters: data.characters, counters: Object.freeze(counters) });
}
