-- EF Credits is the only commercial usage balance.
-- Keep tenant_request_usage rows as legacy audit history; do not reserve or enforce them.
-- The existing Task acceptance event remains atomic with the Task insert.

DROP TRIGGER IF EXISTS guard_task_quota_capacity_before_insert;
DROP TRIGGER IF EXISTS reserve_quota_for_new_task;
