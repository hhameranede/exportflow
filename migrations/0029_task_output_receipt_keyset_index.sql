-- Efficient keyset reads for immutable per-source output receipts during large Research settlement.
CREATE INDEX IF NOT EXISTS idx_task_output_receipts_task_receipt
  ON task_output_receipts(tenant_id, task_id, receipt_id);

CREATE INDEX IF NOT EXISTS idx_task_search_output_receipts_task_receipt
  ON task_search_output_receipts(tenant_id, task_id, receipt_id);

CREATE INDEX IF NOT EXISTS idx_task_extract_output_receipts_task_receipt
  ON task_extract_output_receipts(tenant_id, task_id, receipt_id);
