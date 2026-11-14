-- Negative inbox sequences are reserved for the canonical owner adapter;
-- positive sequences and all historical source feed receipts remain unchanged.
CREATE SEQUENCE rockdev.canonical_topo_sequence AS bigint START WITH -1 INCREMENT BY -1 MAXVALUE -1;
CREATE TABLE rockdev.canonical_topo_receipts(
 key text PRIMARY KEY,
 sequence bigint NOT NULL DEFAULT nextval('rockdev.canonical_topo_sequence') UNIQUE CHECK(sequence<0),
 climb_id text NOT NULL,
 revision bigint NOT NULL CHECK(revision>0),
 asset_sha256 text NOT NULL CHECK(asset_sha256 ~ '^[a-f0-9]{64}$'),
 received_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT SELECT,INSERT ON rockdev.canonical_topo_receipts TO rockdev_api;
  GRANT USAGE,SELECT ON SEQUENCE rockdev.canonical_topo_sequence TO rockdev_api;
 END IF;
END $$;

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
 IF (TG_OP='INSERT' OR NEW.drawing_document_id IS DISTINCT FROM OLD.drawing_document_id) AND (CASE WHEN core.record#>>'{climb,ownership}'='ROCK' THEN core.record#>>'{climb,rockId}' ELSE coalesce(core.record#>>'{climb,routeId}',core.record#>>'{climb,rockId}',core.record->>'parentId') END) IS DISTINCT FROM parent AND NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache route WHERE route.id=parent AND route.record->>'kind'='ROUTE' AND route.record#>'{route,pitchIds}' ? core.id) THEN
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='The problem and photo must have the same owner place';
 END IF;
 IF TG_OP='UPDATE' AND (
  NEW.problem_name IS DISTINCT FROM OLD.problem_name AND NEW.problem_name IS DISTINCT FROM nullif(core.record->>'name','') OR
  NEW.description IS DISTINCT FROM OLD.description AND coalesce(NEW.description,'') IS DISTINCT FROM core.record->>'description' OR
  NEW.grade_value IS DISTINCT FROM OLD.grade_value AND NEW.grade_value IS DISTINCT FROM core.record#>>'{grade,value}' OR
  NEW.grade_system IS DISTINCT FROM OLD.grade_system AND NEW.grade_system IS DISTINCT FROM core.record#>>'{grade,system}'
 ) THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Problem metadata must be committed by Rockexplorer'; END IF;
 NEW.climbing_archived_at:=CASE WHEN core.record->>'stage'='ARCHIVED' THEN CASE WHEN TG_OP='UPDATE' THEN coalesce(OLD.climbing_archived_at,core.updated_at) ELSE core.updated_at END END;
 NEW.canonical_problem_id:=core.id;NEW.problem_name:=nullif(core.record->>'name','');NEW.description:=core.record->>'description';
 NEW.grade_value:=core.record#>>'{grade,value}';NEW.grade_system:=core.record#>>'{grade,system}';NEW.metadata_revision:=core.revision;
 RETURN NEW;
END $$;

-- The native drawing model represents an absent name as NULL. Preserve that
-- meaning when the canonical record uses an empty string, including enrichment
-- and a later correction that removes a name again.
DO $$ DECLARE definition text; changed text; BEGIN
 definition:=pg_get_functiondef('rockdev.refresh_native_climbing_bindings()'::regprocedure);
 changed:=replace(definition,$old$problem_name=NEW.record->>'name'$old$,
   $new$problem_name=nullif(NEW.record->>'name','')$new$);
 IF changed=definition THEN RAISE EXCEPTION 'Expected canonical native name projection is absent'; END IF;
 EXECUTE changed;
END $$;
