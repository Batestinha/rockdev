-- Native artifacts retain their historical UUIDs. A binding is a reference to
-- the owner's replica, not a locally authored climbing record.
CREATE TABLE rockdev.climbing_media_bindings(id uuid PRIMARY KEY,canonical_id text);
INSERT INTO rockdev.climbing_media_bindings(id) SELECT id FROM rockdev.boulders;
CREATE INDEX climbing_media_bindings_canonical ON rockdev.climbing_media_bindings(canonical_id);
ALTER TABLE rockdev.photo_upload_intents DROP CONSTRAINT photo_upload_intents_boulder_id_fkey,
 ADD FOREIGN KEY(boulder_id) REFERENCES rockdev.climbing_media_bindings(id);
ALTER TABLE rockdev.photo_submissions DROP CONSTRAINT photo_submissions_boulder_id_fkey,
 ADD FOREIGN KEY(boulder_id) REFERENCES rockdev.climbing_media_bindings(id);

ALTER TABLE rockdev.topo_lines ADD COLUMN canonical_problem_id text;
DROP TRIGGER climbing_owner_write_fence ON rockdev.topo_lines;
UPDATE rockdev.topo_lines line SET canonical_problem_id=core.id FROM rockdev.climbing_cache core
 WHERE core.record->>'kind'='PROBLEM' AND (core.id=line.id::text OR line.id::text=ANY(core.aliases));
-- The old statement fence also blocked native layer provisioning. Replace it
-- with a stricter reference guard: metadata can only equal an owner revision.
CREATE FUNCTION rockdev.guard_native_climbing_problem() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE core rockdev.climbing_cache; parent text; requested text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured) THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND OLD.canonical_problem_id IS NOT NULL AND NEW.canonical_problem_id IS DISTINCT FROM OLD.canonical_problem_id
  AND NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache c WHERE c.id=NEW.canonical_problem_id AND OLD.canonical_problem_id=ANY(c.aliases)) THEN
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='A native layer cannot replace its climbing identity';
 END IF;
 requested:=coalesce(NEW.canonical_problem_id,NEW.id::text);
 SELECT * INTO core FROM rockdev.climbing_cache c WHERE (c.id=requested OR requested=ANY(c.aliases)) AND c.record->>'kind'='PROBLEM';
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='A native layer requires an owner problem'; END IF;
 SELECT binding.canonical_id INTO parent FROM rockdev.drawing_documents d JOIN rockdev.protected_photos p ON p.id=d.photo_id
  JOIN rockdev.photo_submissions s ON s.id=p.submission_id JOIN rockdev.climbing_media_bindings binding ON binding.id=s.boulder_id
  WHERE d.id=NEW.drawing_document_id;
 IF (TG_OP='INSERT' OR NEW.drawing_document_id IS DISTINCT FROM OLD.drawing_document_id) AND core.record->>'parentId' IS DISTINCT FROM parent THEN
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='The problem and photo must have the same owner place';
 END IF;
 IF TG_OP='UPDATE' AND (
  NEW.problem_name IS DISTINCT FROM OLD.problem_name AND NEW.problem_name IS DISTINCT FROM core.record->>'name' OR
  NEW.description IS DISTINCT FROM OLD.description AND coalesce(NEW.description,'') IS DISTINCT FROM core.record->>'description' OR
  NEW.grade_value IS DISTINCT FROM OLD.grade_value AND NEW.grade_value IS DISTINCT FROM core.record#>>'{grade,value}' OR
  NEW.grade_system IS DISTINCT FROM OLD.grade_system AND NEW.grade_system IS DISTINCT FROM core.record#>>'{grade,system}'
 ) THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Problem metadata must be committed by Rockexplorer'; END IF;
 NEW.canonical_problem_id:=core.id;NEW.problem_name:=core.record->>'name';NEW.description:=core.record->>'description';
 NEW.grade_value:=core.record#>>'{grade,value}';NEW.grade_system:=core.record#>>'{grade,system}';NEW.metadata_revision:=core.revision;
 RETURN NEW;
END $$;
CREATE TRIGGER climbing_owner_reference BEFORE INSERT OR UPDATE ON rockdev.topo_lines
 FOR EACH ROW EXECUTE FUNCTION rockdev.guard_native_climbing_problem();
CREATE TRIGGER climbing_owner_delete_fence BEFORE DELETE OR TRUNCATE ON rockdev.topo_lines
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.require_legacy_climbing_authority();

