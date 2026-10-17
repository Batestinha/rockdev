-- Automatic RockDev labels are local identifiers, never OSM name evidence.
CREATE TABLE rockdev.automatic_path_name_counters(
 kind text NOT NULL CHECK(kind IN('TRAIL','APPROACH','PARKING')),scope_key text NOT NULL,
 next_ordinal bigint NOT NULL CHECK(next_ordinal>0),PRIMARY KEY(kind,scope_key));
CREATE TABLE rockdev.automatic_path_names(
 kind text NOT NULL CHECK(kind IN('TRAIL','APPROACH','PARKING')),record_id uuid NOT NULL,
 scope_key text NOT NULL,prefix text NOT NULL,ordinal bigint NOT NULL CHECK(ordinal>0),generated_name text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(kind,record_id),UNIQUE(kind,scope_key,ordinal));
CREATE TRIGGER automatic_path_names_immutable BEFORE UPDATE OR DELETE ON rockdev.automatic_path_names
 FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER automatic_path_names_no_truncate BEFORE TRUNCATE ON rockdev.automatic_path_names
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE FUNCTION rockdev.automatic_path_name(requested_kind text,requested_id uuid,sector_ids uuid[],point public.geometry)
 RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog,public,rockdev AS $$
DECLARE answer text; scope text; prefix text; number bigint; locality record; sector record;
BEGIN
 IF requested_kind NOT IN('TRAIL','APPROACH','PARKING') THEN RAISE EXCEPTION 'Invalid automatic name kind'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:auto-name:'||requested_kind||':'||requested_id::text,0));
 SELECT generated_name INTO answer FROM rockdev.automatic_path_names WHERE kind=requested_kind AND record_id=requested_id;
 IF answer IS NOT NULL THEN RETURN answer; END IF;
 IF requested_kind='TRAIL' THEN
  SELECT e.feature_id,e.name INTO locality FROM rockdev.geographic_search_entries e
   JOIN rockdev.geographic_search_snapshots s ON s.snapshot_id=e.snapshot_id AND s.active
   WHERE e.category IN('city','town','village','hamlet') AND public.ST_DWithin(e.location,point,.7)
    AND public.ST_DWithin(e.location::public.geography,point::public.geography,50000)
   ORDER BY e.location <-> point,e.feature_id LIMIT 1;
  scope:=CASE WHEN locality.feature_id IS NOT NULL THEN 'locality:'||locality.feature_id ELSE 'locality:unknown' END;
  prefix:=coalesce(locality.name,'Unknown locality');
 ELSE
  SELECT c.id,c.name INTO sector FROM rockdev.development_place_containers c WHERE c.id=ANY(sector_ids)
   AND c.kind='SECTOR' AND c.tombstoned_at IS NULL ORDER BY array_position(sector_ids,c.id),c.id LIMIT 1;
  scope:=CASE WHEN sector.id IS NOT NULL THEN 'sector:'||sector.id::text ELSE 'sector:unassigned' END;
  prefix:=coalesce(sector.name,'Unassigned sector');
 END IF;
 INSERT INTO rockdev.automatic_path_name_counters(kind,scope_key,next_ordinal) VALUES(requested_kind,scope,2)
  ON CONFLICT(kind,scope_key) DO UPDATE SET next_ordinal=rockdev.automatic_path_name_counters.next_ordinal+1
  RETURNING next_ordinal-1 INTO number;
 answer:=left(btrim(prefix),100)||' '||lower(requested_kind)||' '||number::text;
 INSERT INTO rockdev.automatic_path_names(kind,record_id,scope_key,prefix,ordinal,generated_name)
  VALUES(requested_kind,requested_id,scope,prefix,number,answer);
 RETURN answer;
END $$;
-- Allocate presentation labels for existing unnamed current records without
-- rewriting their immutable revisions or exact mutation receipts.
SELECT rockdev.automatic_path_name('TRAIL',id,'{}',public.ST_LineInterpolatePoint(geometry,.5))
 FROM rockdev.authored_trails WHERE retired_at IS NULL AND nullif(btrim(payload->>'name'),'') IS NULL ORDER BY id;
SELECT rockdev.automatic_path_name('APPROACH',id,ARRAY(SELECT (o->>'sectorId')::uuid FROM jsonb_array_elements(payload->'owners') o
 WHERE o->>'retiredAt' IS NULL ORDER BY o->>'sectorId'),NULL)
 FROM rockdev.shared_approaches WHERE access_schema_version=3 AND retired_at IS NULL AND nullif(btrim(payload->>'name'),'') IS NULL ORDER BY id;
REVOKE ALL ON rockdev.automatic_path_names,rockdev.automatic_path_name_counters FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.automatic_path_name(text,uuid,uuid[],public.geometry) FROM PUBLIC;
GRANT SELECT,INSERT ON rockdev.automatic_path_names TO rockdev_api;
GRANT SELECT,INSERT,UPDATE ON rockdev.automatic_path_name_counters TO rockdev_api;
GRANT EXECUTE ON FUNCTION rockdev.automatic_path_name(text,uuid,uuid[],public.geometry) TO rockdev_api;
