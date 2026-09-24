-- Active problems determine the minimum physical development stage. Keep each
-- automatic decision as evidence, including the migration backfill.
CREATE TABLE rockdev.automatic_stage_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), boulder_id uuid NOT NULL REFERENCES rockdev.boulders(id),
 previous_stage rockdev.place_lifecycle NOT NULL, next_stage rockdev.place_lifecycle NOT NULL,
 active_problem_count integer NOT NULL, cause text NOT NULL, source_id uuid,
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER automatic_stage_events_immutable BEFORE UPDATE OR DELETE ON rockdev.automatic_stage_events
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER automatic_stage_events_no_truncate BEFORE TRUNCATE ON rockdev.automatic_stage_events
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();

CREATE INDEX boulder_active_location_geography ON rockdev.boulders USING gist ((location::geography))
 WHERE place_epoch=2 AND tombstoned_at IS NULL AND archived_at IS NULL AND location IS NOT NULL;
CREATE INDEX automatic_group_footprint_geography ON rockdev.development_place_containers USING gist ((footprint::geography))
 WHERE tombstoned_at IS NULL AND kind IN ('SECTOR','AREA','REGION');
CREATE INDEX active_topo_lines_document ON rockdev.topo_lines(drawing_document_id)
 WHERE state='ACTIVE' AND archived_at IS NULL;

-- Generated groups are built from leaves upward. Migration 060 already permits
-- temporary Area and Sector roots during the reconciliation transaction.
CREATE OR REPLACE FUNCTION rockdev.validate_place_container_hierarchy() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE parent_kind rockdev.place_kind; parent_depth smallint;
BEGIN
 IF NEW.parent_id IS NULL THEN
   IF NEW.depth<>0 THEN RAISE EXCEPTION 'root place depth must be zero'; END IF;
   RETURN NEW;
 END IF;
 SELECT kind,depth INTO parent_kind,parent_depth FROM rockdev.development_place_containers
 WHERE id=NEW.parent_id AND tombstoned_at IS NULL FOR KEY SHARE;
 IF NOT FOUND OR NEW.kind='REGION' OR
   (NEW.kind='AREA' AND parent_kind<>'REGION') OR
   (NEW.kind='SECTOR' AND parent_kind<>'AREA') OR NEW.depth<>parent_depth+1 THEN
   RAISE EXCEPTION 'invalid automatic place parent or depth';
 END IF;
 RETURN NEW;
END $$;

-- Geometry has several implicit equality candidates in PostGIS 3.5. Compare
-- stable binary representations in the retained revision guards.
CREATE OR REPLACE FUNCTION rockdev.protect_place_container_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'v2 places use retained tombstones and cannot be deleted'; END IF;
 IF OLD.id IS DISTINCT FROM NEW.id OR OLD.kind IS DISTINCT FROM NEW.kind
   OR OLD.source_kind IS DISTINCT FROM NEW.source_kind OR OLD.source_project_id IS DISTINCT FROM NEW.source_project_id
   OR OLD.source_feature_id IS DISTINCT FROM NEW.source_feature_id OR OLD.created_by IS DISTINCT FROM NEW.created_by
   OR OLD.created_at IS DISTINCT FROM NEW.created_at THEN RAISE EXCEPTION 'place identity and provenance are immutable'; END IF;
 IF OLD.tombstoned_at IS NOT NULL AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
   RAISE EXCEPTION 'place tombstones are permanent'; END IF;
 IF NEW.aggregate_revision<>OLD.aggregate_revision+1 THEN RAISE EXCEPTION 'place aggregate revision advances exactly once per mutation'; END IF;
 IF NEW.geometry_revision NOT IN (OLD.geometry_revision,OLD.geometry_revision+1) THEN
   RAISE EXCEPTION 'place geometry revision cannot skip or regress'; END IF;
 IF (ST_AsEWKB(NEW.label_point) IS DISTINCT FROM ST_AsEWKB(OLD.label_point)
   OR ST_AsEWKB(NEW.footprint) IS DISTINCT FROM ST_AsEWKB(OLD.footprint)
   OR NEW.footprint_mode IS DISTINCT FROM OLD.footprint_mode OR NEW.parent_id IS DISTINCT FROM OLD.parent_id)
   AND NEW.geometry_revision<>OLD.geometry_revision+1 THEN RAISE EXCEPTION 'place geometry changes require a geometry revision'; END IF;
 NEW.updated_at:=clock_timestamp();RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION rockdev.protect_v2_boulder_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF OLD.place_epoch<>2 THEN RETURN NEW; END IF;
 IF OLD.id IS DISTINCT FROM NEW.id OR OLD.place_epoch IS DISTINCT FROM NEW.place_epoch
   OR OLD.site_id IS DISTINCT FROM NEW.site_id OR OLD.creation_origin IS DISTINCT FROM NEW.creation_origin
   OR OLD.originating_candidate_id IS DISTINCT FROM NEW.originating_candidate_id OR OLD.created_by IS DISTINCT FROM NEW.created_by
   OR OLD.created_at IS DISTINCT FROM NEW.created_at OR OLD.source_project_id IS DISTINCT FROM NEW.source_project_id
   OR OLD.source_feature_id IS DISTINCT FROM NEW.source_feature_id THEN RAISE EXCEPTION 'v2 Boulder identity and provenance are immutable'; END IF;
 IF OLD.tombstoned_at IS NOT NULL AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
   RAISE EXCEPTION 'v2 Boulder tombstones are permanent'; END IF;
 IF NEW.aggregate_revision<>OLD.aggregate_revision+1 THEN RAISE EXCEPTION 'v2 Boulder aggregate revision advances exactly once per mutation'; END IF;
 IF NEW.geometry_revision NOT IN (OLD.geometry_revision,OLD.geometry_revision+1) THEN
   RAISE EXCEPTION 'v2 Boulder geometry revision cannot skip or regress'; END IF;
 IF (ST_AsEWKB(NEW.location) IS DISTINCT FROM ST_AsEWKB(OLD.location)
   OR NEW.position_source IS DISTINCT FROM OLD.position_source OR NEW.parent_place_id IS DISTINCT FROM OLD.parent_place_id)
   AND NEW.geometry_revision<>OLD.geometry_revision+1 THEN RAISE EXCEPTION 'v2 Boulder geometry changes require a geometry revision'; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION rockdev.track_place_human_provenance() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE actor uuid; changed boolean;
