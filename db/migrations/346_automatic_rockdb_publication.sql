-- Keep former curator approvals as history. Automatic eligibility has its own
-- immutable evidence and never impersonates a curator or rewrites an approval.
ALTER TABLE rockdev.catalog_projection_state ADD COLUMN publication_policy text NOT NULL DEFAULT 'EXPLICIT_APPROVAL'
 CHECK(publication_policy IN('EXPLICIT_APPROVAL','STAGE_AUTOMATIC'));
CREATE TABLE rockdev.automatic_publication_decisions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 boulder_id uuid NOT NULL REFERENCES rockdev.boulders(id),
 aggregate_revision bigint NOT NULL CHECK(aggregate_revision>0),
 lifecycle rockdev.place_lifecycle NOT NULL CHECK(lifecycle IN('DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED')),
 active_photo_count integer NOT NULL CHECK(active_photo_count>0),
 policy text NOT NULL DEFAULT 'PHOTO_STAGE_V1' CHECK(policy='PHOTO_STAGE_V1'),
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX automatic_publication_boulder ON rockdev.automatic_publication_decisions(boulder_id,occurred_at DESC,id);
CREATE TRIGGER automatic_publication_immutable BEFORE UPDATE OR DELETE ON rockdev.automatic_publication_decisions
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER automatic_publication_no_truncate BEFORE TRUNCATE ON rockdev.automatic_publication_decisions
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE FUNCTION rockdev.record_automatic_publication_eligibility() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE photos integer;
BEGIN
 IF NEW.place_epoch<>2 OR NEW.tombstoned_at IS NOT NULL OR NEW.archived_at IS NOT NULL
   OR NEW.standalone_lifecycle NOT IN('DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED') THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND OLD.place_epoch=2 AND OLD.tombstoned_at IS NULL AND OLD.archived_at IS NULL
   AND OLD.standalone_lifecycle IN('DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED') THEN RETURN NEW; END IF;
 photos:=rockdev.active_boulder_photo_count(NEW.id);
 IF photos>0 THEN INSERT INTO rockdev.automatic_publication_decisions(boulder_id,aggregate_revision,lifecycle,active_photo_count)
   VALUES(NEW.id,NEW.aggregate_revision,NEW.standalone_lifecycle,photos); END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER record_automatic_publication AFTER INSERT OR UPDATE OF standalone_lifecycle,tombstoned_at,archived_at,place_epoch ON rockdev.boulders
 FOR EACH ROW EXECUTE FUNCTION rockdev.record_automatic_publication_eligibility();
INSERT INTO rockdev.automatic_publication_decisions(boulder_id,aggregate_revision,lifecycle,active_photo_count)
 SELECT id,aggregate_revision,standalone_lifecycle,rockdev.active_boulder_photo_count(id) FROM rockdev.boulders
 WHERE place_epoch=2 AND tombstoned_at IS NULL AND archived_at IS NULL
   AND standalone_lifecycle IN('DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED') AND rockdev.active_boulder_photo_count(id)>0 ORDER BY id;
GRANT SELECT ON rockdev.automatic_publication_decisions TO rockdev_api;
UPDATE rockdev.catalog_projection_state SET publication_policy='STAGE_AUTOMATIC',generation=generation+1 WHERE singleton;