CREATE FUNCTION rockdev.refresh_native_climbing_bindings() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE identity text; document uuid;
BEGIN
 IF NEW.record->>'kind' IN ('BOULDER','LOW_CLIFF') THEN
  FOR identity IN SELECT DISTINCT unnest(array_prepend(NEW.id,NEW.aliases)) LOOP
   IF identity~'^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$' THEN
    INSERT INTO rockdev.climbing_media_bindings(id,canonical_id) VALUES(identity::uuid,NEW.id)
     ON CONFLICT(id) DO UPDATE SET canonical_id=EXCLUDED.canonical_id;
   END IF;
  END LOOP;
 ELSIF NEW.record->>'kind'='PROBLEM' THEN
  FOR document IN UPDATE rockdev.topo_lines line SET canonical_problem_id=NEW.id,
    problem_name=NEW.record->>'name',description=NEW.record->>'description',
    grade_value=NEW.record#>>'{grade,value}',grade_system=NEW.record#>>'{grade,system}',metadata_revision=NEW.revision
   WHERE (line.canonical_problem_id=NEW.id OR line.canonical_problem_id=ANY(NEW.aliases) OR line.id::text=ANY(NEW.aliases) OR line.id::text=NEW.id)
    AND (line.canonical_problem_id IS DISTINCT FROM NEW.id OR line.metadata_revision IS DISTINCT FROM NEW.revision)
   RETURNING line.drawing_document_id LOOP
   INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
    SELECT 'drawing.revision.reconcile',d.id,jsonb_build_object('drawingDocumentId',d.id,'requestedBy',d.started_by,
      'reason','METADATA_CHANGED','idempotencyKey','climbing-problem:'||NEW.id||':'||NEW.revision||':'||d.id)
    FROM rockdev.drawing_documents d WHERE d.id=document AND d.archived_at IS NULL AND d.state<>'ARCHIVED'
     AND NOT EXISTS(SELECT 1 FROM rockdev.outbox pending WHERE pending.aggregate_id=d.id AND pending.topic='drawing.revision.reconcile' AND pending.delivered_at IS NULL);
  END LOOP;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER climbing_native_bindings AFTER INSERT OR UPDATE ON rockdev.climbing_cache
 FOR EACH ROW EXECUTE FUNCTION rockdev.refresh_native_climbing_bindings();
-- Seed references before refreshing problem projections, including old aliases.
INSERT INTO rockdev.climbing_media_bindings(id,canonical_id)
 SELECT DISTINCT identity::uuid,core.id FROM rockdev.climbing_cache core CROSS JOIN LATERAL unnest(array_prepend(core.id,core.aliases)) identity
 WHERE core.record->>'kind' IN('BOULDER','LOW_CLIFF') AND identity~'^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$'
 ON CONFLICT(id) DO UPDATE SET canonical_id=EXCLUDED.canonical_id;

CREATE FUNCTION rockdev.media_boulder(target uuid) RETURNS rockdev.boulders
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result rockdev.boulders; core rockdev.climbing_cache; original jsonb;
BEGIN
 SELECT * INTO result FROM rockdev.boulders WHERE id=target;
 IF NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured) THEN RETURN result; END IF;
 SELECT c.* INTO core FROM rockdev.climbing_media_bindings binding JOIN rockdev.climbing_cache c ON c.id=binding.canonical_id WHERE binding.id=target;
 IF NOT FOUND THEN RETURN NULL; END IF;
 original:=coalesce(to_jsonb(result),'{}');
 result:=jsonb_populate_record(NULL::rockdev.boulders,original||jsonb_build_object('id',target,'place_epoch',2,
  'name',core.record->>'name','notes',core.record->>'description','parent_place_id',core.record->>'parentId',
  'standalone_lifecycle',core.record->>'stage','feature_kind',core.record->>'kind','aggregate_revision',core.revision,'geometry_revision',core.revision,
  'source_kind',coalesce(original->>'source_kind','DIRECT'),'created_at',coalesce(original->>'created_at',core.updated_at::text),
  'updated_at',core.updated_at,'tombstoned_at',NULL,'archived_at',CASE WHEN NOT core.available OR core.record->>'stage'='ARCHIVED' THEN core.updated_at END));
 result.location:=CASE WHEN core.record#>>'{spatial,point}' IS NOT NULL THEN public.ST_SetSRID(public.ST_GeomFromGeoJSON(core.record#>'{spatial,point}'),4326) END;
 RETURN result;
END $$;
CREATE VIEW rockdev.media_boulders AS
 SELECT projected.*,coalesce(binding.canonical_id,binding.id::text) canonical_id FROM rockdev.climbing_media_bindings binding
 CROSS JOIN LATERAL rockdev.media_boulder(binding.id) projected WHERE projected.id IS NOT NULL;