BEGIN
 IF TG_OP='INSERT' THEN NEW.last_human_editor_id:=NEW.created_by;NEW.last_human_edit_at:=NEW.created_at;RETURN NEW; END IF;
 actor:=nullif(current_setting('rockdev.human_actor_id',true),'')::uuid;
 IF TG_TABLE_NAME='development_place_containers' THEN
   changed:=NEW.name IS DISTINCT FROM OLD.name OR NEW.parent_id IS DISTINCT FROM OLD.parent_id
     OR ST_AsEWKB(NEW.label_point) IS DISTINCT FROM ST_AsEWKB(OLD.label_point)
     OR ST_AsEWKB(NEW.footprint) IS DISTINCT FROM ST_AsEWKB(OLD.footprint)
     OR NEW.footprint_mode IS DISTINCT FROM OLD.footprint_mode OR NEW.grouping_mode IS DISTINCT FROM OLD.grouping_mode
     OR NEW.tombstoned_at IS DISTINCT FROM OLD.tombstoned_at OR NEW.tombstoned_by IS DISTINCT FROM OLD.tombstoned_by
     OR NEW.tombstone_reason IS DISTINCT FROM OLD.tombstone_reason
     OR (NEW.kind='SEARCH_AREA' AND NEW.lifecycle IS DISTINCT FROM OLD.lifecycle);
 ELSE
   changed:=NEW.name IS DISTINCT FROM OLD.name OR NEW.notes IS DISTINCT FROM OLD.notes
     OR ST_AsEWKB(NEW.location) IS DISTINCT FROM ST_AsEWKB(OLD.location)
     OR NEW.parent_place_id IS DISTINCT FROM OLD.parent_place_id OR NEW.membership_mode IS DISTINCT FROM OLD.membership_mode
     OR NEW.standalone_lifecycle IS DISTINCT FROM OLD.standalone_lifecycle OR NEW.feature_kind IS DISTINCT FROM OLD.feature_kind
     OR NEW.archived_at IS DISTINCT FROM OLD.archived_at OR NEW.archived_by IS DISTINCT FROM OLD.archived_by
     OR NEW.tombstoned_at IS DISTINCT FROM OLD.tombstoned_at OR NEW.tombstoned_by IS DISTINCT FROM OLD.tombstoned_by;
 END IF;
 IF actor IS NOT NULL AND changed THEN NEW.last_human_editor_id:=actor;NEW.last_human_edit_at:=clock_timestamp();END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION rockdev.enqueue_subject_projection_v5(text,uuid,uuid) SET search_path TO pg_catalog, public;

