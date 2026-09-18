-- Physical identity and human lifecycle belong to the leaf, independent of grouping.
ALTER TABLE rockdev.boulders ADD COLUMN feature_kind text NOT NULL DEFAULT 'BOULDER'
 CHECK (feature_kind IN ('BOULDER','LOW_CLIFF'));
ALTER TABLE rockdev.boulders ADD COLUMN membership_mode text NOT NULL DEFAULT 'AUTOMATIC'
 CHECK (membership_mode IN ('AUTOMATIC','MANUAL'));
UPDATE rockdev.boulders SET membership_mode='MANUAL' WHERE parent_place_id IS NOT NULL;
ALTER TABLE rockdev.development_place_containers ADD COLUMN grouping_mode text NOT NULL DEFAULT 'MANUAL'
 CHECK (grouping_mode IN ('AUTOMATIC','MANUAL'));
ALTER TABLE rockdev.development_place_containers ADD COLUMN eligible_leaf_count integer NOT NULL DEFAULT 0,
 ADD COLUMN advanced_leaf_count integer NOT NULL DEFAULT 0,
 ADD CHECK(eligible_leaf_count>=advanced_leaf_count AND advanced_leaf_count>=0);

ALTER TABLE rockdev.discovery_observations DROP CONSTRAINT discovery_observations_method_check,
 ADD CHECK(method IN ('FIELD','IMAGERY','TERRAIN','REVIEW','PLACE_STAGE')),
 ADD CHECK(method<>'PLACE_STAGE' OR (presence IN ('PRESENT','ABSENT') AND observation->>'kind' IN ('BOULDER','LOW_CLIFF')
   AND observation->>'method'='PLACE_STAGE' AND observation ? 'placeId' AND observation ? 'lifecycle'));
ALTER TABLE rockdev.discovery_place_reviews DROP CONSTRAINT discovery_place_reviews_place_kind_check,
 ADD CHECK(place_kind IN ('REGION','BOULDER','SEARCH_AREA'));
CREATE OR REPLACE FUNCTION rockdev.validate_discovery_place_review() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM rockdev.discovery_candidates WHERE id=NEW.candidate_id AND object_id=NEW.object_id) THEN
   RAISE EXCEPTION 'discovery candidate does not belong to the reviewed object';
 END IF;
 IF NEW.place_kind='BOULDER' THEN
   IF NOT EXISTS(SELECT 1 FROM rockdev.boulders WHERE id=NEW.place_id AND place_epoch=2 AND tombstoned_at IS NULL) THEN
     RAISE EXCEPTION 'reviewed physical place is unavailable';
   END IF;
 ELSE
   IF NOT EXISTS(SELECT 1 FROM rockdev.development_place_containers WHERE id=NEW.place_id AND kind::text=NEW.place_kind AND tombstoned_at IS NULL) THEN
     RAISE EXCEPTION 'reviewed search area is unavailable';
   END IF;
 END IF;
 RETURN NEW;
END $$;

-- Unique physical descendants vote once. Busted leaves do not vote, and a tie is Early.
CREATE FUNCTION rockdev.place_leaf_counts(target uuid) RETURNS TABLE(eligible integer, advanced integer)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 WITH RECURSIVE descendants AS (
  SELECT id FROM rockdev.development_place_containers WHERE id=target AND tombstoned_at IS NULL
  UNION SELECT p.id FROM rockdev.development_place_containers p JOIN descendants d ON p.parent_id=d.id WHERE p.tombstoned_at IS NULL
 ) SELECT count(DISTINCT b.id)::int,
   count(DISTINCT b.id) FILTER (WHERE b.standalone_lifecycle='DEVELOPMENT_ADVANCED')::int
 FROM rockdev.boulders b JOIN descendants d ON d.id=b.parent_place_id
 WHERE b.place_epoch=2 AND b.tombstoned_at IS NULL AND b.archived_at IS NULL AND b.standalone_lifecycle<>'BUSTED';
$$;
CREATE FUNCTION rockdev.derive_place_group_stage() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.kind='SEARCH_AREA' THEN
   IF NEW.parent_id IS NOT NULL OR NEW.lifecycle NOT IN ('POTENTIAL_UNVISITED','BUSTED') THEN
     RAISE EXCEPTION 'search areas are root search locations with Potential or Busted stage';
   END IF;
 ELSE
   SELECT eligible,advanced INTO NEW.eligible_leaf_count,NEW.advanced_leaf_count FROM rockdev.place_leaf_counts(NEW.id);
   NEW.lifecycle := CASE WHEN NEW.advanced_leaf_count * 2 > NEW.eligible_leaf_count
     THEN 'DEVELOPMENT_ADVANCED'::rockdev.place_lifecycle ELSE 'DEVELOPMENT_STARTED'::rockdev.place_lifecycle END;
 END IF;
 IF NEW.parent_id IS NOT NULL AND EXISTS(SELECT 1 FROM rockdev.development_place_containers WHERE id=NEW.parent_id AND kind='SEARCH_AREA') THEN
   RAISE EXCEPTION 'search areas cannot contain places';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER derive_group_stage BEFORE INSERT OR UPDATE ON rockdev.development_place_containers
 FOR EACH ROW EXECUTE FUNCTION rockdev.derive_place_group_stage();

