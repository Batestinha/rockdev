-- Permit only the new entry-free publication contract in addition to retained
-- v4/v5 evidence. Existing snapshots and submission receipts remain unchanged.
ALTER TABLE rockdev.place_catalog_submissions_v2
  DROP CONSTRAINT place_catalog_submission_endpoint_version,
  ADD CONSTRAINT place_catalog_submission_endpoint_version
    CHECK(rockdb_endpoint_version IN('v1','v2','v3','v4','v5','v6'));

CREATE OR REPLACE FUNCTION rockdev.require_current_catalog_proposal()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE payload jsonb; envelope jsonb; snapshot_actor uuid; version text;
BEGIN
  IF TG_TABLE_NAME='place_promotion_snapshots_v2' THEN
    payload:=NEW.canonical_payload; snapshot_actor:=NEW.actor_user_id;
  ELSE
    SELECT canonical_payload,actor_user_id INTO payload,snapshot_actor
      FROM rockdev.place_promotion_snapshots_v2 WHERE id=NEW.snapshot_id;
  END IF;
  envelope:=payload->'envelope'; version:=envelope->>'schemaVersion';
  IF version IS NULL OR version NOT IN('4','5','6')
    OR payload->>'schemaVersion' IS DISTINCT FROM version
    OR payload->>'contract' IS DISTINCT FROM 'topomare.rockdev.place-promotion.v'||version
    OR envelope->>'contract' IS DISTINCT FROM 'topomare.rockdb.catalog-proposal.v'||version
    OR envelope->>'sourceSystem' IS DISTINCT FROM 'ROCKDEV'
    OR envelope->>'submittedByUserId' IS DISTINCT FROM snapshot_actor::text
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(envelope->'changes') change
      WHERE change->>'entityKind'='TOPO' AND change->>'origin' IS DISTINCT FROM 'ROCKDEV_DRAWPILE') THEN
    RAISE EXCEPTION 'new Rockdev seals require an exact current Catalog v4, v5 or v6 contract';
  END IF;
  IF TG_TABLE_NAME='place_catalog_submissions_v2' THEN
    IF NEW.rockdb_endpoint_version IS DISTINCT FROM 'v'||version OR NEW.submitted_by IS DISTINCT FROM snapshot_actor THEN
      RAISE EXCEPTION 'Catalog submissions require the sealed endpoint version and original reviewer';
    END IF;
  END IF;
  IF version IN('5','6') AND (payload->>'scope' IS NULL OR payload->>'scope' NOT IN('ALL','APPROACHES')) THEN
    RAISE EXCEPTION 'shared approach publication requires an explicit scope';
  END IF;
  IF version IN('5','6') AND payload->>'scope'='APPROACHES' AND
    (jsonb_array_length(payload->'media'->'photos')<>0 OR jsonb_array_length(payload->'media'->'exports')<>0
     OR EXISTS(SELECT 1 FROM jsonb_array_elements(envelope->'changes') change
       WHERE change->>'entityKind' NOT IN('PLACE','ACCESS_FEATURE'))) THEN
    RAISE EXCEPTION 'approach-only proposals cannot include unrelated climbing media';
  END IF;
  IF version='6' AND EXISTS(SELECT 1 FROM jsonb_array_elements(envelope->'changes') change
    WHERE change->>'entityKind'='ACCESS_FEATURE' AND change->>'featureKind'='SECTOR_MARKER') THEN
    RAISE EXCEPTION 'Catalog v6 publication cannot create active named Sector entries';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.require_current_catalog_proposal() FROM PUBLIC;
