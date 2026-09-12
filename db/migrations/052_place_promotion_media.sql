-- Bind current place promotions to immutable protected media. Retained Site
-- snapshots are exposed only through the read-only evidence views below.
CREATE TABLE rockdev.place_promotion_snapshot_photos_v2 (
  snapshot_id uuid NOT NULL REFERENCES rockdev.place_promotion_snapshots_v2(id) ON DELETE RESTRICT,
  photo_id uuid NOT NULL REFERENCES rockdev.protected_photos(id) ON DELETE RESTRICT,
  blob_id uuid NOT NULL REFERENCES rockdev.media_blobs(id) ON DELETE RESTRICT,
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'object'),
  PRIMARY KEY(snapshot_id,photo_id)
);
CREATE INDEX rockdev_place_promotion_blob_pin_idx ON rockdev.place_promotion_snapshot_photos_v2(blob_id);
CREATE TABLE rockdev.place_promotion_snapshot_exports_v2 (
  snapshot_id uuid NOT NULL REFERENCES rockdev.place_promotion_snapshots_v2(id) ON DELETE RESTRICT,
  drawing_export_bundle_id uuid NOT NULL REFERENCES rockdev.drawing_export_bundles(id) ON DELETE RESTRICT,
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'object'),
  PRIMARY KEY(snapshot_id,drawing_export_bundle_id)
);

CREATE FUNCTION rockdev.validate_place_promotion_media_link()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actual_evidence jsonb; manifest jsonb;
BEGIN
  SELECT canonical_payload->'media' INTO manifest FROM rockdev.place_promotion_snapshots_v2 WHERE id=NEW.snapshot_id;
  IF TG_TABLE_NAME = 'place_promotion_snapshot_photos_v2' THEN
    SELECT jsonb_build_object('id',photo.id,'blobId',blob.id,'blobSha256',blob.sha256,
      'canonicalPixelSha256',photo.canonical_pixel_sha256) ||
      CASE WHEN document.id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('drawingDocumentId',document.id) END
    INTO actual_evidence
    FROM rockdev.protected_photos photo
    JOIN rockdev.media_blobs blob ON blob.id=photo.blob_id
    JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
    LEFT JOIN rockdev.drawing_documents document ON document.photo_id=photo.id
    WHERE photo.id=NEW.photo_id AND blob.id=NEW.blob_id AND photo.deleted_at IS NULL
      AND blob.purged_at IS NULL AND submission.archived_at IS NULL
      AND rockdev.lock_current_media_boulder(submission.boulder_id)
      AND EXISTS (SELECT 1 FROM rockdev.place_promotion_snapshot_members_v2 member
        WHERE member.snapshot_id=NEW.snapshot_id AND member.boulder_id=submission.boulder_id)
    FOR SHARE OF photo,blob,submission;
    IF actual_evidence IS DISTINCT FROM NEW.evidence OR
       (manifest->'photos' @> jsonb_build_array(NEW.evidence)) IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'place promotion photo evidence does not match its immutable snapshot';
    END IF;
  ELSE
    SELECT jsonb_build_object('id',bundle.id,'drawingDocumentId',bundle.drawing_document_id,
      'bundleSha256',bundle.bundle_sha256,'manifestSha256',bundle.manifest_sha256,
      'lineIds',(SELECT jsonb_agg(mapping.line_id ORDER BY mapping.line_id)
        FROM rockdev.drawing_export_line_mappings mapping WHERE mapping.bundle_id=bundle.id))
    INTO actual_evidence
    FROM rockdev.drawing_export_bundles bundle
    JOIN rockdev.drawing_documents document ON document.id=bundle.drawing_document_id
    JOIN rockdev.place_promotion_snapshot_photos_v2 photo
      ON photo.snapshot_id=NEW.snapshot_id AND photo.photo_id=document.photo_id
    WHERE bundle.id=NEW.drawing_export_bundle_id AND rockdev.export_bundle_is_promotion_usable(bundle.id)
      AND EXISTS (SELECT 1 FROM rockdev.drawing_export_artifacts png
        JOIN rockdev.drawpile_export_source_publications publication ON publication.export_artifact_id=png.id
        WHERE png.bundle_id=bundle.id AND png.kind='PNG' AND publication.source_receipt IS NOT NULL);
    IF actual_evidence IS DISTINCT FROM NEW.evidence OR
       (manifest->'exports' @> jsonb_build_array(NEW.evidence)) IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'place promotion export evidence does not match its immutable snapshot';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_place_promotion_photo_link_valid BEFORE INSERT ON rockdev.place_promotion_snapshot_photos_v2
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_place_promotion_media_link();
CREATE TRIGGER rockdev_place_promotion_export_link_valid BEFORE INSERT ON rockdev.place_promotion_snapshot_exports_v2
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_place_promotion_media_link();

-- A new seal must have its complete hierarchy and media links at commit. A later
-- insert cannot extend it: every link must equal an element of the sealed JSON.
CREATE FUNCTION rockdev.validate_place_promotion_seal()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE snapshot_id uuid; snapshot rockdev.place_promotion_snapshots_v2%ROWTYPE;
  members jsonb; media jsonb; expected_count integer;
