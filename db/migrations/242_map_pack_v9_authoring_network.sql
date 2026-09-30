-- Portable maps retain old readers; new network coverage is independent of
-- retired navigation graphs and account-encrypted authored field records.
SELECT pg_advisory_xact_lock(hashtextextended('rockdev:national-pack-admission',0));
SELECT pg_advisory_xact_lock(hashtextextended('rockdev:map-pack-store',0));
ALTER TABLE rockdev.national_map_pack_requests DROP CONSTRAINT national_map_pack_requests_current_plan;
ALTER TABLE rockdev.national_map_pack_requests ADD CONSTRAINT national_map_pack_requests_current_plan CHECK ((
  plan->>'packId'=id::text AND plan->>'schemaVersion' IN ('5','6','7','8','9')
  AND plan->>'contract'='topomare.rockdev.map-pack-plan.v'||(plan->>'schemaVersion')
  AND plan->'request'->>'schemaVersion'=plan->>'schemaVersion'
  AND plan->'mapLayers'->>'contract'='topomare.rockdev.map-layers.v1'
  AND plan->'scanCoverage'->>'contract'='topomare.rockdev.discovery-coverage.v7'
  AND jsonb_typeof(plan->'geographicSearch')='object'
  AND (plan->>'schemaVersion'='5' OR jsonb_typeof(plan->'geology')='object')
  AND (plan->>'schemaVersion' NOT IN ('8','9') OR (
    NOT (plan->'request' ? 'includeRouting') AND NOT (plan->'catalog' ? 'trailRoutingGraph')
    AND NOT jsonb_path_exists(plan->'files', '$[*] ? (@.kind == "ROUTING")')
  ))
  AND (plan->>'schemaVersion'<>'9' OR (
    jsonb_typeof(plan->'approachNetworks')='array'
    AND plan->'savedSectorContext'->>'workspaceContract'='topomare.rockdev.offline.v13'
    AND plan->'savedSectorContext'->'sectorIds'=plan->'request'->'savedSectorIds'
  ))
) IS TRUE) NOT VALID;
ALTER TABLE rockdev.national_map_pack_publications DROP CONSTRAINT national_map_pack_publications_current_manifest;
ALTER TABLE rockdev.national_map_pack_publications ADD CONSTRAINT national_map_pack_publications_current_manifest CHECK ((
  manifest->'plan'->>'packId'=pack_id::text AND manifest->>'schemaVersion' IN ('5','6','7','8','9')
  AND manifest->>'contract'='topomare.rockdev.map-pack.v'||(manifest->>'schemaVersion')
) IS TRUE) NOT VALID;

CREATE FUNCTION rockdev.guard_map_pack_authoring_network() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $guard$
DECLARE network jsonb; shard_id jsonb; descriptor jsonb; current_count integer=0; shard_count integer=0;
BEGIN
  IF NEW.plan->>'schemaVersion'<>'9' THEN RETURN NEW; END IF;
  IF jsonb_array_length(NEW.plan->'approachNetworks') NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'Map-pack authoring networks exceed their bound';
  END IF;
  FOR network IN SELECT value FROM jsonb_array_elements(NEW.plan->'approachNetworks') LOOP
    IF NOT EXISTS(SELECT 1 FROM rockdev.approach_network_releases release
      WHERE release.release_id=network->'binding'->>'releaseId'
        AND release.manifest_sha256=network->'binding'->>'manifestSha256' AND release.manifest=network->'manifest') THEN
      RAISE EXCEPTION 'Map-pack authoring network differs from its immutable registered source';
    END IF;
    IF network->>'role'='CURRENT' THEN
      current_count:=current_count+1;
      IF NOT EXISTS(SELECT 1 FROM rockdev.shared_approach_runtime_state state WHERE state.singleton AND state.enabled
        AND state.network_release_id=network->'binding'->>'releaseId') THEN
        RAISE EXCEPTION 'Map-pack current authoring network is not enabled';
      END IF;
    END IF;
    FOR shard_id IN SELECT value FROM jsonb_array_elements(network->'shardIds') LOOP
      shard_count:=shard_count+1;
      SELECT value INTO descriptor FROM jsonb_array_elements(network->'manifest'->'shards')
        WHERE value->>'shardId'=shard_id#>>'{}';
      IF descriptor IS NULL OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.plan->'files') file
        WHERE file->>'kind'='APPROACH_NETWORK_SHARD' AND file->>'sourceVersion'=network->'binding'->>'releaseId'
          AND file->>'sourceSha256'=descriptor->>'sha256' AND file->>'sourceByteSize'=descriptor->>'byteSize'
          AND file->>'path'='approach-network/'||(descriptor->>'sha256')||'.json') THEN
        RAISE EXCEPTION 'Map-pack geographic authoring shard is not bound to its source';
      END IF;
    END LOOP;
  END LOOP;
  IF current_count<>1 OR shard_count>256 THEN RAISE EXCEPTION 'Map-pack authoring coverage exceeds its bounded release selection'; END IF;
  RETURN NEW;
END $guard$;
CREATE TRIGGER map_pack_authoring_network_binding BEFORE INSERT ON rockdev.national_map_pack_requests
  FOR EACH ROW EXECUTE FUNCTION rockdev.guard_map_pack_authoring_network();
REVOKE ALL ON FUNCTION rockdev.guard_map_pack_authoring_network() FROM PUBLIC;
