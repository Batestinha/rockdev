-- Match the geography expressions used by 12 m deduplication and 250 m
-- suppression. The original geometry indexes continue to serve viewport reads.
-- Store only the immutable score already present in the evidence. Map reads
-- no longer decompress full terrain arrays to filter and order marker pages.
ALTER TABLE rockdev.national_detector_candidates ADD COLUMN heuristic_score double precision
  GENERATED ALWAYS AS ((evidence->>'weightedScore')::double precision) STORED;
CREATE INDEX national_candidates_location_geography_gist
  ON rockdev.national_detector_candidates USING gist ((location::geography));
CREATE INDEX national_candidates_heuristic_order
  ON rockdev.national_detector_candidates (heuristic_score DESC,id);
CREATE INDEX national_blocked_places_geography_gist
  ON rockdev.development_place_containers USING gist ((footprint::geography))
  WHERE lifecycle IN ('BUSTED','ARCHIVED') OR tombstoned_at IS NOT NULL;
CREATE INDEX national_blocked_boulders_geography_gist
  ON rockdev.boulders USING gist ((location::geography))
  WHERE place_epoch=2 AND (archived_at IS NOT NULL OR tombstoned_at IS NOT NULL
    OR standalone_lifecycle IN ('BUSTED','ARCHIVED'));
CREATE INDEX national_negative_observations_geography_gist
  ON rockdev.detector_field_negative_suppressions_v4 USING gist ((location::geography));
ANALYZE rockdev.national_detector_candidates;