CREATE OR REPLACE FUNCTION rockdev.active_boulder_problem_count(target uuid) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT count(*)::integer FROM rockdev.topo_lines line
 JOIN rockdev.drawing_documents drawing ON drawing.id=line.drawing_document_id
 JOIN rockdev.photo_submissions photo ON photo.id=(SELECT protected.submission_id FROM rockdev.protected_photos protected WHERE protected.id=drawing.photo_id)
 WHERE photo.boulder_id=target AND photo.archived_at IS NULL AND line.state='ACTIVE'
   AND line.archived_at IS NULL AND drawing.state IN ('ACTIVE','PENDING_PROVISION')
   AND drawing.archived_at IS NULL;
$$;

CREATE OR REPLACE FUNCTION rockdev.refresh_boulder_problem_stage(target uuid,cause text,source_id uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE current_stage rockdev.place_lifecycle; next_stage rockdev.place_lifecycle; active_count integer;
 previous_actor text;
BEGIN
 SELECT standalone_lifecycle INTO current_stage FROM rockdev.boulders
 WHERE id=target AND place_epoch=2 AND tombstoned_at IS NULL AND archived_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 active_count:=rockdev.active_boulder_problem_count(target);
 next_stage:=current_stage;
 IF active_count>0 AND current_stage IN ('POTENTIAL_UNVISITED','BUSTED') THEN
   next_stage:='DEVELOPMENT_STARTED';
 ELSIF active_count=0 AND current_stage IN ('DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED') THEN
   next_stage:='POTENTIAL_UNVISITED';
 END IF;
 IF next_stage IS DISTINCT FROM current_stage THEN
   previous_actor:=coalesce(current_setting('rockdev.human_actor_id',true),'');
   PERFORM set_config('rockdev.human_actor_id','',true);
   UPDATE rockdev.boulders SET standalone_lifecycle=next_stage,aggregate_revision=aggregate_revision+1 WHERE id=target;
   PERFORM set_config('rockdev.human_actor_id',previous_actor,true);
   INSERT INTO rockdev.automatic_stage_events(boulder_id,previous_stage,next_stage,active_problem_count,cause,source_id)
   VALUES(target,current_stage,next_stage,active_count,cause,source_id);
 END IF;
END $$;

CREATE OR REPLACE FUNCTION rockdev.refresh_problem_stage_from_line() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target uuid;
BEGIN
 SELECT photo.boulder_id INTO target FROM rockdev.drawing_documents drawing
 JOIN rockdev.protected_photos protected ON protected.id=drawing.photo_id
 JOIN rockdev.photo_submissions photo ON photo.id=protected.submission_id
 WHERE drawing.id=NEW.drawing_document_id;
 IF target IS NOT NULL THEN PERFORM rockdev.refresh_boulder_problem_stage(target,'TOPO_PROBLEM',NEW.id); END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER derive_stage_from_problem AFTER INSERT OR UPDATE OF state,archived_at ON rockdev.topo_lines
 FOR EACH ROW EXECUTE FUNCTION rockdev.refresh_problem_stage_from_line();

CREATE OR REPLACE FUNCTION rockdev.refresh_problem_stage_from_drawing() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target uuid;
BEGIN
 SELECT photo.boulder_id INTO target FROM rockdev.protected_photos protected
 JOIN rockdev.photo_submissions photo ON photo.id=protected.submission_id WHERE protected.id=NEW.photo_id;
 IF target IS NOT NULL THEN PERFORM rockdev.refresh_boulder_problem_stage(target,'TOPO_LIFECYCLE',NEW.id); END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER derive_stage_from_drawing AFTER UPDATE OF state,archived_at ON rockdev.drawing_documents
 FOR EACH ROW EXECUTE FUNCTION rockdev.refresh_problem_stage_from_drawing();
CREATE OR REPLACE FUNCTION rockdev.refresh_problem_stage_from_photo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM rockdev.refresh_boulder_problem_stage(NEW.boulder_id,'PHOTO_LIFECYCLE',NEW.id);
 RETURN NEW;
END $$;
CREATE TRIGGER derive_stage_from_photo AFTER UPDATE OF archived_at ON rockdev.photo_submissions
 FOR EACH ROW EXECUTE FUNCTION rockdev.refresh_problem_stage_from_photo();

CREATE OR REPLACE FUNCTION rockdev.guard_problem_driven_boulder_stage() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE active_count integer;
BEGIN
 IF NEW.place_epoch<>2 OR NEW.tombstoned_at IS NOT NULL OR NEW.archived_at IS NOT NULL THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND NEW.standalone_lifecycle IS NOT DISTINCT FROM OLD.standalone_lifecycle THEN RETURN NEW; END IF;
 active_count:=rockdev.active_boulder_problem_count(NEW.id);
 IF (active_count=0 AND NEW.standalone_lifecycle IN ('DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED'))
    OR (active_count>0 AND NEW.standalone_lifecycle IN ('POTENTIAL_UNVISITED','BUSTED')) THEN
   RAISE EXCEPTION 'Boulder stage conflicts with active problems';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_problem_driven_stage BEFORE INSERT OR UPDATE OF standalone_lifecycle ON rockdev.boulders
 FOR EACH ROW EXECUTE FUNCTION rockdev.guard_problem_driven_boulder_stage();

CREATE OR REPLACE FUNCTION rockdev.guard_generated_group_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.kind='SEARCH_AREA' THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' AND (NEW.grouping_mode<>'AUTOMATIC' OR NEW.source_kind<>'DIRECT'
   OR NEW.footprint_mode<>'AUTOMATIC') THEN
   RAISE EXCEPTION 'manual group creation is retired';
 END IF;
 IF TG_OP='UPDATE' AND NEW.footprint_mode<>'AUTOMATIC' THEN
   RAISE EXCEPTION 'manual group boundary editing is retired';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_generated_group_mutation BEFORE INSERT OR UPDATE OF footprint,footprint_mode
 ON rockdev.development_place_containers FOR EACH ROW EXECUTE FUNCTION rockdev.guard_generated_group_mutation();
