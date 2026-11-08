-- The publisher claims the next pending projection with two anti-joins over
-- the ledger: no earlier unpublished row of the same record, and no row of the
-- same project still publishing. Without indexes for those probes each claim
-- walked the whole enqueue order for every pending row (minutes per claim on a
-- 69k-row ledger, one database core busy around the clock, 2026-11-08). These
-- indexes make both probes a lookup. Applied live with CREATE INDEX
-- CONCURRENTLY before this migration; the migration keeps the schema honest.
CREATE INDEX IF NOT EXISTS service_projection_v6_record_queue_idx
  ON rockdev.service_projection_ledger_v6 (record_kind,record_id,enqueue_order)
  WHERE state IN ('PENDING','PUBLISHING','FAILED');
CREATE INDEX IF NOT EXISTS service_projection_v6_publishing_idx
  ON rockdev.service_projection_ledger_v6 (target_project_id)
  WHERE state='PUBLISHING';