CREATE VIEW rockdev.media_photo_orders AS
 SELECT orders.boulder_id,orders.revision,orders.photo_ids FROM rockdev.boulder_photo_orders orders
  WHERE NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured)
 UNION ALL
 SELECT binding.id,core.revision,ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(coalesce(core.record#>'{presentation,mediaOrder}','[]')) value
  WHERE value~'^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$')
 FROM rockdev.climbing_media_bindings binding JOIN rockdev.climbing_cache core ON core.id=binding.canonical_id
 WHERE EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured);
CREATE VIEW rockdev.media_characteristics AS
 SELECT boulder_id,topo_line_id,key::text key,value_schema_version,payload,observed_at,status::text status
 FROM rockdev.subject_characteristics WHERE NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured)
 UNION ALL
 SELECT binding.id,NULL::uuid,value->>'key',(value->>'valueSchemaVersion')::integer,value->'value',core.updated_at,'ACTIVE'
 FROM rockdev.climbing_media_bindings binding JOIN rockdev.climbing_cache core ON core.id=binding.canonical_id
 CROSS JOIN LATERAL jsonb_array_elements(core.record->'characteristics') value
 WHERE EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured)
 UNION ALL
 SELECT NULL::uuid,line.id,value->>'key',(value->>'valueSchemaVersion')::integer,value->'value',core.updated_at,'ACTIVE'
 FROM rockdev.topo_lines line JOIN rockdev.climbing_cache core ON core.id=line.canonical_problem_id
 CROSS JOIN LATERAL jsonb_array_elements(core.record->'characteristics') value
 WHERE EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured);

-- New legacy installations still allocate only local references. Once enabled,
-- the owner replica is the sole producer of new bindings.
CREATE FUNCTION rockdev.legacy_media_binding() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured) THEN
  INSERT INTO rockdev.climbing_media_bindings(id) VALUES(NEW.id) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER legacy_media_binding AFTER INSERT ON rockdev.boulders FOR EACH ROW EXECUTE FUNCTION rockdev.legacy_media_binding();

DO $$ DECLARE definition text; BEGIN
 SELECT pg_get_functiondef('rockdev.lock_current_media_boulder(uuid)'::regprocedure) INTO definition;
 definition:=regexp_replace(definition,E'\\mBEGIN\\M',$body$BEGIN
 IF EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured) THEN
  RETURN EXISTS(SELECT 1 FROM rockdev.climbing_cache c JOIN rockdev.climbing_media_bindings b ON b.canonical_id=c.id
   CROSS JOIN rockdev.climbing_cache_state s WHERE b.id=target_boulder_id AND c.available AND c.record->>'kind' IN('BOULDER','LOW_CLIFF')
    AND c.record->>'stage'<>'ARCHIVED' AND s.ready AND s.refreshed_at>clock_timestamp()-interval '60 seconds');
 END IF;
 $body$);
 EXECUTE definition;
END $$;
CREATE TRIGGER climbing_media_line AFTER INSERT OR UPDATE OF state,archived_at,drawing_document_id ON rockdev.topo_lines
 FOR EACH ROW EXECUTE FUNCTION rockdev.climbing_media_native_changed();
DO $$ DECLARE signature text; definition text; rewritten text; BEGIN
 FOREACH signature IN ARRAY ARRAY['rockdev.start_topo_legacy_evidence(uuid,uuid,text)','rockdev.reject_unavailable_topo_work()'] LOOP
  SELECT pg_get_functiondef(signature::regprocedure) INTO definition;
  rewritten:=replace(definition,'JOIN rockdev.boulders','JOIN rockdev.media_boulders');
  IF rewritten=definition THEN RAISE EXCEPTION 'Native media target check missing: %',signature; END IF;
  EXECUTE rewritten;
 END LOOP;
END $$;
REVOKE ALL ON rockdev.climbing_media_bindings,rockdev.media_boulders,rockdev.media_photo_orders,rockdev.media_characteristics FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.guard_native_climbing_problem(),rockdev.refresh_native_climbing_bindings(),rockdev.media_boulder(uuid),rockdev.legacy_media_binding() FROM PUBLIC;
GRANT SELECT ON rockdev.climbing_media_bindings,rockdev.media_boulders,rockdev.media_photo_orders,rockdev.media_characteristics TO rockdev_api,rockdev_operator;
GRANT EXECUTE ON FUNCTION rockdev.media_boulder(uuid) TO rockdev_api,rockdev_operator;
