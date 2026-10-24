-- A rolling deployment can briefly leave an older renderer consuming the
-- presentation-upgrade queue. Append fresh work for its legacy output; never
-- replace the old revision, receipt or completed outbox entry.
INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
 SELECT 'drawing.revision.reconcile',d.id,jsonb_build_object('drawingDocumentId',d.id,'requestedBy',d.started_by,
   'reason','PRESENTATION_UPGRADED','idempotencyKey','drawing-revision:'||d.id::text||':spatial-presentation-v1-recovery')
 FROM rockdev.drawing_documents d
 JOIN rockdev.protected_photos p ON p.id=d.photo_id
 JOIN rockdev.drawing_revisions revision ON revision.id=d.latest_verified_revision_id AND revision.verified
 WHERE d.state='ACTIVE' AND d.archived_at IS NULL AND p.deleted_at IS NULL AND p.publication_state='ACTIVE'
   AND revision.verification_result#>>'{presentation,schemaVersion}' IS DISTINCT FROM '4'
   AND NOT EXISTS(SELECT 1 FROM rockdev.outbox pending
     WHERE pending.topic='drawing.revision.reconcile' AND pending.aggregate_id=d.id AND pending.delivered_at IS NULL);
