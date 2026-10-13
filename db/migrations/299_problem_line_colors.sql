-- Line color is presentation metadata. Existing recordings, attributed layers,
-- snapshots and verified historical revisions remain unchanged.
ALTER TABLE rockdev.topo_lines ADD COLUMN line_color text NOT NULL DEFAULT '#ff00e3'
  CHECK (line_color IN ('#2204ff','#bb0000','#ff00e3','#fab500'));
INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
SELECT 'drawing.revision.reconcile',document.id,
  jsonb_build_object('drawingDocumentId',document.id,'requestedBy',document.started_by,
    'reason','PRESENTATION_UPGRADED',
    'idempotencyKey','drawing-revision:'||document.id::text||':presentation-v4-pink-line-color')
FROM rockdev.drawing_documents document
WHERE document.state IN ('ACTIVE','ARCHIVED') AND document.latest_verified_revision_id IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM rockdev.outbox existing
    WHERE existing.topic='drawing.revision.reconcile' AND existing.aggregate_id=document.id
      AND existing.payload->>'idempotencyKey'=
        'drawing-revision:'||document.id::text||':presentation-v4-pink-line-color');
