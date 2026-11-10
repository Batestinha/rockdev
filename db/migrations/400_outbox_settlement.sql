-- Outbox settlement: every outbox row ends either delivered or settled with a
-- named outcome, so nothing stays "undelivered" forever without anyone seeing it.
--
-- delivered_at keeps its meaning: only a real delivery sets it (and the one
-- historical exception from 399, a revision request for a retired session).
-- settled_at/settlement/settlement_reason record how a row ended:
--   DELIVERED                 delivered_at was set (recorded from this migration on;
--                             rows delivered earlier keep settled_at NULL)
--   FAILED_TERMINAL           the command or request failed for good; it is
--                             surfaced as an attention task while its drawing lives
--   ABANDONED_TARGET_ARCHIVED it failed or was dropped, and its drawing/photo is
--                             archived, so nobody needs it any more (quiet)
--   NO_CONSUMER               the topic has no reader; the event lives in
--                             rockdev.audit_events (quiet)
-- A row is pending while delivered_at IS NULL AND settled_at IS NULL.
--
-- Settlement is final except that FAILED_TERMINAL, ABANDONED_TARGET_ARCHIVED and
-- NO_CONSUMER may be re-opened by clearing all three columns together (a
-- recovered Drawpile command re-opens itself, see below). DELIVERED never re-opens.
--
-- Reversibility of NO_CONSUMER: the topics are listed in
-- rockdev.outbox_unconsumed_topics(). A later consumer removes its topic from that
-- list (CREATE OR REPLACE) and, if it wants the backlog, re-opens the old rows with
--   UPDATE rockdev.outbox SET settled_at=NULL,settlement=NULL,settlement_reason=NULL
--   WHERE topic='<topic>' AND settlement='NO_CONSUMER';
-- The API no longer enqueues the photo and Mergin topics (their audit events are
-- the record); rows still written by an older image or by SQL functions are
-- settled NO_CONSUMER as they are inserted.
--
-- Facts on 2026-11-09 (production, read-only): 5 undelivered Drawpile commands,
-- all terminal FAILED with archived drawings (E2E leftovers of 11-01); 2,417
-- undelivered rows of topics nothing reads; drawing.revision.reconcile had no
-- retry ceiling (one request reached 6,383 attempts).

ALTER TABLE rockdev.outbox
  ADD COLUMN settled_at timestamptz,
  ADD COLUMN settlement text,
  ADD COLUMN settlement_reason text;
ALTER TABLE rockdev.outbox
  ADD CONSTRAINT rockdev_outbox_settlement_kind CHECK (settlement IS NULL OR settlement IN
    ('DELIVERED','FAILED_TERMINAL','ABANDONED_TARGET_ARCHIVED','NO_CONSUMER')),
  ADD CONSTRAINT rockdev_outbox_settlement_shape CHECK ((settled_at IS NULL) = (settlement IS NULL)
    AND (settlement_reason IS NULL OR (settlement IS NOT NULL AND length(settlement_reason) BETWEEN 1 AND 512))),
  ADD CONSTRAINT rockdev_outbox_settlement_delivered CHECK (settlement IS DISTINCT FROM 'DELIVERED'
    OR delivered_at IS NOT NULL);

-- Attention reads only failed rows; revision dedupe and "later delivery" checks
-- look up a drawing's render requests (they scanned the whole outbox before).
CREATE INDEX rockdev_outbox_failed_terminal_idx ON rockdev.outbox (settled_at DESC)
  WHERE settlement = 'FAILED_TERMINAL';
CREATE INDEX rockdev_outbox_revision_drawing_idx ON rockdev.outbox (aggregate_id, id)
  WHERE topic = 'drawing.revision.reconcile';

