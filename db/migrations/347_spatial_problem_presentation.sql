-- Numbering is display state from the verified photo, never a problem identity.
-- Keep names and references attached to UUIDs when a line moves left or right.
CREATE VIEW rockdev.current_problem_numbers AS
 WITH routes AS (
   SELECT d.id drawing_document_id,r."lineId" line_id,r.number FROM rockdev.drawing_documents d
   JOIN rockdev.drawing_revisions revision ON revision.id=d.latest_verified_revision_id AND revision.verified
   CROSS JOIN LATERAL jsonb_to_recordset(coalesce(revision.verification_result#>'{presentation,routes}','[]'::jsonb)) r("lineId" uuid,number integer)
 ), numbered AS (
   SELECT l.id,l.drawing_document_id,l.stable_code,r.number,
     count(*) FILTER(WHERE r.number IS NULL) OVER(PARTITION BY l.drawing_document_id ORDER BY l.stable_code,l.id) provisional
   FROM rockdev.topo_lines l LEFT JOIN routes r ON r.drawing_document_id=l.drawing_document_id AND r.line_id=l.id
   WHERE l.state='ACTIVE' AND l.archived_at IS NULL
 ) SELECT n.id problem_id,coalesce(n.number,coalesce((SELECT max(r.number) FROM routes r WHERE r.drawing_document_id=n.drawing_document_id),0)+n.provisional)::integer number
 FROM numbered n;
GRANT SELECT ON rockdev.current_problem_numbers TO rockdev_api;

-- The bounded drawing worker verifies and publishes fresh bytes. Old images,
-- recordings, revision receipts and their old number bindings remain intact.
INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
 SELECT 'drawing.revision.reconcile',d.id,jsonb_build_object('drawingDocumentId',d.id,'requestedBy',d.started_by,
   'reason','PRESENTATION_UPGRADED','idempotencyKey','drawing-revision:'||d.id::text||':left-to-right-starts-v1')
 FROM rockdev.drawing_documents d JOIN rockdev.protected_photos p ON p.id=d.photo_id
 WHERE d.state='ACTIVE' AND d.archived_at IS NULL AND p.deleted_at IS NULL AND p.publication_state='ACTIVE'
   AND d.latest_verified_revision_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM rockdev.outbox pending
     WHERE pending.topic='drawing.revision.reconcile' AND pending.aggregate_id=d.id AND pending.delivered_at IS NULL);
