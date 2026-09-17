-- Current map bundles freeze the raster catalog and coverage independently of live progress.
-- Retain all older immutable requests, publications and source evidence.
SELECT pg_advisory_xact_lock(hashtextextended('rockdev:national-pack-admission',0));
SELECT pg_advisory_xact_lock(hashtextextended('rockdev:map-pack-store',0));
ALTER TABLE rockdev.national_map_pack_requests DROP CONSTRAINT national_map_pack_requests_current_plan;
ALTER TABLE rockdev.national_map_pack_requests ADD CONSTRAINT national_map_pack_requests_current_plan CHECK ((
  plan->>'packId'=id::text AND plan->>'schemaVersion'='5'
  AND plan->>'contract'='topomare.rockdev.map-pack-plan.v5'
  AND plan->'request'->>'schemaVersion'='5'
  AND plan->'mapLayers'->>'contract'='topomare.rockdev.map-layers.v1'
  AND plan->'scanCoverage'->>'contract'='topomare.rockdev.discovery-coverage.v7'
  AND jsonb_typeof(plan->'geographicSearch')='object'
) IS TRUE) NOT VALID;
ALTER TABLE rockdev.national_map_pack_publications DROP CONSTRAINT national_map_pack_publications_current_manifest;
ALTER TABLE rockdev.national_map_pack_publications ADD CONSTRAINT national_map_pack_publications_current_manifest CHECK ((
  manifest->'plan'->>'packId'=pack_id::text AND manifest->>'schemaVersion'='5'
  AND manifest->>'contract'='topomare.rockdev.map-pack.v5'
) IS TRUE) NOT VALID;
WITH retired AS (
  UPDATE rockdev.national_map_pack_work w SET state='FAILED',failure_code='retired_map_pack_v4'
  FROM rockdev.national_map_pack_requests r WHERE r.id=w.pack_id AND r.plan->>'schemaVersion'<>'5'
    AND w.state IN ('QUEUED','BUILDING') RETURNING w.pack_id
) INSERT INTO rockdev.national_map_pack_events(pack_id,event,detail)
SELECT pack_id,'FAILED','{"reason":"Map packs now freeze raster layers and scan coverage","retiredByMigration":"119_workflow_map_pack_v5"}'::jsonb FROM retired;
CREATE INDEX place_promotion_container_history ON rockdev.place_promotion_snapshots_v2(selected_container_place_id,sealed_at DESC);
CREATE INDEX place_promotion_boulder_history ON rockdev.place_promotion_snapshots_v2(selected_boulder_id,sealed_at DESC);
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_map_pack_worker') THEN
    GRANT SELECT ON rockdev.discovery_map_publications,rockdev.discovery_sources TO rockdev_map_pack_worker;
  END IF;
END $$;
