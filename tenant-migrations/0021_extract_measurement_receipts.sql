-- Customer-tenant counterpart to migration 0030.
-- Immutable, non-billable parser measurements for successful bounded Extract tasks.
-- This records trusted parser output only; it does not define EF Credits or pricing.
CREATE TABLE IF NOT EXISTS task_extract_measurement_receipts (
  receipt_id TEXT PRIMARY KEY CHECK (length(receipt_id) BETWEEN 8 AND 160),
  tenant_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation = 'extract'),
  measurement_schema_version INTEGER NOT NULL CHECK (measurement_schema_version = 1),
  extraction_format TEXT NOT NULL CHECK (extraction_format IN ('pdf','csv','tsv','docx','xlsx','pptx','odt','ods','odp','odg','epub','rtf','md','tex')),
  parser TEXT NOT NULL CHECK (parser IN ('unpdf','papaparse','officeparser')),
  parser_version TEXT NOT NULL CHECK (length(parser_version) BETWEEN 1 AND 64),
  source_sha256 TEXT NOT NULL CHECK (length(source_sha256) = 64 AND source_sha256 NOT GLOB '*[^a-f0-9]*'),
  source_status INTEGER NOT NULL CHECK (typeof(source_status) = 'integer' AND source_status BETWEEN 200 AND 299),
  response_bytes INTEGER NOT NULL CHECK (
    typeof(response_bytes) = 'integer' AND response_bytes > 0 AND
    ((extraction_format IN ('csv','tsv') AND response_bytes <= 262144) OR
     (extraction_format NOT IN ('csv','tsv') AND response_bytes <= 1048576))
  ),
  output_characters INTEGER,
  page_count INTEGER,
  data_row_count INTEGER,
  column_count INTEGER,
  sheet_count INTEGER,
  measurement_status TEXT NOT NULL DEFAULT 'measurement_only' CHECK (measurement_status = 'measurement_only'),
  created_at TEXT NOT NULL,
  CHECK (
    (extraction_format = 'pdf' AND parser = 'unpdf' AND
      typeof(output_characters) = 'integer' AND output_characters BETWEEN 1 AND 65536 AND
      typeof(page_count) = 'integer' AND page_count BETWEEN 1 AND 10 AND
      data_row_count IS NULL AND column_count IS NULL AND sheet_count IS NULL)
    OR
    (extraction_format IN ('csv','tsv') AND parser = 'papaparse' AND
      output_characters IS NULL AND page_count IS NULL AND
      typeof(data_row_count) = 'integer' AND data_row_count BETWEEN 0 AND 1000 AND
      typeof(column_count) = 'integer' AND column_count BETWEEN 1 AND 100 AND sheet_count IS NULL)
    OR
    (extraction_format IN ('xlsx','ods') AND parser = 'officeparser' AND
      typeof(output_characters) = 'integer' AND output_characters BETWEEN 1 AND 65536 AND
      page_count IS NULL AND data_row_count IS NULL AND column_count IS NULL AND
      typeof(sheet_count) = 'integer' AND sheet_count BETWEEN 1 AND 128)
    OR
    (extraction_format IN ('docx','pptx','odt','odp','odg','epub','rtf','md','tex') AND parser = 'officeparser' AND
      typeof(output_characters) = 'integer' AND output_characters BETWEEN 1 AND 65536 AND
      page_count IS NULL AND data_row_count IS NULL AND column_count IS NULL AND sheet_count IS NULL)
  ),
  UNIQUE (tenant_id, receipt_id),
  UNIQUE (tenant_id, task_id, operation),
  FOREIGN KEY (task_id, tenant_id) REFERENCES tasks(task_id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_task_extract_measurement_receipts_task
  ON task_extract_measurement_receipts(tenant_id, task_id, receipt_id);

CREATE TRIGGER IF NOT EXISTS guard_task_extract_measurement_receipts_update
BEFORE UPDATE ON task_extract_measurement_receipts
BEGIN
  SELECT RAISE(ABORT, 'TASK_EXTRACT_MEASUREMENT_RECEIPTS_APPEND_ONLY');
END;

CREATE TRIGGER IF NOT EXISTS guard_task_extract_measurement_receipts_delete
BEFORE DELETE ON task_extract_measurement_receipts
WHEN EXISTS (SELECT 1 FROM tasks WHERE task_id = OLD.task_id AND tenant_id = OLD.tenant_id)
BEGIN
  SELECT RAISE(ABORT, 'TASK_EXTRACT_MEASUREMENT_RECEIPTS_APPEND_ONLY');
END;
