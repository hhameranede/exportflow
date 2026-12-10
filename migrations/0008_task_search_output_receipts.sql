-- Durable, non-billable receipts for successful grounded Search requests.
-- Search uses a WebSocket session; evidence is a digest of normalized grounded
-- output plus observed WebSocket I/O bytes, never an HTTP status.
CREATE TABLE IF NOT EXISTS task_search_output_receipts (
  receipt_id TEXT PRIMARY KEY CHECK (length(receipt_id) BETWEEN 8 AND 160),
  tenant_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation = 'search'),
  unit_code TEXT NOT NULL CHECK (unit_code = 'successful_search_request'),
  successful_units INTEGER NOT NULL CHECK (typeof(successful_units) = 'integer' AND successful_units = 1),
  output_digest TEXT NOT NULL CHECK (length(output_digest) = 64 AND output_digest NOT GLOB '*[^a-f0-9]*'),
  transport TEXT NOT NULL CHECK (transport = 'websocket'),
  response_bytes INTEGER NOT NULL CHECK (typeof(response_bytes) = 'integer' AND response_bytes >= 0),
  bytes_source TEXT NOT NULL CHECK (bytes_source = 'websocket_message_utf8'),
  grounded_result_count INTEGER NOT NULL CHECK (typeof(grounded_result_count) = 'integer' AND grounded_result_count > 0),
  search_query_count INTEGER CHECK (search_query_count IS NULL OR (typeof(search_query_count) = 'integer' AND search_query_count >= 0)),
  search_query_count_known INTEGER NOT NULL CHECK (search_query_count_known IN (0, 1)),
  provider_token_usage_json TEXT NOT NULL DEFAULT '{}' CHECK (length(provider_token_usage_json) <= 4096),
  billing_status TEXT NOT NULL DEFAULT 'candidate_not_billable' CHECK (billing_status = 'candidate_not_billable'),
  created_at TEXT NOT NULL,
  CHECK ((search_query_count_known = 1 AND search_query_count IS NOT NULL) OR
         (search_query_count_known = 0 AND search_query_count IS NULL)),
  UNIQUE (tenant_id, receipt_id),
  FOREIGN KEY (task_id, tenant_id) REFERENCES tasks(task_id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_task_search_output_receipts_task
  ON task_search_output_receipts(tenant_id, task_id, operation);

CREATE TRIGGER IF NOT EXISTS guard_task_search_output_receipts_update
BEFORE UPDATE ON task_search_output_receipts
BEGIN
  SELECT RAISE(ABORT, 'TASK_SEARCH_OUTPUT_RECEIPTS_APPEND_ONLY');
END;

CREATE TRIGGER IF NOT EXISTS guard_task_search_output_receipts_delete
BEFORE DELETE ON task_search_output_receipts
WHEN EXISTS (SELECT 1 FROM tasks WHERE task_id = OLD.task_id AND tenant_id = OLD.tenant_id)
BEGIN
  SELECT RAISE(ABORT, 'TASK_SEARCH_OUTPUT_RECEIPTS_APPEND_ONLY');
END;
