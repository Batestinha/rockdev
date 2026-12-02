-- SourceTopoImporter requests a verified drawing after all the strokes in an
-- import or restyle have been applied. Each native stroke retains its own
-- operation, recording and replay receipt. Human and ungrouped contributions
-- keep their individual publication request.
CREATE OR REPLACE FUNCTION rockdev.complete_drawpile_topo_contribution(
  target_outbox_id bigint,target_idempotency_key text,target_payload_sha256 text,
  target_attempt integer,target_worker_instance_id text,target_claim_token uuid,
  target_contribution_id uuid,target_drawpile_layer_id bigint,target_result_payload jsonb
)
RETURNS TABLE (
  completion_outcome rockdev.drawpile_command_completion_outcome,
  failure_code rockdev.drawpile_command_failure_code
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target_photo_id uuid;
BEGIN
  SELECT document.photo_id INTO STRICT target_photo_id
  FROM rockdev.outbox queued
  JOIN rockdev.topo_line_contributions contribution ON contribution.id=queued.aggregate_id
  JOIN rockdev.topo_lines line ON line.id=contribution.line_id
  JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
  WHERE queued.id=target_outbox_id AND contribution.id=target_contribution_id
    AND queued.topic='drawpile.topo_contribution.replay'
  FOR UPDATE OF queued,document;
  UPDATE rockdev.protected_photos SET freeze_state='FROZEN',
    frozen_at=coalesce(frozen_at,clock_timestamp()) WHERE id=target_photo_id;
  RETURN QUERY SELECT * FROM rockdev.complete_drawpile_topo_contribution_legacy_evidence(
    target_outbox_id,target_idempotency_key,target_payload_sha256,target_attempt,
    target_worker_instance_id,target_claim_token,target_contribution_id,
    target_drawpile_layer_id,target_result_payload
  );
  UPDATE rockdev.protected_photos SET freeze_state='AVAILABLE',frozen_at=NULL
  WHERE id=target_photo_id;
  INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
  SELECT 'drawing.revision.reconcile',document.id,jsonb_build_object('drawingDocumentId',document.id,
    'requestedBy',contribution.actor_user_id,'reason','OFFLINE_MARKUP_APPLIED',
    'idempotencyKey','drawing-revision:contribution:'||contribution.id::text)
  FROM rockdev.topo_line_contributions contribution JOIN rockdev.topo_lines line ON line.id=contribution.line_id
  JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
  WHERE contribution.id=target_contribution_id AND contribution.state='APPLIED'
    AND NOT (contribution.source_import AND (
      EXISTS (SELECT 1 FROM rockdev.source_topo_import_lines imported
        WHERE imported.operation_id=contribution.journal_operation_id AND imported.contribution_id=contribution.id)
      OR EXISTS (SELECT 1 FROM rockdev.source_topo_restyle_lines restyled
        WHERE restyled.operation_id=contribution.journal_operation_id AND restyled.contribution_id=contribution.id)))
    AND NOT EXISTS(SELECT 1 FROM rockdev.outbox queued WHERE queued.topic='drawing.revision.reconcile'
      AND queued.payload->>'idempotencyKey'='drawing-revision:contribution:'||contribution.id::text);
END;
$$;
