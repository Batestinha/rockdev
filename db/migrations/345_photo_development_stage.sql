-- A usable, active photograph is the admission criterion for Early development.
-- Keep previous problem-based decisions immutable and record the new evidence.
ALTER TABLE rockdev.automatic_stage_events ADD COLUMN active_photo_count integer CHECK(active_photo_count>=0);

CREATE FUNCTION rockdev.active_boulder_photo_count(target uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT count(*)::integer FROM rockdev.photo_submissions s
 JOIN rockdev.protected_photos p ON p.submission_id=s.id
 JOIN rockdev.media_blobs b ON b.id=p.blob_id
 WHERE s.boulder_id=target AND s.archived_at IS NULL AND p.deleted_at IS NULL
   AND p.publication_state='ACTIVE' AND b.purged_at IS NULL;
$$;
REVOKE ALL ON FUNCTION rockdev.active_boulder_photo_count(uuid) FROM PUBLIC;

CREATE FUNCTION rockdev.refresh_boulder_photo_stage(target uuid,cause text,source_id uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE current_stage rockdev.place_lifecycle; next_stage rockdev.place_lifecycle;
 active_count integer; previous_actor text;
BEGIN
 SELECT standalone_lifecycle INTO current_stage FROM rockdev.boulders
 WHERE id=target AND place_epoch=2 AND tombstoned_at IS NULL AND archived_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 active_count:=rockdev.active_boulder_photo_count(target);
 next_stage:=current_stage;
 IF active_count>0 AND current_stage IN ('POTENTIAL_UNVISITED','BUSTED') THEN next_stage:='DEVELOPMENT_STARTED';
 ELSIF active_count=0 AND current_stage IN ('DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED') THEN next_stage:='POTENTIAL_UNVISITED'; END IF;
 IF next_stage IS DISTINCT FROM current_stage THEN
   previous_actor:=coalesce(current_setting('rockdev.human_actor_id',true),'');
   PERFORM set_config('rockdev.human_actor_id','',true);
   UPDATE rockdev.boulders SET standalone_lifecycle=next_stage,aggregate_revision=aggregate_revision+1 WHERE id=target;
   PERFORM set_config('rockdev.human_actor_id',previous_actor,true);
   INSERT INTO rockdev.automatic_stage_events(boulder_id,previous_stage,next_stage,active_problem_count,active_photo_count,cause,source_id)
   VALUES(target,current_stage,next_stage,rockdev.active_boulder_problem_count(target),active_count,cause,source_id);
 END IF;
END $$;
REVOKE ALL ON FUNCTION rockdev.refresh_boulder_photo_stage(uuid,text,uuid) FROM PUBLIC;

-- Compatibility for retained operator and intake commands; problem changes no
-- longer perform redundant stage recomputation on every stroke/archive.
CREATE OR REPLACE FUNCTION rockdev.refresh_boulder_problem_stage(target uuid,cause text,source_id uuid DEFAULT NULL) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT rockdev.refresh_boulder_photo_stage(target,cause,source_id);
$$;
DROP TRIGGER derive_stage_from_problem ON rockdev.topo_lines;
DROP TRIGGER derive_stage_from_drawing ON rockdev.drawing_documents;
DROP TRIGGER undrawn_problem_stage ON rockdev.undrawn_problems;
DROP TRIGGER derive_stage_from_photo ON rockdev.photo_submissions;
DROP TRIGGER guard_problem_driven_stage ON rockdev.boulders;

CREATE FUNCTION rockdev.guard_photo_driven_boulder_stage() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE active_count integer;
BEGIN
 IF NEW.place_epoch<>2 OR NEW.tombstoned_at IS NOT NULL OR NEW.archived_at IS NOT NULL THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND NEW.standalone_lifecycle IS NOT DISTINCT FROM OLD.standalone_lifecycle THEN RETURN NEW; END IF;
 active_count:=rockdev.active_boulder_photo_count(NEW.id);
 IF (active_count=0 AND NEW.standalone_lifecycle IN ('DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED'))
    OR (active_count>0 AND NEW.standalone_lifecycle IN ('POTENTIAL_UNVISITED','BUSTED')) THEN
   RAISE EXCEPTION 'Boulder stage conflicts with active photos';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_photo_driven_stage BEFORE INSERT OR UPDATE OF standalone_lifecycle ON rockdev.boulders
 FOR EACH ROW EXECUTE FUNCTION rockdev.guard_photo_driven_boulder_stage();

CREATE FUNCTION rockdev.refresh_photo_stage_from_submission() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.boulder_id IS DISTINCT FROM NEW.boulder_id THEN
   PERFORM rockdev.refresh_boulder_photo_stage(OLD.boulder_id,'PHOTO_MOVED',NEW.id); END IF;
 PERFORM rockdev.refresh_boulder_photo_stage(NEW.boulder_id,'PHOTO_LIFECYCLE',NEW.id);
 RETURN NEW;
END $$;
CREATE TRIGGER derive_stage_from_photo AFTER UPDATE OF archived_at,boulder_id ON rockdev.photo_submissions
 FOR EACH ROW EXECUTE FUNCTION rockdev.refresh_photo_stage_from_submission();
CREATE FUNCTION rockdev.refresh_photo_stage_from_protected_photo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target uuid;
BEGIN
 FOR target IN SELECT boulder_id FROM rockdev.photo_submissions WHERE id=NEW.submission_id
   OR (TG_OP='UPDATE' AND id=OLD.submission_id) LOOP
   PERFORM rockdev.refresh_boulder_photo_stage(target,'PHOTO_READY',NEW.id);
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER derive_stage_from_ready_photo AFTER INSERT OR UPDATE OF submission_id,deleted_at,publication_state,blob_id ON rockdev.protected_photos
 FOR EACH ROW EXECUTE FUNCTION rockdev.refresh_photo_stage_from_protected_photo();
CREATE FUNCTION rockdev.refresh_photo_stage_from_retained_blob() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target uuid;
BEGIN
 IF NEW.purged_at IS DISTINCT FROM OLD.purged_at THEN
   FOR target IN SELECT DISTINCT s.boulder_id FROM rockdev.protected_photos p JOIN rockdev.photo_submissions s ON s.id=p.submission_id WHERE p.blob_id=NEW.id LOOP
     PERFORM rockdev.refresh_boulder_photo_stage(target,'PHOTO_RETENTION',NEW.id);
   END LOOP;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER derive_stage_from_photo_retention AFTER UPDATE OF purged_at ON rockdev.media_blobs
 FOR EACH ROW EXECUTE FUNCTION rockdev.refresh_photo_stage_from_retained_blob();

CREATE FUNCTION rockdev.refresh_photo_stage_after_boulder_restore() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.archived_at IS NULL AND NEW.tombstoned_at IS NULL
   AND (OLD.archived_at IS NOT NULL OR OLD.tombstoned_at IS NOT NULL) THEN
   PERFORM rockdev.refresh_boulder_photo_stage(NEW.id,'BOULDER_RESTORED',NEW.id);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER derive_photo_stage_after_restore AFTER UPDATE OF archived_at,tombstoned_at ON rockdev.boulders
 FOR EACH ROW EXECUTE FUNCTION rockdev.refresh_photo_stage_after_boulder_restore();

DO $$ DECLARE role_name text; BEGIN
 FOR role_name IN SELECT grantee FROM information_schema.role_table_grants WHERE table_schema='rockdev' AND table_name='boulders' AND privilege_type='SELECT' LOOP
   IF role_name<>'PUBLIC' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION rockdev.active_boulder_photo_count(uuid),rockdev.refresh_boulder_photo_stage(uuid,text,uuid) TO %I',role_name); END IF;
 END LOOP;
END $$;
SELECT rockdev.refresh_boulder_photo_stage(id,'PHOTO_STAGE_BACKFILL') FROM rockdev.boulders
 WHERE place_epoch=2 AND tombstoned_at IS NULL AND archived_at IS NULL ORDER BY id;
