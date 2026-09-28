-- Contribution outbox aggregates identify the immutable contribution. Resolve
-- its owning drawing through the retained line before the completion wrapper
-- obtains its short background freeze. Preserve the original completion guard.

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
END;
$$;

