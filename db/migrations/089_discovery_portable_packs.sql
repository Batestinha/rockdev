-- Preserve old immutable publication evidence while accepting only current packs.
-- NOT VALID skips historical rows; PostgreSQL still enforces these checks on every new write.
SELECT pg_advisory_xact_lock(hashtextextended('rockdev:national-pack-admission',0));
ALTER TABLE rockdev.national_map_pack_requests DROP CONSTRAINT national_map_pack_requests_check1;
ALTER TABLE rockdev.national_map_pack_requests ADD CONSTRAINT national_map_pack_requests_current_plan CHECK ((
  plan->>'packId'=id::text AND plan->>'schemaVersion'='4'
  AND plan->>'contract'='topomare.rockdev.map-pack-plan.v4'
  AND plan->'request'->>'schemaVersion'='4'
  AND jsonb_typeof(plan->'geographicSearch')='object'
) IS TRUE) NOT VALID;
ALTER TABLE rockdev.national_map_pack_publications DROP CONSTRAINT national_map_pack_publications_check2;
ALTER TABLE rockdev.national_map_pack_publications ADD CONSTRAINT national_map_pack_publications_current_manifest CHECK ((
  manifest->'plan'->>'packId'=pack_id::text AND manifest->>'schemaVersion'='4'
  AND manifest->>'contract'='topomare.rockdev.map-pack.v4'
) IS TRUE) NOT VALID;
ALTER TABLE rockdev.national_map_pack_work DROP CONSTRAINT national_map_pack_work_completed_files_check;
ALTER TABLE rockdev.national_map_pack_work ADD CONSTRAINT national_map_pack_work_completed_files_check CHECK(completed_files BETWEEN 0 AND 58);
ALTER TABLE rockdev.national_map_pack_file_receipts DROP CONSTRAINT national_map_pack_file_receipts_ordinal_check;
ALTER TABLE rockdev.national_map_pack_file_receipts ADD CONSTRAINT national_map_pack_file_receipts_ordinal_check CHECK(ordinal BETWEEN 0 AND 57);

-- The existing work guard permits QUEUED/BUILDING -> FAILED and retains counters.
-- No source, request, receipt or publication is rewritten or removed.
WITH retired AS (
  UPDATE rockdev.national_map_pack_work work SET state='FAILED',failure_code='retired_map_pack_v3'
  FROM rockdev.national_map_pack_requests request
  WHERE request.id=work.pack_id AND request.plan->>'schemaVersion'<>'4'
    AND work.state IN ('QUEUED','BUILDING') RETURNING work.pack_id
)
INSERT INTO rockdev.national_map_pack_events(pack_id,event,detail)
SELECT pack_id,'FAILED','{"reason":"Superseded by map packs with immutable geographic search","retiredByMigration":"089_discovery_portable_packs"}'::jsonb FROM retired;

CREATE OR REPLACE FUNCTION rockdev.guard_national_map_pack_request() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE source rockdev.geographic_search_snapshots; search_file jsonb; search_count integer;
BEGIN
  IF NEW.plan->'request'->>'requestId' IS DISTINCT FROM NEW.request_id::text
    OR rockdev.canonical_json_sha256(NEW.plan->'request') IS DISTINCT FROM NEW.request_sha256 THEN
    RAISE EXCEPTION 'national map request identity differs from its frozen plan';
  END IF;
  SELECT * INTO STRICT source FROM rockdev.geographic_search_snapshots
    WHERE snapshot_id=NEW.plan->'geographicSearch'->>'snapshotId' AND active;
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
REVOKE ALL ON FUNCTION rockdev.guard_national_map_pack_request() FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_map_pack_worker') THEN
    GRANT SELECT ON rockdev.geographic_search_snapshots,rockdev.geographic_search_entries TO rockdev_map_pack_worker;
    GRANT EXECUTE ON FUNCTION rockdev.normalize_search_text(text) TO rockdev_map_pack_worker;
  END IF;
END $$;