CREATE FUNCTION rockdev.refresh_group_stages() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE roots uuid[]; target record;
BEGIN
 IF TG_TABLE_NAME='boulders' THEN
   roots:=ARRAY[NEW.parent_place_id,CASE WHEN TG_OP='UPDATE' THEN OLD.parent_place_id END];
 ELSE
   roots:=ARRAY[NEW.parent_id,CASE WHEN TG_OP='UPDATE' THEN OLD.parent_id END];
 END IF;
 FOR target IN WITH RECURSIVE ancestors AS (
   SELECT id,parent_id,depth FROM rockdev.development_place_containers WHERE id=ANY(roots)
   UNION SELECT p.id,p.parent_id,p.depth FROM rockdev.development_place_containers p JOIN ancestors a ON p.id=a.parent_id
 ) SELECT a.id,c.eligible,c.advanced FROM ancestors a CROSS JOIN LATERAL rockdev.place_leaf_counts(a.id) c ORDER BY a.depth DESC
 LOOP
   UPDATE rockdev.development_place_containers SET eligible_leaf_count=target.eligible,advanced_leaf_count=target.advanced,
     aggregate_revision=aggregate_revision+1
   WHERE id=target.id AND (eligible_leaf_count,advanced_leaf_count) IS DISTINCT FROM (target.eligible,target.advanced);
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER refresh_boulder_group_stages AFTER INSERT OR UPDATE OF standalone_lifecycle,parent_place_id,tombstoned_at,archived_at ON rockdev.boulders
 FOR EACH ROW EXECUTE FUNCTION rockdev.refresh_group_stages();
CREATE TRIGGER refresh_container_group_stages AFTER INSERT OR UPDATE OF parent_id,tombstoned_at ON rockdev.development_place_containers
 FOR EACH ROW EXECUTE FUNCTION rockdev.refresh_group_stages();
UPDATE rockdev.development_place_containers SET aggregate_revision=aggregate_revision+1 WHERE tombstoned_at IS NULL;

-- The grouping log is immutable even when a generated Sector is retired.
CREATE TABLE rockdev.place_grouping_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), mutation_id uuid NOT NULL, actor_user_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('AUTOMATIC','MANUAL')), detail jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER grouping_event_immutable BEFORE UPDATE OR DELETE ON rockdev.place_grouping_events
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER grouping_event_no_truncate BEFORE TRUNCATE ON rockdev.place_grouping_events
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
GRANT SELECT,INSERT ON rockdev.place_grouping_events TO rockdev_api,rockdev_mergin_worker;
GRANT EXECUTE ON FUNCTION rockdev.place_leaf_counts(uuid) TO rockdev_api,rockdev_mergin_worker;
-- Keep the existing retention policy; automatic empty sectors have a distinct tombstone reason.
DO $$ DECLARE c record; BEGIN
 FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='rockdev.development_place_containers'::regclass
  AND contype='c' AND pg_get_constraintdef(oid) LIKE '%user_confirmed_mistake%' LOOP
  EXECUTE format('ALTER TABLE rockdev.development_place_containers DROP CONSTRAINT %I',c.conname);
 END LOOP;
END $$;
ALTER TABLE rockdev.development_place_containers ADD CHECK(
 (tombstoned_at IS NULL AND tombstoned_by IS NULL AND tombstone_reason IS NULL) OR
 (tombstoned_at IS NOT NULL AND tombstoned_by IS NOT NULL AND tombstone_reason IN ('user_confirmed_mistake','automatic_sector_retired')));

CREATE OR REPLACE FUNCTION rockdev.lock_current_media_boulder(target_boulder_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  boulder rockdev.boulders%ROWTYPE;
  ancestor rockdev.development_place_containers%ROWTYPE;
  next_parent_id uuid;
  seen uuid[] := ARRAY[]::uuid[];
BEGIN
  SELECT * INTO boulder FROM rockdev.boulders
  WHERE id = target_boulder_id FOR UPDATE;
  IF NOT FOUND OR boulder.place_epoch <> 2
     OR boulder.archived_at IS NOT NULL OR boulder.tombstoned_at IS NOT NULL
     OR boulder.standalone_lifecycle IN ('BUSTED','ARCHIVED') THEN
    RETURN false;
  END IF;
  next_parent_id := boulder.parent_place_id;
  WHILE next_parent_id IS NOT NULL LOOP
    IF cardinality(seen) >= 32 OR next_parent_id = ANY(seen) THEN RETURN false; END IF;
    SELECT * INTO ancestor FROM rockdev.development_place_containers
    WHERE id = next_parent_id FOR SHARE;
    IF NOT FOUND OR ancestor.lifecycle IN ('BUSTED','ARCHIVED')
       OR ancestor.tombstoned_at IS NOT NULL THEN RETURN false; END IF;
    seen := array_append(seen,next_parent_id);
    next_parent_id := ancestor.parent_id;
  END LOOP;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION rockdev.lock_current_media_boulder(uuid) FROM PUBLIC;



CREATE TABLE rockdev.physical_place_stage_decisions (
 id uuid PRIMARY KEY, place_id uuid NOT NULL REFERENCES rockdev.boulders(id), mutation_id uuid NOT NULL,
 actor_user_id uuid NOT NULL, lifecycle rockdev.place_lifecycle NOT NULL,
 presence text NOT NULL CHECK(presence IN ('PRESENT','ABSENT')), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(place_id,mutation_id), CHECK((lifecycle='BUSTED')=(presence='ABSENT'))
);
CREATE TRIGGER physical_stage_decision_immutable BEFORE UPDATE OR DELETE ON rockdev.physical_place_stage_decisions
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER physical_stage_decision_no_truncate BEFORE TRUNCATE ON rockdev.physical_place_stage_decisions
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
GRANT SELECT,INSERT ON rockdev.physical_place_stage_decisions TO rockdev_api,rockdev_mergin_worker;