BEGIN
  IF TG_TABLE_NAME='place_promotion_snapshots_v2' THEN snapshot_id := NEW.id;
  ELSE snapshot_id := NEW.snapshot_id; END IF;
  SELECT * INTO STRICT snapshot FROM rockdev.place_promotion_snapshots_v2 WHERE id=snapshot_id;
  members := (snapshot.canonical_payload->'ancestorChain') || (snapshot.canonical_payload->'subtree');
  media := snapshot.canonical_payload->'media';
  expected_count := jsonb_array_length(members);
  IF rockdev.canonical_json_sha256(snapshot.canonical_payload) IS DISTINCT FROM snapshot.snapshot_sha256
     OR snapshot.canonical_payload->>'snapshotId' IS DISTINCT FROM snapshot.id::text
     OR snapshot.canonical_payload->>'selectedPlaceId' IS DISTINCT FROM coalesce(snapshot.selected_container_place_id,snapshot.selected_boulder_id)::text
     OR (expected_count BETWEEN 1 AND 80) IS DISTINCT FROM true
     OR rockdev.jsonb_has_exact_keys(media,ARRAY['photos','exports']) IS DISTINCT FROM true
     OR (jsonb_array_length(media->'photos') BETWEEN 0 AND 1000) IS DISTINCT FROM true
     OR (jsonb_array_length(media->'exports') BETWEEN 0 AND 1000) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'current place promotion requires a valid sealed hierarchy and media manifest';
  END IF;
  IF (SELECT count(*) FROM rockdev.place_promotion_snapshot_members_v2 member WHERE member.snapshot_id=snapshot.id) <> expected_count
     OR (SELECT count(DISTINCT value->>'placeId') FROM jsonb_array_elements(members)) <> expected_count
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(members) WITH ORDINALITY expected(value,ordinal)
       LEFT JOIN rockdev.place_promotion_snapshot_members_v2 member
         ON member.snapshot_id=snapshot.id AND member.ordinal=expected.ordinal-1
       WHERE coalesce(member.container_place_id,member.boulder_id)::text IS DISTINCT FROM expected.value->>'placeId'
          OR member.aggregate_revision IS DISTINCT FROM (expected.value->>'aggregateRevision')::bigint
          OR member.geometry_revision IS DISTINCT FROM (expected.value->>'geometryRevision')::bigint
          OR member.member_sha256 IS DISTINCT FROM rockdev.canonical_json_sha256(expected.value)
          OR (member.boulder_id IS NOT NULL) IS DISTINCT FROM (expected.value->>'kind'='BOULDER')
          OR (member.boulder_id IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM rockdev.boulders boulder WHERE boulder.id=member.boulder_id AND boulder.place_epoch=2))
          OR member.member_kind::text IS DISTINCT FROM CASE
            WHEN expected.value->>'placeId'=snapshot.canonical_payload->>'selectedPlaceId' THEN 'SELECTED'
            WHEN expected.ordinal<=jsonb_array_length(snapshot.canonical_payload->'ancestorChain') THEN 'ANCESTOR' ELSE 'DESCENDANT' END
     ) THEN RAISE EXCEPTION 'place promotion hierarchy links are incomplete or mismatched'; END IF;
  IF (SELECT count(*) FROM rockdev.place_promotion_snapshot_photos_v2 link WHERE link.snapshot_id=snapshot.id) <> jsonb_array_length(media->'photos')
     OR (SELECT count(*) FROM rockdev.place_promotion_snapshot_exports_v2 link WHERE link.snapshot_id=snapshot.id) <> jsonb_array_length(media->'exports')
     OR (SELECT count(*) FROM jsonb_array_elements(snapshot.canonical_payload#>'{envelope,changes}') change
          WHERE change->>'entityKind'='TOPO') <> jsonb_array_length(media->'exports')
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(snapshot.canonical_payload#>'{envelope,changes}') change
       WHERE change->>'entityKind'='TOPO' AND NOT EXISTS (
         SELECT 1 FROM rockdev.place_promotion_snapshot_exports_v2 link
         JOIN rockdev.drawing_documents document ON document.id=(link.evidence->>'drawingDocumentId')::uuid
         JOIN rockdev.place_promotion_snapshot_photos_v2 photo ON photo.snapshot_id=link.snapshot_id AND photo.photo_id=document.photo_id
         WHERE link.snapshot_id=snapshot.id AND link.drawing_export_bundle_id::text=change->>'drawingExportBundleId'
           AND link.evidence->>'drawingDocumentId'=change->>'drawingDocumentId'
           AND link.evidence->>'bundleSha256'=change->>'exportBundleSha256'
           AND photo.evidence->>'blobSha256'=change->>'photoBlobSha256'
           AND photo.evidence->>'canonicalPixelSha256'=change->>'backgroundPixelSha256'
       )
     ) THEN RAISE EXCEPTION 'place promotion media links are incomplete or mismatched'; END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER rockdev_place_promotion_seal_complete AFTER INSERT ON rockdev.place_promotion_snapshots_v2
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rockdev.validate_place_promotion_seal();
CREATE CONSTRAINT TRIGGER rockdev_place_promotion_member_seal_complete AFTER INSERT ON rockdev.place_promotion_snapshot_members_v2
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rockdev.validate_place_promotion_seal();

DO $immutable$
DECLARE target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['place_promotion_snapshot_photos_v2','place_promotion_snapshot_exports_v2'] LOOP
    EXECUTE format('CREATE TRIGGER rockdev_%s_immutable BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change()',target,target);
    EXECUTE format('CREATE TRIGGER rockdev_%s_reject_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change()',target,target);
  END LOOP;
END;
$immutable$;

CREATE OR REPLACE FUNCTION rockdev.media_blob_is_purgeable(target_blob_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM rockdev.media_blobs AS blob
    WHERE blob.id = target_blob_id
      AND blob.purged_at IS NULL
  )
  AND NOT EXISTS (
    SELECT 1
    FROM rockdev.protected_photos AS photo
    WHERE photo.blob_id = target_blob_id
      AND photo.deleted_at IS NULL
  )
  AND NOT EXISTS (
    SELECT 1
    FROM rockdev.drawing_documents AS document
    WHERE document.background_blob_id = target_blob_id
  )
  AND NOT EXISTS (
    SELECT 1 FROM rockdev.place_promotion_snapshot_photos_v2 WHERE blob_id=target_blob_id
  )
  AND NOT EXISTS (
    SELECT 1
    FROM rockdev.promotion_snapshot_blobs AS snapshot_blob
    WHERE snapshot_blob.blob_id = target_blob_id
  )
  AND NOT EXISTS (
    SELECT 1
    FROM rockdev.media_blobs AS blob
    JOIN rockdev.mergin_attachment_imports AS request
      ON request.derived_sha256 = blob.sha256
    WHERE blob.id = target_blob_id
      AND request.promotion_intent IS NOT NULL
      AND request.state NOT IN ('STALE', 'QUARANTINED', 'COMPLETED')
  );
$$;

CREATE OR REPLACE FUNCTION rockdev.reject_locked_or_purged_media_reference()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  target_blob_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'protected_photos' THEN
    target_blob_id := NEW.blob_id;
  ELSIF TG_TABLE_NAME = 'drawing_documents' THEN
    target_blob_id := NEW.background_blob_id;
  ELSIF TG_TABLE_NAME IN ('promotion_snapshot_blobs','place_promotion_snapshot_photos_v2') THEN
    target_blob_id := NEW.blob_id;
  ELSE
    RAISE EXCEPTION 'unsupported protected-media reference table %.%',
      TG_TABLE_SCHEMA, TG_TABLE_NAME;
  END IF;

  PERFORM 1
  FROM rockdev.media_blobs AS blob
  WHERE blob.id = target_blob_id
    AND blob.purged_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'purged or missing media blob cannot be referenced';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM rockdev.media_cleanup_requests AS request
    WHERE request.blob_id = target_blob_id
      AND request.state IN (
        'APPROVED', 'CLAIMED', 'RECONCILIATION_REQUIRED',
        'COMPLETED', 'INTEGRITY_INCIDENT'
      )
  ) THEN
    RAISE EXCEPTION 'media blob is locked for reviewed cleanup';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_place_promotion_rejects_cleanup_locked_blob BEFORE INSERT ON rockdev.place_promotion_snapshot_photos_v2
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_locked_or_purged_media_reference();

