-- The dirty-record worker and structure registration ask whether a ledger row
-- already exists for (record_kind, record_id, aggregate_revision) in any state
-- but FAILED. Only a partial index (pending/publishing/failed rows) covered the
-- record, so every lookup scanned the whole ledger: 84k rows, 210 MB, once per
-- dirty record (4,667 queued), ~0.3 of a database core (2026-11-08).
-- Created live with CREATE INDEX CONCURRENTLY; this is a no-op there.
CREATE INDEX IF NOT EXISTS service_projection_v6_record_revision_idx
  ON rockdev.service_projection_ledger_v6 (record_kind, record_id, aggregate_revision);
