-- Retained scanner observations and signed snapshots keep their original bytes.
-- The current vocabulary has one boulder category; identity never changes.
CREATE FUNCTION rockdev.current_physical_kind(value text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog AS $$
 SELECT CASE value WHEN 'LOW_CLIFF' THEN 'BOULDER' ELSE value END
$$;
GRANT EXECUTE ON FUNCTION rockdev.current_physical_kind(text) TO rockdev_api,rockdev_operator;
DO $$ DECLARE definition text; changed text; retired_gate text; BEGIN
 definition:=pg_get_functiondef('rockdev.discovery_candidate_base_read(uuid[])'::regprocedure);
 retired_gate:=$old$ OR (
    c.pipeline='LIDAR_SCANNER' AND coalesce(o.observation->>'kind',c.kind)='LOW_CLIFF' AND NOT coalesce(
      c.kind='LOW_CLIFF' AND c.engine IN ('GEOMETRY','POINT_CLOUD_V1')
      AND (fields.metrics->>'heightMetres')::double precision BETWEEN 2 AND 10
      AND (fields.metrics->>'faceSlopeDegrees')::double precision >=45,false)
  )$old$;
 changed:=replace(definition,retired_gate,'');
 IF changed=definition THEN RAISE EXCEPTION 'Expected retired scanner gate is absent'; END IF;
 changed:=replace(changed,$old$coalesce(o.observation->>'kind',c.kind)$old$,
  $new$rockdev.current_physical_kind(coalesce(o.observation->>'kind',c.kind))$new$);
 changed:=replace(changed,$old$c.kind<>'BOULDER'$old$,$new$rockdev.current_physical_kind(c.kind)<>'BOULDER'$new$);
 EXECUTE changed;
END $$;

-- Historical field records are fenced owner history; normalize their current
-- read projection without editing the original observation or its hash.
DO $$ DECLARE definition text; changed text; BEGIN
 definition:=pg_get_functiondef('rockdev.discovery_area_found_boulders(public.geometry,timestamptz)'::regprocedure);
 changed:=replace(definition,$old$b.feature_kind='BOULDER'$old$,$new$rockdev.current_physical_kind(b.feature_kind)='BOULDER'$new$);
 -- Later owner projections may already count the canonical cache instead.
 IF changed<>definition THEN EXECUTE changed; END IF;
END $$;

-- New scanner submissions cannot create the retired class. Historical evidence
-- is read through current_physical_kind without rewriting an immutable receipt.
CREATE FUNCTION rockdev.require_current_physical_kind() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF to_jsonb(NEW)->>'kind'='LOW_CLIFF' OR to_jsonb(NEW)->>'initial_kind'='LOW_CLIFF' THEN
  RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='The current physical kind is BOULDER';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER current_physical_kind BEFORE INSERT ON rockdev.discovery_candidates
 FOR EACH ROW EXECUTE FUNCTION rockdev.require_current_physical_kind();
CREATE TRIGGER current_physical_kind BEFORE INSERT ON rockdev.discovery_objects
 FOR EACH ROW EXECUTE FUNCTION rockdev.require_current_physical_kind();

-- New native references; retained artifacts and IDs remain unchanged.
CREATE OR REPLACE FUNCTION rockdev.guard_native_climbing_problem() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE core rockdev.climbing_cache; parent text; requested text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured) THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND OLD.canonical_problem_id IS NOT NULL AND NEW.canonical_problem_id IS DISTINCT FROM OLD.canonical_problem_id
  AND NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache c WHERE c.id=NEW.canonical_problem_id AND OLD.canonical_problem_id=ANY(c.aliases)) THEN
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='A native layer cannot replace its climbing identity';
 END IF;
 requested:=coalesce(NEW.canonical_problem_id,NEW.id::text);
 SELECT * INTO core FROM rockdev.climbing_cache c WHERE (c.id=requested OR requested=ANY(c.aliases)) AND c.record->>'kind' IN('PROBLEM','ROUTE','PITCH');
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='A native layer requires an owner problem'; END IF;
 SELECT binding.canonical_id INTO parent FROM rockdev.drawing_documents d JOIN rockdev.protected_photos p ON p.id=d.photo_id
  JOIN rockdev.photo_submissions s ON s.id=p.submission_id JOIN rockdev.climbing_media_bindings binding ON binding.id=s.boulder_id
  WHERE d.id=NEW.drawing_document_id;
 IF (TG_OP='INSERT' OR NEW.drawing_document_id IS DISTINCT FROM OLD.drawing_document_id) AND coalesce(core.record#>>'{climb,routeId}',core.record#>>'{climb,rockId}',core.record->>'parentId') IS DISTINCT FROM parent AND NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache route WHERE route.id=parent AND route.record->>'kind'='ROUTE' AND route.record#>'{route,pitchIds}' ? core.id) THEN
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='The problem and photo must have the same owner place';
 END IF;
 IF TG_OP='UPDATE' AND (
  NEW.problem_name IS DISTINCT FROM OLD.problem_name AND NEW.problem_name IS DISTINCT FROM core.record->>'name' OR
  NEW.description IS DISTINCT FROM OLD.description AND coalesce(NEW.description,'') IS DISTINCT FROM core.record->>'description' OR
  NEW.grade_value IS DISTINCT FROM OLD.grade_value AND NEW.grade_value IS DISTINCT FROM core.record#>>'{grade,value}' OR
  NEW.grade_system IS DISTINCT FROM OLD.grade_system AND NEW.grade_system IS DISTINCT FROM core.record#>>'{grade,system}'
 ) THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Problem metadata must be committed by Rockexplorer'; END IF;
 NEW.climbing_archived_at:=CASE WHEN core.record->>'stage'='ARCHIVED' THEN CASE WHEN TG_OP='UPDATE' THEN coalesce(OLD.climbing_archived_at,core.updated_at) ELSE core.updated_at END END;
 NEW.canonical_problem_id:=core.id;NEW.problem_name:=core.record->>'name';NEW.description:=core.record->>'description';
 NEW.grade_value:=core.record#>>'{grade,value}';NEW.grade_system:=core.record#>>'{grade,system}';NEW.metadata_revision:=core.revision;
 RETURN NEW;
END $$;