CREATE VIEW rockdev.catalog_evidence_snapshots AS
SELECT snapshot.id AS snapshot_id,snapshot.canonical_payload,snapshot.snapshot_sha256,submission.proposal_id
FROM rockdev.place_catalog_submissions_v2 submission JOIN rockdev.place_promotion_snapshots_v2 snapshot ON snapshot.id=submission.snapshot_id
UNION ALL
SELECT snapshot.id,snapshot.canonical_payload,snapshot.payload_sha256,submission.proposal_id
FROM rockdev.catalog_submissions submission JOIN rockdev.promotion_snapshots snapshot ON snapshot.id=submission.snapshot_id;
CREATE VIEW rockdev.catalog_evidence_export_links AS
SELECT snapshot_id,drawing_export_bundle_id FROM rockdev.place_promotion_snapshot_exports_v2
UNION ALL SELECT snapshot_id,drawing_export_bundle_id FROM rockdev.promotion_snapshot_exports;
CREATE VIEW rockdev.catalog_evidence_blob_links AS
SELECT DISTINCT snapshot_id,blob_id FROM rockdev.place_promotion_snapshot_photos_v2
UNION ALL SELECT snapshot_id,blob_id FROM rockdev.promotion_snapshot_blobs;

REVOKE ALL ON FUNCTION rockdev.validate_place_promotion_media_link(),rockdev.validate_place_promotion_seal() FROM PUBLIC;
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.place_promotion_snapshot_photos_v2,rockdev.place_promotion_snapshot_exports_v2 TO rockdev_api;
    GRANT SELECT ON rockdev.catalog_evidence_snapshots,rockdev.catalog_evidence_export_links,rockdev.catalog_evidence_blob_links TO rockdev_api;
  END IF;
END;
$grants$;
