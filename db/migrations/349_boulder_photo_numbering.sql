-- Photo order is a boulder property. Numbering revisions and rendered snapshots
-- are retained separately so a multi-photo renumber never exposes mixed images.
CREATE TABLE rockdev.boulder_photo_orders (
 boulder_id uuid PRIMARY KEY REFERENCES rockdev.boulders(id),
 revision bigint NOT NULL DEFAULT 1 CHECK(revision>0),
 photo_ids uuid[] NOT NULL DEFAULT '{}'
);
CREATE TABLE rockdev.boulder_numbering_generations (
 boulder_id uuid NOT NULL REFERENCES rockdev.boulders(id),
 revision bigint NOT NULL CHECK(revision>0), manifest jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(boulder_id,revision)
);
CREATE TABLE rockdev.boulder_presentation_snapshots (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 boulder_id uuid NOT NULL REFERENCES rockdev.boulders(id),
 numbering_revision bigint NOT NULL,
 photo_ids uuid[] NOT NULL, drawing_revisions jsonb NOT NULL, numbers jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(boulder_id,numbering_revision) REFERENCES rockdev.boulder_numbering_generations(boulder_id,revision)
);
CREATE TABLE rockdev.boulder_numbering_state (
 boulder_id uuid PRIMARY KEY REFERENCES rockdev.boulders(id),
 revision bigint NOT NULL DEFAULT 0,
 manifest jsonb NOT NULL DEFAULT '{}',
 presentation_id uuid REFERENCES rockdev.boulder_presentation_snapshots(id)
);
CREATE TABLE rockdev.boulder_photo_order_mutations (
 mutation_id uuid PRIMARY KEY, boulder_id uuid NOT NULL REFERENCES rockdev.boulders(id),
 actor_user_id uuid NOT NULL, request_sha256 text NOT NULL, response jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
DO $$ DECLARE name text; BEGIN
 FOREACH name IN ARRAY ARRAY['boulder_numbering_generations','boulder_presentation_snapshots','boulder_photo_order_mutations'] LOOP
  EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',name);
  EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',name);
 END LOOP;
END $$;
INSERT INTO rockdev.boulder_photo_orders(boulder_id,photo_ids)
 SELECT s.boulder_id,array_agg(p.id ORDER BY s.captured_at DESC,p.id)
 FROM rockdev.photo_submissions s JOIN rockdev.protected_photos p ON p.submission_id=s.id GROUP BY s.boulder_id;

CREATE VIEW rockdev.boulder_photo_sequence AS
 SELECT s.boulder_id,p.id photo_id,d.id drawing_document_id,
 row_number() OVER(PARTITION BY s.boulder_id ORDER BY array_position(o.photo_ids,p.id) NULLS LAST,s.captured_at DESC,p.id)::integer position
 FROM rockdev.photo_submissions s JOIN rockdev.protected_photos p ON p.submission_id=s.id
 JOIN rockdev.media_blobs blob ON blob.id=p.blob_id
 LEFT JOIN rockdev.boulder_photo_orders o ON o.boulder_id=s.boulder_id
 LEFT JOIN rockdev.drawing_documents d ON d.photo_id=p.id AND d.state<>'ARCHIVED' AND d.archived_at IS NULL
 WHERE s.archived_at IS NULL AND p.deleted_at IS NULL AND p.publication_state='ACTIVE' AND blob.purged_at IS NULL;

CREATE FUNCTION rockdev.promote_boulder_presentation(target uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE state rockdev.boulder_numbering_state; photo jsonb; route jsonb; proof jsonb; revision_id uuid;
 drawings jsonb:='{}'; numbers jsonb:='{}'; ids uuid[]:='{}'; expected uuid[]; actual uuid[];
 next_id uuid; prior rockdev.boulder_presentation_snapshots; index_number integer:=0; problem jsonb;
BEGIN
 SELECT * INTO state FROM rockdev.boulder_numbering_state WHERE boulder_id=target FOR UPDATE;
 IF NOT FOUND OR state.revision=0 THEN RETURN; END IF;
 FOR photo IN SELECT value FROM jsonb_array_elements(state.manifest->'photos') LOOP
  ids:=array_append(ids,(photo->>'photoId')::uuid);
  IF jsonb_array_length(photo->'problemIds')=0 THEN CONTINUE; END IF;
  SELECT r.id,r.verification_result->'presentation' INTO revision_id,proof
   FROM rockdev.drawing_documents d JOIN rockdev.drawing_revisions r ON r.id=d.latest_verified_revision_id AND r.verified
   WHERE d.id=(photo->>'drawingId')::uuid;
  IF proof IS NULL OR proof->>'schemaVersion' IS DISTINCT FROM '5' OR proof#>>'{numbering,boulderId}' IS DISTINCT FROM target::text
   OR (proof#>>'{numbering,revision}')::bigint IS DISTINCT FROM state.revision
   OR (proof#>>'{numbering,offset}')::integer IS DISTINCT FROM (photo->>'offset')::integer THEN RETURN; END IF;
  SELECT array_agg(value::uuid ORDER BY value::uuid) INTO expected FROM jsonb_array_elements_text(photo->'problemIds');
  SELECT array_agg((value->>'lineId')::uuid ORDER BY (value->>'lineId')::uuid) INTO actual FROM jsonb_array_elements(proof->'routes');
  IF actual IS DISTINCT FROM expected THEN RETURN; END IF;
  drawings:=drawings||jsonb_build_object(photo->>'drawingId',revision_id);
  FOR route IN SELECT value FROM jsonb_array_elements(proof->'routes') LOOP
   numbers:=numbers||jsonb_build_object(route->>'lineId',(route->>'number')::integer);
  END LOOP;
  index_number:=index_number+jsonb_array_length(photo->'problemIds');
 END LOOP;
 FOR problem IN SELECT value FROM jsonb_array_elements(state.manifest->'undrawn') LOOP
  index_number:=index_number+1; numbers:=numbers||jsonb_build_object(problem#>>'{}',index_number);
 END LOOP;
 SELECT * INTO prior FROM rockdev.boulder_presentation_snapshots WHERE id=state.presentation_id;
 IF prior.numbering_revision=state.revision AND prior.photo_ids=ids AND prior.drawing_revisions=drawings AND prior.numbers=numbers THEN RETURN; END IF;
 INSERT INTO rockdev.boulder_presentation_snapshots(boulder_id,numbering_revision,photo_ids,drawing_revisions,numbers)
 VALUES(target,state.revision,ids,drawings,numbers) RETURNING id INTO next_id;
 UPDATE rockdev.boulder_numbering_state SET presentation_id=next_id WHERE boulder_id=target;
 UPDATE rockdev.catalog_projection_state SET generation=generation+1 WHERE singleton;
END $$;

CREATE FUNCTION rockdev.refresh_boulder_numbering(target uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE state rockdev.boulder_numbering_state; next_manifest jsonb; photo jsonb;
BEGIN
 IF target IS NULL THEN RETURN; END IF;
 INSERT INTO rockdev.boulder_numbering_state(boulder_id) VALUES(target) ON CONFLICT DO NOTHING;
 SELECT * INTO state FROM rockdev.boulder_numbering_state WHERE boulder_id=target FOR UPDATE;
 WITH photos AS (
  SELECT s.*,coalesce((SELECT jsonb_agg(l.id ORDER BY l.stable_code,l.id) FROM rockdev.topo_lines l
   WHERE l.drawing_document_id=s.drawing_document_id AND l.state='ACTIVE' AND l.archived_at IS NULL),'[]') problems
  FROM rockdev.boulder_photo_sequence s WHERE s.boulder_id=target
 ), numbered AS (
  SELECT *,coalesce(sum(jsonb_array_length(problems)) OVER(ORDER BY position ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0)::integer offset_number FROM photos
 ) SELECT jsonb_build_object('photos',coalesce(jsonb_agg(jsonb_build_object('photoId',photo_id,'drawingId',drawing_document_id,
  'problemIds',problems,'offset',offset_number) ORDER BY position),'[]'),
  'undrawn',coalesce((SELECT jsonb_agg(id ORDER BY created_at,id) FROM rockdev.undrawn_problems WHERE boulder_id=target AND archived_at IS NULL AND drawing_document_id IS NULL),'[]'))
 INTO next_manifest FROM numbered;
 IF next_manifest=state.manifest THEN PERFORM rockdev.promote_boulder_presentation(target); RETURN; END IF;
 state.revision:=state.revision+1;
 INSERT INTO rockdev.boulder_numbering_generations(boulder_id,revision,manifest) VALUES(target,state.revision,next_manifest);
 UPDATE rockdev.boulder_numbering_state SET revision=state.revision,manifest=next_manifest WHERE boulder_id=target;
 FOR photo IN SELECT value FROM jsonb_array_elements(next_manifest->'photos') LOOP
  IF photo->>'drawingId' IS NOT NULL AND jsonb_array_length(photo->'problemIds')>0 THEN
   INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
    SELECT 'drawing.revision.reconcile',d.id,jsonb_build_object('drawingDocumentId',d.id,'requestedBy',d.started_by,
      'reason','PRESENTATION_UPGRADED','idempotencyKey','boulder-numbering:'||target::text||':'||state.revision::text||':'||d.id::text)
    FROM rockdev.drawing_documents d WHERE d.id=(photo->>'drawingId')::uuid
    AND NOT EXISTS(SELECT 1 FROM rockdev.outbox pending WHERE pending.topic='drawing.revision.reconcile' AND pending.aggregate_id=d.id AND pending.delivered_at IS NULL);
  END IF;
 END LOOP;
 PERFORM rockdev.promote_boulder_presentation(target);
END $$;

CREATE FUNCTION rockdev.refresh_photo_numbering_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target uuid; old_target uuid; photo_id uuid; source_id uuid; current_ids uuid[]; replacement_source uuid;
BEGIN
 IF TG_TABLE_NAME='protected_photos' THEN
  source_id:=NEW.submission_id; photo_id:=NEW.id;
 ELSIF TG_TABLE_NAME='photo_submissions' THEN source_id:=NEW.id;
 ELSE
  SELECT p.submission_id INTO source_id FROM rockdev.protected_photos p
   JOIN rockdev.drawing_documents d ON d.photo_id=p.id
   WHERE d.id=CASE WHEN TG_TABLE_NAME='drawing_documents' THEN NEW.id ELSE (to_jsonb(NEW)->>'drawing_document_id')::uuid END;
 END IF;
 SELECT boulder_id INTO target FROM rockdev.photo_submissions WHERE id=source_id;
 IF TG_OP='UPDATE' THEN
  IF TG_TABLE_NAME='protected_photos' THEN
   SELECT boulder_id INTO old_target FROM rockdev.photo_submissions WHERE id=(to_jsonb(OLD)->>'submission_id')::uuid;
  ELSIF TG_TABLE_NAME='photo_submissions' THEN old_target:=(to_jsonb(OLD)->>'boulder_id')::uuid;
  ELSIF TG_TABLE_NAME='drawing_documents' THEN
   SELECT s.boulder_id INTO old_target FROM rockdev.protected_photos p JOIN rockdev.photo_submissions s ON s.id=p.submission_id
    WHERE p.id=(to_jsonb(OLD)->>'photo_id')::uuid;
  ELSE
   SELECT s.boulder_id INTO old_target FROM rockdev.drawing_documents d JOIN rockdev.protected_photos p ON p.id=d.photo_id
    JOIN rockdev.photo_submissions s ON s.id=p.submission_id WHERE d.id=(to_jsonb(OLD)->>'drawing_document_id')::uuid;
  END IF;
  IF old_target IS DISTINCT FROM target THEN PERFORM rockdev.refresh_boulder_numbering(old_target); END IF;
 END IF;
 IF target IS NULL THEN RETURN NEW; END IF;
 INSERT INTO rockdev.boulder_photo_orders(boulder_id) VALUES(target) ON CONFLICT DO NOTHING;
 IF photo_id IS NOT NULL AND to_jsonb(NEW)->>'publication_state'='ACTIVE' AND to_jsonb(NEW)->>'deleted_at' IS NULL THEN
  SELECT photo_ids INTO current_ids FROM rockdev.boulder_photo_orders WHERE boulder_id=target FOR UPDATE;
  IF NOT photo_id=ANY(current_ids) THEN
   SELECT source_photo_id INTO replacement_source FROM rockdev.photo_replacements WHERE candidate_photo_id=photo_id LIMIT 1;
   UPDATE rockdev.boulder_photo_orders SET photo_ids=CASE WHEN replacement_source=ANY(current_ids)
    THEN array_replace(current_ids,replacement_source,photo_id) ELSE array_prepend(photo_id,current_ids) END,revision=revision+1 WHERE boulder_id=target;
  END IF;
 END IF;
 PERFORM rockdev.refresh_boulder_numbering(target);
 RETURN NEW;
END $$;
CREATE TRIGGER boulder_numbering_photo AFTER INSERT OR UPDATE OF submission_id,publication_state,deleted_at,blob_id ON rockdev.protected_photos
 FOR EACH ROW EXECUTE FUNCTION rockdev.refresh_photo_numbering_trigger();
CREATE TRIGGER boulder_numbering_submission AFTER UPDATE OF boulder_id,archived_at ON rockdev.photo_submissions
 FOR EACH ROW EXECUTE FUNCTION rockdev.refresh_photo_numbering_trigger();
CREATE TRIGGER boulder_numbering_document AFTER INSERT OR UPDATE OF state,archived_at,photo_id ON rockdev.drawing_documents
 FOR EACH ROW EXECUTE FUNCTION rockdev.refresh_photo_numbering_trigger();
CREATE TRIGGER boulder_numbering_line AFTER INSERT OR UPDATE OF state,archived_at,drawing_document_id ON rockdev.topo_lines
 FOR EACH ROW EXECUTE FUNCTION rockdev.refresh_photo_numbering_trigger();
CREATE FUNCTION rockdev.refresh_undrawn_numbering_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.boulder_id IS DISTINCT FROM NEW.boulder_id THEN PERFORM rockdev.refresh_boulder_numbering(OLD.boulder_id); END IF;
 PERFORM rockdev.refresh_boulder_numbering(NEW.boulder_id); RETURN NEW;
END $$;
CREATE TRIGGER boulder_numbering_undrawn AFTER INSERT OR UPDATE OF boulder_id,archived_at,drawing_document_id ON rockdev.undrawn_problems
 FOR EACH ROW EXECUTE FUNCTION rockdev.refresh_undrawn_numbering_trigger();

CREATE FUNCTION rockdev.refresh_blob_numbering_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target uuid;
BEGIN
 FOR target IN SELECT DISTINCT s.boulder_id FROM rockdev.protected_photos p
  JOIN rockdev.photo_submissions s ON s.id=p.submission_id WHERE p.blob_id=NEW.id LOOP
  PERFORM rockdev.refresh_boulder_numbering(target);
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER boulder_numbering_blob AFTER UPDATE OF purged_at ON rockdev.media_blobs
 FOR EACH ROW WHEN (OLD.purged_at IS DISTINCT FROM NEW.purged_at) EXECUTE FUNCTION rockdev.refresh_blob_numbering_trigger();
REVOKE ALL ON FUNCTION rockdev.refresh_blob_numbering_trigger() FROM PUBLIC;

-- Preserve the exact prior saved presentation until all photos finish the new
-- boulder-wide generation. Legacy numbers may repeat across photos, as before.
DO $$ DECLARE target uuid; snapshot_id uuid; BEGIN
 FOR target IN SELECT DISTINCT p.boulder_id FROM rockdev.boulder_photo_sequence p
  JOIN rockdev.drawing_documents d ON d.id=p.drawing_document_id
  JOIN rockdev.drawing_revisions r ON r.id=d.latest_verified_revision_id AND r.verified LOOP
  INSERT INTO rockdev.boulder_numbering_generations(boulder_id,revision,manifest) VALUES(target,1,'{"legacy":true}');
  INSERT INTO rockdev.boulder_presentation_snapshots(boulder_id,numbering_revision,photo_ids,drawing_revisions,numbers)
   SELECT target,1,
    coalesce((SELECT array_agg(photo_id ORDER BY position) FROM rockdev.boulder_photo_sequence WHERE boulder_id=target),'{}'),
    coalesce((SELECT jsonb_object_agg(d.id,r.id) FROM rockdev.boulder_photo_sequence p
     JOIN rockdev.drawing_documents d ON d.id=p.drawing_document_id
     JOIN rockdev.drawing_revisions r ON r.id=d.latest_verified_revision_id AND r.verified WHERE p.boulder_id=target),'{}'),
    coalesce((SELECT jsonb_object_agg(n.problem_id,n.number) FROM rockdev.current_problem_numbers n
     JOIN rockdev.topo_lines l ON l.id=n.problem_id JOIN rockdev.boulder_photo_sequence p ON p.drawing_document_id=l.drawing_document_id
     WHERE p.boulder_id=target),'{}') RETURNING id INTO snapshot_id;
  INSERT INTO rockdev.boulder_numbering_state(boulder_id,revision,manifest,presentation_id) VALUES(target,1,'{"legacy":true}',snapshot_id);
 END LOOP;
END $$;

CREATE VIEW rockdev.working_photo_numbering AS
 SELECT state.boulder_id,state.revision,(photo->>'photoId')::uuid photo_id,(photo->>'drawingId')::uuid drawing_document_id,
 (photo->>'offset')::integer number_offset,photo->'problemIds' problem_ids
 FROM rockdev.boulder_numbering_state state CROSS JOIN LATERAL jsonb_array_elements(state.manifest->'photos') photo;
CREATE VIEW rockdev.presented_drawing_revisions AS
 SELECT (drawing.key)::uuid drawing_document_id,(drawing.value#>>'{}')::uuid revision_id
 FROM rockdev.boulder_numbering_state state JOIN rockdev.boulder_presentation_snapshots snapshot ON snapshot.id=state.presentation_id
 CROSS JOIN LATERAL jsonb_each(snapshot.drawing_revisions) drawing;

CREATE OR REPLACE VIEW rockdev.current_problem_numbers AS
 WITH active AS (
  SELECT l.id,p.boulder_id,l.stable_code FROM rockdev.topo_lines l
   JOIN rockdev.drawing_documents d ON d.id=l.drawing_document_id JOIN rockdev.boulder_photo_sequence p ON p.drawing_document_id=d.id
   WHERE l.state='ACTIVE' AND l.archived_at IS NULL
  UNION ALL SELECT id,boulder_id,id::text FROM rockdev.undrawn_problems WHERE boulder_id IS NOT NULL AND archived_at IS NULL AND drawing_document_id IS NULL
 ), numbered AS (
  SELECT a.*,s.numbers,(s.numbers->>a.id::text)::integer number,
   count(*) FILTER(WHERE s.numbers->>a.id::text IS NULL) OVER(PARTITION BY a.boulder_id ORDER BY a.stable_code,a.id) provisional
  FROM active a LEFT JOIN rockdev.boulder_numbering_state state ON state.boulder_id=a.boulder_id
  LEFT JOIN rockdev.boulder_presentation_snapshots s ON s.id=state.presentation_id
 ) SELECT id problem_id,coalesce(number,coalesce((SELECT max(value::integer) FROM jsonb_each_text(numbers)),0)+provisional)::integer number FROM numbered;

DO $$ DECLARE name text; BEGIN
 FOREACH name IN ARRAY ARRAY['boulder_photo_orders','boulder_numbering_state'] LOOP
  EXECUTE format('GRANT SELECT,INSERT,UPDATE ON rockdev.%I TO rockdev_api',name);
 END LOOP;
 FOREACH name IN ARRAY ARRAY['boulder_numbering_generations','boulder_presentation_snapshots','boulder_photo_order_mutations'] LOOP
  EXECUTE format('GRANT SELECT,INSERT ON rockdev.%I TO rockdev_api',name);
 END LOOP;
END $$;
GRANT SELECT ON rockdev.boulder_photo_sequence,rockdev.working_photo_numbering,rockdev.presented_drawing_revisions TO rockdev_api;
REVOKE ALL ON FUNCTION rockdev.refresh_boulder_numbering(uuid),rockdev.promote_boulder_presentation(uuid),rockdev.refresh_photo_numbering_trigger(),rockdev.refresh_undrawn_numbering_trigger() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rockdev.refresh_boulder_numbering(uuid),rockdev.promote_boulder_presentation(uuid) TO rockdev_api;
SELECT rockdev.refresh_boulder_numbering(id) FROM rockdev.boulders WHERE place_epoch=2 ORDER BY id;
