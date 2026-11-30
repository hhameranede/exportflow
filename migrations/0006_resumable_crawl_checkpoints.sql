-- Durable, per-page Crawl checkpoints for Workflow-backed execution.
-- The checkpoint is tenant-owned, bounded by the existing Crawl byte and result ceilings,
-- and deleted atomically after the completed Task result is stored.

CREATE TABLE IF NOT EXISTS task_crawl_checkpoints (
  task_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  checkpoint_json TEXT NOT NULL CHECK (
    json_valid(checkpoint_json) AND length(CAST(checkpoint_json AS BLOB)) <= 1450000
  ),
  updated_at TEXT NOT NULL,
  FOREIGN KEY (task_id, tenant_id)
    REFERENCES tasks(task_id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_task_crawl_checkpoints_tenant_updated
  ON task_crawl_checkpoints (tenant_id, updated_at);

 
-- Keep fetched page bodies outside the workflow metadata checkpoint. Each
-- response body is already capped by the shared Crawl page/total byte limits.
CREATE TABLE IF NOT EXISTS task_crawl_payloads (
  task_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  payload_key TEXT NOT NULL CHECK (length(payload_key) BETWEEN 1 AND 32),
  payload_text TEXT NOT NULL CHECK (
    length(CAST(payload_text AS BLOB)) <= 524288
  ),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (task_id, tenant_id, payload_key),
  FOREIGN KEY (task_id, tenant_id)
    REFERENCES tasks(task_id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_task_crawl_payloads_tenant_task
  ON task_crawl_payloads (tenant_id, task_id);