-- Topics with no reader in any Rockdev service, app, worker or SQL function
-- (verified 2026-11-09). rockdev.media.cleanup.approved is NOT listed: the
-- cleanup approval check joins it as evidence. The other media cleanup kinds
-- are written by the same evidence function and left as they are.
CREATE FUNCTION rockdev.outbox_unconsumed_topics() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT ARRAY[
    'rockdev.photo.upload_intent.created',
    'rockdev.photo.upload_intent.rejected',
    'rockdev.photo.upload_intent.expired',
    'rockdev.photo.direct.accepted',
    'rockdev.photo.deleted',
    'rockdev.mergin.version.reconciled',
    'rockdev.media.cleanup.requested',
    'rockdev.hierarchy.epoch_v2.activated',
    'rockdev.active_clients.retired',
    'rockdev.detector.legacy_epoch.retired'
  ]::text[]
$$;
REVOKE ALL ON FUNCTION rockdev.outbox_unconsumed_topics() FROM PUBLIC;

-- Why a drawing no longer needs work (same rule as the 399 retirement status);
-- NULL while the drawing and its photo are in use or the drawing is unknown.
CREATE FUNCTION rockdev.outbox_drawing_archive_reason(target_document uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT CASE
      WHEN submission.archived_at IS NOT NULL THEN 'PHOTO_SUBMISSION_ARCHIVED'
      WHEN photo.deleted_at IS NOT NULL THEN 'PHOTO_DELETED'
      WHEN photo.publication_state = 'CANCELLED_REPLACEMENT' THEN 'PHOTO_REPLACEMENT_CANCELLED'
      WHEN document.archived_at IS NOT NULL OR document.state = 'ARCHIVED' THEN 'DRAWING_ARCHIVED'
    END
  FROM rockdev.drawing_documents document
  JOIN rockdev.protected_photos photo ON photo.id = document.photo_id
  JOIN rockdev.photo_submissions submission ON submission.id = photo.submission_id
  WHERE document.id = target_document
$$;
REVOKE ALL ON FUNCTION rockdev.outbox_drawing_archive_reason(uuid) FROM PUBLIC;

-- The drawing a Drawpile command works on: replay and rename payloads name it,
-- provision and route-layer commands use it as their aggregate.
CREATE FUNCTION rockdev.outbox_drawpile_document(target_aggregate uuid, target_payload jsonb) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE WHEN target_payload ->> 'drawingDocumentId'
      ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    THEN (target_payload ->> 'drawingDocumentId')::uuid ELSE target_aggregate END
$$;
REVOKE ALL ON FUNCTION rockdev.outbox_drawpile_document(uuid, jsonb) FROM PUBLIC;

-- drawing.revision.reconcile retry ceiling. The worker's backoff waits
-- min(6 h, 2^attempts s) after each failure, so 20 attempts span about two days
-- (~9 h of doubling, then six 6-hour waits) - long enough to ride out a Drawpile
-- or producer outage, while a deterministic failure stops instead of re-running
-- a full export and native verification forever. 20 is also the attempt ceiling
-- of every other Rockdev command queue (drawpile_command_controls, session
-- retirements). Deferrals for a connected editor count, as they did for backoff.
CREATE FUNCTION rockdev.outbox_revision_max_attempts() RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$ SELECT 20 $$;
REVOKE ALL ON FUNCTION rockdev.outbox_revision_max_attempts() FROM PUBLIC;

-- Records settlements as rows are written. Runs last among the outbox BEFORE
-- triggers (name order) and as its owner, so a worker needs no new privilege.
CREATE FUNCTION rockdev.settle_outbox_row() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE archive_reason text;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.settled_at IS NOT NULL THEN
    IF NEW.settled_at IS NOT DISTINCT FROM OLD.settled_at
       AND NEW.settlement IS NOT DISTINCT FROM OLD.settlement
       AND NEW.settlement_reason IS NOT DISTINCT FROM OLD.settlement_reason THEN
      RETURN NEW;
    END IF;
    IF OLD.settlement = 'DELIVERED' OR NEW.settled_at IS NOT NULL
       OR NEW.settlement IS NOT NULL OR NEW.settlement_reason IS NOT NULL THEN
      RAISE EXCEPTION 'outbox settlement is final; only a failed, abandoned or unconsumed row can be re-opened';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.settled_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.delivered_at IS NOT NULL THEN
    IF TG_OP = 'INSERT' OR OLD.delivered_at IS NULL THEN
      NEW.settled_at := NEW.delivered_at;
      IF NEW.last_error = 'drawpile_session_retired' THEN
        NEW.settlement := 'ABANDONED_TARGET_ARCHIVED';
        NEW.settlement_reason := 'drawpile_session_retired';
      ELSE
        NEW.settlement := 'DELIVERED';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.topic = ANY (rockdev.outbox_unconsumed_topics()) THEN
    NEW.settled_at := clock_timestamp();
    NEW.settlement := 'NO_CONSUMER';
    NEW.settlement_reason := 'no_consumer: the event is recorded in rockdev.audit_events';
  ELSIF TG_OP = 'UPDATE' AND NEW.topic = 'drawing.revision.reconcile'
        AND NEW.attempts >= rockdev.outbox_revision_max_attempts() THEN
    archive_reason := rockdev.outbox_drawing_archive_reason(NEW.aggregate_id);
    NEW.settled_at := clock_timestamp();
    NEW.settlement := CASE WHEN archive_reason IS NULL THEN 'FAILED_TERMINAL' ELSE 'ABANDONED_TARGET_ARCHIVED' END;
    NEW.settlement_reason := left(coalesce(archive_reason || '; ', '') || 'attempts_exhausted after '
      || NEW.attempts || ' attempts' || coalesce(': ' || NEW.last_error, ''), 512);
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.settle_outbox_row() FROM PUBLIC;
CREATE TRIGGER rockdev_outbox_settlement
  BEFORE INSERT OR UPDATE ON rockdev.outbox
  FOR EACH ROW EXECUTE FUNCTION rockdev.settle_outbox_row();

-- A Drawpile command that turned terminal with a failure settles its outbox row
-- with the failure code (ABANDONED_TARGET_ARCHIVED when its drawing is archived).
-- A recovered command (374/378 re-open terminal=false) re-opens its row. The
-- trigger is deferred to commit, so it sees the execution state and control of
-- every failure path (fail_drawpile_command, contribution failures, stale-claim
-- exhaustion) however they order their updates, and runs as its owner because
-- the Drawpile worker cannot update the outbox itself.
CREATE FUNCTION rockdev.settle_terminal_drawpile_command() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  is_terminal boolean;
  execution record;
  command rockdev.outbox%ROWTYPE;
  archive_reason text;
  failure text;
BEGIN
  SELECT control.terminal INTO is_terminal FROM rockdev.drawpile_command_controls control
    WHERE control.idempotency_key = NEW.idempotency_key;
  SELECT recorded.outbox_id, recorded.state::text AS state, recorded.last_error INTO execution
    FROM rockdev.adapter_command_executions recorded WHERE recorded.idempotency_key = NEW.idempotency_key;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO command FROM rockdev.outbox WHERE id = execution.outbox_id FOR UPDATE;
  IF NOT FOUND OR command.delivered_at IS NOT NULL OR command.topic NOT LIKE 'drawpile.%' THEN
    RETURN NULL;
  END IF;
  IF coalesce(is_terminal, false) AND execution.state = 'FAILED' AND command.settled_at IS NULL THEN
    archive_reason := rockdev.outbox_drawing_archive_reason(
      rockdev.outbox_drawpile_document(command.aggregate_id, command.payload));
    failure := coalesce(nullif(btrim(execution.last_error), ''), 'command_failed');
    UPDATE rockdev.outbox SET settled_at = clock_timestamp(),
      settlement = CASE WHEN archive_reason IS NULL THEN 'FAILED_TERMINAL' ELSE 'ABANDONED_TARGET_ARCHIVED' END,
      settlement_reason = left(coalesce(archive_reason || '; ', '') || failure, 512)
      WHERE id = command.id;
  ELSIF NOT coalesce(is_terminal, false)
        AND command.settlement IN ('FAILED_TERMINAL', 'ABANDONED_TARGET_ARCHIVED') THEN
    UPDATE rockdev.outbox SET settled_at = NULL, settlement = NULL, settlement_reason = NULL
      WHERE id = command.id;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION rockdev.settle_terminal_drawpile_command() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER rockdev_drawpile_command_settlement
  AFTER UPDATE OF terminal ON rockdev.drawpile_command_controls
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.terminal IS DISTINCT FROM NEW.terminal)
  EXECUTE FUNCTION rockdev.settle_terminal_drawpile_command();

