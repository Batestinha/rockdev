-- A place imported from a source is known ground, so it is at Development advanced even when
-- none of its boulders have been placed yet. Other groups still follow what is inside them.
CREATE OR REPLACE FUNCTION rockdev.derive_place_group_stage() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'pg_catalog' AS $function$
BEGIN
 IF NEW.kind='SEARCH_AREA' THEN
   IF NEW.parent_id IS NOT NULL OR NEW.lifecycle NOT IN ('POTENTIAL_UNVISITED','BUSTED') THEN
     RAISE EXCEPTION 'search areas are root search locations with Potential or Busted stage';
   END IF;
 ELSE
   SELECT eligible,advanced INTO NEW.eligible_leaf_count,NEW.advanced_leaf_count FROM rockdev.place_leaf_counts(NEW.id);
   NEW.lifecycle := CASE WHEN NEW.source_kind='CATALOG' AND NEW.catalog_archived_at IS NULL THEN 'DEVELOPMENT_ADVANCED'::rockdev.place_lifecycle
     WHEN rockdev.place_developed_leaf_count(NEW.id)=0 THEN 'POTENTIAL_UNVISITED'::rockdev.place_lifecycle
     WHEN NEW.advanced_leaf_count * 2 > NEW.eligible_leaf_count THEN 'DEVELOPMENT_ADVANCED'::rockdev.place_lifecycle
     ELSE 'DEVELOPMENT_STARTED'::rockdev.place_lifecycle END;
 END IF;
 IF NEW.parent_id IS NOT NULL AND EXISTS(SELECT 1 FROM rockdev.development_place_containers WHERE id=NEW.parent_id AND kind='SEARCH_AREA') THEN
   RAISE EXCEPTION 'search areas cannot contain places';
 END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION rockdev.refresh_group_stages() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'pg_catalog' AS $function$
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
 ) SELECT a.id,c.eligible,c.advanced,rockdev.place_developed_leaf_count(a.id) developed,
     (place.source_kind='CATALOG' AND place.catalog_archived_at IS NULL) imported
   FROM ancestors a JOIN rockdev.development_place_containers place ON place.id=a.id
   CROSS JOIN LATERAL rockdev.place_leaf_counts(a.id) c ORDER BY a.depth DESC
 LOOP
   next_stage:=CASE WHEN target.imported THEN 'DEVELOPMENT_ADVANCED'::rockdev.place_lifecycle
     WHEN target.developed=0 THEN 'POTENTIAL_UNVISITED'::rockdev.place_lifecycle
     WHEN target.advanced*2>target.eligible THEN 'DEVELOPMENT_ADVANCED'::rockdev.place_lifecycle
     ELSE 'DEVELOPMENT_STARTED'::rockdev.place_lifecycle END;
   UPDATE rockdev.development_place_containers SET eligible_leaf_count=target.eligible,
     advanced_leaf_count=target.advanced,aggregate_revision=aggregate_revision+1
   WHERE id=target.id AND (eligible_leaf_count,advanced_leaf_count,lifecycle)
     IS DISTINCT FROM (target.eligible,target.advanced,next_stage);
 END LOOP;
 RETURN NEW;
END $function$;

UPDATE rockdev.development_place_containers SET aggregate_revision=aggregate_revision+1
WHERE source_kind='CATALOG' AND catalog_archived_at IS NULL AND tombstoned_at IS NULL AND lifecycle<>'DEVELOPMENT_ADVANCED';
