-- Automatic publication was decided only on entering a development stage with a photo. Imported
-- boulders now enter before they have one, so without this they would never publish.
CREATE OR REPLACE FUNCTION rockdev.refresh_boulder_photo_stage(target uuid, cause text, source_id uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE current_stage rockdev.place_lifecycle; next_stage rockdev.place_lifecycle;
 active_count integer; previous_actor text;
BEGIN
 SELECT standalone_lifecycle INTO current_stage FROM rockdev.boulders
 WHERE id=target AND place_epoch=2 AND tombstoned_at IS NULL AND archived_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 active_count:=rockdev.active_boulder_photo_count(target);
 next_stage:=current_stage;
 IF active_count>0 AND current_stage IN ('POTENTIAL_UNVISITED','BUSTED') THEN next_stage:='DEVELOPMENT_STARTED';
 ELSIF active_count=0 AND current_stage IN ('DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED')
   AND NOT EXISTS(SELECT 1 FROM rockdev.boulders WHERE id=target AND creation_origin='CATALOG') THEN next_stage:='POTENTIAL_UNVISITED'; END IF;
 IF next_stage IS DISTINCT FROM current_stage THEN
   previous_actor:=coalesce(current_setting('rockdev.human_actor_id',true),'');
   PERFORM set_config('rockdev.human_actor_id','',true);
   UPDATE rockdev.boulders SET standalone_lifecycle=next_stage,aggregate_revision=aggregate_revision+1 WHERE id=target;
   PERFORM set_config('rockdev.human_actor_id',previous_actor,true);
   INSERT INTO rockdev.automatic_stage_events(boulder_id,previous_stage,next_stage,active_problem_count,active_photo_count,cause,source_id)
   VALUES(target,current_stage,next_stage,rockdev.active_boulder_problem_count(target),active_count,cause,source_id);
 ELSIF active_count>0 AND current_stage IN ('DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED')
   AND NOT EXISTS(SELECT 1 FROM rockdev.automatic_publication_decisions WHERE boulder_id=target) THEN
   -- An imported boulder reaches its stage before any photo, so its first photo is what makes it eligible.
   INSERT INTO rockdev.automatic_publication_decisions(boulder_id,aggregate_revision,lifecycle,active_photo_count)
   SELECT target,aggregate_revision,standalone_lifecycle,active_count FROM rockdev.boulders WHERE id=target;
   previous_actor:=coalesce(current_setting('rockdev.human_actor_id',true),'');
   PERFORM set_config('rockdev.human_actor_id','',true);
   UPDATE rockdev.boulders SET aggregate_revision=aggregate_revision+1 WHERE id=target;
   PERFORM set_config('rockdev.human_actor_id',previous_actor,true);
 END IF;
END $function$;

DO $$ DECLARE target uuid; BEGIN
  FOR target IN SELECT b.id FROM rockdev.boulders b
    WHERE b.creation_origin='CATALOG' AND b.place_epoch=2 AND b.tombstoned_at IS NULL AND b.archived_at IS NULL
      AND b.standalone_lifecycle IN ('DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED')
      AND rockdev.active_boulder_photo_count(b.id)>0
      AND NOT EXISTS(SELECT 1 FROM rockdev.automatic_publication_decisions d WHERE d.boulder_id=b.id)
  LOOP
    PERFORM rockdev.refresh_boulder_photo_stage(target,'imported_boulder_first_photo');
  END LOOP;
END $$;
