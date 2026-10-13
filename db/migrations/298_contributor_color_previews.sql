-- Rebuild current previews with contributor-selected colors and legacy blue ink.
-- This migration is activated only after the compatible native verifier is live.
-- Original recordings, preview revisions and their receipts stay immutable.
INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
SELECT 'drawing.revision.reconcile',document.id,
  jsonb_build_object('drawingDocumentId',document.id,'requestedBy',document.started_by,
    'reason','PRESENTATION_UPGRADED',
    'idempotencyKey','drawing-revision:'||document.id::text||':presentation-v3-contributor-colors')
FROM rockdev.drawing_documents document
WHERE document.state IN ('ACTIVE','ARCHIVED') AND document.latest_verified_revision_id IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM rockdev.outbox existing
    WHERE existing.topic='drawing.revision.reconcile' AND existing.aggregate_id=document.id
      AND existing.payload->>'idempotencyKey'=
        'drawing-revision:'||document.id::text||':presentation-v3-contributor-colors');
