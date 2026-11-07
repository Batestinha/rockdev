-- A place whose position is only the arrangement of a guide's sketch says so, so the
-- map can show it as drawn rather than as surveyed (2026-11-07).
ALTER TABLE rockdev.boulders ADD COLUMN position_sketch boolean NOT NULL DEFAULT false;
ALTER TABLE rockdev.development_place_containers ADD COLUMN position_sketch boolean NOT NULL DEFAULT false;
