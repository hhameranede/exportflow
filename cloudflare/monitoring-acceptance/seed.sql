INSERT INTO tenants (tenant_id, plan_code, status, created_at, updated_at)
VALUES
  ('tenant_alpha', 'free', 'active', '2026-12-17T12:00:00.000Z', '2026-12-17T12:00:00.000Z'),
  ('tenant_beta', 'free', 'active', '2026-12-17T12:00:00.000Z', '2026-12-17T12:00:00.000Z');


UPDATE tenant_credit_accounts
SET available_balance=1000,version=version+1,updated_at='2026-12-17T12:00:00.000Z'
WHERE tenant_id IN ('tenant_alpha','tenant_beta');

INSERT INTO credit_ledger_entries (
  entry_id,tenant_id,entry_type,amount,available_delta,reserved_delta,consumed_delta,
  idempotency_key,operation_fingerprint,reason_code,actor_type,created_at,metadata_json
) VALUES
  ('monitor-acceptance-grant-alpha','tenant_alpha','grant',1000,1000,0,0,
   'monitor-acceptance-grant-alpha','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
   'MONITOR_ACCEPTANCE_GRANT','system','2026-12-17T12:00:00.000Z','{}'),
  ('monitor-acceptance-grant-beta','tenant_beta','grant',1000,1000,0,0,
   'monitor-acceptance-grant-beta','bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
   'MONITOR_ACCEPTANCE_GRANT','system','2026-12-17T12:00:00.000Z','{}');

INSERT INTO credit_grant_lots (
  grant_entry_id,tenant_id,source_type,amount,available_amount,reserved_amount,
  consumed_amount,expired_amount,reversed_amount,expires_at,status,created_at
) VALUES
  ('monitor-acceptance-grant-alpha','tenant_alpha','ledger_grant',1000,1000,0,0,0,0,NULL,'active','2026-12-17T12:00:00.000Z'),
  ('monitor-acceptance-grant-beta','tenant_beta','ledger_grant',1000,1000,0,0,0,0,NULL,'active','2026-12-17T12:00:00.000Z');
