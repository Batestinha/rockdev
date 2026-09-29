-- A topo line's metadata revision is local to that line. Two lines in one
-- drawing can both reach revision 2, so the old document/revision key can
-- address an earlier, valid producer receipt for a different drawing cut.
-- Retain the failed attempt and its evidence; acknowledge only that collided
-- outbox request and enqueue a new request with a unique key.
CREATE TEMP TABLE _drawpile_metadata_key_collisions ON COMMIT DROP AS
SELECT pending.id old_outbox_id,pending.aggregate_id,pending.payload
FROM rockdev.outbox pending
JOIN rockdev.drawing_revision_attempts attempt ON attempt.outbox_id=pending.id
WHERE pending.topic='drawing.revision.reconcile' AND pending.delivered_at IS NULL
  AND attempt.state='FAILED'
  AND pending.last_error='drawing revision producer rejected the request (503)'
  AND pending.payload->>'idempotencyKey' ~
    '^drawing-revision:[0-9a-f-]{36}:metadata:[0-9]+$'
  AND EXISTS (SELECT 1 FROM rockdev.outbox previous
    WHERE previous.id<>pending.id AND previous.topic=pending.topic
      AND previous.delivered_at IS NOT NULL
      AND previous.payload->>'idempotencyKey'=pending.payload->>'idempotencyKey')
FOR UPDATE OF pending;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM rockdev.outbox pending
    WHERE pending.topic='drawing.revision.reconcile' AND pending.delivered_at IS NULL
      AND EXISTS (SELECT 1 FROM rockdev.outbox previous
        WHERE previous.id<>pending.id AND previous.topic=pending.topic
          AND previous.delivered_at IS NOT NULL
          AND previous.payload->>'idempotencyKey'=pending.payload->>'idempotencyKey')
      AND NOT EXISTS (SELECT 1 FROM _drawpile_metadata_key_collisions collision
        WHERE collision.old_outbox_id=pending.id)) THEN
    RAISE EXCEPTION 'A pending drawing revision key collision needs manual review';
  END IF;
END $$;

UPDATE rockdev.outbox pending SET delivered_at=clock_timestamp(),
  last_error='superseded: metadata revision key reused by another line'
FROM _drawpile_metadata_key_collisions collision
WHERE pending.id=collision.old_outbox_id AND pending.delivered_at IS NULL;

INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
SELECT 'drawing.revision.reconcile',collision.aggregate_id,
  jsonb_set(collision.payload,'{idempotencyKey}',to_jsonb(
    'drawing-revision:'||collision.aggregate_id::text||':requeue:'||collision.old_outbox_id::text))
FROM _drawpile_metadata_key_collisions collision;

INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail)
SELECT 'rockdev-migration-237','rockdev.drawing.revision.requeued',
  'drawing.document',collision.aggregate_id::text,
  jsonb_build_object('supersededOutboxId',collision.old_outbox_id,
    'replacementOutboxId',replacement.id,'reason','METADATA_KEY_COLLISION')
FROM _drawpile_metadata_key_collisions collision
JOIN rockdev.outbox replacement ON replacement.topic='drawing.revision.reconcile'
  AND replacement.aggregate_id=collision.aggregate_id
  AND replacement.payload->>'idempotencyKey'=
    'drawing-revision:'||collision.aggregate_id::text||':requeue:'||collision.old_outbox_id::text;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM _drawpile_metadata_key_collisions collision
    LEFT JOIN rockdev.outbox superseded ON superseded.id=collision.old_outbox_id
    LEFT JOIN rockdev.outbox replacement
      ON replacement.topic='drawing.revision.reconcile'
      AND replacement.aggregate_id=collision.aggregate_id
      AND replacement.payload->>'idempotencyKey'=
        'drawing-revision:'||collision.aggregate_id::text||':requeue:'||collision.old_outbox_id::text
    WHERE superseded.delivered_at IS NULL OR replacement.id IS NULL
      OR replacement.delivered_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Drawing revision collision requeue did not complete';
  END IF;
END $$;
