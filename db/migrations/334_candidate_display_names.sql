-- Every direct candidate is presented as a potential boulder, whichever
-- pipeline proposed it. Search areas are named by their type.
CREATE FUNCTION rockdev.discovery_candidate_display_name(p_kind text,p_payload jsonb) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog AS $$
  SELECT CASE rockdev.discovery_area_type(p_kind,p_payload)
    WHEN 'COMPLEX_CLUSTER' THEN 'Potential rock cluster'
    WHEN 'ROCKFALL_RECEIVING' THEN 'Potential rockfall receiving area'
    WHEN 'EXPOSED_BEDROCK' THEN 'Potential exposed bedrock'
    ELSE CASE WHEN p_kind IN ('SCOUTING_AREA','CLIFF_TO_APRON') THEN 'Potential scouting area' ELSE 'Potential boulder' END
  END
$$;
REVOKE ALL ON FUNCTION rockdev.discovery_candidate_display_name(text,jsonb) FROM PUBLIC;
DO $$ DECLARE reader text; BEGIN
  FOREACH reader IN ARRAY ARRAY['rockdev_api','rockdev_map_pack_worker','rockdev_operator','rockdev_mergin_worker'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=reader) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION rockdev.discovery_candidate_display_name(text,jsonb) TO %I',reader);
    END IF;
  END LOOP;
END $$;