-- Readers that wait for a drawing's pending revision now skip settled requests,
-- so a request that gave up no longer blocks session retirement or new renders.
CREATE OR REPLACE FUNCTION rockdev.drawpile_session_retirement_status(target_document uuid)
RETURNS TABLE(drawing_document_id uuid, drawpile_session_ulid text, archive_reason text,
  archived_since timestamptz, blocked_reason text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT document.id, document.drawpile_session_ulid, reason.archive_reason, reason.archived_since,
    CASE
      WHEN reason.archive_reason IS NULL THEN 'PHOTO_ACTIVE'
      -- An archived topo on a listed photo can be restored by its author for a while.
      WHEN reason.archive_reason = 'DRAWING_ARCHIVED'
           AND coalesce(document.archived_at, '-infinity') > clock_timestamp() - interval '7 days'
        THEN 'RESTORE_WINDOW'
      WHEN document.export_freeze_state::text <> 'EDITABLE' THEN 'EXPORT_FROZEN'
      WHEN EXISTS (SELECT 1 FROM rockdev.drawing_export_jobs job
                   WHERE job.drawing_document_id = document.id
                     AND job.state::text IN ('QUEUED','RUNNING','VERIFYING')) THEN 'EXPORT_PENDING'
      WHEN EXISTS (SELECT 1 FROM rockdev.outbox pending
                   WHERE pending.topic = 'drawing.revision.reconcile'
                     AND pending.aggregate_id = document.id AND pending.delivered_at IS NULL
                     AND pending.settled_at IS NULL)
        OR EXISTS (SELECT 1 FROM rockdev.drawing_revision_attempts attempt
                   WHERE attempt.drawing_document_id = document.id AND attempt.state = 'PROCESSING')
        THEN 'REVISION_UNDELIVERED'
      WHEN EXISTS (SELECT 1 FROM rockdev.outbox pending
                   LEFT JOIN rockdev.drawpile_command_controls control
                     ON control.idempotency_key = pending.payload ->> 'idempotencyKey'
                   WHERE pending.topic LIKE 'drawpile.%' AND pending.delivered_at IS NULL
                     AND pending.payload ->> 'drawingDocumentId' = document.id::text
                     AND NOT coalesce(control.terminal, false)) THEN 'COMMAND_IN_FLIGHT'
      WHEN EXISTS (SELECT 1 FROM rockdev.topo_editor_leases lease
                   WHERE lease.drawing_document_id = document.id AND lease.released_at IS NULL)
        THEN 'EDITOR_CONNECTED'
      WHEN EXISTS (SELECT 1 FROM rockdev.photo_replacements replacement
                   WHERE (replacement.source_photo_id = document.photo_id
                          OR replacement.candidate_drawing_id = document.id)
                     AND replacement.state NOT IN ('COMPLETED','CANCELLED')) THEN 'REPLACEMENT_IN_PROGRESS'
      ELSE NULL
    END
  FROM rockdev.drawing_documents document
  JOIN rockdev.protected_photos photo ON photo.id = document.photo_id
  JOIN rockdev.photo_submissions submission ON submission.id = photo.submission_id
  CROSS JOIN LATERAL (SELECT
    CASE
      WHEN submission.archived_at IS NOT NULL THEN 'PHOTO_SUBMISSION_ARCHIVED'
      WHEN photo.deleted_at IS NOT NULL THEN 'PHOTO_DELETED'
      WHEN photo.publication_state = 'CANCELLED_REPLACEMENT' THEN 'PHOTO_REPLACEMENT_CANCELLED'
      WHEN document.archived_at IS NOT NULL OR document.state = 'ARCHIVED' THEN 'DRAWING_ARCHIVED'
    END AS archive_reason,
    coalesce(submission.archived_at, photo.deleted_at, document.archived_at) AS archived_since) reason
  WHERE document.id = target_document AND document.drawpile_session_ulid IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION rockdev.complete_drawpile_session_retirement(
  target_retirement uuid, target_claim uuid, target_attempt integer, agent_receipt jsonb)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE retirement rockdev.drawpile_session_retirements%ROWTYPE;
BEGIN
  SELECT * INTO retirement FROM rockdev.drawpile_session_retirements
    WHERE id = target_retirement FOR UPDATE;
  IF NOT FOUND OR retirement.state <> 'CLAIMED' OR retirement.claim_token IS DISTINCT FROM target_claim
     OR retirement.attempt <> target_attempt THEN
    RETURN false;
  END IF;
  IF jsonb_typeof(agent_receipt) IS DISTINCT FROM 'object'
     OR agent_receipt ->> 'status' IS DISTINCT FROM 'succeeded'
     OR agent_receipt ->> 'commandTopic' IS DISTINCT FROM 'drawpile.document.retire'
     OR agent_receipt ->> 'idempotencyKey' IS DISTINCT FROM retirement.idempotency_key
     OR agent_receipt ->> 'payloadSha256' IS DISTINCT FROM retirement.payload_sha256
     OR agent_receipt ->> 'drawingDocumentId' IS DISTINCT FROM retirement.drawing_document_id::text
     OR agent_receipt ->> 'drawpileSessionUlid' IS DISTINCT FROM retirement.drawpile_session_ulid
     OR jsonb_typeof(agent_receipt -> 'sessionPresent') IS DISTINCT FROM 'boolean'
     OR agent_receipt #>> '{verification,sessionAbsentAfterRetire}' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Drawpile session retirement completion identity mismatch';
  END IF;
  UPDATE rockdev.drawpile_session_retirements SET state = 'RETIRED', claim_token = NULL,
    retired_at = clock_timestamp(), session_present = (agent_receipt ->> 'sessionPresent')::boolean,
    receipt = agent_receipt,
    receipt_sha256 = encode(public.digest(convert_to(agent_receipt::text, 'UTF8'), 'sha256'), 'hex'),
    last_error = NULL, last_blocker = NULL
    WHERE id = retirement.id;
  -- Preview requests queued while the session was being closed can no longer render.
  UPDATE rockdev.outbox pending SET delivered_at = clock_timestamp(), last_error = 'drawpile_session_retired'
    WHERE pending.topic = 'drawing.revision.reconcile' AND pending.aggregate_id = retirement.drawing_document_id
      AND pending.delivered_at IS NULL AND pending.settled_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM rockdev.drawing_revision_attempts attempt WHERE attempt.outbox_id = pending.id);
  INSERT INTO rockdev.audit_events(actor_service, action, target_type, target_id, detail)
  VALUES ('drawpile-session-retirement', 'rockdev.drawpile.session_retired', 'rockdev.drawing_document',
    retirement.drawing_document_id::text, jsonb_build_object('drawpileSessionUlid', retirement.drawpile_session_ulid,
      'archiveReason', retirement.archive_reason, 'origin', retirement.origin,
      'sessionPresent', (agent_receipt ->> 'sessionPresent')::boolean, 'attempt', retirement.attempt));
  RETURN true;
