-- Files and Drawpile revisions remain native evidence. Their shared references
-- are published by Rockexplorer from a request-bound provider snapshot.
CREATE SEQUENCE rockdev.climbing_media_sequence;
CREATE TABLE rockdev.climbing_media_places (
 place_id uuid PRIMARY KEY,
 revision bigint NOT NULL UNIQUE CHECK(revision>0)
);
CREATE FUNCTION rockdev.climbing_media_changed(target uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF target IS NULL THEN RETURN; END IF;
 -- Allocation must follow the transaction lock: an uncommitted lower sequence
 -- may never appear behind a consumer's acknowledged cursor.
 PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:climbing-media-feed',0));
 INSERT INTO rockdev.climbing_media_places(place_id,revision)
 VALUES(target,nextval('rockdev.climbing_media_sequence'))
 ON CONFLICT(place_id) DO UPDATE SET revision=EXCLUDED.revision;
END $$;
CREATE FUNCTION rockdev.climbing_media_native_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE value jsonb; target uuid; previous uuid; document uuid;
BEGIN
 value:=to_jsonb(NEW);
 IF TG_TABLE_NAME='photo_submissions' THEN
  target:=NEW.boulder_id;
  IF TG_OP='UPDATE' THEN previous:=OLD.boulder_id; END IF;
 ELSIF TG_TABLE_NAME='protected_photos' THEN
  SELECT boulder_id INTO target FROM rockdev.photo_submissions WHERE id=NEW.submission_id;
  IF TG_OP='UPDATE' THEN SELECT boulder_id INTO previous FROM rockdev.photo_submissions WHERE id=OLD.submission_id; END IF;
 ELSIF TG_TABLE_NAME='media_blobs' THEN
  FOR target IN SELECT DISTINCT s.boulder_id FROM rockdev.photo_submissions s
   JOIN rockdev.protected_photos p ON p.submission_id=s.id WHERE p.blob_id=NEW.id LOOP
   PERFORM rockdev.climbing_media_changed(target);
  END LOOP;
  RETURN NEW;
 ELSE
  document:=CASE WHEN TG_TABLE_NAME='drawing_documents' THEN NEW.id ELSE (value->>'drawing_document_id')::uuid END;
  SELECT s.boulder_id INTO target FROM rockdev.drawing_documents d JOIN rockdev.protected_photos p ON p.id=d.photo_id
   JOIN rockdev.photo_submissions s ON s.id=p.submission_id WHERE d.id=document;
 END IF;
 PERFORM rockdev.climbing_media_changed(target);
 IF previous IS DISTINCT FROM target THEN PERFORM rockdev.climbing_media_changed(previous); END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER climbing_media_photo AFTER INSERT OR UPDATE OF submission_id,publication_state,deleted_at,blob_id ON rockdev.protected_photos
 FOR EACH ROW EXECUTE FUNCTION rockdev.climbing_media_native_changed();
CREATE TRIGGER climbing_media_submission AFTER UPDATE OF boulder_id,archived_at ON rockdev.photo_submissions
 FOR EACH ROW EXECUTE FUNCTION rockdev.climbing_media_native_changed();
CREATE TRIGGER climbing_media_document AFTER INSERT OR UPDATE OF state,archived_at,photo_id,latest_verified_revision_id ON rockdev.drawing_documents
 FOR EACH ROW EXECUTE FUNCTION rockdev.climbing_media_native_changed();
CREATE TRIGGER climbing_media_revision AFTER INSERT ON rockdev.drawing_revisions
 FOR EACH ROW EXECUTE FUNCTION rockdev.climbing_media_native_changed();
CREATE TRIGGER climbing_media_blob AFTER UPDATE OF purged_at ON rockdev.media_blobs
 FOR EACH ROW WHEN(OLD.purged_at IS DISTINCT FROM NEW.purged_at) EXECUTE FUNCTION rockdev.climbing_media_native_changed();

-- Keep pre-cutover behavior for installations without an owner. On the owner
-- path these derived canonical writers are retired, even when called by a job.
-- Replacing each body keeps the existing function OID, grants and trigger links.
DO $$
DECLARE signature text; definition text; early_return text;
BEGIN
 FOREACH signature IN ARRAY ARRAY[
  'rockdev.refresh_boulder_photo_stage(uuid,text,uuid)',
  'rockdev.refresh_boulder_numbering(uuid)',
  'rockdev.promote_boulder_presentation(uuid)',
  'rockdev.refresh_photo_numbering_trigger()',
  'rockdev.refresh_undrawn_numbering_trigger()',
  'rockdev.enqueue_subject_projection_v5(text,uuid,uuid)'
 ] LOOP
  SELECT pg_get_functiondef(signature::regprocedure) INTO definition;
  SELECT CASE WHEN prorettype='trigger'::regtype THEN 'RETURN NEW;'
    WHEN prorettype='void'::regtype THEN 'RETURN;' ELSE 'RETURN NULL;' END
   INTO early_return FROM pg_proc WHERE oid=signature::regprocedure;
  IF definition !~ E'\\mBEGIN\\M' THEN RAISE EXCEPTION 'Expected PL/pgSQL body: %',signature; END IF;
  definition:=regexp_replace(definition,E'\\mBEGIN\\M',
   'BEGIN IF EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured) THEN '||early_return||' END IF;');
  EXECUTE definition;
 END LOOP;
END $$;
CREATE FUNCTION rockdev.climbing_media_owner_arrived() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target uuid;
BEGIN
 IF TG_OP='INSERT' OR OLD.aliases IS DISTINCT FROM NEW.aliases THEN
  FOR target IN SELECT DISTINCT s.boulder_id FROM rockdev.photo_submissions s
   WHERE s.boulder_id::text=NEW.id OR s.boulder_id::text=ANY(NEW.aliases) LOOP
   PERFORM rockdev.climbing_media_changed(target);
  END LOOP;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER climbing_media_owner_arrived AFTER INSERT OR UPDATE OF aliases ON rockdev.climbing_cache
 FOR EACH ROW EXECUTE FUNCTION rockdev.climbing_media_owner_arrived();
SELECT rockdev.climbing_media_changed(s.boulder_id)
 FROM rockdev.photo_submissions s JOIN rockdev.protected_photos p ON p.submission_id=s.id GROUP BY s.boulder_id;
REVOKE ALL ON rockdev.climbing_media_places,rockdev.climbing_media_sequence FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.climbing_media_changed(uuid),rockdev.climbing_media_native_changed(),rockdev.climbing_media_owner_arrived() FROM PUBLIC;
GRANT SELECT ON rockdev.climbing_media_places TO rockdev_api,rockdev_operator;