CREATE OR REPLACE FUNCTION rockdev.guard_manual_boulder_membership() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.place_epoch=2 AND NEW.parent_place_id IS NOT NULL AND NEW.membership_mode='MANUAL' THEN
   RAISE EXCEPTION 'manual Boulder grouping is retired';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_manual_boulder_membership BEFORE INSERT OR UPDATE OF parent_place_id,membership_mode
 ON rockdev.boulders FOR EACH ROW EXECUTE FUNCTION rockdev.guard_manual_boulder_membership();

-- A Busted Boulder with an existing protected photo may receive its first
-- problem; that problem changes its stage to Early in the same transaction.
CREATE OR REPLACE FUNCTION rockdev.lock_current_media_boulder(target_boulder_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE boulder rockdev.boulders%ROWTYPE; ancestor rockdev.development_place_containers%ROWTYPE;
 next_parent_id uuid; seen uuid[]:=ARRAY[]::uuid[];
BEGIN
 SELECT * INTO boulder FROM rockdev.boulders WHERE id=target_boulder_id FOR UPDATE;
 IF NOT FOUND OR boulder.place_epoch<>2 OR boulder.archived_at IS NOT NULL
   OR boulder.tombstoned_at IS NOT NULL OR boulder.standalone_lifecycle='ARCHIVED' THEN RETURN false; END IF;
 next_parent_id:=boulder.parent_place_id;
 WHILE next_parent_id IS NOT NULL LOOP
   IF cardinality(seen)>=32 OR next_parent_id=ANY(seen) THEN RETURN false; END IF;
   SELECT * INTO ancestor FROM rockdev.development_place_containers WHERE id=next_parent_id FOR SHARE;
   IF NOT FOUND OR ancestor.lifecycle IN ('BUSTED','ARCHIVED') OR ancestor.tombstoned_at IS NOT NULL THEN RETURN false; END IF;
   seen:=array_append(seen,next_parent_id);next_parent_id:=ancestor.parent_id;
 END LOOP;
 RETURN true;
END $$;

SELECT rockdev.refresh_boulder_problem_stage(id,'MIGRATION_BACKFILL') FROM rockdev.boulders
 WHERE place_epoch=2 AND tombstoned_at IS NULL AND archived_at IS NULL;

-- Existing active manual groups are historical evidence. The reconciler will
-- replace their current membership and tombstone empty identities.
ALTER TABLE rockdev.development_place_containers DROP CONSTRAINT IF EXISTS development_place_containers_tombstone_reason_check;
DO $$ DECLARE c record; BEGIN
 FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='rockdev.development_place_containers'::regclass
   AND contype='c' AND pg_get_constraintdef(oid) LIKE '%automatic_sector_retired%' LOOP
   EXECUTE format('ALTER TABLE rockdev.development_place_containers DROP CONSTRAINT %I',c.conname);
 END LOOP;
END $$;
ALTER TABLE rockdev.development_place_containers ADD CONSTRAINT automatic_group_retirement_reason CHECK (
 (tombstoned_at IS NULL AND tombstoned_by IS NULL AND tombstone_reason IS NULL) OR
 (tombstoned_at IS NOT NULL AND tombstoned_by IS NOT NULL AND tombstone_reason IN
  ('user_confirmed_mistake','automatic_sector_retired','automatic_area_retired','automatic_region_retired','manual_group_rebuilt','group_merged')));

CREATE FUNCTION rockdev.place_developed_leaf_count(target uuid) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH RECURSIVE descendants AS (
   SELECT id FROM rockdev.development_place_containers WHERE id=target AND tombstoned_at IS NULL
   UNION SELECT child.id FROM rockdev.development_place_containers child
     JOIN descendants parent ON child.parent_id=parent.id WHERE child.tombstoned_at IS NULL
 ) SELECT count(DISTINCT b.id)::integer FROM rockdev.boulders b JOIN descendants d ON d.id=b.parent_place_id
 WHERE b.place_epoch=2 AND b.tombstoned_at IS NULL AND b.archived_at IS NULL
   AND b.standalone_lifecycle IN ('DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED');
$$;

CREATE OR REPLACE FUNCTION rockdev.derive_place_group_stage() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.kind='SEARCH_AREA' THEN
   IF NEW.parent_id IS NOT NULL OR NEW.lifecycle NOT IN ('POTENTIAL_UNVISITED','BUSTED') THEN
     RAISE EXCEPTION 'search areas are root search locations with Potential or Busted stage';
   END IF;
 ELSE
   SELECT eligible,advanced INTO NEW.eligible_leaf_count,NEW.advanced_leaf_count FROM rockdev.place_leaf_counts(NEW.id);
   NEW.lifecycle := CASE WHEN rockdev.place_developed_leaf_count(NEW.id)=0 THEN 'POTENTIAL_UNVISITED'::rockdev.place_lifecycle
     WHEN NEW.advanced_leaf_count * 2 > NEW.eligible_leaf_count THEN 'DEVELOPMENT_ADVANCED'::rockdev.place_lifecycle
     ELSE 'DEVELOPMENT_STARTED'::rockdev.place_lifecycle END;
 END IF;
 IF NEW.parent_id IS NOT NULL AND EXISTS(SELECT 1 FROM rockdev.development_place_containers WHERE id=NEW.parent_id AND kind='SEARCH_AREA') THEN
   RAISE EXCEPTION 'search areas cannot contain places';
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION rockdev.refresh_group_stages() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE roots uuid[]; target record; next_stage rockdev.place_lifecycle;
BEGIN
 IF TG_TABLE_NAME='boulders' THEN
   roots:=ARRAY[NEW.parent_place_id,CASE WHEN TG_OP='UPDATE' THEN OLD.parent_place_id END];
 ELSE
   roots:=ARRAY[NEW.parent_id,CASE WHEN TG_OP='UPDATE' THEN OLD.parent_id END];
 END IF;
 FOR target IN WITH RECURSIVE ancestors AS (
   SELECT id,parent_id,depth FROM rockdev.development_place_containers WHERE id=ANY(roots)
   UNION SELECT p.id,p.parent_id,p.depth FROM rockdev.development_place_containers p
     JOIN ancestors a ON p.id=a.parent_id
 ) SELECT a.id,c.eligible,c.advanced,rockdev.place_developed_leaf_count(a.id) developed
   FROM ancestors a CROSS JOIN LATERAL rockdev.place_leaf_counts(a.id) c ORDER BY a.depth DESC
 LOOP
   next_stage:=CASE WHEN target.developed=0 THEN 'POTENTIAL_UNVISITED'::rockdev.place_lifecycle
     WHEN target.advanced*2>target.eligible THEN 'DEVELOPMENT_ADVANCED'::rockdev.place_lifecycle
     ELSE 'DEVELOPMENT_STARTED'::rockdev.place_lifecycle END;
   UPDATE rockdev.development_place_containers SET eligible_leaf_count=target.eligible,
     advanced_leaf_count=target.advanced,aggregate_revision=aggregate_revision+1
   WHERE id=target.id AND (eligible_leaf_count,advanced_leaf_count,lifecycle)
     IS DISTINCT FROM (target.eligible,target.advanced,next_stage);
 END LOOP;
 RETURN NEW;
END $$;
UPDATE rockdev.development_place_containers SET aggregate_revision=aggregate_revision+1
 WHERE kind IN ('SECTOR','AREA','REGION') AND tombstoned_at IS NULL;

DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
   GRANT SELECT,INSERT ON rockdev.automatic_stage_events TO rockdev_api;
   GRANT EXECUTE ON FUNCTION rockdev.active_boulder_problem_count(uuid),rockdev.refresh_boulder_problem_stage(uuid,text,uuid),
     rockdev.place_developed_leaf_count(uuid) TO rockdev_api,rockdev_mergin_worker;
 END IF;
END $$;
