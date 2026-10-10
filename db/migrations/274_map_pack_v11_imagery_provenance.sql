-- Display-only map presentation and source provenance. Historical requests,
-- publications and file receipts stay immutable and readable.
SELECT pg_advisory_xact_lock(hashtextextended('rockdev:national-pack-admission',0));
SELECT pg_advisory_xact_lock(hashtextextended('rockdev:map-pack-store',0));

ALTER TABLE rockdev.national_map_pack_requests DROP CONSTRAINT national_map_pack_requests_current_plan;
ALTER TABLE rockdev.national_map_pack_requests ADD CONSTRAINT national_map_pack_requests_current_plan CHECK ((
  plan->>'packId'=id::text AND plan->>'schemaVersion' IN ('5','6','7','8','9','10','11')
  AND plan->>'contract'='topomare.rockdev.map-pack-plan.v'||(plan->>'schemaVersion')
  AND plan->'request'->>'schemaVersion'=plan->>'schemaVersion'
  AND plan->'mapLayers'->>'contract'='topomare.rockdev.map-layers.v1'
  AND plan->'scanCoverage'->>'contract'='topomare.rockdev.discovery-coverage.v7'
  AND jsonb_typeof(plan->'geographicSearch')='object'
  AND (plan->>'schemaVersion'='5' OR jsonb_typeof(plan->'geology')='object')
  AND (plan->>'schemaVersion' NOT IN ('8','9','10','11') OR (
    NOT (plan->'request' ? 'includeRouting') AND NOT (plan->'catalog' ? 'trailRoutingGraph')
    AND NOT jsonb_path_exists(plan->'files', '$[*] ? (@.kind == "ROUTING")')
  ))
  AND (plan->>'schemaVersion' NOT IN ('9','10','11') OR (
    (jsonb_typeof(plan->'approachNetworks')='array' OR
      plan->>'schemaVersion'='11' AND NOT (plan ? 'approachNetworks') AND plan->'request'->'savedSectorIds'='[]'::jsonb)
    AND plan->'savedSectorContext'->>'workspaceContract'=CASE plan->>'schemaVersion'
      WHEN '9' THEN 'topomare.rockdev.offline.v13' ELSE 'topomare.rockdev.offline.v14' END
    AND plan->'savedSectorContext'->'sectorIds'=plan->'request'->'savedSectorIds'
  ))
  AND (plan->>'schemaVersion'<>'11' OR (
    plan->'request'->'presentation'->>'basemap' IN ('TOPOGRAPHIC','PLAIN')
    AND plan->'request'->'presentation'->>'imageryPolicy'='resolution-first-v1'
    AND plan->'imagery'->>'policy'='resolution-first-v1'
    AND plan->'imagery'->>'localPublicationRevision'=plan->'request'->'presentation'->>'localPublicationRevision'
    AND plan->'imagery'->>'localPublicationRevision'=plan->'request'->>'mapRevision'
    AND plan->'imagery'->>'localPublicationRevision'=plan->'mapLayers'->>'revision'
    AND jsonb_typeof(plan->'imagery'->'publications')='array'
    AND jsonb_array_length(plan->'imagery'->'publications')<=500
  ))
) IS TRUE) NOT VALID;

ALTER TABLE rockdev.national_map_pack_publications DROP CONSTRAINT national_map_pack_publications_current_manifest;
ALTER TABLE rockdev.national_map_pack_publications ADD CONSTRAINT national_map_pack_publications_current_manifest CHECK ((
  manifest->'plan'->>'packId'=pack_id::text AND manifest->>'schemaVersion' IN ('5','6','7','8','9','10','11')
  AND manifest->>'contract'='topomare.rockdev.map-pack.v'||(manifest->>'schemaVersion')
) IS TRUE) NOT VALID;

CREATE OR REPLACE FUNCTION rockdev.guard_map_pack_authoring_network() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $guard$
DECLARE network jsonb; shard_id jsonb; descriptor jsonb; current_count integer=0; shard_count integer=0;
BEGIN
  IF NEW.plan->>'schemaVersion' NOT IN ('9','10','11') THEN RETURN NEW; END IF;
  IF NEW.plan->>'schemaVersion'='11' AND NOT (NEW.plan ? 'approachNetworks') AND
    NEW.plan->'request'->'savedSectorIds'='[]'::jsonb THEN RETURN NEW; END IF;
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
  IF current_count<>1 OR shard_count>256 THEN
    RAISE EXCEPTION 'Map-pack authoring coverage exceeds its bounded release selection';
  END IF;
  RETURN NEW;
END $guard$;
REVOKE ALL ON FUNCTION rockdev.guard_map_pack_authoring_network() FROM PUBLIC;

CREATE FUNCTION rockdev.guard_map_pack_imagery() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $guard$
DECLARE publication jsonb; count_provenance integer; count_mosaics integer;
BEGIN
  IF NEW.plan->>'schemaVersion'<>'11' THEN RETURN NEW; END IF;
  SELECT count(*) INTO count_provenance FROM jsonb_array_elements(NEW.plan->'files') file WHERE file->>'kind'='IMAGERY_PROVENANCE';
  SELECT count(*) INTO count_mosaics FROM jsonb_array_elements(NEW.plan->'files') file WHERE file->>'kind'='ORTHOPHOTO_MOSAIC';
  IF count_provenance<>count_mosaics OR count_mosaics>1 THEN RAISE EXCEPTION 'Resolved imagery requires one provenance file'; END IF;
  FOR publication IN SELECT value FROM jsonb_array_elements(NEW.plan->'imagery'->'publications') LOOP
    IF NOT EXISTS(SELECT 1 FROM rockdev.discovery_map_publications p JOIN rockdev.discovery_sources s ON s.manifest_sha256=p.source_sha256
      WHERE p.revision=(publication->>'revision')::bigint AND p.revision<=(NEW.plan->'imagery'->>'localPublicationRevision')::bigint
        AND p.modality='VISUAL' AND p.receipt->>'status'='COMPLETED' AND p.receipt=publication->'receipt'
        AND p.source_sha256=publication->'source'->>'sourceSha256'
        AND p.native_resolution=(publication->'source'->>'nativeResolutionMetres')::double precision
        AND s.manifest->>'sourceId'=publication->'source'->>'sourceId'
        AND s.manifest->>'sourceVersion'=publication->'source'->>'sourceVersion'
        AND s.manifest->>'license'=publication->'source'->>'license'
        AND s.manifest->>'attribution'=publication->'source'->>'attribution'
        AND s.manifest->>'acquiredAt' IS NOT DISTINCT FROM publication->'source'->>'acquiredAt'
        AND s.manifest->>'verticalDatum' IS NOT DISTINCT FROM publication->'source'->>'verticalDatum'
        AND replace(upper(trim(s.manifest->>'license')),' ','-') IN ('CC-BY-4.0','CC0-1.0')
        AND publication->'offlineAllowed'='true'::jsonb AND publication->'redistributionAllowed'='true'::jsonb) THEN
      RAISE EXCEPTION 'Offline imagery differs from its retained RGB source or redistribution rights';
    END IF;
  END LOOP;
  RETURN NEW;
END $guard$;
REVOKE ALL ON FUNCTION rockdev.guard_map_pack_imagery() FROM PUBLIC;
CREATE TRIGGER national_map_pack_imagery_binding BEFORE INSERT ON rockdev.national_map_pack_requests
  FOR EACH ROW EXECUTE FUNCTION rockdev.guard_map_pack_imagery();