END $$;

-- Boulder numbering queues one render per drawing unless one is pending; a
-- settled request is not pending.
CREATE OR REPLACE FUNCTION rockdev.refresh_boulder_numbering(target uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE state rockdev.boulder_numbering_state; next_manifest jsonb; photo jsonb;
BEGIN
 IF target IS NULL THEN RETURN; END IF;
 INSERT INTO rockdev.boulder_numbering_state(boulder_id) VALUES(target) ON CONFLICT DO NOTHING;
 SELECT * INTO state FROM rockdev.boulder_numbering_state WHERE boulder_id=target FOR UPDATE;
 WITH photos AS (
  SELECT s.*,coalesce((SELECT jsonb_agg(l.id ORDER BY l.stable_code,l.id) FROM rockdev.topo_lines l
   WHERE l.drawing_document_id=s.drawing_document_id AND l.state='ACTIVE' AND l.archived_at IS NULL),'[]') problems
  FROM rockdev.boulder_photo_sequence s WHERE s.boulder_id=target
 ), numbered AS (
  SELECT *,coalesce(sum(jsonb_array_length(problems)) OVER(ORDER BY position ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0)::integer offset_number FROM photos
 ) SELECT jsonb_build_object('photos',coalesce(jsonb_agg(jsonb_build_object('photoId',photo_id,'drawingId',drawing_document_id,
  'problemIds',problems,'offset',offset_number) ORDER BY position),'[]'),
  'undrawn',coalesce((SELECT jsonb_agg(id ORDER BY created_at,id) FROM rockdev.undrawn_problems WHERE boulder_id=target AND archived_at IS NULL AND drawing_document_id IS NULL),'[]'))
 INTO next_manifest FROM numbered;
 IF next_manifest=state.manifest THEN PERFORM rockdev.promote_boulder_presentation(target); RETURN; END IF;
 state.revision:=state.revision+1;
 INSERT INTO rockdev.boulder_numbering_generations(boulder_id,revision,manifest) VALUES(target,state.revision,next_manifest);
 UPDATE rockdev.boulder_numbering_state SET revision=state.revision,manifest=next_manifest WHERE boulder_id=target;
 FOR photo IN SELECT value FROM jsonb_array_elements(next_manifest->'photos') LOOP
  IF photo->>'drawingId' IS NOT NULL AND jsonb_array_length(photo->'problemIds')>0 THEN
   INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
    SELECT 'drawing.revision.reconcile',d.id,jsonb_build_object('drawingDocumentId',d.id,'requestedBy',d.started_by,
      'reason','PRESENTATION_UPGRADED','idempotencyKey','boulder-numbering:'||target::text||':'||state.revision::text||':'||d.id::text)
    FROM rockdev.drawing_documents d WHERE d.id=(photo->>'drawingId')::uuid
    AND NOT EXISTS(SELECT 1 FROM rockdev.outbox pending WHERE pending.topic='drawing.revision.reconcile' AND pending.aggregate_id=d.id
      AND pending.delivered_at IS NULL AND pending.settled_at IS NULL);
  END IF;
 END LOOP;
 PERFORM rockdev.promote_boulder_presentation(target);
END $$;

-- Backfill 1: terminal failures. Undelivered Drawpile commands whose control is
-- terminal and whose execution FAILED (production: outbox 190, 192, 193, 7254,
-- 7719, every drawing archived), and revision requests already past the ceiling
-- (production: none). Bounded: refuses to run if it would touch more than 1,000.
DO $backfill_terminal$
DECLARE commands jsonb; revisions integer;
BEGIN
  IF (SELECT count(*) FROM rockdev.outbox o
      JOIN rockdev.adapter_command_executions e ON e.outbox_id = o.id
      JOIN rockdev.drawpile_command_controls c ON c.idempotency_key = e.idempotency_key
      WHERE o.topic LIKE 'drawpile.%' AND o.delivered_at IS NULL AND o.settled_at IS NULL
        AND c.terminal AND e.state::text = 'FAILED') > 1000
     OR (SELECT count(*) FROM rockdev.outbox WHERE topic = 'drawing.revision.reconcile'
         AND delivered_at IS NULL AND settled_at IS NULL
         AND attempts >= rockdev.outbox_revision_max_attempts()) > 1000 THEN
    RAISE EXCEPTION 'outbox terminal settlement backfill exceeds its bound; review before migrating';
  END IF;
  WITH failed AS (
    SELECT o.id, coalesce(nullif(btrim(e.last_error), ''), 'command_failed') failure,
      rockdev.outbox_drawing_archive_reason(rockdev.outbox_drawpile_document(o.aggregate_id, o.payload)) archive_reason,
      rockdev.outbox_drawpile_document(o.aggregate_id, o.payload) drawing
    FROM rockdev.outbox o
    JOIN rockdev.adapter_command_executions e ON e.outbox_id = o.id
    JOIN rockdev.drawpile_command_controls c ON c.idempotency_key = e.idempotency_key
    WHERE o.topic LIKE 'drawpile.%' AND o.delivered_at IS NULL AND o.settled_at IS NULL
      AND c.terminal AND e.state::text = 'FAILED'
  ), settled AS (
    UPDATE rockdev.outbox o SET settled_at = clock_timestamp(),
      settlement = CASE WHEN f.archive_reason IS NULL THEN 'FAILED_TERMINAL' ELSE 'ABANDONED_TARGET_ARCHIVED' END,
      settlement_reason = left(coalesce(f.archive_reason || '; ', '') || f.failure, 512)
    FROM failed f WHERE o.id = f.id
    RETURNING o.id, o.topic, o.settlement, o.settlement_reason, f.drawing
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('outboxId', id, 'topic', topic, 'drawingDocumentId', drawing,
    'settlement', settlement, 'reason', settlement_reason) ORDER BY id), '[]'::jsonb) INTO commands FROM settled;
  -- The settlement trigger applies the ceiling to an otherwise unchanged row.
  UPDATE rockdev.outbox SET attempts = attempts
    WHERE topic = 'drawing.revision.reconcile' AND delivered_at IS NULL AND settled_at IS NULL
      AND attempts >= rockdev.outbox_revision_max_attempts();
  GET DIAGNOSTICS revisions = ROW_COUNT;
  IF jsonb_array_length(commands) > 0 OR revisions > 0 THEN
    INSERT INTO rockdev.audit_events(actor_service, action, target_type, target_id, detail)
    VALUES ('rockdev-migration-400', 'rockdev.outbox.terminal_settlement_backfilled', 'rockdev.outbox',
      '400_outbox_settlement', jsonb_build_object('schemaVersion', 1,
        'drawpileCommands', commands, 'revisionRequestsPastCeiling', revisions,
        'revisionMaxAttempts', rockdev.outbox_revision_max_attempts(),
        'note', 'Terminal failures settled; ABANDONED_TARGET_ARCHIVED names the archive reason and the failure code'));
  END IF;
END $backfill_terminal$;

-- Backfill 2: rows of topics nothing reads (production: 2,417). Bounded the
-- same way. The rows and their payloads stay; only the settlement is recorded.
DO $backfill_unconsumed$
DECLARE topics jsonb; total integer;
BEGIN
  IF (SELECT count(*) FROM rockdev.outbox WHERE topic = ANY (rockdev.outbox_unconsumed_topics())
      AND delivered_at IS NULL AND settled_at IS NULL) > 20000 THEN
    RAISE EXCEPTION 'outbox NO_CONSUMER backfill exceeds its bound; review before migrating';
  END IF;
  WITH settled AS (
    UPDATE rockdev.outbox SET settled_at = clock_timestamp(), settlement = 'NO_CONSUMER',
      settlement_reason = 'no_consumer: the event is recorded in rockdev.audit_events'
    WHERE topic = ANY (rockdev.outbox_unconsumed_topics()) AND delivered_at IS NULL AND settled_at IS NULL
    RETURNING topic
  ), counted AS (SELECT topic, count(*) n FROM settled GROUP BY topic)
  SELECT coalesce(jsonb_object_agg(topic, n), '{}'::jsonb), coalesce(sum(n), 0) INTO topics, total FROM counted;
  IF total > 0 THEN
    INSERT INTO rockdev.audit_events(actor_service, action, target_type, target_id, detail)
    VALUES ('rockdev-migration-400', 'rockdev.outbox.no_consumer_settled', 'rockdev.outbox',
      '400_outbox_settlement', jsonb_build_object('schemaVersion', 1, 'rows', total, 'topics', topics,
        'reversible', 'remove a topic from rockdev.outbox_unconsumed_topics() and clear settled_at, settlement and settlement_reason of its NO_CONSUMER rows'));
  END IF;
END $backfill_unconsumed$;
