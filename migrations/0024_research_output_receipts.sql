-- Durable, non-billable Research source receipts.
-- Each receipt proves one successfully returned Research source; it does not itself debit credits.
CREATE TABLE IF NOT EXISTS task_research_output_receipts (
  receipt_id TEXT PRIMARY KEY CHECK (length(receipt_id) BETWEEN 8 AND 160),
  tenant_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation = 'research'),
  unit_code TEXT NOT NULL CHECK (unit_code = 'successful_research_source'),
  successful_units INTEGER NOT NULL CHECK (typeof(successful_units) = 'integer' AND successful_units = 1),
  source_digest TEXT NOT NULL CHECK (length(source_digest) = 64 AND source_digest NOT GLOB '*[^a-f0-9]*'),
  source_status INTEGER NOT NULL CHECK (typeof(source_status) = 'integer' AND source_status BETWEEN 200 AND 299),
  response_bytes INTEGER NOT NULL CHECK (typeof(response_bytes) = 'integer' AND response_bytes >= 0),
  billing_status TEXT NOT NULL DEFAULT 'candidate_not_billable' CHECK (billing_status = 'candidate_not_billable'),
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, receipt_id),
  FOREIGN KEY (task_id, tenant_id) REFERENCES tasks(task_id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_task_research_output_receipts_task
  ON task_research_output_receipts(tenant_id, task_id, operation);

CREATE TRIGGER IF NOT EXISTS guard_task_research_output_receipts_update
BEFORE UPDATE ON task_research_output_receipts
BEGIN
  SELECT RAISE(ABORT, 'TASK_RESEARCH_OUTPUT_RECEIPTS_APPEND_ONLY');
END;

CREATE TRIGGER IF NOT EXISTS guard_task_research_output_receipts_delete
BEFORE DELETE ON task_research_output_receipts
WHEN EXISTS (SELECT 1 FROM tasks WHERE task_id = OLD.task_id AND tenant_id = OLD.tenant_id)
BEGIN
  SELECT RAISE(ABORT, 'TASK_RESEARCH_OUTPUT_RECEIPTS_APPEND_ONLY');
END;
