-- Existing active topos need a fresh verified preview using automatic color and
-- dense problem numbering. Their retained Drawpile recordings remain immutable.
INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
SELECT 'drawing.revision.reconcile',document.id,
  jsonb_build_object('drawingDocumentId',document.id,'requestedBy',document.started_by,
    'reason','PRESENTATION_UPGRADED',
    'idempotencyKey','drawing-revision:'||document.id::text||':presentation-v1')
FROM rockdev.drawing_documents document
WHERE document.state='ACTIVE' AND document.latest_verified_revision_id IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM rockdev.outbox pending
    WHERE pending.topic='drawing.revision.reconcile' AND pending.aggregate_id=document.id
      AND pending.delivered_at IS NULL);
