-- Re-render existing drawings through the verified native revision path.
-- Recordings, old previews and revision receipts remain immutable.
INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
SELECT 'drawing.revision.reconcile',document.id,
  jsonb_build_object('drawingDocumentId',document.id,'requestedBy',document.started_by,
    'reason','PRESENTATION_UPGRADED',
    'idempotencyKey','drawing-revision:'||document.id::text||':presentation-v2-compact-labels')
FROM rockdev.drawing_documents document
WHERE document.state IN ('ACTIVE','ARCHIVED') AND document.latest_verified_revision_id IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM rockdev.outbox existing
    WHERE existing.topic='drawing.revision.reconcile' AND existing.aggregate_id=document.id
      AND existing.payload->>'idempotencyKey'=
        'drawing-revision:'||document.id::text||':presentation-v2-compact-labels');
