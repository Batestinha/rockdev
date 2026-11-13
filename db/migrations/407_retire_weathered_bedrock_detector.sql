-- LiDAR cannot find bare rock: exposed bedrock bears no morphological difference from other terrain (user,
-- 2026-11-12). The WEATHERED_BEDROCK detector was never qualified or activated and produced no candidate, so it is
-- removed. Exposed bedrock opportunities come from OpenStreetMap only.
ALTER TABLE rockdev.scanner_detector_qualifications DROP CONSTRAINT scanner_detector_qualifications_detector_check;
ALTER TABLE rockdev.scanner_detector_qualifications ADD CONSTRAINT scanner_detector_qualifications_detector_check CHECK(detector IN ('STEEP_FACES','HEIGHT_DISCONTINUITIES','ISOLATED_RELIEF','COMPLEX_CLUSTERS','ROCKFALL_RECEIVING','CLIFF_FACES'));
ALTER TABLE rockdev.scanner_detector_activations DROP CONSTRAINT scanner_detector_activations_detector_check;
ALTER TABLE rockdev.scanner_detector_activations ADD CONSTRAINT scanner_detector_activations_detector_check CHECK(detector IN ('STEEP_FACES','HEIGHT_DISCONTINUITIES','ISOLATED_RELIEF','COMPLEX_CLUSTERS','ROCKFALL_RECEIVING','CLIFF_FACES'));
-- The area type of a scanner area no longer maps the retired detector. No stored candidate carries it, so every
-- existing value, including the expression index of migration 344, is unchanged.
CREATE OR REPLACE FUNCTION rockdev.discovery_area_type(p_kind text,p_payload jsonb) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN p_kind='CLIFF_TO_APRON' THEN 'ROCKFALL_RECEIVING'
    WHEN p_kind='SCOUTING_AREA' THEN coalesce(CASE p_payload#>>'{detectionEvidence,detectors,0}'
      WHEN 'COMPLEX_CLUSTERS' THEN 'COMPLEX_CLUSTER' WHEN 'ROCKFALL_RECEIVING' THEN 'ROCKFALL_RECEIVING' END,
      CASE WHEN p_payload->>'areaType' IN ('COMPLEX_CLUSTER','ROCKFALL_RECEIVING','EXPOSED_BEDROCK','UNCLASSIFIED') THEN p_payload->>'areaType' END) END
$$;
