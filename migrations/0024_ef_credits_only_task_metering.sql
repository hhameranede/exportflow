-- EF Credits is the only commercial usage balance.
-- Keep tenant_request_usage rows as legacy audit history; do not reserve or enforce them.
-- The existing Task acceptance event remains atomic with the Task insert.

DROP TRIGGER IF EXISTS guard_task_quota_capacity_before_insert;
DROP TRIGGER IF EXISTS reserve_quota_for_new_task;

-- Preserve the atomic Task acceptance event without incrementing request usage.
CREATE TRIGGER IF NOT EXISTS record_task_acceptance
AFTER INSERT ON tasks
BEGIN
  INSERT INTO task_events (
    event_id, task_id, tenant_id, revision, event_type, occurred_at, details_json
  )
  VALUES (
    NEW.task_id || ':0', NEW.task_id, NEW.tenant_id, 0,
    'task.accepted', NEW.created_at, json_object('state', 'accepted')
  );
END;
