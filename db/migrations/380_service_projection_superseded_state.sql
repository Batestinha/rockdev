-- A later snapshot of the same record makes an unpublished earlier snapshot
-- obsolete: the field project needs the record's current state, not every
-- intermediate version. The publisher marks such rows SUPERSEDED instead of
-- creating one Mergin version per intermediate mutation (2026-11-07).
ALTER TABLE rockdev.service_projection_ledger_v6
  DROP CONSTRAINT service_projection_ledger_v6_state_check;
ALTER TABLE rockdev.service_projection_ledger_v6
  ADD CONSTRAINT service_projection_ledger_v6_state_check
  CHECK (state IN ('PENDING','PUBLISHING','VERIFIED','FAILED','SUPERSEDED'));
