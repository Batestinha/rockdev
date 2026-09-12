-- Retain immutable V1 receipts and snapshots. New seals and submissions must
-- bind the jointly versioned Catalog V2 envelope; no historical row is rewritten.
ALTER TABLE rockdev.place_catalog_submissions_v2
  DROP CONSTRAINT place_catalog_submissions_v2_rockdb_endpoint_version_check,
  ADD CONSTRAINT place_catalog_submission_endpoint_version
    CHECK (rockdb_endpoint_version IN ('v1', 'v2'));

CREATE FUNCTION rockdev.require_current_catalog_proposal()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE envelope jsonb; snapshot_actor uuid;
BEGIN
  IF TG_TABLE_NAME = 'place_promotion_snapshots_v2' THEN
    envelope := NEW.canonical_payload->'envelope';
    snapshot_actor := NEW.actor_user_id;
  ELSE
    SELECT canonical_payload->'envelope', actor_user_id INTO envelope, snapshot_actor
    FROM rockdev.place_promotion_snapshots_v2 WHERE id = NEW.snapshot_id;
    IF NEW.rockdb_endpoint_version IS DISTINCT FROM 'v2'
       OR NEW.submitted_by IS DISTINCT FROM snapshot_actor THEN
      RAISE EXCEPTION 'new Catalog submissions require the V2 endpoint and the snapshot reviewer';
    END IF;
  END IF;
  IF envelope->'schemaVersion' IS DISTINCT FROM '2'::jsonb
     OR envelope->>'contract' IS DISTINCT FROM 'topomare.rockdb.catalog-proposal.v2'
     OR envelope->>'sourceSystem' IS DISTINCT FROM 'ROCKDEV'
     OR envelope->>'submittedByUserId' IS DISTINCT FROM snapshot_actor::text
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(envelope->'changes') change
       WHERE change->>'entityKind' = 'TOPO' AND change->>'origin' IS DISTINCT FROM 'ROCKDEV_DRAWPILE') THEN
    RAISE EXCEPTION 'new Rockdev seals and submissions require the current Catalog proposal contract';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION rockdev.require_current_catalog_proposal() FROM PUBLIC;

CREATE TRIGGER rockdev_place_seal_catalog_contract BEFORE INSERT ON rockdev.place_promotion_snapshots_v2
FOR EACH ROW EXECUTE FUNCTION rockdev.require_current_catalog_proposal();
CREATE TRIGGER rockdev_place_submission_catalog_contract BEFORE INSERT ON rockdev.place_catalog_submissions_v2
FOR EACH ROW EXECUTE FUNCTION rockdev.require_current_catalog_proposal();
