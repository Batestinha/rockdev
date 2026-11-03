-- A place imported from a guidebook or website is already known ground, so it starts at
-- Development advanced and stays there without a photo. Other boulders still follow their photos.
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
 END IF;
END $function$;

CREATE OR REPLACE FUNCTION rockdev.guard_photo_driven_boulder_stage() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE active_count integer;
BEGIN
 IF NEW.place_epoch<>2 OR NEW.tombstoned_at IS NOT NULL OR NEW.archived_at IS NOT NULL THEN RETURN NEW; END IF;
 IF NEW.creation_origin='CATALOG' THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND NEW.standalone_lifecycle IS NOT DISTINCT FROM OLD.standalone_lifecycle THEN RETURN NEW; END IF;
 active_count:=rockdev.active_boulder_photo_count(NEW.id);
 IF (active_count=0 AND NEW.standalone_lifecycle IN ('DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED'))
    OR (active_count>0 AND NEW.standalone_lifecycle IN ('POTENTIAL_UNVISITED','BUSTED')) THEN
   RAISE EXCEPTION 'Boulder stage conflicts with active photos';
 END IF;
 RETURN NEW;
END $$;

UPDATE rockdev.boulders SET standalone_lifecycle='DEVELOPMENT_ADVANCED',aggregate_revision=aggregate_revision+1
WHERE creation_origin='CATALOG' AND place_epoch=2 AND tombstoned_at IS NULL AND archived_at IS NULL
  AND standalone_lifecycle IN ('POTENTIAL_UNVISITED','DEVELOPMENT_STARTED');
