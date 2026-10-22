-- Repair existing composites by producing a new verified revision. Never infer
-- route numbers from current rows or mutate a retained renderer receipt.
INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
SELECT 'drawing.revision.reconcile',document.id,jsonb_build_object(
 'drawingDocumentId',document.id,'requestedBy',document.started_by,'reason','EXPLORER_PRESENTATION_V1',
 'idempotencyKey','drawing-revision:'||document.id::text||':explorer-presentation-v1')
FROM rockdev.drawing_documents document JOIN rockdev.drawing_revisions revision ON revision.id=document.latest_verified_revision_id
WHERE document.state IN('ACTIVE','ARCHIVED') AND revision.verified
 AND revision.verification_result->'presentation' IS NULL
 AND EXISTS(SELECT 1 FROM jsonb_each_text(coalesce(revision.verification_result->'activeLinePixelCounts','{}'::jsonb)) count
   WHERE count.value~'^[0-9]+$' AND count.value::numeric>0)
 AND NOT EXISTS(SELECT 1 FROM rockdev.outbox existing WHERE existing.topic='drawing.revision.reconcile'
  AND existing.aggregate_id=document.id AND existing.payload->>'idempotencyKey'='drawing-revision:'||document.id::text||':explorer-presentation-v1');
