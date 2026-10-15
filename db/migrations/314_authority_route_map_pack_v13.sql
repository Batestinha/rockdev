-- Authority-route map-pack v13 preserves previous presentation and authoring contracts. Historical requests,
-- publications and file receipts stay immutable and readable.
SELECT pg_advisory_xact_lock(hashtextextended('rockdev:national-pack-admission',0));
SELECT pg_advisory_xact_lock(hashtextextended('rockdev:map-pack-store',0));

ALTER TABLE rockdev.national_map_pack_requests DROP CONSTRAINT national_map_pack_requests_current_plan;
ALTER TABLE rockdev.national_map_pack_requests ADD CONSTRAINT national_map_pack_requests_current_plan CHECK ((
  plan->>'packId'=id::text AND plan->>'schemaVersion' IN ('5','6','7','8','9','10','11','12','13')
  AND plan->>'contract'='topomare.rockdev.map-pack-plan.v'||(plan->>'schemaVersion')
  AND plan->'request'->>'schemaVersion'=plan->>'schemaVersion'
  AND plan->'mapLayers'->>'contract'='topomare.rockdev.map-layers.v1'
  AND plan->'scanCoverage'->>'contract'='topomare.rockdev.discovery-coverage.v7'
  AND jsonb_typeof(plan->'geographicSearch')='object'
  AND (plan->>'schemaVersion'='5' OR jsonb_typeof(plan->'geology')='object')
  AND (plan->>'schemaVersion' NOT IN ('8','9','10','11','12','13') OR (
    NOT (plan->'request' ? 'includeRouting') AND NOT (plan->'catalog' ? 'trailRoutingGraph')
    AND NOT jsonb_path_exists(plan->'files', '$[*] ? (@.kind == "ROUTING")')
  ))
  AND (plan->>'schemaVersion' NOT IN ('9','10','11','12','13') OR (
    (jsonb_typeof(plan->'approachNetworks')='array' OR
      plan->>'schemaVersion' IN ('11','12','13') AND NOT (plan ? 'approachNetworks') AND plan->'request'->'savedSectorIds'='[]'::jsonb)
    AND plan->'savedSectorContext'->>'workspaceContract'=CASE plan->>'schemaVersion'
      WHEN '9' THEN 'topomare.rockdev.offline.v13' ELSE 'topomare.rockdev.offline.v14' END
    AND plan->'savedSectorContext'->'sectorIds'=plan->'request'->'savedSectorIds'
  ))
  AND (plan->>'schemaVersion' NOT IN ('11','12','13') OR (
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
  manifest->'plan'->>'packId'=pack_id::text AND manifest->>'schemaVersion' IN ('5','6','7','8','9','10','11','12','13')
  AND manifest->>'contract'='topomare.rockdev.map-pack.v'||(manifest->>'schemaVersion')
) IS TRUE) NOT VALID;

CREATE OR REPLACE FUNCTION rockdev.guard_map_pack_authoring_network() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $guard$
DECLARE network jsonb; shard_id jsonb; descriptor jsonb; current_count integer=0; shard_count integer=0;
BEGIN
  IF NEW.plan->>'schemaVersion' NOT IN ('9','10','11','12','13') THEN RETURN NEW; END IF;
  IF NEW.plan->>'schemaVersion' IN ('11','12','13') AND NOT (NEW.plan ? 'approachNetworks') AND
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

CREATE OR REPLACE FUNCTION rockdev.guard_map_pack_imagery() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $guard$
DECLARE publication jsonb; count_provenance integer; count_mosaics integer;
BEGIN
  IF NEW.plan->>'schemaVersion' NOT IN ('11','12','13') THEN RETURN NEW; END IF;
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
-- The trigger installed by migration 274 continues to call this function.

ALTER TABLE rockdev.national_map_pack_requests DROP CONSTRAINT national_map_pack_navigation_binding;
ALTER TABLE rockdev.national_map_pack_requests ADD CONSTRAINT national_map_pack_navigation_binding CHECK ((
  CASE WHEN plan->>'schemaVersion' IN ('12','13') THEN
    plan->'catalog'->>'schemaVersion'=CASE WHEN plan->>'schemaVersion'='13' THEN '6' ELSE '5' END AND
    CASE WHEN plan->'request' ? 'navigationDatasetId' THEN
      plan->'navigationDataset'->>'datasetId'=plan->'request'->>'navigationDatasetId'
      AND plan->'navigationDataset'=jsonb_path_query_first(plan->'catalog'->'navigationDatasets',
        '$[*] ? (@.datasetId == $id)',jsonb_build_object('id',plan->'request'->>'navigationDatasetId'))
      AND jsonb_array_length(jsonb_path_query_array(plan->'files','$[*] ? (@.kind == "NAVIGATION_BUNDLE")'))=1
      AND jsonb_path_exists(plan->'files',
        '$[*] ? (@.kind == "NAVIGATION_BUNDLE" && @.path == "navigation/data.nav" && @.sourceSha256 == $sha && @.sourceByteSize == $bytes && @.sourceVersion == $id)',
        jsonb_build_object('sha',plan->'navigationDataset'->'bundle'->>'sha256',
          'bytes',plan->'navigationDataset'->'bundle'->'byteSize','id',plan->'navigationDataset'->>'datasetId'))
    ELSE NOT (plan ? 'navigationDataset') AND NOT jsonb_path_exists(plan->'files','$[*] ? (@.kind == "NAVIGATION_BUNDLE")') END
  ELSE NOT (plan ? 'navigationDataset') AND NOT (plan->'request' ? 'navigationDatasetId')
    AND NOT jsonb_path_exists(plan->'files','$[*] ? (@.kind == "NAVIGATION_BUNDLE")') END
) IS TRUE) NOT VALID;

ALTER TABLE rockdev.national_map_pack_requests ADD CONSTRAINT national_map_pack_authority_version CHECK((
  plan->>'schemaVersion'='13' OR (NOT jsonb_path_exists(plan->'catalog'->'sources','$[*] ? (@.role == "AUTHORITY_ROUTES")')
    AND NOT jsonb_path_exists(plan->'files','$[*] ? (@.kind == "AUTHORITY_ROUTE_EVIDENCE")'))
) IS TRUE) NOT VALID;
CREATE FUNCTION rockdev.guard_map_pack_authority_routes() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $guard$
DECLARE source jsonb; evidence jsonb; n integer=0;
BEGIN
  IF NEW.plan->>'schemaVersion'<>'13' THEN RETURN NEW; END IF;
  FOR source IN SELECT value FROM jsonb_array_elements(NEW.plan->'catalog'->'sources') s WHERE s->>'role'='AUTHORITY_ROUTES'
    AND EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.plan->'files') f WHERE f->>'kind'='PMTILES' AND f->>'sourceId'=s->>'sourceId') LOOP
    n:=n+1;evidence:=source->'authorityRouteSnapshot'->'evidence';
    IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.plan->'files') f WHERE f->>'kind'='AUTHORITY_ROUTE_EVIDENCE'
      AND f->>'sourceId'=(source->>'sourceId')||':evidence' AND f->>'sourceVersion'=source->>'sourceVersion'
      AND f->>'sourceSha256'=evidence->>'sha256' AND f->>'sourceByteSize'=evidence->>'byteSize'
      AND f->>'path'='authority-routes/'||(evidence->>'sha256')||'.zip') THEN
      RAISE EXCEPTION 'Authority-route evidence differs from its frozen source';
    END IF;
  END LOOP;
  IF n<>(SELECT count(*) FROM jsonb_array_elements(NEW.plan->'files') f WHERE f->>'kind'='AUTHORITY_ROUTE_EVIDENCE') THEN
    RAISE EXCEPTION 'Unbound authority-route evidence';
  END IF;
  RETURN NEW;
END $guard$;
REVOKE ALL ON FUNCTION rockdev.guard_map_pack_authority_routes() FROM PUBLIC;
CREATE TRIGGER map_pack_authority_routes BEFORE INSERT ON rockdev.national_map_pack_requests
FOR EACH ROW EXECUTE FUNCTION rockdev.guard_map_pack_authority_routes();
