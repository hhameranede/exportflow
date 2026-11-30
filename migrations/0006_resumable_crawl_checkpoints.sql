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
