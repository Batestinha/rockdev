-- Repair generations left behind by a render that captured the previous plan.
-- The normal native worker must still verify the requested generation.
INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
SELECT 'drawing.revision.reconcile',document.id,jsonb_build_object(
  'drawingDocumentId',document.id,'requestedBy',document.started_by,'reason','PRESENTATION_UPGRADED',
  'idempotencyKey','climbing-numbering-recovery:'||state.place_id||':'||state.revision||':'||document.id)
FROM rockdev.climbing_render_states state
LEFT JOIN rockdev.climbing_render_presentations published ON published.id=state.presentation_id
CROSS JOIN LATERAL jsonb_array_elements(state.manifest->'photos') photo
JOIN rockdev.drawing_documents document ON document.id=(photo->>'drawingId')::uuid
JOIN rockdev.drawing_revisions proof ON proof.id=document.latest_verified_revision_id AND proof.verified
WHERE published.revision IS DISTINCT FROM state.revision AND jsonb_array_length(photo->'problemIds')>0
  AND document.state='ACTIVE' AND document.archived_at IS NULL
  AND proof.verification_result#>>'{presentation,numbering,boulderId}'=state.place_id
  AND (proof.verification_result#>>'{presentation,numbering,revision}')::bigint<state.revision
  AND NOT EXISTS (SELECT 1 FROM rockdev.outbox queued WHERE queued.topic='drawing.revision.reconcile'
    AND queued.aggregate_id=document.id AND ((queued.delivered_at IS NULL AND queued.settled_at IS NULL)
      OR queued.payload->>'idempotencyKey'='climbing-numbering-recovery:'||state.place_id||':'||state.revision||':'||document.id));
