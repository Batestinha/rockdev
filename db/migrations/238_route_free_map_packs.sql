-- V8 removes graph files. Historical packs and receipts remain immutable.
SELECT pg_advisory_xact_lock(hashtextextended('rockdev:national-pack-admission',0));
SELECT pg_advisory_xact_lock(hashtextextended('rockdev:map-pack-store',0));
ALTER TABLE rockdev.national_map_pack_requests DROP CONSTRAINT national_map_pack_requests_current_plan;
ALTER TABLE rockdev.national_map_pack_requests ADD CONSTRAINT national_map_pack_requests_current_plan CHECK ((
  plan->>'packId'=id::text AND plan->>'schemaVersion' IN ('5','6','7','8')
  AND plan->>'contract'='topomare.rockdev.map-pack-plan.v'||(plan->>'schemaVersion')
  AND plan->'request'->>'schemaVersion'=plan->>'schemaVersion'
  AND plan->'mapLayers'->>'contract'='topomare.rockdev.map-layers.v1'
  AND plan->'scanCoverage'->>'contract'='topomare.rockdev.discovery-coverage.v7'
  AND jsonb_typeof(plan->'geographicSearch')='object'
  AND (plan->>'schemaVersion'='5' OR jsonb_typeof(plan->'geology')='object')
  AND (plan->>'schemaVersion'<>'8' OR (
    NOT (plan->'request' ? 'includeRouting') AND NOT (plan->'catalog' ? 'trailRoutingGraph')
    AND NOT jsonb_path_exists(plan->'files', '$[*] ? (@.kind == "ROUTING")')
  ))
) IS TRUE) NOT VALID;
ALTER TABLE rockdev.national_map_pack_publications DROP CONSTRAINT national_map_pack_publications_current_manifest;
ALTER TABLE rockdev.national_map_pack_publications ADD CONSTRAINT national_map_pack_publications_current_manifest CHECK ((
  manifest->'plan'->>'packId'=pack_id::text AND manifest->>'schemaVersion' IN ('5','6','7','8')
  AND manifest->>'contract'='topomare.rockdev.map-pack.v'||(manifest->>'schemaVersion')
) IS TRUE) NOT VALID;
ALTER TABLE rockdev.national_map_pack_work DROP CONSTRAINT national_map_pack_work_completed_files_check;
ALTER TABLE rockdev.national_map_pack_work ADD CONSTRAINT national_map_pack_work_completed_files_check CHECK(completed_files BETWEEN 0 AND 384);
ALTER TABLE rockdev.national_map_pack_file_receipts DROP CONSTRAINT national_map_pack_file_receipts_ordinal_check;
ALTER TABLE rockdev.national_map_pack_file_receipts ADD CONSTRAINT national_map_pack_file_receipts_ordinal_check CHECK(ordinal BETWEEN 0 AND 383);
CREATE TABLE rockdev.national_map_pack_replans (
  old_pack_id uuid PRIMARY KEY REFERENCES rockdev.national_map_pack_requests(id) ON DELETE RESTRICT,
  new_pack_id uuid UNIQUE NOT NULL REFERENCES rockdev.national_map_pack_requests(id) ON DELETE RESTRICT,
  old_plan_sha256 text NOT NULL CHECK(old_plan_sha256 ~ '^[a-f0-9]{64}$'),
  new_plan_sha256 text NOT NULL CHECK(new_plan_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(old_pack_id<>new_pack_id)
);
CREATE TRIGGER retain_national_map_pack_replans BEFORE UPDATE OR DELETE ON rockdev.national_map_pack_replans
FOR EACH ROW EXECUTE FUNCTION rockdev.retain_national_map_pack_evidence();
CREATE TRIGGER retain_national_map_pack_replans_truncate BEFORE TRUNCATE ON rockdev.national_map_pack_replans
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.retain_national_map_pack_evidence();
-- A verified v7 plan remains a valid frozen source when its search snapshot is
-- no longer active. Only a byte-for-byte matching v8 selection may reuse it.
CREATE OR REPLACE FUNCTION rockdev.guard_national_map_pack_request() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE source rockdev.geographic_search_snapshots; search_file jsonb; search_count integer;
BEGIN
  IF NEW.plan->'request'->>'requestId' IS DISTINCT FROM NEW.request_id::text
    OR rockdev.canonical_json_sha256(NEW.plan->'request') IS DISTINCT FROM NEW.request_sha256 THEN
    RAISE EXCEPTION 'national map request identity differs from its frozen plan';
  END IF;
  SELECT * INTO STRICT source FROM rockdev.geographic_search_snapshots
    WHERE snapshot_id=NEW.plan->'geographicSearch'->>'snapshotId'
      AND (active OR (NEW.plan->>'schemaVersion'='8' AND EXISTS (
        SELECT 1 FROM rockdev.national_map_pack_requests predecessor
        WHERE predecessor.actor_user_id=NEW.actor_user_id AND predecessor.plan->>'schemaVersion'='7'
          AND predecessor.plan->'geographicSearch'=NEW.plan->'geographicSearch'
          AND predecessor.plan->'mapLayers'=NEW.plan->'mapLayers'
          AND predecessor.plan->'scanCoverage'=NEW.plan->'scanCoverage'
          AND predecessor.plan->'geology' IS NOT DISTINCT FROM NEW.plan->'geology'
          AND (((predecessor.plan->'request') - 'includeRouting') - 'schemaVersion' - 'requestId' - 'catalogVersion')
            = (((NEW.plan->'request') - 'schemaVersion') - 'requestId' - 'catalogVersion')
      )));
  SELECT count(*)::integer INTO search_count FROM jsonb_array_elements(NEW.plan->'files') item WHERE item->>'kind'='GEOGRAPHIC_SEARCH';
  SELECT item INTO search_file FROM jsonb_array_elements(NEW.plan->'files') item WHERE item->>'kind'='GEOGRAPHIC_SEARCH' LIMIT 1;
  IF source.coverage->>'state' IS DISTINCT FROM 'READY' OR source.license<>'ODbL-1.0' OR search_count<>1
    OR NEW.plan->'geographicSearch'->>'sourceSha256' IS DISTINCT FROM source.source_sha256
    OR NEW.plan->'geographicSearch'->>'sourceUrl' IS DISTINCT FROM source.source_url
    OR NEW.plan->'geographicSearch'->>'license' IS DISTINCT FROM source.license
    OR NEW.plan->'geographicSearch'->>'attribution' IS DISTINCT FROM source.attribution
    OR NEW.plan->'geographicSearch'->'territories' IS DISTINCT FROM source.coverage->'territories'
    OR (NEW.plan->'geographicSearch'->>'snapshotAt')::timestamptz IS DISTINCT FROM source.snapshot_at
    OR search_file->>'sourceVersion' IS DISTINCT FROM source.snapshot_id
    OR search_file->>'sourceSha256' IS DISTINCT FROM source.source_sha256
    OR search_file->>'path' IS DISTINCT FROM 'search/places.json' THEN
    RAISE EXCEPTION 'national map geographic search differs from its verified source snapshot';
  END IF;
  RETURN NEW;
END $$;
ALTER TABLE rockdev.national_map_pack_events DROP CONSTRAINT national_map_pack_events_event_check;
ALTER TABLE rockdev.national_map_pack_events ADD CONSTRAINT national_map_pack_events_event_check CHECK (event IN (
  'QUEUED','BUILDING','FILE_READY','READY','RETRY','FAILED','EXPIRED',
  'FILE_REMOVAL_AUTHORIZED','FILE_REMOVED','DELIVERY_READY','REPLANNED'
));
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_map_pack_worker') THEN
    GRANT SELECT ON rockdev.national_map_pack_replans TO rockdev_map_pack_worker;
    GRANT INSERT ON rockdev.national_map_pack_replans,rockdev.national_map_pack_requests,rockdev.national_map_pack_work TO rockdev_map_pack_worker;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT ON rockdev.national_map_pack_replans TO rockdev_api;
  END IF;
END $$;
