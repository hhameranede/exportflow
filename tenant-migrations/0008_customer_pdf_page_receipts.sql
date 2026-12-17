-- Customer-tenant counterpart to Sandbox migration 0021.
-- Apply after tenant migrations 0006 (Live billing) and 0007 (Monitoring).
-- This is schema-only: it does not activate pricing, billing, or page metering.
-- Immutable, page-aware receipts for bounded PDF Extract only.
-- Apply independently to each tenant D1; no pricing policy or billing flag is activated.
CREATE TABLE IF NOT EXISTS task_extract_output_receipts (
  receipt_id TEXT PRIMARY KEY CHECK (length(receipt_id) BETWEEN 8 AND 160),
  tenant_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation = 'extract'),
  unit_code TEXT NOT NULL CHECK (unit_code = 'successful_pdf_page'),
  successful_units INTEGER NOT NULL CHECK (typeof(successful_units) = 'integer' AND successful_units = 1),
  extraction_format TEXT NOT NULL CHECK (extraction_format = 'pdf'),
  page_count INTEGER NOT NULL CHECK (typeof(page_count) = 'integer' AND page_count BETWEEN 1 AND 10),
  source_digest TEXT NOT NULL CHECK (length(source_digest) = 64 AND source_digest NOT GLOB '*[^a-f0-9]*'),
  source_status INTEGER NOT NULL CHECK (typeof(source_status) = 'integer' AND source_status BETWEEN 200 AND 299),
  response_bytes INTEGER NOT NULL CHECK (typeof(response_bytes) = 'integer' AND response_bytes >= 0),
  billing_status TEXT NOT NULL DEFAULT 'candidate_not_billable' CHECK (billing_status = 'candidate_not_billable'),
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, receipt_id),
  UNIQUE (tenant_id, task_id, operation),
  FOREIGN KEY (task_id, tenant_id) REFERENCES tasks(task_id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_task_extract_output_receipts_task
  ON task_extract_output_receipts(tenant_id, task_id, operation);

CREATE TRIGGER IF NOT EXISTS guard_task_extract_output_receipts_update
BEFORE UPDATE ON task_extract_output_receipts
BEGIN
  SELECT RAISE(ABORT, 'TASK_EXTRACT_OUTPUT_RECEIPTS_APPEND_ONLY');
END;

CREATE TRIGGER IF NOT EXISTS guard_task_extract_output_receipts_delete
BEFORE DELETE ON task_extract_output_receipts
WHEN EXISTS (
  SELECT 1 FROM tasks WHERE task_id = OLD.task_id AND tenant_id = OLD.tenant_id
)
BEGIN
  SELECT RAISE(ABORT, 'TASK_EXTRACT_OUTPUT_RECEIPTS_APPEND_ONLY');
END;
